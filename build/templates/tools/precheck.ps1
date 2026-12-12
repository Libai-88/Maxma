# precheck.ps1 —— MaxmaHere 便携包启动前自检
#
# 由 MaxmaHere.bat 调用，环境变量由启动器设置：
#   MAXMA_BUNDLE_DIR = 包目录
#   MAXMA_API_PORT   = 监听端口（默认 8000）
#
# 返回码：
#   0  自检通过，可以启动
#   2  已经有一个健康的 MaxmaHere 在运行（直接打开浏览器即可）
#   1  自检失败（原因已打印，并写入 data\logs\precheck.log）
#
# 用户反馈最多的三类问题都在这里挡住：解压不完整（缺文件）、运行时被杀毒软件
# 截断、端口被别的程序占用。脚本本身保持 ASCII，中文提示只在字符串里，避免
# cmd 在 chcp 65001 之前按 GBK 解析导致错位。

$ErrorActionPreference = 'Continue'

$root = $env:MAXMA_BUNDLE_DIR
$port = $env:MAXMA_API_PORT
if (-not $root) {
    Write-Host "自检失败：没有拿到启动器设置的包目录，请双击 MaxmaHere.bat 启动，不要直接运行 server.js 或 bun.exe。"
    exit 1
}
if (-not $port) { $port = '8000' }

$dataDir  = Join-Path $root 'data'
$logDir   = Join-Path $dataDir 'logs'
$logFile  = Join-Path $logDir 'precheck.log'
try {
    if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
    if (Test-Path $logFile) { Remove-Item -Path $logFile -Force -ErrorAction SilentlyContinue }
} catch { }

function W($msg) {
    $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
    Write-Host $msg
    try { Add-Content -Path $logFile -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue } catch { }
}

function Fail($msg) {
    W "自检失败：$msg"
    W "详细排查见同目录的 README.txt，日志：$logFile"
    exit 1
}

# ---- 1) 包内文件是否齐全（解压被中断 / 被杀毒软件跳过时命中） -----------------
# 必需文件清单从包内 tools\required-files.txt 读（与 MaxmaHere.exe 共用一份），
# 读不到才回退到内置清单——两处硬编码迟早漂移。
$required = @()
$listFile = Join-Path (Join-Path $root 'tools') 'required-files.txt'
if (Test-Path $listFile) {
    $required = @(Get-Content $listFile -Encoding UTF8 | ForEach-Object { $_.Trim() } | Where-Object { $_ -and -not $_.StartsWith('#') })
}
if ($required.Count -eq 0) {
    $required = @(
        'server.js', 'externals.json', 'version.py', 'portable.flag',
        'MaxmaHere.exe', 'MaxmaHere.bat', 'tools\xz.exe', 'tools\liblzma-5.dll', 'tools\precheck.ps1', 'bun.exe.xz',
        'tools\runtime-manifest.txt', 'README.txt', 'web\dist\index.html',
        'node_modules\sharp\package.json',
        'node_modules\dsh-codearts-auth\package.json',
        'node_modules\@deepseek-ai\dsh-llm\package.json'
    )
}
$missing = @($required | Where-Object { -not (Test-Path (Join-Path $root $_)) })
if ($missing.Count -gt 0) {
    Fail ("解压不完整，缺少文件：$($missing -join '、')")
    Write-Host "     重新解压整个压缩包（不要只解压部分文件），解压方式见 README.txt。"
    exit 1
}

# ---- 2) 磁盘空间：运行时解压需要约 100 MB，留出余量 ------------------------
try {
    $driveLetter = [System.IO.Path]::GetPathRoot($dataDir).Substring(0, 1)
    $drive = Get-PSDrive -Name $driveLetter -ErrorAction Stop
    $freeMB = [math]::Round($drive.Free / 1MB)
    if ($freeMB -lt 200) {
        Fail ("{0} 盘剩余空间只有 {1} MB，至少需要 200 MB（运行时解压 + 会话数据）" -f $driveLetter, $freeMB)
    }
    W "磁盘空间：$driveLetter 盘剩余 ${freeMB} MB"
} catch {
    W "磁盘空间检查跳过（$($_.Exception.Message)）"
}

# ---- 3) 目录可写：不能写就免谈启动 ------------------------------------------
$writeTest = Join-Path $dataDir '.precheck-write-test.tmp'
try {
    Set-Content -Path $writeTest -Value 'ok' -ErrorAction Stop
    Remove-Item -Path $writeTest -Force -ErrorAction Stop
    W "写入测试：data 目录可写"
} catch {
    Fail ("无法写入 $dataDir 。请把包解压到可写目录（不要放在 Program Files、OneDrive 或被设为只读的目录）。")
}

# ---- 4) 运行时完整性：杀毒软件截断/删除 bun.exe 时命中 ----------------------
$runtimeBin = Join-Path $dataDir 'runtime\bun.exe'
$manifest   = Join-Path $root 'tools\runtime-manifest.txt'
if (Test-Path $runtimeBin) {
    if (-not (Test-Path $manifest)) {
        Fail ("缺少运行时校验清单 tools\runtime-manifest.txt，无法确认运行时文件完整。")
    }
    $expected = (Select-String -Path $manifest -Pattern '^bun\.exe=([0-9A-Fa-f]{64})\s*$' |
                 Select-Object -First 1).Matches[0].Groups[1].Value
    if (-not $expected) {
        Fail ("运行时校验清单内容异常：$manifest")
    }
    $actual = (Get-FileHash -Algorithm SHA256 -Path $runtimeBin).Hash
    if ($actual.ToLower() -ne $expected.ToLower()) {
        Fail ("运行时文件校验失败（与发布时的校验值不一致），通常是杀毒软件删除或截断了它。")
        Write-Host "     删除 $runtimeBin 所在目录（data\runtime）后重新双击 MaxmaHere.bat，会重新解压。"
        exit 1
    }
    W "运行时校验：bun.exe 校验通过"
} else {
    W "运行时缓存不存在，启动器会先解压（data\runtime\bun.exe）"
}

# ---- 4.5) 命令执行环境提示（不阻断启动） -------------------------------------
# 没有 bash 时命令会切到 PowerShell。想用 bash 语法的人需要 Git for Windows，
# 这里给两条一键路径，但不替用户装（安装器要 UAC，静默装是越权）。
# 判定要与内核一致：PATH 之外，还认 Git for Windows 的常见安装位置；
# 诊断开关 MAXMA_SHELL_FORCE=none 时按"无 bash"提示（那是用户主动模拟）。
$forced = "$($env:MAXMA_SHELL_FORCE)".Trim().ToLower()
$candidates = @()
if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'Git\bin\bash.exe') }
if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} 'Git\bin\bash.exe') }
if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\Git\bin\bash.exe') }
$candidates = @($candidates | Where-Object { Test-Path $_ })
$bashProbe = if ($forced -eq 'none') { $null } elseif (Get-Command bash -ErrorAction SilentlyContinue) { $true } elseif ($candidates.Count -gt 0) { $true } else { $null }
if (-not $bashProbe) {
    W "提示：本机没有 bash，命令执行会自动切到 PowerShell（不影响启动）。"
    W "     想用 bash 语法：命令行执行  winget install --id Git.Git -e --source winget"
    W "     或下载官方安装包：https://git-scm.com/download/win"
    W "     装完重启 MaxmaHere 即可；也可以在 设置 → 维护 → 命令执行环境 里看到当前状态。"
}

# ---- 5) 端口：被人占用时绝不强杀 -------------------------------------------
$busy = $false
try {
    $probe = New-Object System.Net.Sockets.TcpClient
    $probe.Connect('127.0.0.1', [int]$port)
    $busy = $true
    $probe.Close()
} catch {
    $busy = $false
}
if ($busy) {
    $healthy = $false
    try {
        $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/health" -UseBasicParsing -TimeoutSec 3
        $healthy = ($resp.StatusCode -eq 200)
    } catch {
        $healthy = $false
    }
    if ($healthy) {
        W "端口 $port 上已有一个健康的 MaxmaHere 实例在运行，直接打开浏览器即可。"
        W "要重新启动，请先关闭那个窗口，或运行同目录的 Stop MaxmaHere.bat。"
        exit 2
    }
    $owner = '未知程序'
    try {
        $conn = Get-NetTCPConnection -LocalPort ([int]$port) -State Listen -ErrorAction Stop | Select-Object -First 1
        if ($conn -and $conn.OwningProcess) {
            $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
            if ($proc) { $owner = $proc.ProcessName }
        }
    } catch { }
    Fail ("端口 $port 被「$owner」占用，MaxmaHere 不会去强杀别的程序。")
    Write-Host "     改用其他端口：命令行执行 set MAXMA_API_PORT=8123 ，然后重新双击 MaxmaHere.bat。"
    exit 1
}
W "端口 $port 可用"
W "自检通过，可以启动"
exit 0
