# prune-runtime-node-modules.ps1 — 删掉运行时不需要的文件，缩小便携包。
#
# 为什么单独成脚本：`build-server.bat` 是批处理，递归遍历 + 按模式删除写在那里
# 会变成一坨难以维护的 for /r + del。PowerShell 一行 Get-ChildItem 更可靠，
# 也便于单独跑、单独验证。
#
# 删什么（**只删运行时绝不会加载的**）：
#   *.map          — sourcemap。bun 不自动读；server.js 里那几处 sourceMappingURL
#                    指向的 .map 从来就不存在（引用本来就是死的）。
#   *.d.ts/.d.mts/.d.cts — TypeScript 类型声明。运行时只认 JS。
#   docs/examples/test 目录 + CHANGELOG/README — 包自带的文档与测试。
#
# 不删什么：
#   - package.json（模块解析必需）
#   - LICENSE（法律要求随包保留）
#   - 任何 .js/.mjs/.cjs/.wasm/.node/.dll/.exe
#
# 用法: powershell -NoProfile -File prune-runtime-node-modules.ps1 -Root <node_modules 路径>
param(
    [Parameter(Mandatory = $true)]
    [string]$Root
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $Root -PathType Container)) {
    Write-Error "node_modules 目录不存在: $Root"
    exit 1
}

function Get-Bytes([string]$path) {
    return (Get-ChildItem -LiteralPath $path -Recurse -File -Force -ErrorAction SilentlyContinue |
        Measure-Object -Property Length -Sum).Sum
}

$before = Get-Bytes $Root
$removed = 0

# 1) sourcemap 与类型声明
Get-ChildItem -LiteralPath $Root -Recurse -File -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '\.(map|d\.ts|d\.mts|d\.cts)$' } |
    ForEach-Object {
        $removed += $_.Length
        Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
    }

# 2) 包自带的文档/示例/测试目录
#
# ⚠️ 名字**不能**单独作为判据：`yaml/dist/doc/` 是真实运行时代码目录，
# 按名字删会直接把 yaml 打坏（烟雾测试实测：Cannot find module
# '../doc/directives.js'）。所以加一道内容检查——目录里只要还有可执行文件，
# 就整个跳过。宁可少删，不可删错。
$junkDirs = @('docs', 'doc', 'examples', 'example', 'test', 'tests', '__tests__',
              'benchmark', 'benchmarks', 'coverage', '.github')
$runtimeExt = @('.js', '.mjs', '.cjs', '.node', '.wasm', '.dll', '.exe', '.json')
Get-ChildItem -LiteralPath $Root -Recurse -Directory -Force -ErrorAction SilentlyContinue |
    Where-Object { $junkDirs -contains $_.Name } |
    ForEach-Object {
        $dir = $_
        # package.json 在目录里 = 这是一个包（可能是嵌套依赖），绝不能删
        if (Test-Path -LiteralPath (Join-Path $dir.FullName 'package.json')) { return }
        $hasRuntime = Get-ChildItem -LiteralPath $dir.FullName -Recurse -File -Force -ErrorAction SilentlyContinue |
            Where-Object { $runtimeExt -contains $_.Extension.ToLower() } |
            Select-Object -First 1
        if ($hasRuntime) { return }
        $removed += Get-Bytes $dir.FullName
        Remove-Item -LiteralPath $dir.FullName -Recurse -Force -ErrorAction SilentlyContinue
    }

# 2b) 包*根*目录下的 docs/examples：npm 包自带的文档与示例，任何 import 都到不了。
#
# 上一节因为「目录里有 .js 就跳过」而放过了 pi-coding-agent 的 docs（2.9MB，
# 里面是带代码片段的 .js 示例）和 examples（0.9MB）。判别方式换成位置：
# 目录的父目录有 package.json = 这是包根，它的 docs/examples 一定是文档；
# 而 yaml/dist/doc 的父目录是 dist，没有 package.json，不会被误删。
$docOnlyDirs = @('docs', 'doc', 'examples', 'example', 'benchmark', 'benchmarks', 'coverage')
Get-ChildItem -LiteralPath $Root -Recurse -Directory -Force -ErrorAction SilentlyContinue |
    Where-Object { $docOnlyDirs -contains $_.Name } |
    ForEach-Object {
        $dir = $_
        if (-not (Test-Path -LiteralPath (Join-Path $dir.Parent.FullName 'package.json'))) { return }
        if ($dir.Name -eq 'doc' -and $dir.Parent.Name -eq 'dist') { return }
        $removed += Get-Bytes $dir.FullName
        Remove-Item -LiteralPath $dir.FullName -Recurse -Force -ErrorAction SilentlyContinue
    }

# 3) 包根的 CHANGELOG / HISTORY 文档（保留 README/LICENSE：后者是法律要求）
#
# ⚠️ 必须限定「包根目录」+「.md 扩展名」。曾经用 `^(CHANGELOG|HISTORY)` 前缀
# 全树匹配，把 pi-coding-agent 的 `dist/utils/changelog.js` 删了——它是运行时
# 模块，烟雾测试直接 Cannot find module。文档才删，代码不删。
Get-ChildItem -LiteralPath $Root -Recurse -File -Force -ErrorAction SilentlyContinue |
    Where-Object {
        $_.Extension -eq '.md' -and $_.Name -match '^(CHANGELOG|HISTORY)'
    } |
    ForEach-Object {
        $removed += $_.Length
        Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
    }

$after = Get-Bytes $Root
$mb = { param($b) if ($null -eq $b) { 0 } else { [math]::Round($b / 1MB, 1) } }

Write-Host ("      pruned node_modules: {0} MB -> {1} MB (freed {2} MB)" -f (& $mb $before), (& $mb $after), (& $mb $removed))

# 自检：node_modules 若被削到不合理的小，说明匹配规则写错了（比如把 .js 也删了）。
if ($after -lt 30MB) {
    Write-Error "裁剪后 node_modules 仅 $(& $mb $after) MB，规则可能误删了运行时文件"
    exit 1
}

# 自检：每个包的 package.json 必须还在，否则模块解析会失败。
# 注意 scope 目录（@scope/）本身不是包，没有 package.json 是正常的——只查真正的包目录。
$missing = @()
Get-ChildItem -LiteralPath $Root -Directory -Force -ErrorAction SilentlyContinue |
    ForEach-Object {
        if ($_.Name.StartsWith('@')) {
            Get-ChildItem -LiteralPath $_.FullName -Directory -Force -ErrorAction SilentlyContinue |
                ForEach-Object {
                    if (-not (Test-Path -LiteralPath (Join-Path $_.FullName 'package.json'))) {
                        $missing += ($_.Parent.Name + '/' + $_.Name)
                    }
                }
        } elseif (-not (Test-Path -LiteralPath (Join-Path $_.FullName 'package.json'))) {
            $missing += $_.Name
        }
    }
if ($missing.Count -gt 0) {
    Write-Error ("以下包丢失 package.json: " + ($missing -join ', '))
    exit 1
}

exit 0
