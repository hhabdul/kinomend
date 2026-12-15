# Starts Kinomend on Windows and keeps it running. A scheduled task ("Kinomend") runs this at sign-in.
#
# Layout (all in this folder, %LOCALAPPDATA%\Kinomend; an install from before version 1.1 keeps the folder it
# already had):
#   app\         the version that runs
#   app-next\    an update, prepared in the background; it takes over here, on the next start
#   app-prev\    the version before, kept so "Go back" (or a failed update) can return to it
#   data\        your library, settings and keys; updates never touch it
#   config.json  the port, Node and PATH the installer found
#   open.ps1     opens the studio in its own window
#
# Unlike launchd and systemd, Windows doesn't start a program again when it stops, so this loops: each time the
# studio stops (an update or "Go back" stops it on purpose), the switch between versions happens and it starts again.

$ErrorActionPreference = 'Stop'
$HomeDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $HomeDir
$Config = Get-Content -Raw (Join-Path $HomeDir 'config.json') | ConvertFrom-Json
$LogDir = $Config.logDir
New-Item -ItemType Directory -Force -Path $LogDir, (Join-Path $HomeDir 'data') | Out-Null
$Log = Join-Path $LogDir 'studio.log'
# What this script does (updates, going back, restarts) goes to its own log, since each run's studio.log starts afresh.
$RunLog = Join-Path $LogDir 'runner.log'
if ((Test-Path $RunLog) -and (Get-Item $RunLog).Length -gt 1MB) { Move-Item -Force $RunLog (Join-Path $LogDir 'runner.1.log') }

# One copy at a time: a second start (the task run again, or the window opener) leaves the running one alone.
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\TakeOneStudio', [ref]$created)
if (-not $created) { exit 0 }
# So the installer can stop this copy (and the studio it started) before it reinstalls.
Set-Content -Path (Join-Path $HomeDir 'run.pid') -Value $PID

function Say([string]$text) { Add-Content -Path $RunLog -Value "[kinomend] $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $text" }
function VersionOf([string]$dir) {
  try { (Get-Content -Raw (Join-Path $dir 'package.json') | ConvertFrom-Json).version } catch { '' }
}
function Has([string]$p) { Test-Path -LiteralPath (Join-Path $HomeDir $p) }
function Remove([string]$p) { if (Has $p) { Remove-Item -LiteralPath (Join-Path $HomeDir $p) -Recurse -Force } }
function Rename([string]$from, [string]$to) {
  try { Move-Item -LiteralPath (Join-Path $HomeDir $from) -Destination (Join-Path $HomeDir $to); $true } catch { $false }
}

# Goes back to app-prev, and remembers the version it left (and why: "stopped" or "back") in .failed-version,
# so automatic updates don't bring it straight back and Settings can say what happened.
function SwapBack([string]$why) {
  if (-not (Has 'app-prev')) { Say "couldn't go back: there is no earlier version"; return $false }
  $left = VersionOf (Join-Path $HomeDir 'app')
  Remove 'app-swap'
  if (-not (Rename 'app' 'app-swap')) { Say "couldn't go back: couldn't move the current version aside"; return $false }
  if (-not (Rename 'app-prev' 'app')) { Rename 'app-swap' 'app' | Out-Null; Say "couldn't go back: couldn't move the earlier version into place"; return $false }
  Rename 'app-swap' 'app-prev' | Out-Null
  Set-Content -Path (Join-Path $HomeDir '.failed-version') -Value "$left $why"
  $true
}

# The start script and the window opener belong to the version that runs: after an update or a step back, its
# copies are used from the next start.
function OwnCopy([string]$from, [string]$to) {
  $src = Join-Path $HomeDir "app\$from"
  $dst = Join-Path $HomeDir $to
  if (-not (Test-Path -LiteralPath $src)) { return }
  if ((Test-Path -LiteralPath $dst) -and ((Get-FileHash $src).Hash -eq (Get-FileHash $dst).Hash)) { return }
  try { Copy-Item -LiteralPath $src -Destination "$dst.new" -Force; Move-Item -LiteralPath "$dst.new" -Destination $dst -Force }
  catch { Say "couldn't update ${to}: $($_.Exception.Message)" }
}
function UseOwnRunner { OwnCopy 'scripts\windows\run.ps1' 'run.ps1'; OwnCopy 'scripts\windows\open.ps1' 'open.ps1' }

function RotateLogs {
  foreach ($n in 4, 3, 2, 1) {
    $f = Join-Path $LogDir "studio.$n.log"
    if (Test-Path $f) { Move-Item -Force $f (Join-Path $LogDir "studio.$($n + 1).log") }
  }
  if (Test-Path $Log) { Move-Item -Force $Log (Join-Path $LogDir 'studio.1.log') }
}

function Switch-Versions {
  # A switch between versions that was cut short (a shutdown halfway through) is put right first.
  if (-not (Has 'app')) {
    if (Has 'app-swap') { Rename 'app-swap' 'app' | Out-Null } elseif (Has 'app-prev') { Rename 'app-prev' 'app' | Out-Null }
    Say 'finished an interrupted switch between versions'
  } elseif (Has 'app-swap') {
    if (Has 'app-prev') { Remove 'app-swap' } else { Rename 'app-swap' 'app-prev' | Out-Null }
  }

  # A finished update takes over. The version it replaces stays in app-prev.
  if ((Has 'app-next\.ready') -and (Has 'app-next\.next\BUILD_ID')) {
    Remove 'app-prev'
    if ((Has 'app') -and -not (Rename 'app' 'app-prev')) {
      Say "update skipped: couldn't move the current version aside"
    } elseif (-not (Rename 'app-next' 'app')) {
      Say "update skipped: couldn't move the new version into place"
      if ((Has 'app-prev') -and -not (Has 'app')) { Rename 'app-prev' 'app' | Out-Null }
    } else {
      foreach ($f in 'app\.ready', '.fails', '.failed-version') { Remove $f }
      Set-Content -Path (Join-Path $HomeDir '.just-updated') -Value ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
      Say "updated to $(VersionOf (Join-Path $HomeDir 'app'))"
      UseOwnRunner
    }
  }

  # "Go back to the previous version" was pressed.
  if (Has '.rollback') {
    Remove '.just-updated'; Remove '.fails'
    if (SwapBack 'back') { Say 'went back to the previous version'; UseOwnRunner }
    Remove '.rollback'
  }
}

$env:STUDIO_DATA_DIR = Join-Path $HomeDir 'data'
$env:KINOMEND_HOME = $HomeDir
# The old name too, for a version from before the rename (going back to one reads that name).
$env:TAKEONE_HOME = $HomeDir
$env:NODE_ENV = 'production'
$env:NEXT_TELEMETRY_DISABLED = '1'
if ($Config.path) { $env:Path = $Config.path }

$quick = 0
while ($true) {
  RotateLogs
  try { Switch-Versions } catch { Say "switching versions failed: $($_.Exception.Message)" }

  if (-not (Has 'app\.next\BUILD_ID')) {
    Say "no built copy of Kinomend in $HomeDir\app; run the installer again"
    Start-Sleep -Seconds 60
    continue
  }

  $started = Get-Date
  $node = Start-Process -FilePath $Config.node -ArgumentList 'node_modules\next\dist\bin\next', 'start', '-H', '127.0.0.1', '-p', "$($Config.port)" `
    -WorkingDirectory (Join-Path $HomeDir 'app') -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $Log -RedirectStandardError (Join-Path $LogDir 'studio.err.log')
  Set-Content -Path (Join-Path $HomeDir 'studio.pid') -Value $node.Id
  $node.WaitForExit()
  $ran = ((Get-Date) - $started).TotalSeconds
  # Its errors go to their own file while it runs; they're kept with the run's log afterwards.
  $err = Join-Path $LogDir 'studio.err.log'
  if ((Test-Path $err) -and (Get-Item $err).Length -gt 0) { Add-Content -Path $Log -Value (Get-Content -Raw $err) }
  Remove-Item -Force -ErrorAction SilentlyContinue $err, (Join-Path $HomeDir 'studio.pid')
  Say "stopped (exit $($node.ExitCode)) after $([int]$ran) s"

  # A new version that keeps stopping within a minute and a half of starting goes back to the one before.
  if ((Has '.just-updated') -and $ran -lt 90) {
    $fails = 1 + [int]((Get-Content -ErrorAction SilentlyContinue (Join-Path $HomeDir '.fails')) -as [int])
    Set-Content -Path (Join-Path $HomeDir '.fails') -Value $fails
    if ($fails -ge 3 -and (SwapBack 'stopped')) {
      Remove '.just-updated'; Remove '.fails'
      UseOwnRunner
      Say "the new version stopped $fails times; went back to the previous version"
    }
  }

  # Started again at once after an update or a step back; a studio that keeps stopping waits longer each time.
  if ($ran -lt 30) { $quick = [Math]::Min($quick + 1, 6) } else { $quick = 0 }
  Start-Sleep -Seconds ([Math]::Max(2, [Math]::Pow(2, $quick)))
}
