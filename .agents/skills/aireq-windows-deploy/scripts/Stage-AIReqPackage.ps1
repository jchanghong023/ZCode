[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Zip,
    [Parameter(Mandatory)][string]$Root,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSha256
)

# Extract only the expected release files into a unique sibling of app.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression,System.IO.Compression.FileSystem
$archive = Get-Item -LiteralPath $Zip -Force
$parent = Get-Item -LiteralPath $Root -Force
if ($archive.PSIsContainer -or !$parent.PSIsContainer -or
    $parent.PSProvider.Name -ne 'FileSystem' -or
    ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Expected a ZIP file and a real deployment directory.'
}
$stream = [IO.File]::OpenRead($archive.FullName)
try {
    $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
    if ($ExpectedSha256 -and $hash -ne $ExpectedSha256) { throw 'ZIP SHA-256 mismatch.' }
    $stream.Position = 0
    $package = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Read)
    try {
        $names = @('aireq.exe', 'aireq-desktop-launcher.exe', 'aireq.yaml')
        if ($package.Entries.Count -ne $names.Count) { throw 'Unexpected ZIP entries.' }
        foreach ($name in $names) {
            $entry = $package.GetEntry($name)
            if (!$entry -or $entry.Length -eq 0) { throw "Missing or empty entry: $name" }
        }
        $stage = Join-Path $parent.FullName ('stage-' + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $stage -ErrorAction Stop | Out-Null
        foreach ($name in $names) {
            $entry = $package.GetEntry($name)
            $dest = Join-Path $stage $name
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $false)
            if ((Get-Item -LiteralPath $dest).Length -ne $entry.Length) {
                throw "Incomplete extraction: $name"
            }
        }
        $exe = Join-Path $stage 'aireq.exe'
        $launcher = Join-Path $stage 'aireq-desktop-launcher.exe'
        [pscustomobject]@{
            Directory = $stage
            Executable = $exe
            Launcher = $launcher
            Template = Join-Path $stage 'aireq.yaml'
            ZipSha256 = $hash
            ExeSha256 = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash
            LauncherSha256 = (Get-FileHash -LiteralPath $launcher -Algorithm SHA256).Hash
        }
    } finally { $package.Dispose() }
} finally { $stream.Dispose() }
