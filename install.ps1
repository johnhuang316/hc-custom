[CmdletBinding()]
param(
    [switch]$SkipFonts,
    [switch]$SkipIcons,
    [switch]$SkipLayout
)

$ErrorActionPreference = "Stop"
$userRoot = [Environment]::GetFolderPath("UserProfile")
$packageRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$appHome = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $userRoot ".config/herdr-app" }
$backupRoot = Join-Path $appHome "backups/herdr-suite"
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"

if (-not (Test-Path -LiteralPath $appHome)) {
    throw "Herdr app home was not found: $appHome"
}
if (-not (Get-Command herdr-app -ErrorAction SilentlyContinue)) {
    throw "herdr-app was not found on PATH."
}

function Backup-File([string]$path) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return }
    $relative = $path.Substring($appHome.Length).TrimStart([char]92, [char]47)
    $destination = Join-Path (Join-Path $backupRoot $stamp) $relative
    New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
    Copy-Item -LiteralPath $path -Destination $destination -Force
}

function Copy-Tree([string]$source, [string]$destination) {
    if (-not (Test-Path -LiteralPath $source)) { throw "Package path was not found: $source" }
    Get-ChildItem -LiteralPath $source -File -Recurse | ForEach-Object {
        $relative = $_.FullName.Substring($source.Length).TrimStart([char]92, [char]47)
        if ($SkipIcons -and $relative.StartsWith("material-icons", [StringComparison]::OrdinalIgnoreCase)) { return }
        $target = Join-Path $destination $relative
        New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
        Copy-Item -LiteralPath $_.FullName -Destination $target -Force
    }
}

function Merge-Object([hashtable]$target, [hashtable]$fragment) {
    foreach ($section in $fragment.Keys) {
        $value = $fragment[$section]
        if ($value -is [System.Collections.IDictionary]) {
            if (-not $target.ContainsKey($section) -or -not ($target[$section] -is [System.Collections.IDictionary])) {
                $target[$section] = @{}
            }
            foreach ($key in $value.Keys) { $target[$section][$key] = $value[$key] }
        } else {
            $target[$section] = $value
        }
    }
}

function Merge-Json([string]$targetPath, [string]$fragmentPath) {
    Backup-File $targetPath
    $target = if (Test-Path -LiteralPath $targetPath) {
        Get-Content -LiteralPath $targetPath -Raw | ConvertFrom-Json -AsHashtable
    } else { @{} }
    $fragment = Get-Content -LiteralPath $fragmentPath -Raw | ConvertFrom-Json -AsHashtable
    Merge-Object $target $fragment
    $target | ConvertTo-Json -Depth 30 | Set-Content -LiteralPath $targetPath -Encoding utf8NoBOM
}

$modSource = Join-Path $packageRoot "mods"
$modDestination = Join-Path $appHome "mods"
Get-ChildItem -LiteralPath $modSource -Directory | ForEach-Object {
    Copy-Tree $_.FullName (Join-Path $modDestination $_.Name)
}

if (-not $SkipLayout) {
    $layout = Join-Path $appHome "layouts/manager-workspace.json"
    Backup-File $layout
    Copy-Item -LiteralPath (Join-Path $packageRoot "config/manager-workspace.json") -Destination $layout -Force
}

Merge-Json (Join-Path $appHome "keys.json") (Join-Path $packageRoot "config/keys.fragment.json")
Merge-Json (Join-Path $appHome "settings.json") (Join-Path $packageRoot "config/settings.fragment.json")

if (-not $SkipFonts) {
    $fonts = Join-Path $appHome "fonts"
    New-Item -ItemType Directory -Path $fonts -Force | Out-Null
    Get-ChildItem -LiteralPath (Join-Path $packageRoot "fonts") -File | Copy-Item -Destination $fonts -Force
}

$failed = @()
Get-ChildItem -LiteralPath $modSource -Directory | ForEach-Object {
    $installed = Join-Path $modDestination $_.Name
    $result = & herdr-app check $installed 2>&1
    if (-not $?) {
        $failed += $_.Name
        Write-Host ($result -join [Environment]::NewLine) -ForegroundColor Red
    }
}
if ($failed.Count) { throw ("Herdr mod checks failed: " + ($failed -join ", ")) }

Write-Host "Herdr Suite installed to $appHome" -ForegroundColor Green
Write-Host "Backups: $(Join-Path $backupRoot $stamp)"
Write-Host "Reload with: herdr-app do layout.switch --name manager-workspace"
