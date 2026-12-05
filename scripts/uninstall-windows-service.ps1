<#
.SYNOPSIS
Stops and removes the JarvisDaemon Windows Service.
Run from an elevated (Administrator) PowerShell prompt.
#>
param(
    [string]$ServiceName = "JarvisDaemon"
)

$ErrorActionPreference = "Stop"

if (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) {
    Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
    sc.exe delete $ServiceName | Out-Null
    Write-Host "Removed Windows Service '$ServiceName'."
} else {
    Write-Host "Service '$ServiceName' is not installed."
}
