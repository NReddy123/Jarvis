<#
.SYNOPSIS
Installs jarvisd as a 24/7 Windows Service (JarvisDaemon).
Run from an elevated (Administrator) PowerShell prompt after `cargo build --release -p jarvisd`.
#>
param(
    [string]$ServiceName = "JarvisDaemon",
    [string]$RepoRoot = (Resolve-Path "$PSScriptRoot\..").Path
)

$ErrorActionPreference = "Stop"
$BinaryPath = Join-Path $RepoRoot "target\release\jarvisd.exe"
$ConfigPath = Join-Path $RepoRoot "jarvis.toml"

if (-not (Test-Path $BinaryPath)) {
    throw "jarvisd.exe not found at $BinaryPath. Run `cargo build --release -p jarvisd` first."
}
if (-not (Test-Path $ConfigPath)) {
    Copy-Item (Join-Path $RepoRoot "jarvis.toml.example") $ConfigPath
    Write-Host "Created default $ConfigPath from jarvis.toml.example"
}

$BinCmd = "`"$BinaryPath`" service --config `"$ConfigPath`""
Write-Host "Registering Windows Service '$ServiceName'..."
sc.exe create $ServiceName binPath= $BinCmd start= auto DisplayName= "Jarvis Personal AI Harness Daemon" | Out-Null
sc.exe description $ServiceName "Always-on local daemon for Jarvis personal AI agents, scheduler, and event bus." | Out-Null
sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/15000/restart/60000 | Out-Null

Start-Service -Name $ServiceName
Write-Host "Service '$ServiceName' is running on http://127.0.0.1:4789"
