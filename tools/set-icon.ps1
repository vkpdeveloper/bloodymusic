# Puts the icon into a Windows executable: set-icon.ps1 "Bloody Music.exe"
param([Parameter(Mandatory)][string]$Exe)
$ErrorActionPreference = "Stop"
$Exe = (Resolve-Path -LiteralPath $Exe).Path
Add-Type -Namespace Native -Name Resources -MemberDefinition @'
[DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)]
public static extern IntPtr BeginUpdateResourceW(string file, bool delete);
[DllImport("kernel32", SetLastError = true)]
public static extern bool UpdateResourceW(IntPtr update, IntPtr type, IntPtr name, ushort language, byte[] data, uint size);
[DllImport("kernel32", SetLastError = true)]
public static extern bool EndUpdateResourceW(IntPtr update, bool discard);
[DllImport("shell32", CharSet = CharSet.Unicode)]
public static extern uint ExtractIconExW(string file, int index, IntPtr large, IntPtr small, uint count);
'@
function Fail { throw "Could not add the icon, error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }

$ico = [IO.File]::ReadAllBytes("$PSScriptRoot\icon\bloody-music.ico")
$count = [BitConverter]::ToUInt16($ico, 4)
$update = [Native.Resources]::BeginUpdateResourceW($Exe, $false)
if ($update -eq [IntPtr]::Zero) { Fail }
# An executable lists its pictures like an .ico file, with a resource id in place of the file offset.
$group = [Collections.Generic.List[byte]]::new()
$group.AddRange([byte[]]$ico[0..5])
for ($i = 0; $i -lt $count; $i++) {
    $entry = 6 + 16 * $i
    $size = [BitConverter]::ToUInt32($ico, $entry + 8)
    $offset = [BitConverter]::ToUInt32($ico, $entry + 12)
    $picture = [byte[]]::new($size)
    [Array]::Copy($ico, $offset, $picture, 0, $size)
    if (-not [Native.Resources]::UpdateResourceW($update, [IntPtr]3, [IntPtr]($i + 1), 1033, $picture, $size)) { Fail }
    $group.AddRange([byte[]]$ico[$entry..($entry + 11)])
    $group.AddRange([BitConverter]::GetBytes([uint16]($i + 1)))
}
if (-not [Native.Resources]::UpdateResourceW($update, [IntPtr]14, [IntPtr]1, 1033, $group.ToArray(), $group.Count)) { Fail }
if (-not [Native.Resources]::EndUpdateResourceW($update, $false)) { Fail }
if ([Native.Resources]::ExtractIconExW($Exe, -1, [IntPtr]::Zero, [IntPtr]::Zero, 0) -ne 1) { throw "The executable has no icon" }
