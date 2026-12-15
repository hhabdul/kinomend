import 'server-only'
import { execFile } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { findProgram } from '../platform'

/**
 * The operating system's own sandbox for Blender running a scene script the writer wrote. The script guard and the
 * restricted runner are the first two layers; this is the third, and a 3D scene never runs without it:
 *   macOS    sandbox-exec (built in): no network, writes only in the shot's folder, no other program, and reads only
 *            the system's own folders, Blender, the kit and the shot's folder (no home, other disks, /tmp or /Users/Shared).
 *   Linux    bubblewrap: no network (its own namespaces), only the system's program folders read-only (no home,
 *            /var, /run or /tmp of the computer, so no one's files and no local sockets), writes only in the shot's folder.
 *   Windows  an AppContainer (built in, through PowerShell): no network capability, files only where granted (Blender,
 *            the kit, the shot's folder), in a job that allows no second process and dies with the studio.
 * When the tool is missing, the person is told what's missing and how to add it.
 */

const run = promisify(execFile)

export type SandboxKind = 'seatbelt' | 'bubblewrap' | 'appcontainer'
export type SandboxNeed =
  | { ok: true; kind: SandboxKind; tool: string }
  | { ok: false; kind: SandboxKind | null; why: string; fix: string | null }

/** What the sandbox must let Blender see and write. Every path is real (symlinks resolved). */
export type SandboxPaths = {
  blender: string
  args: string[]
  /** The shot's own folder: the only place Blender may write. */
  dir: string
  /** Folders Blender reads: its own install and the scene kit. */
  reads: string[]
  /** The home folder: Blender may not sit loose in it (the caller checks), and nothing in it is readable but `reads`. */
  home: string | null
}

export type Launch = { cmd: string; argv: string[]; files: { path: string; content: string }[] }

/** The helper that starts Blender in an AppContainer on Windows. */
export const APPCONTAINER_HELPER = path.join(process.cwd(), 'src/lib/server/films/scene3d/appcontainer.ps1')

/**
 * The parts of macOS any program reads to start and draw: the system itself, its libraries and fonts, the dyld cache,
 * time zones and devices. Nothing here holds a person's files: /Users, /Volumes, /tmp, /private/var/folders (every
 * app's temporary and cache files) and /Library's other folders (apps' shared data) stay closed.
 */
export const MAC_SYSTEM_READS = ['/System', '/usr/lib', '/usr/share', '/Library/Fonts', '/Library/Apple', '/private/etc', '/private/var/db/timezone', '/private/var/db/dyld', '/dev']

/**
 * macOS sandbox for Blender: no network, writes only inside the shot's folder, starts no program but Blender itself
 * (so nothing can ask another app to fetch or write for it), and with `reads`, reading closed everywhere but the
 * system's own folders and those paths. Looking a path up (its size, whether it exists) stays open: programs resolve
 * their own paths through folders they can't read.
 */
export function sandboxProfile(dir: string, programs: string[], reads?: string[]) {
  const q = (p: string) => JSON.stringify(p)
  return [
    '(version 1)',
    '(allow default)',
    ...(reads ? ['(deny file-read*)', '(allow file-read-metadata)', `(allow file-read* (literal "/") ${[...MAC_SYSTEM_READS, ...reads].map(p => `(subpath ${q(p)})`).join(' ')})`] : []),
    '(deny network*)',
    '(deny file-write*)',
    `(allow file-write* (subpath ${q(dir)}) (literal "/dev/null") (literal "/dev/dtracehelper") (regex #"^/dev/tty"))`,
    '(deny process-exec*)',
    // Blender needs LaunchServices to start, so it can't be cut off here; without exec, a scene still can't run `open`.
    ...programs.map(p => `(allow process-exec* (literal ${q(p)}))`),
  ].join('\n')
}

/**
 * The only parts of a Linux system the sandbox shows, read-only: programs, libraries, settings, and /sys for the
 * graphics driver to find the GPU. Home folders, /var, /run, /srv, /mnt and /media aren't there at all, so neither
 * are people's files or local sockets (D-Bus, Docker), which a separate network namespace doesn't cover.
 */
const LINUX_SYSTEM = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/etc', '/opt', '/sys', '/nix/store', '/gnu/store']
/** The graphics devices Blender needs for EEVEE (any that exist are passed through; nothing else in /dev is). */
const LINUX_GPU = ['/dev/dri', '/dev/nvidia0', '/dev/nvidiactl', '/dev/nvidia-modeset', '/dev/nvidia-uvm', '/dev/nvidia-uvm-tools']

/** What a path is on this system: a folder, a link (and where to), or nothing. */
export type PathKind = (p: string) => { dir: true } | { link: string } | null

const pathKind: PathKind = p => {
  try {
    const st = lstatSync(p)
    return st.isSymbolicLink() ? { link: readlinkSync(p) } : st.isDirectory() || st.isCharacterDevice() ? { dir: true } : null
  } catch { return null }
}

/**
 * bubblewrap's arguments: new namespaces for everything (so no network), an empty root with only the system's
 * program folders read-only (links such as /bin -> usr/bin kept as links), a private /dev, /proc and /tmp, the GPU,
 * then Blender's folders read-only and the shot's folder writable.
 */
export function bubblewrapArgs(p: SandboxPaths, kind: PathKind = pathKind): string[] {
  const system = LINUX_SYSTEM.flatMap(d => {
    const k = kind(d)
    return !k ? [] : 'link' in k ? ['--symlink', k.link, d] : ['--ro-bind', d, d]
  })
  return [
    '--die-with-parent', '--new-session', '--unshare-all',
    ...system,
    '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--tmpfs', '/run', '--dir', '/var/tmp',
    ...LINUX_GPU.filter(d => kind(d)).flatMap(d => ['--dev-bind', d, d]),
    ...p.reads.flatMap(d => ['--ro-bind', d, d]),
    '--bind', p.dir, p.dir,
    '--chdir', p.dir,
    '--', p.blender, ...p.args,
  ]
}

/** One Windows command line from separate arguments, quoted the way Windows programs read them back. */
export function windowsCommandLine(args: string[]): string {
  return args.map(a => {
    if (a && !/[\s"]/.test(a)) return a
    // Backslashes are literal unless they come before a quote; double those, and the ones before the closing quote.
    return `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
  }).join(' ')
}

/** How to start Blender in the sandbox, and any file the sandbox needs written first (into the shot's folder). */
export function sandboxLaunch(kind: SandboxKind, tool: string, p: SandboxPaths, paths?: PathKind): Launch {
  if (kind === 'seatbelt') {
    const profile = path.join(p.dir, 'sandbox.sb')
    return { cmd: tool, argv: ['-f', profile, p.blender, ...p.args], files: [{ path: profile, content: sandboxProfile(p.dir, [p.blender], [...p.reads, p.dir]) }] }
  }
  if (kind === 'bubblewrap') return { cmd: tool, argv: bubblewrapArgs(p, paths), files: [] }
  const job = path.join(p.dir, 'sandbox.json')
  const content = JSON.stringify({ exe: p.blender, commandLine: windowsCommandLine([p.blender, ...p.args]), cwd: p.dir, read: p.reads, write: [p.dir] })
  return { cmd: tool, argv: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', APPCONTAINER_HELPER, '-Job', job], files: [{ path: job, content }] }
}

/**
 * The command that lets bubblewrap make sandboxes where AppArmor restricts them (Ubuntu 23.10 and later): a profile
 * for bubblewrap alone that allows user namespaces, the way Ubuntu ships profiles for apps that need them. Its name
 * says who added it, so it's easy to find and remove. Null for a bubblewrap path that can't go in a profile as is.
 */
export function appArmorAllow(tool: string): string | null {
  if (!/^\/[\w/.+-]+$/.test(tool)) return null
  const file = '/etc/apparmor.d/kinomend-bwrap'
  const profile = `abi <abi/4.0>,\\ninclude <tunables/global>\\nprofile kinomend-bwrap ${tool} flags=(unconfined) {\\n  userns,\\n}\\n`
  return `sudo sh -c "printf '${profile}' > ${file} && apparmor_parser -r ${file}"`
}

/** The command that installs bubblewrap on this Linux, read from /etc/os-release. */
export function bubblewrapInstall(osRelease: string): string | null {
  const ids = [...osRelease.matchAll(/^(?:ID|ID_LIKE)="?([^"\n]*)"?$/gm)].flatMap(m => m[1].toLowerCase().split(/\s+/))
  if (ids.some(i => ['debian', 'ubuntu', 'linuxmint', 'pop'].includes(i))) return 'sudo apt install bubblewrap'
  if (ids.some(i => ['fedora', 'rhel', 'centos', 'rocky', 'almalinux'].includes(i))) return 'sudo dnf install bubblewrap'
  if (ids.some(i => ['arch', 'manjaro', 'endeavouros'].includes(i))) return 'sudo pacman -S bubblewrap'
  if (ids.some(i => i.startsWith('opensuse') || i === 'suse')) return 'sudo zypper install bubblewrap'
  if (ids.includes('alpine')) return 'sudo apk add bubblewrap'
  if (ids.includes('void')) return 'sudo xbps-install bubblewrap'
  if (ids.includes('nixos')) return 'nix-env -iA nixos.bubblewrap'
  return null
}

const WHY = {
  seatbelt: 'The 3D scenes run Blender in macOS’s sandbox, and it isn’t on this Mac (sandbox-exec is missing).',
  bubblewrap: 'The 3D scenes need bubblewrap, which seals Blender off from your files and the internet. It isn’t on this computer.',
  appcontainer: 'The 3D scenes run Blender in a Windows sandbox (an AppContainer), which needs Windows 10 or newer with PowerShell.',
}

type Look = { platform: NodeJS.Platform; which: (name: string) => string | null; exists: (p: string) => boolean; osRelease: () => string; usernsLocked: () => boolean; windowsBuild: () => number; probe: (cmd: string, argv: string[]) => Promise<string | null> }

const defaults: Look = {
  platform: process.platform,
  which: name => findProgram(name),
  exists: existsSync,
  osRelease: () => { try { return readFileSync('/etc/os-release', 'utf8') } catch { return '' } },
  // Ubuntu 23.10 and later: AppArmor keeps sandboxes (user namespaces) to programs that have their own profile.
  usernsLocked: () => { try { return readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim() === '1' } catch { return false } },
  windowsBuild: () => Number(os.release().split('.')[2] ?? 0),
  probe: async (cmd, argv) => {
    try { await run(cmd, argv, { timeout: 60_000, env: { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, TEMP: os.tmpdir(), TMP: os.tmpdir() } }); return null }
    catch (e) { const err = e as Error & { stderr?: string }; return (err.stderr || err.message).trim().split('\n').slice(-2).join(' ').slice(0, 300) }
  },
}

/** Looks for this system's sandbox and checks it really starts a sealed program. Parts of `look` stand in for tests. */
export async function lookForSandbox(look: Partial<Look> = {}): Promise<SandboxNeed> {
  const l = { ...defaults, ...look }
  if (l.platform === 'darwin') {
    const tool = '/usr/bin/sandbox-exec'
    if (!l.exists(tool)) return { ok: false, kind: 'seatbelt', why: WHY.seatbelt, fix: null }
    const problem = await l.probe(tool, ['-p', '(version 1)(allow default)(deny network*)', '/usr/bin/true'])
    return problem ? { ok: false, kind: 'seatbelt', why: `macOS’s sandbox couldn’t start: ${problem}`, fix: null } : { ok: true, kind: 'seatbelt', tool }
  }
  if (l.platform === 'linux') {
    const tool = l.which('bwrap')
    if (!tool) return { ok: false, kind: 'bubblewrap', why: WHY.bubblewrap, fix: bubblewrapInstall(l.osRelease()) ?? 'Install the bubblewrap package with your software manager.' }
    // The same sandbox a scene gets, around a program that does nothing.
    const problem = await l.probe(tool, bubblewrapArgs({ blender: '/usr/bin/true', args: [], dir: os.tmpdir(), reads: [], home: null }))
    if (!problem) return { ok: true, kind: 'bubblewrap', tool }
    const allow = l.usernsLocked() ? appArmorAllow(tool) : null
    if (allow) return { ok: false, kind: 'bubblewrap', why: 'Ubuntu stops bubblewrap from making the sandbox the 3D scenes run in. This command allows it for bubblewrap only.', fix: allow }
    return { ok: false, kind: 'bubblewrap', why: `bubblewrap is on this computer but couldn’t start a sandbox: ${problem}`, fix: 'Your system may block unprivileged sandboxes (user namespaces). Allow them for bubblewrap, or install your distribution’s own bubblewrap package, which is set up for this.' }
  }
  if (l.platform === 'win32') {
    const tool = path.join(process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    if (l.windowsBuild() < 10240 || !l.exists(tool)) return { ok: false, kind: 'appcontainer', why: WHY.appcontainer, fix: 'Update Windows, or make 3D films on another computer.' }
    const problem = await l.probe(tool, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', APPCONTAINER_HELPER, '-Check'])
    return problem
      ? { ok: false, kind: 'appcontainer', why: `The Windows sandbox for 3D scenes didn’t start: ${problem}`, fix: 'Check that PowerShell isn’t blocked on this PC, then look again.' }
      : { ok: true, kind: 'appcontainer', tool }
  }
  return { ok: false, kind: null, why: 'The 3D scenes need a sandbox for Blender, and Kinomend doesn’t have one for this system.', fix: null }
}

const cache = globalThis as unknown as { __sandbox3d?: { at: number; need: Promise<SandboxNeed> } }

/**
 * This computer's sandbox, checked by really starting it. A missing one is looked for again after a minute and a
 * working one after ten (at once with `fresh`), so an install, or a tool that stopped working, is noticed.
 */
export async function findSandbox(fresh = false): Promise<SandboxNeed> {
  const c = cache.__sandbox3d
  if (!fresh && c) {
    const n = await c.need
    if (Date.now() - c.at < (n.ok ? 10 : 1) * 60_000) return n
  }
  const need = lookForSandbox()
  cache.__sandbox3d = { at: Date.now(), need }
  return need
}

/** A fix that is a command to type (rather than a sentence). */
export const isCommand = (fix: string) => /^(sudo|nix-env) /.test(fix)

/** In one or two sentences for the person: what's missing and what to do. */
export const sandboxWords = (n: Extract<SandboxNeed, { ok: false }>) => {
  if (!n.fix) return n.why
  if (!isCommand(n.fix)) return `${n.why} ${n.fix}`
  const install = /^(sudo (apt|dnf|pacman|zypper|apk|xbps-install) |nix-env )/.test(n.fix)
  return `${n.why} ${install ? 'Install it in a terminal with' : 'Run it in a terminal'}: ${n.fix}`
}
