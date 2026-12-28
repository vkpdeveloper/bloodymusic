# Installs or updates Bloody Music on Windows:
#   irm https://raw.githubusercontent.com/vkpdeveloper/bloodymusic/main/install.ps1 | iex
& {
    $ErrorActionPreference = "Stop"
    # Windows PowerShell downloads many times slower while it draws its progress bar.
    $ProgressPreference = "SilentlyContinue"
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

    if (-not [Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Version.Major -lt 10) {
        throw "Bloody Music needs 64-bit Windows 10 or later."
    }
    if (Get-Process "Bloody Music" -ErrorAction SilentlyContinue) {
        throw "Bloody Music is open. Quit it, then run this again."
    }

    # An address with the packages and SHA256SUMS. The build tests new packages with it.
    $from = $env:BLOODY_MUSIC_FROM
    if (-not $from) { $from = "https://github.com/vkpdeveloper/bloodymusic/releases/latest/download" }
    $programs = "$env:LOCALAPPDATA\Programs"
    $app = "$programs\Bloody Music"
    # Next to where the app goes, so putting it in place is only a rename.
    $work = "$programs\.bloody-music-$([guid]::NewGuid().ToString('N'))"

    function Save-File($address, $path, $sha256) {
        Invoke-WebRequest $address -OutFile $path -UseBasicParsing
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $sha256) {
            throw "The download is damaged. Run this again."
        }
    }

    New-Item -ItemType Directory -Path $work | Out-Null
    try {
        Write-Host "Downloading Bloody Music"
        $file = "bloodymusic-windows-x64.zip"
        Invoke-WebRequest "$from/SHA256SUMS" -OutFile "$work\SHA256SUMS" -UseBasicParsing
        $sum = Get-Content "$work\SHA256SUMS" | Where-Object { $_.EndsWith(" $file") }
        Save-File "$from/$file" "$work\$file" "$sum".Split(" ")[0]
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory("$work\$file", $work)
        $new = "$work\Bloody Music"

        # The library that plays the music comes from the builds that mpv.io links to.
        if (Test-Path "$app\libmpv-2.dll") {
            Copy-Item "$app\libmpv-2.dll" $new
        } else {
            Write-Host "Downloading the mpv library"
            $release = Invoke-RestMethod "https://api.github.com/repos/shinchiro/mpv-winbuild-cmake/releases/latest"
            $mpv = $release.assets | Where-Object { $_.name -match '^mpv-dev-x86_64-\d+.*\.7z$' } | Select-Object -First 1
            if (-not $mpv) { throw "Could not find the mpv library." }
            Save-File $mpv.browser_download_url "$work\mpv.7z" ($mpv.digest -replace '^sha256:')
            Save-File "https://github.com/ip7z/7zip/releases/download/26.06/7zr.exe" "$work\7zr.exe" `
                "e80db2dad715a6c5adabe292d31ed54e11f4e9b99ca349827b50573b175891bc"
            & "$work\7zr.exe" e "$work\mpv.7z" "-o$new" libmpv-2.dll -y | Out-Null
            if (-not (Test-Path "$new\libmpv-2.dll")) { throw "Could not unpack the mpv library." }
        }

        if (Test-Path $app) { Move-Item $app "$work\old" }
        Move-Item $new $app
    } finally {
        # If the install stops halfway, the old version goes back.
        if (-not (Test-Path $app) -and (Test-Path "$work\old")) { Move-Item "$work\old" $app }
        Remove-Item $work -Recurse -Force
    }

    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut("$([Environment]::GetFolderPath('Programs'))\Bloody Music.lnk")
    $shortcut.TargetPath = "$app\Bloody Music.exe"
    $shortcut.WorkingDirectory = $app
    $shortcut.Save()
    Write-Host "Installed. Open Bloody Music from the Start menu."
}
