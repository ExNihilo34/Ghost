# Tries Ghost's installer for real on Windows (GitHub's Windows build machine runs this):
#   1. a first install starts Ghost;
#   2. a quiet update over it (what Ghost's self-update does) restarts Ghost;
#   3. a broken "new version" that can't start is rolled back, and the working Ghost comes back;
#   4. Ghost's window opens, and closes again without stopping Ghost;
#   5. Windows lists its screen sizes, changes the size and puts it back ("fit the PC's screen to your device");
#   6. the published Ghost 2.0.0 (made with Electron) goes over it, and then updates to this version:
#      the way back to the old Ghost, and the update everybody with 2.0.0 gets.
# Usage: pwsh tools/smoke-windows.ps1   (after `npm run build:win` in desktop/)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content "$root/VERSION" -Raw).Trim()
$setup = "$root/desktop/dist/Ghost-Setup-$version.exe"
$inst = "$env:LOCALAPPDATA\Programs\Ghost"
$data = "$env:APPDATA\Ghost"
$started = "$data\started-ok"
$failed = "$data\update-failed.txt"

function Step($m) { Write-Host "`n=== $m ===" -ForegroundColor Cyan }
function Fail($m) {
  Write-Host "FAILED: $m" -ForegroundColor Red
  if (Test-Path "$data\logs\ghost.log") { Write-Host "--- ghost.log ---"; Get-Content "$data\logs\ghost.log" -Tail 40 }
  Get-Process Ghost -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  exit 1
}
function Wait-For([scriptblock]$test, [int]$seconds, [string]$what) {
  for ($i = 0; $i -lt $seconds; $i++) { if (& $test) { return }; Start-Sleep -Seconds 1 }
  Fail "$what (waited $seconds s)"
}
function Ghost-Version {
  try { return (Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/info' -TimeoutSec 3).version } catch { return $null }
}
# $from: the folder the installer is started in. Ghost starts it from Ghost's own folder.
function Run-Setup([string]$exe, [string]$from = $root) {
  # Wait for the installer only. (Start-Process -Wait would also wait for the Ghost it starts, forever.)
  $p = Start-Process -FilePath $exe -ArgumentList '/S' -WorkingDirectory $from -PassThru
  $null = $p.Handle
  if (-not $p.WaitForExit(300000)) {
    $p | Stop-Process -Force -ErrorAction SilentlyContinue
    Fail "The installer did not finish within 5 minutes"
  }
  return $p.ExitCode
}

if (-not (Test-Path $setup)) { Fail "Missing $setup. Build it first." }

Step "1. First install of Ghost $version"
$code = Run-Setup $setup
if ($code -ne 0) { Fail "The installer ended with code $code" }
Wait-For { Test-Path $started } 90 'Ghost did not say it had started'
Wait-For { (Ghost-Version) -eq $version } 30 'Ghost did not answer on port 3000'
if (-not (Test-Path "$inst\Uninstall Ghost.exe")) { Fail 'The uninstaller is missing' }
Write-Host "Ghost $version is running."

Step "2. Quiet update over a running Ghost (what self-update does)"
# A mark in the installed folder: it is gone afterwards only if the old version was really set aside.
Set-Content "$inst\old-version.txt" 'old'
$code = Run-Setup $setup $inst
if ($code -ne 0) { Fail "The update ended with code $code (expected 0)" }
if (-not (Test-Path $started)) { Fail 'After the update, Ghost had not said it started' }
if (Test-Path "$inst.previous") { Fail 'The set-aside copy was not cleaned up after a good update' }
if (Test-Path "$inst\old-version.txt") { Fail 'The old version was not set aside, so a bad update could not have been undone' }
Wait-For { (Ghost-Version) -eq $version } 30 'Ghost did not come back after the update'
Write-Host "Ghost restarted by itself after the update."

Step "3. A broken new version is rolled back"
$broken = "$env:RUNNER_TEMP\ghost-broken"
if (-not $env:RUNNER_TEMP) { $broken = "$env:TEMP\ghost-broken" }
Remove-Item $broken -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $broken | Out-Null
# A "Ghost.exe" that ends at once and never says it started.
Copy-Item "$env:SystemRoot\System32\whoami.exe" "$broken\Ghost.exe"
$makensis = @("${env:ProgramFiles(x86)}\NSIS\makensis.exe", "$env:ProgramFiles\NSIS\makensis.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $makensis) { Fail 'makensis was not found' }
$brokenSetup = "$broken-setup.exe"
& $makensis -V2 "-DVERSION=9.9.9" "-DAPPDIR=$broken" "-DOUTFILE=$brokenSetup" "-DSTART_WAIT_ROUNDS=10" "$root\desktop\installer\ghost.nsi"
if ($LASTEXITCODE -ne 0) { Fail 'Could not build the broken test installer' }
$code = Run-Setup $brokenSetup $inst
if ($code -ne 3) { Fail "The broken update ended with code $code (expected 3 = rolled back)" }
if (-not (Test-Path $failed) -or (Get-Content $failed -Raw).Trim() -ne '9.9.9') { Fail 'update-failed.txt does not name the broken version' }
if (-not (Test-Path "$inst\icon.png")) { Fail 'The working Ghost was not put back' }
if (Test-Path "$inst.previous") { Fail 'The set-aside copy is still there after the roll-back' }
Wait-For { (Ghost-Version) -eq $version } 60 'The working Ghost did not start again after the roll-back'
$shown = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Ghost').DisplayVersion
if ($shown -ne $version) { Fail "Windows shows version $shown after the roll-back (expected $version)" }
Write-Host "The broken version was rolled back and Ghost $version is running again."

Step "4. Ghost's window"
Start-Process -FilePath "$inst\Ghost.exe"
Wait-For { @(Get-Process Ghost -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -eq 'Ghost' }).Count -eq 1 } 30 "Ghost's window did not open"
$w = Get-Process Ghost | Where-Object { $_.MainWindowTitle -eq 'Ghost' }
Start-Sleep -Seconds 3
$w.Refresh()
if ($w.HasExited) { Fail "Ghost's window closed by itself" }
Write-Host "The window uses $([math]::Round($w.WorkingSet64 / 1MB)) MB."
Get-Process Ghost | Where-Object { $_.MainWindowTitle -ne 'Ghost' } | ForEach-Object { Write-Host "Ghost itself uses $([math]::Round($_.WorkingSet64 / 1MB)) MB (private: $([math]::Round($_.PrivateMemorySize64 / 1MB)) MB)." }
$null = $w.CloseMainWindow()
if (-not $w.WaitForExit(10000)) { Fail "Ghost's window did not close" }
if ((Ghost-Version) -ne $version) { Fail 'Closing the window stopped Ghost' }

Step "5. Screen sizes"
# --try-screens lists the screens and sizes, changes the size and puts it back.
$out = "$env:TEMP\ghost-screens.json"
Remove-Item $out -ErrorAction SilentlyContinue
$p = Start-Process -FilePath "$inst\Ghost.exe" -ArgumentList '--try-screens', "`"$out`"" -PassThru -Wait
if (-not (Test-Path $out)) { Fail "The screen check ended with code $($p.ExitCode) and wrote nothing" }
$json = Get-Content $out -Raw
$res = $json | ConvertFrom-Json
if ($res.list.displays.Count -lt 1 -or $res.list.displays[0].modes.Count -lt 1) { Write-Host $json; Fail 'Windows did not list its screens and sizes' }
$scr = $res.list.displays[0]
Write-Host "Windows listed $($res.list.displays.Count) screen(s); the first has $($scr.modes.Count) sizes and is now $($scr.width)x$($scr.height)."
if ($res.want) {
  Write-Host "Changing it to $($res.want.width)x$($res.want.height) and back."
  if (-not $res.set.ok) { Write-Host $json; Fail 'Windows refused to change the screen size' }
  if ($res.during.width -ne $res.want.width -or $res.during.height -ne $res.want.height) { Write-Host $json; Fail 'The screen size did not change' }
  if (-not $res.reset.ok) { Write-Host $json; Fail 'Windows refused to put the screen size back' }
  if ($res.after.width -ne $scr.width -or $res.after.height -ne $scr.height) { Write-Host $json; Fail 'The screen size was not put back' }
  Write-Host "The screen changed to $($res.during.width)x$($res.during.height) and went back to $($res.after.width)x$($res.after.height)."
} else {
  Write-Host "This machine's screen has only one size, so changing it was not tried."
}

Step "6. Back to Ghost 2.0.0, and the update from it"
$old = "$env:TEMP\Ghost-Setup-2.0.0.exe"
$oldPrint = 'c36e776244c366a39fcf66c57b485904e439037fcc39711d52e7ba744784e120'
$ProgressPreference = 'SilentlyContinue'   # the progress bar makes downloads many times slower
for ($i = 1; $i -le 3; $i++) {
  try { Invoke-WebRequest -Uri 'https://github.com/ExNihilo34/Ghost/releases/download/v2.0.0/Ghost-Setup-2.0.0.exe' -OutFile $old -TimeoutSec 120; break }
  catch { Write-Host "Download $i failed: $($_.Exception.Message)"; Start-Sleep -Seconds 5 }
}
if (-not (Test-Path $old)) { Fail 'Ghost 2.0.0 could not be downloaded' }
if ((Get-FileHash $old -Algorithm SHA256).Hash -ne $oldPrint) { Fail 'The downloaded Ghost 2.0.0 is not the published file' }
function Ghost-Settings { return Get-Content "$data\settings.json" -Raw | ConvertFrom-Json }
$mine = Ghost-Settings
$code = Run-Setup $old $inst
if ($code -ne 0) { Fail "Going back to 2.0.0 ended with code $code (expected 0)" }
Wait-For { (Ghost-Version) -eq '2.0.0' } 60 'Ghost 2.0.0 did not start over this version'
$then = Ghost-Settings
foreach ($k in 'pinHash', 'machineName') { if ($then.$k -ne $mine.$k) { Fail "Ghost 2.0.0 did not keep the setting $k" } }
Write-Host 'Ghost 2.0.0 runs again, with the same name and PIN.'
$code = Run-Setup $setup $inst
if ($code -ne 0) { Fail "The update from 2.0.0 ended with code $code (expected 0)" }
Wait-For { (Ghost-Version) -eq $version } 60 'Ghost did not start after the update from 2.0.0'
$now = Ghost-Settings
foreach ($k in 'pinHash', 'machineName', 'startAtLogin', 'autoUpdate') { if ("$($now.$k)" -ne "$($then.$k)") { Fail "The update from 2.0.0 did not keep the setting $k" } }
$left = @(Get-ChildItem $inst -Recurse -File | Where-Object { $_.Extension -in '.pak', '.dll', '.asar', '.bin' })
if ($left.Count) { Fail "Files of the old Ghost are still there: $($left[0].FullName)" }
if (Test-Path "$inst.previous") { Fail 'The set-aside 2.0.0 was not cleaned up' }
if (Test-Path $failed) { Fail 'The update from 2.0.0 is noted as failed' }
Remove-Item $old -Force -ErrorAction SilentlyContinue
Write-Host "Ghost 2.0.0 updated to $version, with the same name, PIN and choices."

Step "Done"
Get-Process Ghost -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Write-Host "All Windows checks passed." -ForegroundColor Green
