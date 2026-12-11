# 番茄书库 · 一键构建（PowerShell 7 或 Windows PowerShell 5.1）
# 用法：右键「使用 PowerShell 运行」，或 .\build.ps1
# 产物会被复制到仓库根目录的 TomatoDesk.exe

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

# ---- 1. 找 MSVC 工具链（cargo 链接需要，缺了会报 link.exe not found）----
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vsPath = $null
if (Test-Path $vswhere) {
    $vsPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
}
if (-not $vsPath) {
    foreach ($guess in @(
            "${env:ProgramFiles}\Microsoft Visual Studio\2022\Community",
            "${env:ProgramFiles}\Microsoft Visual Studio\2022\BuildTools",
            "${env:ProgramFiles}\Microsoft Visual Studio\2022\Professional")) {
        if (Test-Path $guess) { $vsPath = $guess; break }
    }
}
if (-not $vsPath) { throw "没找到 Visual Studio / Build Tools（需要 C++ 桌面开发工作负载）" }

$msvc = Get-ChildItem "$vsPath\VC\Tools\MSVC" -Directory | Sort-Object Name -Descending | Select-Object -First 1
$sdkRoot = "${env:ProgramFiles(x86)}\Windows Kits\10"
$sdkVer = (Get-ChildItem "$sdkRoot\bin" -Directory | Where-Object { $_.Name -match '^10\.' } |
        Sort-Object Name -Descending | Select-Object -First 1).Name
if (-not $msvc -or -not $sdkVer) { throw "MSVC 或 Windows SDK 版本目录缺失" }

$env:PATH = "$($msvc.FullName)\bin\Hostx64\x64;$sdkRoot\bin\$sdkVer\x64;$env:PATH"
$env:LIB = "$($msvc.FullName)\lib\x64;$sdkRoot\Lib\$sdkVer\um\x64;$sdkRoot\Lib\$sdkVer\ucrt\x64"
Write-Host "MSVC  $($msvc.Name)  SDK $sdkVer"

# ---- 2. 构建 ----
Push-Location "$root\desktop"
try {
    # 默认工具链优先，没装就退回 nightly
    cargo build --release
    if ($LASTEXITCODE -ne 0) { cargo +nightly-x86_64-pc-windows-msvc build --release }
    if ($LASTEXITCODE -ne 0) { throw "cargo build 失败" }
}
finally { Pop-Location }

# ---- 3. 复制产物 ----
$exe = "$root\desktop\target\release\TomatoDesk.exe"
Copy-Item $exe "$root\TomatoDesk.exe" -Force
$size = [math]::Round((Get-Item "$root\TomatoDesk.exe").Length / 1MB, 2)
Write-Host "完成：TomatoDesk.exe  $size MB" -ForegroundColor Green
