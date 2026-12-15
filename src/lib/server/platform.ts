// What differs between macOS, Windows and Linux, in one place: where programs live, how to find and start them,
// fonts, terminals and the background service. Plain Node (no Next.js imports), so the MCP server can use it too.
import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crossSpawn from 'cross-spawn'
import { APP_NAME, APP_SLUG, brandEnv, LEGACY } from '../brand'

export type OS = 'mac' | 'windows' | 'linux'
export const OS_NAME: OS = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux'
/** Apple's own frameworks (Vision, the Mac type engine, its voices) are used on a Mac; KINOMEND_PORTABLE=1 tries the others. */
export const USE_APPLE = OS_NAME === 'mac' && brandEnv('PORTABLE') !== '1'
/** What to call this computer in messages ("this Mac", "this PC", "this computer"), matching the screens. */
export const THIS_COMPUTER = OS_NAME === 'mac' ? 'this Mac' : OS_NAME === 'windows' ? 'this PC' : 'this computer'

const HOME = os.homedir()
const LOCAL_APP_DATA = process.env.LOCALAPPDATA ?? path.join(HOME, 'AppData', 'Local')
const APP_DATA = process.env.APPDATA ?? path.join(HOME, 'AppData', 'Roaming')

/** Where a new install of Kinomend goes by default: app/, data/, its start script and settings. */
export function defaultInstallHome(osName: OS = OS_NAME, home = HOME): string {
  return installHomeNamed(APP_NAME, APP_SLUG, osName, home)
}

/** Where installs made before the rename live (the installer keeps using that folder, so the library stays put). */
export function legacyInstallHome(osName: OS = OS_NAME, home = HOME): string {
  return installHomeNamed(LEGACY.name, LEGACY.slug, osName, home)
}

function installHomeNamed(name: string, slug: string, osName: OS, home: string): string {
  if (osName === 'mac') return path.join(home, 'Library', 'Application Support', name)
  if (osName === 'windows') return path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), name)
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), slug)
}

/** Where Kinomend's logs go: the Mac's Logs folder, or logs/ inside the install folder elsewhere. */
export function logDir(installHome: string, osName: OS = OS_NAME, home = HOME): string {
  return osName === 'mac' ? path.join(home, 'Library', 'Logs', APP_NAME) : path.join(installHome, 'logs')
}

/**
 * The folders to look in for programs. A background service starts with a bare PATH, so the usual install places for
 * each system are added before what PATH already has.
 */
export function searchDirs(extra: string[] = [], osName: OS = OS_NAME, envPath = process.env.PATH ?? ''): string[] {
  const own = [path.join(HOME, '.local', 'bin'), path.join(HOME, '.npm-global', 'bin'), ...extra]
  const usual = osName === 'mac' ? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
    : osName === 'linux' ? ['/usr/local/bin', '/usr/bin', '/bin', '/snap/bin']
    : [
        path.join(APP_DATA, 'npm'), path.join(LOCAL_APP_DATA, 'Microsoft', 'WinGet', 'Links'),
        'C:\\Program Files\\nodejs', 'C:\\Program Files\\Git\\cmd', 'C:\\Program Files\\ffmpeg\\bin',
      ]
  const delimiter = osName === 'windows' ? ';' : ':'
  return [...own, ...usual, ...envPath.split(delimiter)].filter((p, i, all) => p && all.indexOf(p) === i)
}

/** The PATH every program Kinomend starts runs with. */
export const searchPath = (extra: string[] = []) => searchDirs(extra).join(path.delimiter)

const isFile = (p: string) => { try { return statSync(p).isFile() } catch { return false } }

/** The full path of a program, looked up the way the system's own shell would (with .exe, .cmd and so on on Windows). */
export function findProgram(name: string, dirs: string[] = searchDirs(), osName: OS = OS_NAME): string | null {
  const exts = osName === 'windows'
    ? ['', ...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').map(e => e.toLowerCase()).filter(Boolean)]
    : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      if (osName === 'windows' && !ext && !path.extname(name)) continue
      const file = path.join(dir, name + ext)
      if (isFile(file)) return file
    }
  }
  return null
}

/** A font file that ffmpeg's drawtext can use on this system, or null when none of the usual ones is there. */
export function systemFont(osName: OS = OS_NAME): string | null {
  const candidates = osName === 'mac'
    ? ['/System/Library/Fonts/SFNS.ttf', '/System/Library/Fonts/Helvetica.ttc', '/Library/Fonts/Arial.ttf']
    : osName === 'windows'
      ? ['C:\\Windows\\Fonts\\segoeui.ttf', 'C:\\Windows\\Fonts\\arial.ttf']
      : ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf',
         '/usr/share/fonts/TTF/DejaVuSans.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
         '/usr/share/fonts/liberation-sans/LiberationSans-Regular.ttf', '/usr/share/fonts/noto/NotoSans-Regular.ttf']
  return candidates.find(existsSync) ?? null
}

/** The Linux package manager here: apt (Debian, Ubuntu) or dnf (Fedora), or null for others. */
export function linuxPackager(dirs: string[] = searchDirs()): 'apt' | 'dnf' | null {
  return findProgram('apt-get', dirs, 'linux') ? 'apt' : findProgram('dnf', dirs, 'linux') ? 'dnf' : null
}

/** How to install a missing program here, as one command a person can paste. */
export function installHint(program: 'ffmpeg' | 'git' | 'cloudflared', osName: OS = OS_NAME, packager = osName === 'linux' ? linuxPackager() : null): string {
  if (osName === 'mac') return `brew install ${program}`
  if (osName === 'windows') {
    const id = { ffmpeg: 'Gyan.FFmpeg', git: 'Git.Git', cloudflared: 'Cloudflare.cloudflared' }[program]
    return `winget install --id ${id} --exact`
  }
  if (program === 'cloudflared') return 'see developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads'
  // Fedora's own ffmpeg package is ffmpeg-free; the fuller one needs RPM Fusion.
  if (packager === 'dnf') return `sudo dnf install -y ${program === 'ffmpeg' ? 'ffmpeg-free' : program}`
  return `sudo apt install -y ${program}`
}

/** "ffmpeg isn't installed. Install it with: …" for this system. */
export const missingProgram = (program: 'ffmpeg' | 'git' | 'cloudflared') =>
  `${program} isn’t installed. Install it with: ${installHint(program)}`

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** One command line for a terminal on this system, each part quoted for its shell (sh, or cmd.exe on Windows). */
export function commandLine(parts: string[], osName: OS = OS_NAME): string {
  return parts.map(p => osName === 'windows' ? (/^[\w.:\\/-]+$/.test(p) ? p : `"${p.replace(/"/g, '""')}"`) : (/^[\w.:/-]+$/.test(p) ? p : shQuote(p))).join(' ')
}

/** Clears environment variables for one terminal command, in that terminal's own syntax. */
export function withoutEnv(names: string[], command: string, osName: OS = OS_NAME): string {
  return osName === 'windows' ? `${names.map(n => `set "${n}="`).join(' && ')} && ${command}` : `unset ${names.join(' ')}; ${command}`
}

/**
 * Opens a terminal window running `command` (sign-ins and installers that need someone at the keyboard).
 * Returns false when no terminal could be opened, so the caller can show the command instead.
 */
export function openTerminal(command: string, envPath = searchPath()): boolean {
  try {
    if (OS_NAME === 'mac') {
      const apple = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
      const script = `tell application "Terminal"\n  activate\n  do script ${apple(`export PATH=${shQuote(envPath)}; ${command}`)}\nend tell`
      spawn('osascript', ['-e', script], { stdio: 'ignore', detached: true }).unref()
      return true
    }
    if (OS_NAME === 'windows') {
      // A new console window that stays open after the command, with Kinomend's PATH.
      spawn('cmd.exe', ['/d', '/c', 'start', '"Kinomend"', 'cmd.exe', '/k', `set "PATH=${envPath}" && ${command}`], {
        stdio: 'ignore', detached: true, windowsVerbatimArguments: true,
      }).unref()
      return true
    }
    const inner = `export PATH=${shQuote(envPath)}; ${command}; echo; echo 'You can close this window.'; exec "\${SHELL:-sh}"`
    const terminals: [string, string[]][] = [
      ['x-terminal-emulator', ['-e', 'sh', '-c', inner]], ['gnome-terminal', ['--', 'sh', '-c', inner]],
      ['konsole', ['-e', 'sh', '-c', inner]], ['xfce4-terminal', ['-x', 'sh', '-c', inner]], ['xterm', ['-e', 'sh', '-c', inner]],
    ]
    for (const [bin, args] of terminals) {
      const file = findProgram(bin)
      if (file) { spawn(file, args, { stdio: 'ignore', detached: true }).unref(); return true }
    }
    return false
  } catch (e) {
    console.error('[platform] couldn’t open a terminal:', e)
    return false
  }
}

/** The background service that keeps Kinomend running, as each system names it (new installs). */
export const SERVICE = { mac: 'com.kinomend.app', linux: 'kinomend.service', windows: APP_NAME } as const

/**
 * The commands that start the background service now, to try in order: the new name, then the name installs from
 * before the rename registered (updates don't re-register it). Starting one that's already running is harmless.
 */
export function startServiceCommands(osName: OS = OS_NAME, uid = process.getuid?.() ?? 501): [string, string[]][] {
  return [SERVICE, LEGACY.service].map((names): [string, string[]] => osName === 'mac' ? ['launchctl', ['kickstart', `gui/${uid}/${names.mac}`]]
    : osName === 'windows' ? ['schtasks', ['/Run', '/TN', names.windows]]
    : ['systemctl', ['--user', 'start', names.linux]])
}

/**
 * Starts a program the way `spawn` does, but also works for the .cmd launchers npm installs on Windows
 * (which Node won't start directly), quoting each argument safely.
 */
export function startProgram(file: string, args: string[], options: SpawnOptionsWithoutStdio = {}): ChildProcessWithoutNullStreams {
  return crossSpawn(file, args, options) as ChildProcessWithoutNullStreams
}

/** Starts a program that carries on by itself after this process ends (no output kept), on every system. */
export function startDetached(file: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): void {
  crossSpawn(file, args, { ...options, detached: true, stdio: 'ignore', windowsHide: true }).unref()
}

export type ProgramError =Error & { code?: number | string | null; stdout?: string; stderr?: string; killed?: boolean }

/** Runs a program to the end and returns what it printed, like a promisified execFile, on every system. */
export function runProgram(file: string, args: string[], options: { env?: NodeJS.ProcessEnv; cwd?: string; timeout?: number; maxBuffer?: number } = {}): Promise<{ stdout: string; stderr: string }> {
  const max = options.maxBuffer ?? 8 * 1024 * 1024
  return new Promise((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams
    try { child = startProgram(file, args, { env: options.env, cwd: options.cwd }) } catch (e) { reject(e); return }
    let stdout = '', stderr = '', killed = false
    child.stdout.on('data', (b: Buffer) => { if (stdout.length < max) stdout += b.toString() })
    child.stderr.on('data', (b: Buffer) => { if (stderr.length < max) stderr += b.toString() })
    const timer = options.timeout ? setTimeout(() => { killed = true; child.kill() }, options.timeout) : null
    child.on('error', e => { if (timer) clearTimeout(timer); reject(Object.assign(e, { stdout, stderr })) })
    child.on('close', code => {
      if (timer) clearTimeout(timer)
      if (code === 0 && !killed) return resolve({ stdout, stderr })
      const why = killed ? `timed out after ${options.timeout} ms` : `exited with code ${code}`
      reject(Object.assign(new Error(`${path.basename(file)} ${why}${stderr.trim() ? `: ${stderr.trim().split('\n').pop()}` : ''}`), { code, stdout, stderr, killed }) as ProgramError)
    })
  })
}
