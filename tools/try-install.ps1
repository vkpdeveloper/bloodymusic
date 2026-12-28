# Installs the package in out\packages, updates it, and checks that its parts load.
$ErrorActionPreference = "Stop"
$release = "$env:RUNNER_TEMP\release"
New-Item -ItemType Directory $release | Out-Null
Copy-Item out\packages\* $release
$sums = Get-ChildItem $release | ForEach-Object { "$((Get-FileHash $_.FullName).Hash)  $($_.Name)" }
$sums | Set-Content "$release\SHA256SUMS"
$server = Start-Process python -ArgumentList "-m http.server 8123 --bind 127.0.0.1" -WorkingDirectory $release -PassThru -WindowStyle Hidden
Start-Sleep 3
$env:EARBLEED_FROM = "http://127.0.0.1:8123"
Get-Content install.ps1 -Raw | Invoke-Expression
Get-Content install.ps1 -Raw | Invoke-Expression
Stop-Process $server
$link = (New-Object -ComObject WScript.Shell).CreateShortcut("$([Environment]::GetFolderPath('Programs'))\Earbleed.lnk")
$app = Split-Path $link.TargetPath
Add-Type -Namespace Native -Name Loader -MemberDefinition '[DllImport("kernel32", CharSet = CharSet.Unicode)] public static extern IntPtr LoadLibraryW(string path);'
if ([Native.Loader]::LoadLibraryW("$app\libmpv-2.dll") -eq [IntPtr]::Zero) { throw "libmpv does not load" }
& "$app\service\node.exe" --version
if ($LASTEXITCODE) { throw "The helper does not start" }
