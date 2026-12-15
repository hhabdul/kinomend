# Opens Kinomend in its own window on Windows. The Start-menu and desktop shortcuts run this.
#
# With the optional desktop app installed (window "electron" in config.json), that opens. Otherwise Edge, Chrome or
# Brave opens the studio as an app: its own window with no tabs or address bar, and its own profile, so it keeps its
# size and never mixes with your browsing. Without one, your default browser opens it.

$ErrorActionPreference = 'Stop'
$HomeDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Config = Get-Content -Raw (Join-Path $HomeDir 'config.json') | ConvertFrom-Json
$Url = "http://127.0.0.1:$($Config.port)"

function Up {
  try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "$Url/api/settings" | Out-Null; $true } catch { $false }
}
# The studio starts at sign-in; if it isn't up yet (or was stopped), start it and give it a moment.
if (-not (Up)) {
  # The task's name, then its name from before the rename (an updated install keeps that one). With 'Stop' set above,
  # Windows PowerShell 5.1 would end the script at schtasks' "not found" message, so errors only count here.
  function TryTask([string]$name) {
    $was = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { schtasks.exe /Run /TN $name 2>$null | Out-Null; $LASTEXITCODE -eq 0 } finally { $ErrorActionPreference = $was }
  }
  if (-not ((TryTask 'Kinomend') -or (TryTask 'Take One'))) {
    Start-Process -WindowStyle Hidden powershell.exe -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$(Join-Path $HomeDir 'run.ps1')`""
  }
  for ($i = 0; $i -lt 60 -and -not (Up); $i++) { Start-Sleep -Seconds 1 }
}

$electron = Join-Path $HomeDir 'electron\node_modules\electron\dist\electron.exe'
$main = Join-Path $HomeDir 'app\electron\main.mjs'
if ($Config.window -eq 'electron' -and (Test-Path $electron) -and (Test-Path $main)) {
  Start-Process -FilePath $electron -ArgumentList "`"$main`"", "--kinomend-url=$Url"
  exit 0
}

function AppPath([string]$exe) {
  foreach ($root in 'HKCU:', 'HKLM:') {
    $key = "$root\Software\Microsoft\Windows\CurrentVersion\App Paths\$exe"
    try { $p = (Get-ItemProperty -LiteralPath $key).'(default)'; if ($p -and (Test-Path $p.Trim('"'))) { return $p.Trim('"') } } catch { }
  }
  $null
}
# A folder that may not exist on this PC (32-bit Windows has no "Program Files (x86)").
function Under([string]$base, [string]$rest) { if ($base) { Join-Path $base $rest } else { $null } }
$candidates = @(
  (AppPath 'msedge.exe'),
  (Under ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
  (Under $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),
  (AppPath 'chrome.exe'),
  (Under $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'),
  (AppPath 'brave.exe')
)
foreach ($b in $candidates) {
  if ($b -and (Test-Path -LiteralPath $b)) {
    Start-Process -FilePath $b -ArgumentList "--app=$Url", "--user-data-dir=`"$(Join-Path $HomeDir 'window')`"", '--no-first-run', '--no-default-browser-check'
    exit 0
  }
}
Start-Process $Url
