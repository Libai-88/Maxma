param(
    [switch]$SkipDependencyInstall,
    # CI（GitHub windows-latest）没有 D: 盘。默认仍只允许 D: 工作区：这条护栏
    # 是给本地构建的（缓存/临时目录固定落在 D:）。CI 显式声明自己例外，
    # 其余路径边界检查（dist 内写、拒绝覆盖外部文件）照旧生效。
    [switch]$AllowAnyDrive,
    # 可选隔离输出子目录名（仅限 dist 下），用于测试打包不影响正在运行的默认产物
    [string]$OutputDirName = "electron-portable"
)

$ErrorActionPreference = "Stop"
$ProjectRoot = (Resolve-Path $PSScriptRoot).Path
$DriveRoot = [System.IO.Path]::GetPathRoot($ProjectRoot)
if (-not $AllowAnyDrive -and $DriveRoot -ne "D:\") {
    throw "便携桌面构建仅允许在 D: 工作区运行，当前路径：$ProjectRoot（CI 可传 -AllowAnyDrive）"
}

$DistRoot = Join-Path $ProjectRoot "dist"
$CacheRoot = Join-Path $DistRoot "cache"
$BuildTemp = Join-Path $DistRoot "temp"
$ElectronPackage = Join-Path $ProjectRoot "desktop"
$RuntimeDir = Join-Path $DistRoot "electron-runtime"
if ($OutputDirName -notmatch "^[A-Za-z0-9_-]+$") { throw "OutputDirName 仅允许字母数字连字符下划线：$OutputDirName" }
$OutputDir = Join-Path $DistRoot $OutputDirName
$BunExe = Join-Path $ProjectRoot "bun-sidecar\bun.exe"

foreach ($path in @($DistRoot, $CacheRoot, $BuildTemp, $RuntimeDir, $OutputDir)) {
    $resolved = [System.IO.Path]::GetFullPath($path)
    if (-not $resolved.StartsWith($DistRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "拒绝写入 dist 目录以外的构建路径：$resolved"
    }
}
# Windows 上 Remove-Item -Recurse -Force 会对"子项已删完、目录项仍处于 delete-pending
# 状态"的空目录误报"目录不是空的"，即使 cmd dir 明确显示 0 文件。本构建链踩过两次，
# 形态完全一致（空目录、Attributes=Directory、无重解析点）：
#   dist\electron-runtime\.maxma\skills
#   dist\electron-portable\win-unpacked\data\plugins\dsh\jet-hub
# 后一次直接让 [5/5] 打包失败（2026-12-25）。cmd 的 rmdir 走 Win32 API 能删净，故做兜底；
# 兜底后仍存在就如实抛错——绝不允许残留进包（见第 34-41 行的镜像清理理由）。
function Remove-TreeStrict {
    param([Parameter(Mandatory = $true)][string]$LiteralPath)
    if (-not (Test-Path -LiteralPath $LiteralPath)) { return }
    $reason = ""
    try {
        Remove-Item -LiteralPath $LiteralPath -Recurse -Force -ErrorAction Stop
        return
    } catch {
        $reason = $_.Exception.Message
    }
    cmd /c "rmdir /s /q `"$LiteralPath`"" 2>&1 | Out-Null
    if (Test-Path -LiteralPath $LiteralPath) {
        throw "无法清理构建目录：$LiteralPath（Remove-Item 报：$reason；rmdir 兜底后仍存在）"
    }
    Write-Host "      [清理] Remove-Item 失败，已用 rmdir 兜底：$LiteralPath（原因：$reason）"
}

if (-not (Test-Path $BunExe)) {
    throw "D 盘缺少已准备好的 Bun 运行时，已停止构建以避免触发其他缓存路径：$BunExe"
}

# 暂存目录必须先清空再拷。它是"上一次构建的产物树"而不是源码树，而
# Copy-Item -Force 只做同名覆盖、**不删上次有这次没有的条目** —— 被移除的资源会
# 复活进包里。实测踩过：删掉 .omp/skills 后重跑，桌面 zip 里仍有 13 个
# .omp/skills/*.md，来源就是上一轮构建残留的 dist\electron-runtime。
# 上方路径护栏已保证 $RuntimeDir 落在 $DistRoot 之内。
if (Test-Path -LiteralPath $RuntimeDir) {
    Remove-TreeStrict -LiteralPath $RuntimeDir
}
New-Item -ItemType Directory -Force -Path $CacheRoot, $BuildTemp, $RuntimeDir, $OutputDir | Out-Null
$env:TEMP = $BuildTemp
$env:TMP = $BuildTemp
$env:npm_config_cache = Join-Path $CacheRoot "npm"
$env:ELECTRON_CACHE = Join-Path $CacheRoot "electron"
$env:ELECTRON_BUILDER_CACHE = Join-Path $CacheRoot "electron-builder"
$env:BUN_INSTALL_CACHE_DIR = Join-Path $CacheRoot "bun"
$env:MAXMA_ELECTRON_RUNTIME_DIR = $RuntimeDir
$env:MAXMA_ELECTRON_OUTPUT_DIR = $OutputDir

Write-Host "[1/5] 检查 D 盘构建缓存和桌面依赖..."
if (-not (Test-Path (Join-Path $ElectronPackage "package-lock.json"))) {
    throw "desktop/package-lock.json 不存在。请在 D:\Maxma\MaxmaHere\desktop 目录运行 npm install。"
}
if (-not (Test-Path (Join-Path $ElectronPackage "node_modules\electron\package.json"))) {
    if ($SkipDependencyInstall) {
        throw "Electron 依赖未安装，且指定了 SkipDependencyInstall。"
    }
    Push-Location $ElectronPackage
    try {
        npm ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "安装 Electron 依赖失败。" }
    } finally { Pop-Location }
}

Write-Host "[2/5] 构建前端（React + Vite）..."
if (-not (Test-Path (Join-Path $ProjectRoot "web\node_modules"))) {
    if ($SkipDependencyInstall) { throw "web/node_modules 不存在，已停止构建。" }
    Push-Location (Join-Path $ProjectRoot "web")
    try {
        npm ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "安装前端依赖失败。" }
    } finally { Pop-Location }
}
# 每次构建前先清掉历史残留的 web\dist_old_*（clean-dist.mjs 隔离旧 chunk 的暂存目录），
# 避免上一次构建中断或未满 60 秒的隔离目录堆积在 web\ 下。
$WebDir = Join-Path $ProjectRoot "web"
foreach ($oldDistDir in @(Get-ChildItem -LiteralPath $WebDir -Directory -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like "dist_old_*" })) {
    $resolvedOldDist = [System.IO.Path]::GetFullPath($oldDistDir.FullName)
    if (-not $resolvedOldDist.StartsWith($WebDir + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "拒绝清理 web 目录之外的隔离产物：$resolvedOldDist"
    }
    Remove-TreeStrict -LiteralPath $resolvedOldDist
    Write-Host "      [清理] 移除历史隔离产物：$($oldDistDir.Name)"
}
Push-Location $WebDir
try {
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "前端构建失败。" }
} finally { Pop-Location }

Write-Host "[3/5] 用 Bun 直接构建后端（跳过会清理端口的便携脚本）..."
# dist\bun-server 也是"上一次构建的产物树"，必须镜像清理，理由与 $RuntimeDir 相同
# （第 34-41 行）。这一处曾漏掉，代价极大：2026-12-15 重打包时，目录里还留着
# 11-08 的 pi-coding-agent 1.5.0，而 Copy-Item 的目录语义是"拷到目的地里面"，
# 新版 1.10.0 被塞进 pi-coding-agent\pi-coding-agent\ 嵌套层，外层旧版原样保留
# —— 打出来的桌面包跑的是 1.5.0，启动即报 Cannot find package 'grok-mermaid'。
$BackendBundleDir = Join-Path $DistRoot "bun-server"
if (Test-Path -LiteralPath $BackendBundleDir) {
    $resolvedBundleDir = [System.IO.Path]::GetFullPath($BackendBundleDir)
    if (-not $resolvedBundleDir.StartsWith([System.IO.Path]::GetFullPath($DistRoot), [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "拒绝清理 dist 之外的暂存目录：$resolvedBundleDir"
    }
    Remove-TreeStrict -LiteralPath $resolvedBundleDir
}
$BackendDir = Join-Path $ProjectRoot "bun-backend"
$SidecarDir = Join-Path $ProjectRoot "bun-sidecar"
Push-Location $BackendDir
try {
    & $BunExe install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw "bun-backend 依赖检查失败。" }
} finally { Pop-Location }
Push-Location $SidecarDir
try {
    & $BunExe install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw "bun-sidecar 依赖检查失败。" }
} finally { Pop-Location }
Push-Location $BackendDir
try {
    & $BunExe run build-server.mjs
    if ($LASTEXITCODE -ne 0) { throw "Bun 后端打包失败。" }
} finally {
    Pop-Location
}

Write-Host "[4/5] 暂存桌面运行资源..."
$BackendBundle = Join-Path $DistRoot "bun-server"
$BackendNodeModules = Join-Path $BackendDir "node_modules"
$RuntimeNodeModules = Join-Path $BackendBundle "node_modules"
New-Item -ItemType Directory -Force -Path $RuntimeNodeModules | Out-Null
foreach ($module in @("sharp", "@img\sharp-win32-x64", "@img\colour", "detect-libc", "semver")) {
    $source = Join-Path $BackendNodeModules $module
    $destination = Join-Path $RuntimeNodeModules $module
    if (-not (Test-Path $destination) -and (Test-Path $source)) {
        New-Item -ItemType Directory -Force -Path (Split-Path $destination) | Out-Null
        Copy-Item -LiteralPath $source -Destination $destination -Recurse -Force
    }
}

# 插件栈：这些包**刻意不打进 server.js**（见 bun-backend/build-server.mjs 的
# EXTERNAL_PACKAGES）。清单由 build-server.mjs 从 package.json 递归推导并写成
# externals.json —— 这里照单拷贝，不手写清单（手写必然漂移）。
#
# ⚠️ 本步骤曾经缺失：桌面链 [3/5] 直接调 build-server.mjs（绕过 build-server.bat
#    的暂存步骤），而 [4/5] 只拷 sharp —— 于是桌面版永远没有插件栈，
#    且症状是「插件静默不工作」。守卫只检查 externals.json 存在是不够的，
#    因为那个文件由 .mjs 生成，缺的是 node_modules 里的包。
$ExternalsManifest = Join-Path $BackendBundle "externals.json"
if (-not (Test-Path $ExternalsManifest)) {
    throw "缺少外置依赖清单：$ExternalsManifest（build-server.mjs 应当生成它）"
}
$ExternalPackages = (Get-Content -Raw $ExternalsManifest | ConvertFrom-Json).packages
if (@($ExternalPackages).Count -lt 20) {
    throw "外置依赖清单条目过少（$(@($ExternalPackages).Count)），疑似被截断：$ExternalsManifest"
}
foreach ($package in $ExternalPackages) {
    $source = Join-Path $BackendNodeModules $package
    $destination = Join-Path $RuntimeNodeModules $package
    if (-not (Test-Path (Join-Path $source "package.json"))) {
        throw "插件依赖未安装：$package（请在 bun-backend 运行 bun install）"
    }
    New-Item -ItemType Directory -Force -Path (Split-Path $destination) | Out-Null
    # 目标已存在时 Copy-Item 会把源目录拷进目标**里面**，形成多一层同名嵌套，
    # 而外层旧版本会原地保留。先删后拷才能保证"包目录 = 源码树里的那一份"。
    if (Test-Path -LiteralPath $destination) {
        Remove-TreeStrict -LiteralPath $destination
    }
    Copy-Item -LiteralPath $source -Destination $destination -Recurse -Force
}
Write-Host "      插件栈已暂存（$(@($ExternalPackages).Count) 个包）"

foreach ($required in @(
    (Join-Path $BackendBundle "server.js"),
    (Join-Path $BackendBundle "worker-bridge.js"),
    (Join-Path $BackendBundle "node_modules\sharp"),
    (Join-Path $BackendBundle "node_modules\@img\sharp-win32-x64"),
    # 插件栈：缺了只会在桌面版启动、插件加载时暴露 —— 且症状是「插件静默不工作」，
    # 极难归因。这里在构建期就拦住（校验真实包目录，不只是清单文件）。
    (Join-Path $BackendBundle "externals.json"),
    (Join-Path $BackendBundle "node_modules\dsh-codearts-auth\package.json"),
    (Join-Path $BackendBundle "node_modules\@deepseek-ai\dsh-llm\package.json")
)) {
    if (-not (Test-Path $required)) { throw "后端运行资源缺失：$required" }
}

# 引擎版本守卫：暂存树一旦被旧版本污染，桌面版会在启动或运行时失败。
# 逐包比对 externals.json 声明的全部 @earendil-works/* 包，同时禁止同名嵌套副本。
$EnginePkgRelative = "@earendil-works\pi-coding-agent\package.json"
$engineSourcePkg = Join-Path $BackendNodeModules $EnginePkgRelative
$engineStagedPkg = Join-Path $BackendBundle "node_modules\$EnginePkgRelative"
foreach ($pkgPath in @($engineSourcePkg, $engineStagedPkg)) {
    if (-not (Test-Path -LiteralPath $pkgPath)) { throw "引擎包清单缺失：$pkgPath" }
}
$engineSourceVersion = (Get-Content -LiteralPath $engineSourcePkg -Raw | ConvertFrom-Json).version
$EngineExternalPackages = @($ExternalPackages | Where-Object { $_ -like "@earendil-works/*" })
if ($EngineExternalPackages.Count -lt 1) {
    throw "externals.json 没有列出任何 @earendil-works/* 引擎包。"
}
foreach ($enginePackage in $EngineExternalPackages) {
    $sourcePackageJson = Join-Path $BackendNodeModules "$enginePackage\package.json"
    $stagedPackageDir = Join-Path $BackendBundle "node_modules\$enginePackage"
    $stagedPackageJson = Join-Path $stagedPackageDir "package.json"
    foreach ($pkgPath in @($sourcePackageJson, $stagedPackageJson)) {
        if (-not (Test-Path -LiteralPath $pkgPath)) { throw "引擎包清单缺失：$pkgPath" }
    }
    $packageSourceVersion = (Get-Content -LiteralPath $sourcePackageJson -Raw | ConvertFrom-Json).version
    $packageStagedVersion = (Get-Content -LiteralPath $stagedPackageJson -Raw | ConvertFrom-Json).version
    if ($packageSourceVersion -ne $engineSourceVersion) {
        throw "源码树引擎家族版本不一致：$enginePackage=$packageSourceVersion，pi-coding-agent=$engineSourceVersion。"
    }
    if ($packageStagedVersion -ne $packageSourceVersion) {
        throw "引擎版本与源码树不一致：$enginePackage 暂存=$packageStagedVersion，源码=$packageSourceVersion。"
    }
    $nestedEngineDir = Join-Path $stagedPackageDir (Split-Path $enginePackage -Leaf)
    if (Test-Path -LiteralPath $nestedEngineDir) {
        throw "暂存目录出现同名嵌套副本（Copy-Item 目录语义所致）：$nestedEngineDir"
    }
}

Copy-Item -Path (Join-Path $BackendBundle "*") -Destination $RuntimeDir -Recurse -Force

$PersonaDir = Join-Path $RuntimeDir "config\personas"
New-Item -ItemType Directory -Force -Path $PersonaDir | Out-Null
foreach ($name in @("AGENTS.md", "MAXMA.md", "SOUL.example.md", "USER.example.md")) {
    Copy-Item -LiteralPath (Join-Path $ProjectRoot "config\personas\$name") -Destination $PersonaDir -Force
}
# 内置人格是产品资源：两个正式人格必须始终随包提供。
$BuiltInPersonaNames = @("SOUL.饱饱.md")
$BuiltInPersonaSourceDir = Join-Path $ProjectRoot "config\personas"
foreach ($name in $BuiltInPersonaNames) {
    $source = Join-Path $BuiltInPersonaSourceDir $name
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
        throw "内置人格资源缺失，无法构建便携版：$source"
    }
    Copy-Item -LiteralPath $source -Destination $PersonaDir -Force
}
# SOUL.md 是用户本地人设（gitignore），绝不进产物：用已提交的示例生成
# 默认人设，避免把开发者/用户的私人设定打进安装包。
Copy-Item -LiteralPath (Join-Path $BuiltInPersonaSourceDir "SOUL.example.md") -Destination (Join-Path $PersonaDir "SOUL.md") -Force
# 随包默认人格选择。便携/安装版首次启动时 data\config\personas 是空的，
# 缺这个标记就只能退回 SOUL.md（模板人格），内置人格（如 SOUL.饱饱.md）永远选不中——
# 表现是「换了包人格就丢了」。用户在 /soul 页切换后会写入 data 侧的
# active_persona.yaml，那个优先级更高（见 bun-sidecar persona-prompt.ts）。
Set-Content -LiteralPath (Join-Path $PersonaDir "active_persona.yaml") -Value "file: SOUL.饱饱.md`n" -Encoding utf8 -NoNewline
$BundledSkillNames = @(
    "coding-starter",
    "office-starter",
    "debugging-starter",
    "document-starter",
    "spreadsheet-starter",
    "mcp-starter",
    "execution-playbook",
    "cost-aware",
    "research-evidence",
    "maxma-runtime",
    "document-quality",
    "security-review",
    "clarify-before-action",
    "repo-onboarding",
    "release-notes",
    "meeting-notes",
    "writing-polish",
    "genui",
    "canvas",
    "deck"
)
$StickersDir = Join-Path $RuntimeDir "config\stickers"
# 每次构建前重生成内置 pack 的 index.db/manifest.json，避免把上一轮的旧索引带进包。
Push-Location $ProjectRoot
try {
    & $BunExe run "scripts/build-sticker-pack.ts"
    if ($LASTEXITCODE -ne 0) { throw "内置表情索引生成失败（exit=$LASTEXITCODE）" }
} finally { Pop-Location }
Copy-Item -Path (Join-Path $ProjectRoot "config\rules") -Destination (Join-Path $RuntimeDir "config") -Recurse -Force
Copy-Item -Path (Join-Path $ProjectRoot "config\stickers") -Destination (Join-Path $RuntimeDir "config") -Recurse -Force
Copy-Item -LiteralPath (Join-Path $ProjectRoot "build\templates\MaxmaHere.png") -Destination (Join-Path $RuntimeDir "MaxmaHere.png") -Force
$CustomStickerDir = Join-Path $StickersDir "custom"
if (Test-Path $CustomStickerDir) {
    $resolvedCustom = [System.IO.Path]::GetFullPath($CustomStickerDir)
    if (-not $resolvedCustom.StartsWith([System.IO.Path]::GetFullPath($StickersDir), [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "拒绝清理目标资源目录之外的路径：$resolvedCustom"
    }
    Remove-TreeStrict -LiteralPath $resolvedCustom
}
Copy-Item -LiteralPath (Join-Path $ProjectRoot "version.py") -Destination $RuntimeDir -Force
New-Item -ItemType Directory -Force -Path (Join-Path $RuntimeDir "bun-sidecar") | Out-Null
Copy-Item -LiteralPath (Join-Path $ProjectRoot "bun-sidecar\package.json") -Destination (Join-Path $RuntimeDir "bun-sidecar\package.json") -Force
# 桌面壳通过 bundleDir\bun.exe 启动 server.js（desktop/electron/main.cjs）。
# 这个运行时必须随包落地；只拷 package.json 会生成一个“能打包但不能启动”的 zip。
Copy-Item -LiteralPath $BunExe -Destination (Join-Path $RuntimeDir "bun.exe") -Force
if (-not (Test-Path (Join-Path $RuntimeDir "bun.exe"))) {
    throw "桌面运行目录缺少 Bun 运行时：$(Join-Path $RuntimeDir 'bun.exe')"
}
# 桌面运行目录也要带上使用说明与停止入口。这些文件平时只在 Web 便携链
# (build-portable.bat) 里出现；这里写进 $RuntimeDir，electron-builder 的
# extraResources 会把它们原样落到 win-unpacked\resources\maxma\。
$toolsDir = Join-Path $RuntimeDir "tools"
New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null
foreach ($doc in @(
    @{ Source = (Join-Path $ProjectRoot "build\templates\README.txt"); Destination = (Join-Path $RuntimeDir "README.txt") },
    @{ Source = (Join-Path $ProjectRoot "build\templates\tools\precheck.ps1"); Destination = (Join-Path $toolsDir "precheck.ps1") }
)) {
    if (-not (Test-Path -LiteralPath $doc.Source -PathType Leaf)) {
        throw "桌面运行资源缺失：$($doc.Source)"
    }
    Copy-Item -LiteralPath $doc.Source -Destination $doc.Destination -Force
}
# Web 链的 Stop MaxmaHere.bat 由 build-portable.bat 现场生成，没有模板文件；
# 桌面链写同一份内容，保证强杀控制台后也有干净的停止入口。
$stopScript = Join-Path $RuntimeDir "Stop MaxmaHere.bat"
@'
@echo off
chcp 65001 >nul
setlocal EnableExtensions
if "%MAXMA_API_PORT%"=="" set "MAXMA_API_PORT=8000"
powershell -NoProfile -Command "$p = (Get-NetTCPConnection -LocalPort %MAXMA_API_PORT% -State Listen -ErrorAction SilentlyContinue).OwningProcess; if (-not $p) { Write-Host 'No MaxmaHere backend is running on port %MAXMA_API_PORT%.' } elseif ((Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName -eq 'bun') { Stop-Process -Id $p -Force -ErrorAction SilentlyContinue; Write-Host 'MaxmaHere backend on port %MAXMA_API_PORT% stopped.' } else { Write-Host 'Port %MAXMA_API_PORT% is held by another program; not stopping it.' }"
pause
'@ | Set-Content -LiteralPath $stopScript -Encoding ascii
foreach ($required in @((Join-Path $RuntimeDir "README.txt"), (Join-Path $toolsDir "precheck.ps1"), $stopScript)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
        throw "桌面运行目录缺少用户文档/停止入口：$required"
    }
}
# ── Magpie 桌面端（第三方，MIT）随包分发 ────────────────────────────────────
# Magpie 的 magpie-windows-amd64.exe 是完整桌面应用本体（窗口 + 托盘 + web 界面），
# 不是安装程序。用户要在图形界面里登录各家 AI 服务、配供应商，所以随包的是 GUI 本体，
# 首次启动由 desktop/electron/magpie-boot.cjs 自动拉起，用户无需解压或安装。
#
# 用 xz 压缩：111 MB → 36 MB（占整包近三成）。解压工具 tools\xz.exe 与
# liblzma-5.dll 必须同目录（Windows 先找 exe 所在目录），理由见 resources/xz/README.md。
$MagpieSrc = Join-Path $ProjectRoot "resources\magpie"
$MagpieOut = Join-Path $RuntimeDir "magpie"
$MagpiePacked = Join-Path $MagpieSrc "magpie-windows-amd64.exe.xz"
$MagpiePlain = Join-Path $MagpieSrc "magpie-windows-amd64.exe"
# ⚠️ 压缩包必须与当前 exe 同版本。曾出现「换了 exe 但 xz 还是旧版」的错配：
# 打出来的包是旧 Magpie，而 SOURCE.json 记的是新版本哈希，用户无从核对。
# 用字节数作指纹（与 Install-Magpie.bat 同一判据），不一致就重新压缩。
if ((Test-Path -LiteralPath $MagpiePlain) -and (Test-Path -LiteralPath $MagpiePacked)) {
    $plainSize = (Get-Item -LiteralPath $MagpiePlain).Length
    $stampFile = Join-Path $MagpieSrc ".exe-size"
    $recorded = if (Test-Path -LiteralPath $stampFile) { (Get-Content -LiteralPath $stampFile -Raw).Trim() } else { "" }
    if ($recorded -ne "$plainSize") {
        Write-Host "      压缩包与当前 exe 不匹配（记录 $recorded ≠ 实际 $plainSize），重新压缩..."
        $xzExe = Join-Path $ProjectRoot "resources\xz\xz.exe"
        if (-not (Test-Path -LiteralPath $xzExe -PathType Leaf)) {
            throw "缺少 xz.exe，无法重新压缩 Magpie：$xzExe"
        }
        $packProcess = Start-Process -FilePath $xzExe `
            -ArgumentList @("-9", "-T0", "-k", "-f", "-c", $MagpiePlain) `
            -NoNewWindow -PassThru `
            -RedirectStandardOutput $MagpiePacked
        $packProcess.WaitForExit()
        if (-not (Test-Path -LiteralPath $MagpiePacked -PathType Leaf) -or
            (Get-Item -LiteralPath $MagpiePacked).Length -lt 10MB) {
            throw "Magpie 压缩失败（xz exit=$($packProcess.ExitCode)）"
        }
        Set-Content -LiteralPath $stampFile -Value "$plainSize" -NoNewline
    }
}
if ((Test-Path -LiteralPath $MagpiePacked) -or (Test-Path -LiteralPath $MagpiePlain)) {
    Write-Host "[4/5] 打包 Magpie 桌面端（第三方，MIT；xz 压缩）..."
    New-Item -ItemType Directory -Force -Path $MagpieOut | Out-Null
    if (Test-Path -LiteralPath $MagpiePacked) {
        Copy-Item -LiteralPath $MagpiePacked -Destination (Join-Path $MagpieOut "magpie-windows-amd64.exe.xz") -Force
    } else {
        Copy-Item -LiteralPath $MagpiePlain -Destination (Join-Path $MagpieOut "magpie-windows-amd64.exe") -Force
    }
    # MIT 署名义务：二进制随包就必须同时带许可声明与来源元数据。
    foreach ($doc in @("THIRD-PARTY-NOTICE.md", "SOURCE.json", "README.md")) {
        $docPath = Join-Path $MagpieSrc $doc
        if (Test-Path -LiteralPath $docPath) {
            Copy-Item -LiteralPath $docPath -Destination (Join-Path $MagpieOut $doc) -Force
        }
    }
    foreach ($required in @(
        (Join-Path $MagpieOut "THIRD-PARTY-NOTICE.md"),
        (Join-Path $MagpieOut "SOURCE.json")
    )) {
        if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
            throw "Magpie 随包缺少署名材料：$required（MIT 要求二进制与许可声明一同分发）"
        }
    }
    # 解压工具：xz.exe 与 liblzma-5.dll 必须同目录。
    $xzSrc = Join-Path $ProjectRoot "resources\xz"
    foreach ($xzFile in @("xz.exe", "liblzma-5.dll")) {
        $xzPath = Join-Path $xzSrc $xzFile
        if (-not (Test-Path -LiteralPath $xzPath -PathType Leaf)) {
            throw "Magpie 随包缺少解压工具：$xzPath（用户机器上不会有 xz，必须随包携带）"
        }
        Copy-Item -LiteralPath $xzPath -Destination (Join-Path $toolsDir $xzFile) -Force
    }
    Write-Host "      Magpie 桌面端已随包（xz），首次启动自动解压并拉起"
} else {
    # 二进制是构建期输入、不入 git；没拉取时明确提示，而不是静默产出一个没有 Magpie 的包。
    Write-Host "[4/5] 未找到 Magpie 安装包，本次不随包。"
    Write-Host "      如需随包：node scripts\fetch-magpie-installer.mjs"
    Write-Host "      注意：缺少 Magpie 时便携包仍可用，但用户拿不到开箱即用的模型网关。"
}
New-Item -ItemType Directory -Force -Path (Join-Path $RuntimeDir "macros") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $RuntimeDir ".maxma\skills"), (Join-Path $RuntimeDir "web\dist") | Out-Null
Copy-Item -Path (Join-Path $ProjectRoot ".maxma\skills\*") -Destination (Join-Path $RuntimeDir ".maxma\skills") -Recurse -Force
$BundledSkillNames | ForEach-Object {
    $sourceSkill = Join-Path $ProjectRoot (Join-Path ".maxma\skills" (Join-Path $_ "SKILL.md"))
    $runtimeSkill = Join-Path $RuntimeDir (Join-Path ".maxma\skills" (Join-Path $_ "SKILL.md"))
    if (-not (Test-Path -LiteralPath $sourceSkill -PathType Leaf)) {
        throw "随包技能资源缺失：$sourceSkill"
    }
    if (-not (Test-Path -LiteralPath $runtimeSkill -PathType Leaf)) {
        throw "桌面运行目录缺少随包技能：$runtimeSkill"
    }
}
# ⚠️ web\dist 必须**先清后拷**（镜像语义）。vite 关闭了 emptyOutDir（见
# web/vite.config.ts 的 safe-delete 注释），仓库 dist 由 clean-dist.mjs 保证干净；
# 但这里是清掉 electron-runtime **暂存目录**（$RuntimeDir\web\dist）里的旧内容——
# 上次构建残留的旧 hash chunk 会一直留在 ZIP 里（实测 JetHubView 新旧两个
# bundle 并存），产物体积虚涨、排障时被旧文件误导。护栏：只在 RuntimeDir 边界内删。
$runtimeWebDist = Join-Path $RuntimeDir "web\dist"
$resolvedWebDist = [System.IO.Path]::GetFullPath($runtimeWebDist)
if (-not $resolvedWebDist.StartsWith([System.IO.Path]::GetFullPath($RuntimeDir), [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "拒绝清理运行目录之外的 web\dist：$resolvedWebDist"
}
if (Test-Path -LiteralPath $resolvedWebDist) {
    Remove-TreeStrict -LiteralPath $resolvedWebDist
}
New-Item -ItemType Directory -Force -Path $resolvedWebDist | Out-Null
Copy-Item -Path (Join-Path $ProjectRoot "web\dist\*") -Destination $resolvedWebDist -Recurse -Force

# 本地离线语音（whisper.cpp + 57MB base-q5_1 模型）、Piper 朗读与 C# 桌面助手：
# 下载/哈希校验/安全解压全在 scripts/prepare-voice-runtime.mjs（带本地持久缓存），这里只做调用与验收。
Write-Host "[4/5] 准备本地语音与桌面助手运行时（含构建期真实模型冒烟）..."
$helperOut = & node (Join-Path $ProjectRoot "scripts\build-desktop-helper.mjs") --out-dir (Join-Path $RuntimeDir "helper") 2>&1
if ($LASTEXITCODE -ne 0) { throw "desktop-helper 编译失败：$helperOut" }
$voiceReportPath = Join-Path $BuildTemp "voice-runtime-report.json"
$voiceOut = & node (Join-Path $ProjectRoot "scripts\prepare-voice-runtime.mjs") --stage-dir (Join-Path $RuntimeDir "whisper") --tts-stage-dir (Join-Path $RuntimeDir "tts") --smoke --report $voiceReportPath 2>&1
if ($LASTEXITCODE -ne 0) { throw "语音运行时准备或构建期冒烟失败：$voiceOut" }
$voiceJson = [System.IO.File]::ReadAllText($voiceReportPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
if (-not $voiceJson.smoke.ok -or [string]::IsNullOrWhiteSpace($voiceJson.smoke.text)) {
    throw "whisper-server 构建期冒烟未返回识别文本：$($voiceJson.smoke | ConvertTo-Json -Compress)"
}
$modelFile = Join-Path $RuntimeDir "whisper\models\ggml-base-q5_1.bin"
$modelSha = (Get-FileHash -LiteralPath $modelFile -Algorithm SHA256).Hash.ToLowerInvariant()
if ($modelSha -ne "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898") {
    throw "随包 whisper 模型 SHA-256 不匹配：$modelSha"
}
& (Join-Path $RuntimeDir "helper\desktop-helper.exe") --self-test | Out-Null
if ($LASTEXITCODE -ne 0) { throw "desktop-helper.exe --self-test 构建期自检失败" }
$ptyOut = & node (Join-Path $ProjectRoot "scripts\build-pty-host.mjs") --out-dir (Join-Path $RuntimeDir "helper")
if ($LASTEXITCODE -ne 0) { throw "pty-host 编译或自检失败：$ptyOut" }
Write-Host "      [校验] pty-host.exe 编译零警告且 --self-test 通过"
Write-Host "      [校验] whisper 就绪 $($voiceJson.smoke.readyMs)ms，冒烟识别「$($voiceJson.smoke.text.Trim())」，模型 SHA-256 匹配"
& node (Join-Path $ProjectRoot "scripts\prepare-sherpa-runtime.mjs") --stage-dir (Join-Path $RuntimeDir "voice-sherpa")
if ($LASTEXITCODE -ne 0) { throw "sherpa-onnx 引擎暂存或自检失败（语音增强引擎可选，请检查构建缓存）" }

$marker = Join-Path $RuntimeDir "portable.flag"
Set-Content -LiteralPath $marker -Value "MaxmaHere Portable Desktop Mode" -Encoding utf8

Write-Host "[5/5] 生成 Windows x64 桌面便携 ZIP..."
$desktopPackage = Get-Content -LiteralPath (Join-Path $ElectronPackage "package.json") -Raw | ConvertFrom-Json
$versionText = Get-Content -LiteralPath (Join-Path $ProjectRoot "version.py") -Raw
$versionMatch = [regex]::Match($versionText, '__version__\s*=\s*["'']([^"'']+)["'']')
if (-not $versionMatch.Success) {
    throw "无法从 version.py 读取应用版本。"
}
$canonicalVersion = $versionMatch.Groups[1].Value.TrimStart('v')
if ([string]$desktopPackage.version -ne $canonicalVersion) {
    throw "版本不一致：desktop/package.json=$($desktopPackage.version)，version.py=$canonicalVersion。"
}
$webPackage = Get-Content -LiteralPath (Join-Path $ProjectRoot "web\package.json") -Raw | ConvertFrom-Json
if ([string]$webPackage.version -ne $canonicalVersion) {
    throw "版本不一致：web/package.json=$($webPackage.version)，version.py=$canonicalVersion。"
}
$unpackedRoot = Join-Path $OutputDir "win-unpacked"
# ⚠️ 清理前先检测运行中的桌面实例：win-unpacked 被 MaxmaHere.exe（或它拉起的
# bun 后端）占用时，Remove-Item 会抛 IOException（lockfile 不可删），原始报错完全
# 看不出原因 —— 真机踩过两次（冒烟测试残留实例 / 用户正在测试旧构建时重建）。
# 给出可操作的报错，而不是一个裸堆栈。
$runningApp = Get-Process -ErrorAction SilentlyContinue | Where-Object {
    if ($_.ProcessName -ne 'MaxmaHere' -and $_.ProcessName -ne 'bun') { return $false }
    # 读取其他用户的进程 Path 会抛 Access denied；脚本全局 Stop，必须兜住，
    # 否则一次无关进程就能让构建失败。
    try {
        $procPath = $_.Path
        return $procPath -and $procPath.StartsWith($unpackedRoot, [System.StringComparison]::OrdinalIgnoreCase)
    } catch {
        return $false
    }
}
if ($runningApp) {
    $pids = ($runningApp | Select-Object -ExpandProperty Id) -join ', '
    throw ("桌面便携版正在运行（PID $pids），占用 win-unpacked，无法清理。请先关闭应用再重新构建。")
}

# ⚠️ 必须整目录清空，不能只删 data。
# 实测 2026-11-18：win-unpacked 根目录留着上一轮运行产生的 debug.log（19:49），
# electron-builder 只覆盖自己的分发文件、不会删它，随后手工 CreateFromDirectory
# 把它原样打进了 zip。构建产物目录按“镜像”语义处理：这一轮没有的，就不该留下。
if (Test-Path -LiteralPath $unpackedRoot) {
    $resolvedUnpacked = [System.IO.Path]::GetFullPath($unpackedRoot)
    if (-not $resolvedUnpacked.StartsWith([System.IO.Path]::GetFullPath($OutputDir), [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "拒绝清理输出目录之外的运行目录：$resolvedUnpacked"
    }
    Remove-TreeStrict -LiteralPath $resolvedUnpacked
}
Push-Location $ElectronPackage
try {
    npm run pack:portable
    if ($LASTEXITCODE -ne 0) { throw "Electron 便携桌面打包失败。" }
} finally { Pop-Location }

$unpackedDir = Join-Path $OutputDir "win-unpacked"
if (-not (Test-Path (Join-Path $unpackedDir "MaxmaHere.exe")) -or
    -not (Test-Path (Join-Path $unpackedDir "resources\maxma\server.js")) -or
    -not (Test-Path (Join-Path $unpackedDir "resources\maxma\bun.exe"))) {
    throw "桌面运行目录缺少程序或后端资源（server.js / bun.exe）。"
}
# Magpie 随包校验：二进制 + MIT 署名 + 解压工具必须同时到位。
# 缺解压工具时用户拿到的是一个「打不开的压缩包」，所以这里直接失败。
$unpackedMagpie = Join-Path $unpackedDir "resources\maxma\magpie"
$unpackedMagpiePacked = Join-Path $unpackedMagpie "magpie-windows-amd64.exe.xz"
$unpackedMagpiePlain = Join-Path $unpackedMagpie "magpie-windows-amd64.exe"
if ((Test-Path -LiteralPath $unpackedMagpiePacked) -or (Test-Path -LiteralPath $unpackedMagpiePlain)) {
    foreach ($required in @(
        (Join-Path $unpackedMagpie "THIRD-PARTY-NOTICE.md"),
        (Join-Path $unpackedMagpie "SOURCE.json"),
        (Join-Path $unpackedDir "resources\maxma\tools\xz.exe"),
        (Join-Path $unpackedDir "resources\maxma\tools\liblzma-5.dll")
    )) {
        if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
            throw "Magpie 随包不完整，缺少：$required"
        }
    }
    Write-Host "      [校验] Magpie 二进制、MIT 署名与解压工具齐备"
} else {
    Write-Warning "便携包内没有 Magpie 桌面端：用户将无法开箱即用模型网关。如需随包请先运行 node scripts\fetch-magpie-installer.mjs。"
}
$dataSeedDir = Join-Path $unpackedDir "data\api\data"
New-Item -ItemType Directory -Force -Path $dataSeedDir | Out-Null
foreach ($seed in @(
    @{ Source = (Join-Path $ProjectRoot "api\data\news.yaml"); Name = "news.yaml" },
    @{ Source = (Join-Path $ProjectRoot "resources\default-config\mcp_servers.yaml"); Name = "mcp_servers.yaml" }
)) {
    if (-not (Test-Path -LiteralPath $seed.Source -PathType Leaf)) {
        throw "桌面默认配置资源缺失：$($seed.Source)"
    }
    Copy-Item -LiteralPath $seed.Source -Destination (Join-Path $dataSeedDir $seed.Name) -Force
}
foreach ($forbidden in @("maxma.db", "credential.key", "providers.yaml", "onboarding.json")) {
    $forbiddenPath = Join-Path $unpackedDir ("data\api\data\{0}" -f $forbidden)
    if (Test-Path -LiteralPath $forbiddenPath) {
        throw "桌面便携包运行数据中禁止出现用户文件：$forbiddenPath"
    }
}
$BuiltInPersonaNames | ForEach-Object {
    $bundledPersona = Join-Path $unpackedDir "resources\maxma\config\personas\$_"
    if (-not (Test-Path -LiteralPath $bundledPersona -PathType Leaf)) {
        throw "桌面运行目录缺少内置人格：$_"
    }
}
$BundledSkillNames | ForEach-Object {
    $bundledSkill = Join-Path $unpackedDir (Join-Path "resources\maxma\.maxma\skills" (Join-Path $_ "SKILL.md"))
    if (-not (Test-Path -LiteralPath $bundledSkill -PathType Leaf)) {
        throw "桌面运行目录缺少随包技能：$_"
    }
}
$artifactPath = Join-Path $OutputDir ("MaxmaHere-{0}-portable-x64.zip" -f $desktopPackage.version)
$checksumPath = "$artifactPath.sha256"

# 跨版本也要清：版本号一变，上一版 zip 的文件名就不同，只删“当前名字”
# 会把旧版本永久留在输出目录里。这里按产品命名模式统一收口，且逐个做路径护栏。
$oldArtifacts = @(Get-ChildItem -LiteralPath $OutputDir -File -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^MaxmaHere-.*-portable-x64\.zip(\.sha256)?$' })
foreach ($old in $oldArtifacts) {
    $resolvedOld = [System.IO.Path]::GetFullPath($old.FullName)
    if (-not $resolvedOld.StartsWith([System.IO.Path]::GetFullPath($OutputDir), [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "拒绝覆盖输出目录之外的文件：$resolvedOld"
    }
    Remove-Item -LiteralPath $old.FullName -Force
}

# 打包前最后一道卫生检查：electron-builder 用的是自定义 Electron 分发
# （desktop\node_modules\electron\dist），会**原样整目录复制**；而界面测试
# 跑 electron.exe 时，Chromium 会往那个源目录写 debug.log。实测 2026-11-18：
# 清空 win-unpacked 后重打，debug.log 仍随源分发复活，时间戳还是上一轮的。
# 因此这里从产物目录删除运行日志，而不是只靠“清空输出目录”。
foreach ($forbiddenLog in @("debug.log", "chrome_debug.log")) {
    $logPath = Join-Path $unpackedDir $forbiddenLog
    if (Test-Path -LiteralPath $logPath) {
        Remove-Item -LiteralPath $logPath -Force
        Write-Host "      [clean] 已剔除运行日志：$forbiddenLog"
    }
}
foreach ($forbiddenLog in @("debug.log", "chrome_debug.log")) {
    if (Test-Path -LiteralPath (Join-Path $unpackedDir $forbiddenLog)) {
        throw "桌面运行目录仍有运行日志，拒绝打包：$forbiddenLog"
    }
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($unpackedDir, $artifactPath, [System.IO.Compression.CompressionLevel]::Optimal, $false)
$artifact = Get-Item -LiteralPath $artifactPath
$hash = (Get-FileHash -LiteralPath $artifact.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
# 校验文件的格式有讲究，两处都会让下载方验不过：
#   1) 两空格分隔在 coreutils 语义里是**文本模式**，对 zip 是错的，要用 `*` 标二进制模式；
#   2) Set-Content 默认在 Windows 写 CRLF，行尾 \r 会污染内容/文件名。
# 所以显式拼一行 LF 结尾的字符串并用 -NoNewline 落盘（ASCII，无 BOM）。
$checksumLine = "$hash *$($artifact.Name)`n"
Set-Content -LiteralPath $checksumPath -Value $checksumLine -Encoding ascii -NoNewline
$zip = [System.IO.Compression.ZipFile]::OpenRead($artifact.FullName)
try {
    $zipEntryNames = @($zip.Entries | ForEach-Object { $_.FullName.Replace('\', '/') })
    $exeEntry = $zipEntryNames | Where-Object { $_ -match "MaxmaHere\.exe$" } | Select-Object -First 1
    $runtimeEntry = $zipEntryNames | Where-Object { $_ -match "resources/maxma/server\.js$" } | Select-Object -First 1
    $bunEntry = $zipEntryNames | Where-Object { $_ -eq "resources/maxma/bun.exe" } | Select-Object -First 1
    $personaEntries = @($BuiltInPersonaNames | ForEach-Object {
        $entryName = "resources/maxma/config/personas/$_"
        $zipEntryNames | Where-Object { $_ -eq $entryName } | Select-Object -First 1
    })
    $skillEntries = @($BundledSkillNames | ForEach-Object {
        $entryName = "resources/maxma/.maxma/skills/$_/SKILL.md"
        $zipEntryNames | Where-Object { $_ -eq $entryName } | Select-Object -First 1
    })
    if (-not $exeEntry -or -not $runtimeEntry -or -not $bunEntry) { throw "便携 ZIP 缺少桌面程序或 Maxma 后端资源（server.js / bun.exe）。" }
    if ($zipEntryNames -notcontains "resources/maxma/worker-bridge.js") { throw "便携 ZIP 缺少会话 Worker 入口（worker-bridge.js）。" }
    foreach ($docEntry in @("resources/maxma/README.txt", "resources/maxma/tools/precheck.ps1", "resources/maxma/Stop MaxmaHere.bat")) {
        if ($zipEntryNames -notcontains $docEntry) { throw "便携 ZIP 缺少用户文档/停止入口：$docEntry" }
    }

    foreach ($forbiddenLog in @("debug.log", "chrome_debug.log")) {
        if ($zipEntryNames -contains $forbiddenLog) {
            throw "便携 ZIP 混入运行日志：$forbiddenLog（构建目录未清干净）"
        }
    }
    if ($personaEntries.Count -ne $BuiltInPersonaNames.Count -or $personaEntries -contains $null) {
        throw "便携 ZIP 缺少内置人格文件。"
    }
    if ($skillEntries.Count -ne $BundledSkillNames.Count -or $skillEntries -contains $null) {
        throw "便携 ZIP 缺少随包技能文件。"
    }
    # 插件栈也要在 ZIP 里复核一遍：外置依赖不进 server.js，缺了 ZIP 照样能生成，
    # 但用户装上后插件静默不工作。这是最后一道防线。
    $externalEntryNames = @($ExternalPackages | ForEach-Object {
        "resources/maxma/node_modules/$_/package.json"
    })
    $missingExternalEntries = @($externalEntryNames | Where-Object { $zipEntryNames -notcontains $_ })
    if ($missingExternalEntries.Count -gt 0) {
        throw "便携 ZIP 缺少插件运行依赖（$($missingExternalEntries.Count) 个）：$($missingExternalEntries[0]) …"
    }
    if ($zipEntryNames -notcontains "resources/maxma/externals.json") {
        throw "便携 ZIP 缺少 externals.json（插件依赖清单）。"
    }
    foreach ($voiceEntry in @(
        "resources/maxma/whisper/whisper-server.exe",
        "resources/maxma/whisper/models/ggml-base-q5_1.bin",
        "resources/maxma/whisper/LICENSE.whisper.cpp",
        "resources/maxma/helper/desktop-helper.exe",
        "resources/maxma/helper/pty-host.exe",
        "resources/maxma/tts/piper.exe",
        "resources/maxma/tts/models/zh_CN-huayan-medium.onnx",
        "resources/maxma/voice-sherpa/speech-asr.exe",
        "resources/maxma/voice-sherpa/sherpa-onnx-c-api.dll",
        "resources/maxma/voice-sherpa/onnxruntime.dll",
        "resources/maxma/voice-sherpa/models-catalog.json"
    )) {
        if ($zipEntryNames -notcontains $voiceEntry) { throw "便携 ZIP 缺少语音/助手运行时文件：$voiceEntry" }
    }
    if ($zipEntryNames | Where-Object { $_ -like "resources/maxma/voice-sherpa/*.onnx" }) { throw "Base ZIP must not include downloadable sherpa model files under voice-sherpa" }
    if (-not ($zipEntryNames | Where-Object { $_ -like "resources/maxma/whisper/ggml*.dll" })) {
        throw "便携 ZIP 缺少 whisper ggml 依赖 DLL"
    }
    if ($zipEntryNames | Where-Object { $_ -like "*.part" -or $_ -match "whisper/cache" }) {
        throw "便携 ZIP 混入了下载暂存 .part 或构建缓存目录"
    }
    $modelZipEntry = $zip.Entries | Where-Object { $_.FullName.Replace('\', '/') -eq "resources/maxma/whisper/models/ggml-base-q5_1.bin" } | Select-Object -First 1
    if ($modelZipEntry.Length -ne 59707625) { throw "便携 ZIP 内模型字节数异常：$($modelZipEntry.Length)" }
    Write-Host "      [校验] 语音/朗读/助手二进制与模型条目、大小及 DLL 齐备"
} finally {
    $zip.Dispose()
}

# ZIP 与 .sha256 均校验通过后才清理构建暂存：产物全部收在固定输出目录 $OutputDir 内，
# dist\ 下只保留 cache\ 与 $OutputDir（符合 build-and-artifacts.md §9），不留 bun-server /
# electron-runtime / temp 或 builder-debug.yml，也不留本轮 web\dist_old_* 隔离目录。
foreach ($stagingDir in @(
    @{ Path = $RuntimeDir; Name = "electron-runtime" },
    @{ Path = (Join-Path $DistRoot "bun-server"); Name = "bun-server" },
    @{ Path = $BuildTemp; Name = "temp" }
)) {
    $expectedStaging = Join-Path $DistRoot $stagingDir.Name
    $resolvedStaging = [System.IO.Path]::GetFullPath($stagingDir.Path)
    if ($resolvedStaging -ne [System.IO.Path]::GetFullPath($expectedStaging)) {
        throw "拒绝清理非预期暂存目录：$resolvedStaging"
    }
    if (Test-Path -LiteralPath $resolvedStaging) {
        Remove-TreeStrict -LiteralPath $resolvedStaging
        Write-Host "      [清理] 移除构建暂存目录：dist\$($stagingDir.Name)"
    }
}
$builderDebugYml = Join-Path $OutputDir "builder-debug.yml"
if (Test-Path -LiteralPath $builderDebugYml -PathType Leaf) {
    Remove-Item -LiteralPath $builderDebugYml -Force
}
foreach ($oldDistDir in @(Get-ChildItem -LiteralPath $WebDir -Directory -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like "dist_old_*" })) {
    $resolvedOldDist = [System.IO.Path]::GetFullPath($oldDistDir.FullName)
    if (-not $resolvedOldDist.StartsWith($WebDir + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "拒绝清理 web 目录之外的隔离产物：$resolvedOldDist"
    }
    Remove-TreeStrict -LiteralPath $resolvedOldDist
}
Write-Host "      [清理] 构建后暂存与 dist_old_* 隔离目录已清空（保留 dist\cache 与 $OutputDirName）"

Write-Host "[完成] $($artifact.FullName) ($([math]::Round($artifact.Length / 1MB, 1)) MB)"
Write-Host "[校验] $checksumPath (SHA-256: $hash)"
Write-Host "[数据] 启动后用户数据和 Chromium 缓存保存在程序旁的 data\ 目录。"
