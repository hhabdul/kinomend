# Take One installer for Windows 10 and 11. macOS and Linux use install.sh.
#
#   irm https://raw.githubusercontent.com/hhabdul/take-one/main/install.ps1 | iex
#
# Installs what Take One needs (with your OK, through winget), puts the newest release in its own folder, keeps it
# running in the background, and adds Take One to the Start menu and the desktop.
# Run it again any time to repair or reinstall; your library and settings are kept. No administrator rights needed
# (installing Node.js or Git may ask Windows for permission).
#
# Settings (all optional, as environment variables):
#   TAKEONE_REPO      where to get Take One (a git URL or owner/name on GitHub)
#   TAKEONE_REF       a release tag or branch, instead of the newest release
#   TAKEONE_HOME      where to install (default: %LOCALAPPDATA%\Take One)
#   TAKEONE_PORT      the local port (default: 3777)
#   TAKEONE_WINDOW    "browser" (default) opens Take One as an Edge or Chrome app window, "electron" installs the
#                     desktop app instead
#   TAKEONE_YES=1     answer yes to every question
#   TAKEONE_NO_AGENT=1  don't start it in the background (for testing)
#   TAKEONE_NO_AI=1     don't offer to connect Claude Code or Codex

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$DefaultRepo = 'hhabdul/take-one'
$Port = if ($env:TAKEONE_PORT) { [int]$env:TAKEONE_PORT } else { 3777 }
$Url = "http://127.0.0.1:$Port"
$HomeDir = if ($env:TAKEONE_HOME) { $env:TAKEONE_HOME } else { Join-Path $env:LOCALAPPDATA 'Take One' }
$LogDir = Join-Path $HomeDir 'logs'
$InstallLog = Join-Path $LogDir 'install.log'
$TaskName = 'Take One'

function Bold([string]$t) { Write-Host $t -ForegroundColor White }
function Say([string]$t) { Write-Host "  $t" }
function Ok([string]$t) { Write-Host '  ' -NoNewline; Write-Host ([char]0x2713) -ForegroundColor Green -NoNewline; Write-Host " $t" }
function Die([string]$t) { Write-Host ''; Write-Host "  $t" -ForegroundColor Red; Write-Host ''; throw 'Take One was not installed.' }
function Ask([string]$q) {
  if ($env:TAKEONE_YES -eq '1') { return $true }
  try { $a = Read-Host "  $q [Y/n]" } catch { return $false }
  return -not ($a -match '^[nN]')
}
function AskNo([string]$q) {
  if ($env:TAKEONE_YES -eq '1') { return $false }
  try { $a = Read-Host "  $q [y/N]" } catch { return $false }
  return $a -match '^[yY]'
}
# Windows quoting for one command-line argument.
function Quote([string]$a) {
  if ($a -ne '' -and $a -notmatch '[\s"]') { return $a }
  '"' + ($a -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
}
# Runs a program to the end with its output added to the install log; true when it worked.
function RunLogged([string]$file, [string[]]$arguments, [string]$dir = $PWD.Path) {
  $out = [IO.Path]::GetTempFileName(); $err = [IO.Path]::GetTempFileName()
  try {
    $p = Start-Process -FilePath $file -ArgumentList (($arguments | ForEach-Object { Quote $_ }) -join ' ') -WorkingDirectory $dir `
      -NoNewWindow -Wait -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
    Add-Content -Path $InstallLog -Value (Get-Content -Raw $out), (Get-Content -Raw $err)
    return $p.ExitCode -eq 0
  } finally { Remove-Item -Force -ErrorAction SilentlyContinue $out, $err }
}
# Programs installed a moment ago aren't on this window's PATH yet.
function RefreshPath {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = (@($machine, $user, $env:Path) | Where-Object { $_ }) -join ';'
}
# Runs a native program without its error output stopping this script (Windows PowerShell treats it as an error).
function Native([scriptblock]$run) {
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & $run } finally { $ErrorActionPreference = $old }
}
function Has([string]$cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function NodeOk {
  if (-not (Has 'node')) { return $false }
  $v = Native { & node -p 'process.versions.node' 2>$null }
  if (-not $v) { return $false }
  $a, $b = $v.Split('.')[0..1] | ForEach-Object { [int]$_ }
  return ($a -gt 22) -or ($a -eq 22 -and $b -ge 13)
}
function Winget([string]$id, [string]$what) {
  if (-not (Has 'winget')) { return $false }
  Say "Installing $what (Windows may ask for permission)"
  Native { & winget install --id $id --exact --silent --accept-package-agreements --accept-source-agreements --disable-interactivity | Out-Null }
  $ok = $LASTEXITCODE -eq 0
  RefreshPath
  return $ok
}

Write-Host ''
Bold 'Take One'
Say 'A little film studio for your computer.'
Write-Host ''

if ([Environment]::OSVersion.Version.Major -lt 10) { Die 'Take One needs Windows 10 or 11.' }
New-Item -ItemType Directory -Force -Path $HomeDir, $LogDir, (Join-Path $HomeDir 'data') | Out-Null
Set-Content -Path $InstallLog -Value "Take One install, $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"

# ---------------------------------------------------------------- Git, Node.js, ffmpeg
RefreshPath
if (-not (Has 'git')) {
  Say 'Take One uses Git to download itself and its updates.'
  if (-not ((Ask 'Install Git now?') -and (Winget 'Git.Git' 'Git') -and (Has 'git'))) {
    Die 'Install Git from https://git-scm.com, then run this again.'
  }
}
Ok 'Git'

if (-not (NodeOk)) {
  Say 'Take One runs on Node.js 22.13 or newer.'
  if (-not ((Ask 'Install the current Node.js LTS now?') -and (Winget 'OpenJS.NodeJS.LTS' 'Node.js') -and (NodeOk))) {
    Die 'Install Node.js 22.13 or newer from https://nodejs.org, then run this again.'
  }
}
$Node = (Get-Command node).Source
Ok "Node.js $(Native { & node -v })"
# npm itself, run by Node, so nothing depends on how .cmd files are started.
$NpmCli = Join-Path (Split-Path -Parent $Node) 'node_modules\npm\bin\npm-cli.js'
if (-not (Test-Path $NpmCli)) { Die "Node.js at $Node came without npm. Reinstall Node.js from https://nodejs.org, then run this again." }

if (-not (Has 'ffmpeg')) {
  Say 'ffmpeg cuts and joins video. Take One needs it for films, edits and action shots.'
  if ((Ask 'Install ffmpeg now?') -and (Winget 'Gyan.FFmpeg' 'ffmpeg') -and (Has 'ffmpeg')) { Ok 'ffmpeg' }
  else { Say 'Skipped. Install it later with: winget install Gyan.FFmpeg' }
} else { Ok 'ffmpeg' }

# ---------------------------------------------------------------- where Take One comes from
$Repo = $env:TAKEONE_REPO
# Run from a Take One checkout (.\install.ps1), install from where that checkout came from.
if (-not $Repo -and $PSCommandPath) {
  $here = Split-Path -Parent $PSCommandPath
  if ((Test-Path (Join-Path $here 'package.json')) -and ((Get-Content -Raw (Join-Path $here 'package.json')) -match '"name":\s*"takeone"')) {
    $Repo = Native { & git -C $here remote get-url origin 2>$null }
  }
}
if (-not $Repo) { $Repo = $DefaultRepo }
if ($Repo.StartsWith('__')) { Die 'Set TAKEONE_REPO to the Take One repository to install from.' }
if ($Repo -match '^[\w.-]+/[\w.-]+$') { $Repo = "https://github.com/$Repo.git" }

$Ref = $env:TAKEONE_REF
if (-not $Ref) {
  $tags = Native { & git ls-remote --tags --refs $Repo 'v*' 2>$null }
  if ($LASTEXITCODE -ne 0) { Die "Couldn't reach $Repo. Check the internet connection and try again." }
  $Ref = $tags | ForEach-Object { if ($_ -match 'refs/tags/(v(\d+)\.(\d+)\.(\d+))$') { [pscustomobject]@{ tag = $Matches[1]; v = [version]"$($Matches[2]).$($Matches[3]).$($Matches[4])" } } } |
    Sort-Object v | Select-Object -Last 1 | ForEach-Object { $_.tag }
  if (-not $Ref) {
    $head = Native { & git ls-remote --symref $Repo HEAD 2>$null } | Select-String '^ref: refs/heads/(\S+)'
    if (-not $head) { Die "$Repo has no releases and no main branch to install." }
    $Ref = $head.Matches[0].Groups[1].Value
    Say "No release yet; installing the newest code on $Ref."
  }
}

# ---------------------------------------------------------------- the port, and a copy already running
function PortBusy {
  $c = New-Object Net.Sockets.TcpClient
  try { $c.Connect('127.0.0.1', $Port); $true } catch { $false } finally { $c.Close() }
}
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
function PidAlive([string]$file) {
  $f = Join-Path $HomeDir $file
  if (-not (Test-Path $f)) { return $null }
  $id = (Get-Content $f | Select-Object -First 1) -as [int]
  if ($id -and (Get-Process -Id $id -ErrorAction SilentlyContinue)) { return $id }
  $null
}
$running = [bool]((PidAlive 'run.pid') -or ($task -and $task.State -eq 'Running'))
# Stops the copy that keeps Take One running, then the studio it started.
function StopRunning {
  if ($task) { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }
  foreach ($f in 'run.pid', 'studio.pid') {
    $id = PidAlive $f
    if ($id) { Native { & taskkill.exe /PID $id /T /F 2>$null | Out-Null } }
    Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $HomeDir $f)
  }
}
if ((PortBusy) -and -not $running) {
  Die "Something else is using port $Port (maybe another copy of Take One). Stop it, or run this with TAKEONE_PORT=3779."
}

# ---------------------------------------------------------------- download and build
Write-Host ''
Bold "Installing Take One ($Ref)"
Set-Location $HomeDir
if ($env:TAKEONE_NO_AGENT -ne '1') {
  if ($running) { Say "Stopping the running Take One while it's reinstalled" }
  StopRunning
}
if (Test-Path 'app-next') { Remove-Item -Recurse -Force 'app-next' }
Say 'Downloading'
if (-not (RunLogged 'git' @('-c', 'advice.detachedHead=false', '-c', 'core.autocrlf=false', 'clone', '--quiet', '--depth', '1', '--branch', $Ref, $Repo, 'app-next') $HomeDir)) {
  Die "Take One didn't download from $Repo. Check the internet connection and try again. Details: $InstallLog"
}
$Next = Join-Path $HomeDir 'app-next'
$Version = (Get-Content -Raw (Join-Path $Next 'package.json') | ConvertFrom-Json).version
Say 'Installing packages (a minute or two)'
if (-not (RunLogged $Node @($NpmCli, 'ci', '--include=dev', '--no-audit', '--no-fund', '--loglevel=error') $Next)) {
  Die "Installing packages failed. Details: $InstallLog"
}
Say 'Building (a minute or two)'
$env:NEXT_TELEMETRY_DISABLED = '1'; $env:NODE_ENV = 'production'
if (-not (RunLogged $Node @('node_modules\next\dist\bin\next', 'build') $Next)) { Die "The build failed. Details: $InstallLog" }
Remove-Item Env:NODE_ENV
Ok "Take One $Version is built"

# ---------------------------------------------------------------- the window
$Window = $env:TAKEONE_WINDOW
if (-not $Window) {
  $Window = 'browser'
  if (Test-Path (Join-Path $HomeDir 'electron\node_modules\electron\dist\electron.exe')) { $Window = 'electron' }
  elseif ($env:TAKEONE_YES -ne '1') {
    Say 'Take One opens in its own window from Edge or Chrome.'
    if (AskNo 'Install the Take One desktop app instead? (about 100 MB more)') { $Window = 'electron' }
  }
}
if ($Window -eq 'electron') {
  Say 'Installing the desktop app'
  if (RunLogged $Node @($NpmCli, 'install', '--prefix', (Join-Path $HomeDir 'electron'), '--no-save', '--no-package-lock', '--no-audit', '--no-fund', '--loglevel=error', 'electron@latest') $HomeDir) {
    Ok 'Desktop app'
  } else {
    Say "The desktop app didn't install, so Take One opens in your browser instead. Details: $InstallLog"
    $Window = 'browser'
  }
}

# ---------------------------------------------------------------- run it in the background
foreach ($s in 'run.ps1', 'open.ps1') {
  Copy-Item -Force (Join-Path $Next "scripts\windows\$s") (Join-Path $HomeDir "$s.new")
  Move-Item -Force (Join-Path $HomeDir "$s.new") (Join-Path $HomeDir $s)
}
$StartMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
[ordered]@{ port = $Port; node = $Node; logDir = $LogDir; window = $Window; path = $env:Path } | ConvertTo-Json | Set-Content -Path (Join-Path $HomeDir 'config.json')
[ordered]@{ url = $Url; data = (Join-Path $HomeDir 'data'); apps = $StartMenu } | ConvertTo-Json | Set-Content -Path (Join-Path $HomeDir 'takeone.json')

# The icon: PNG images in an .ico, made from the app's own icon.
$Icon = Join-Path $HomeDir 'take-one.ico'
$makeIcon = @'
const sharp = require('sharp'), fs = require('fs')
const [svg, out] = process.argv.slice(1)
Promise.all([16, 32, 48, 256].map(s => sharp(svg).resize(s, s).png().toBuffer().then(b => [s, b]))).then(list => {
  const head = Buffer.alloc(6 + 16 * list.length)
  head.writeUInt16LE(1, 2); head.writeUInt16LE(list.length, 4)
  let offset = head.length
  list.forEach(([s, b], i) => {
    const e = 6 + 16 * i
    head[e] = s % 256; head[e + 1] = s % 256; head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6)
    head.writeUInt32LE(b.length, e + 8); head.writeUInt32LE(offset, e + 12); offset += b.length
  })
  fs.writeFileSync(out, Buffer.concat([head, ...list.map(x => x[1])]))
}).catch(e => { console.error(e.message); process.exit(1) })
'@
$iconJs = Join-Path $Next 'make-icon.cjs'
Set-Content -Path $iconJs -Value $makeIcon
if (-not (RunLogged $Node @($iconJs, 'src\app\icon.svg', $Icon) $Next)) { Say "The icon wasn't made; Take One still works." }
Remove-Item -Force $iconJs

$shell = New-Object -ComObject WScript.Shell
foreach ($place in $StartMenu, [Environment]::GetFolderPath('Desktop')) {
  if (-not $place) { continue }
  $lnk = $shell.CreateShortcut((Join-Path $place 'Take One.lnk'))
  $lnk.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $HomeDir 'open.ps1')`""
  $lnk.WorkingDirectory = $HomeDir
  $lnk.WindowStyle = 7
  $lnk.Description = 'Your own AI film studio'
  if (Test-Path $Icon) { $lnk.IconLocation = "$Icon,0" }
  $lnk.Save()
}
Ok 'Take One is in the Start menu and on the desktop'
# Last, once everything else is in place: this copy takes over on the next start.
Set-Content -Path (Join-Path $Next '.ready') -Value $Version

function WaitUntilUp {
  Say 'Starting'
  for ($i = 0; $i -lt 180; $i++) {
    try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "$Url/api/settings" | Out-Null; Ok "Take One is running at $Url"; return } catch { Start-Sleep -Seconds 1 }
  }
  Die "Take One didn't start. Its logs: $LogDir"
}

if ($env:TAKEONE_NO_AGENT -eq '1') {
  Say "Not starting it in the background. Start it with: powershell -ExecutionPolicy Bypass -File `"$(Join-Path $HomeDir 'run.ps1')`""
} else {
  # A task that starts it at sign-in and runs for as long as you're signed in (run.ps1 starts it again when it stops).
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -WorkingDirectory $HomeDir `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $HomeDir 'run.ps1')`""
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  try {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
      -Description 'Keeps Take One, your AI film studio, running while you are signed in.' -Force | Out-Null
    Start-ScheduledTask -TaskName $TaskName
  } catch {
    # Some managed PCs don't allow scheduled tasks: start it from the Startup folder instead.
    Say "Couldn't add a scheduled task ($($_.Exception.Message)); starting Take One from the Startup folder instead."
    $startup = [Environment]::GetFolderPath('Startup')
    $lnk = $shell.CreateShortcut((Join-Path $startup 'Take One studio.lnk'))
    $lnk.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $HomeDir 'run.ps1')`""
    $lnk.WindowStyle = 7
    $lnk.Save()
    Start-Process -WindowStyle Hidden powershell.exe -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$(Join-Path $HomeDir 'run.ps1')`""
  }
  WaitUntilUp
}

# ---------------------------------------------------------------- your AI
$Tsx = Join-Path $HomeDir 'app\node_modules\.bin\tsx.cmd'
$Mcp = Join-Path $HomeDir 'app\mcp\server.mts'
if ($env:TAKEONE_NO_AI -ne '1' -and (Test-Path $Tsx)) {
  if ((Has 'claude') -and -not (Native { & claude mcp get take-one 2>$null })) {
    if (Ask 'Let Claude Code run Take One for you (recommended: just ask it to make and edit)?') {
      Native { & claude mcp add take-one --scope user -- $Tsx $Mcp 2>$null | Out-Null }
      if ($LASTEXITCODE -eq 0) { Ok 'Claude Code can use Take One' } else { Say "Couldn't connect Claude Code. Copy the command from Take One's Settings instead." }
    }
  }
  if ((Has 'codex') -and -not (Native { & codex mcp get take-one 2>$null })) {
    if (Ask 'Let Codex run Take One for you (recommended)?') {
      Native { & codex mcp add take-one -- $Tsx $Mcp 2>$null | Out-Null }
      if ($LASTEXITCODE -eq 0) { Ok 'Codex can use Take One' } else { Say "Couldn't connect Codex. Copy the command from Take One's Settings instead." }
    }
  }
}

Write-Host ''
Bold 'Take One is ready.'
Say 'Open it from the Start menu or the desktop. Updates arrive on their own.'
Say 'Blender is optional but worth it: Take One will offer to set it up.'
Say 'Recommended: ask your AI to use Take One, and watch it work in the studio.'
Write-Host ''
if ($env:TAKEONE_NO_AGENT -ne '1') {
  Start-Process -WindowStyle Hidden powershell.exe -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$(Join-Path $HomeDir 'open.ps1')`""
}
