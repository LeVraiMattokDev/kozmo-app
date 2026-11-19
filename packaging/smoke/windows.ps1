# Installs Kozmo with its NSIS installer (silently, for the current user), launches it, checks
# it, and uninstalls it. Run on a throwaway Windows machine such as a CI runner.
#
#   powershell -File packaging/smoke/windows.ps1 -Installer release\Kozmo-Setup-0.1.0-x64.exe
param([Parameter(Mandatory = $true)][string]$Installer)
$ErrorActionPreference = 'Stop'
$failures = 0
function Pass($what) { Write-Output "PASS $what" }
function Fail($what) { Write-Output "FAIL $what"; $script:failures++ }
function Check($what, [scriptblock]$test) { if (& $test) { Pass $what } else { Fail $what } }

$dir = Join-Path $env:LOCALAPPDATA 'Programs\Kozmo'
$data = Join-Path $env:APPDATA 'Kozmo'

$install = Start-Process -FilePath (Resolve-Path $Installer) -ArgumentList '/S' -Wait -PassThru
Check 'silent per-user install (no elevation)' { $install.ExitCode -eq 0 -and (Test-Path "$dir\Kozmo.exe") }
Check 'computer/ bootstrap shipped' { Test-Path "$dir\resources\computer\bootstrap.sh" }
Check 'bootstrap.sh keeps LF line endings' { -not ([IO.File]::ReadAllText("$dir\resources\computer\bootstrap.sh").Contains("`r`n")) }
Check 'third-party notices shipped' { Test-Path "$dir\resources\THIRD-PARTY-NOTICES.txt" }
Check 'Start menu shortcut' { Test-Path "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Kozmo.lnk" }
$uninstallKey = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' |
  Where-Object { (Get-ItemProperty $_.PSPath).DisplayName -like 'Kozmo*' }
Check 'registered in Apps & features for this user' { $null -ne $uninstallKey }
$version = (Get-Item "$dir\Kozmo.exe").VersionInfo
Write-Output "INFO Kozmo.exe: $($version.CompanyName) / $($version.FileDescription) / $($version.ProductVersion)"

$app = Start-Process -FilePath "$dir\Kozmo.exe" -PassThru
$window = $null
for ($i = 0; $i -lt 90 -and -not $window; $i++) {
  Start-Sleep -Seconds 1
  $window = Get-Process -Name Kozmo -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -eq 'Kozmo' } | Select-Object -First 1
}
Check 'window shown' { $null -ne $window }
for ($i = 0; $i -lt 20 -and -not (Test-Path "$data\kozmo.db"); $i++) { Start-Sleep -Seconds 1 }
Check 'database created in %APPDATA%\Kozmo' { Test-Path "$data\kozmo.db" }
if ($window) { [void]$window.CloseMainWindow() }
if (-not $app.WaitForExit(20000)) { Fail 'still running 20 s after closing its window'; Stop-Process -Name Kozmo -Force }
else { Pass 'quits when its window closes' }
Start-Sleep -Seconds 2

Start-Process -FilePath "$dir\Uninstall Kozmo.exe" -ArgumentList '/S' -Wait
# The uninstaller copies itself to a temporary folder and returns at once: wait for it.
for ($i = 0; $i -lt 60 -and (Test-Path "$dir\Kozmo.exe"); $i++) { Start-Sleep -Seconds 1 }
Check 'uninstall removes the app' { -not (Test-Path "$dir\Kozmo.exe") }
Check 'uninstall removes the shortcut' { -not (Test-Path "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Kozmo.lnk") }
Check "silent uninstall keeps the person's data" { Test-Path "$data\kozmo.db" }

Write-Output "== Windows: $failures failure(s)"
exit [int]($failures -gt 0)
