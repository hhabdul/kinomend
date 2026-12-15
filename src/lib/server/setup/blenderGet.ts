import 'server-only'
import { createHash } from 'node:crypto'
import { createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { newerVersion, OWN_BLENDER_DIR, ownBlenders } from '../motion/blender'
import { OS_NAME, runProgram, type OS } from '../platform'

/**
 * Blender on Windows and Linux, straight from blender.org: the newest release for this computer, checked against
 * blender.org's own checksum, unpacked into Take One's data folder (no administrator rights needed). Updating
 * installs the new version beside the old one and removes the old one only once the new one starts.
 */

const RELEASES = 'https://download.blender.org/release/'
/** Room for the download and the unpacked copy, with some to spare. */
const NEEDS_BYTES = 3 * 1024 ** 3

export type BlenderRelease = { version: string; file: string; url: string; sha256: string }
type Build = { suffix: string; ext: 'zip' | 'tar.xz' }

/** This computer's build on blender.org, or null when blender.org doesn't make one for it. */
export function blenderBuild(osName: OS = OS_NAME, arch: string = process.arch): Build | null {
  if (osName === 'windows' && (arch === 'x64' || arch === 'arm64')) return { suffix: `windows-${arch}`, ext: 'zip' }
  if (osName === 'linux' && arch === 'x64') return { suffix: 'linux-x64', ext: 'tar.xz' }
  return null
}

const newestFirst = (list: string[]) => [...new Set(list)].sort((a, b) => newerVersion(a, b) ? -1 : newerVersion(b, a) ? 1 : 0)

/** The release folders on blender.org's listing ("Blender5.3/" → "5.3"), newest first. */
export function parseReleaseFolders(html: string): string[] {
  return newestFirst([...html.matchAll(/href="Blender(\d+\.\d+)\/"/g)].map(m => m[1]))
}

/** The versions in one release folder that have a build for this computer, newest first. */
export function parseBuilds(html: string, build: Build): string[] {
  const ext = build.ext.replace('.', '\\.')
  const re = new RegExp(`href="blender-(\\d+\\.\\d+\\.\\d+)-${build.suffix}\\.${ext}"`, 'g')
  return newestFirst([...html.matchAll(re)].map(m => m[1]))
}

/** One file's checksum from a blender-<version>.sha256 list. */
export function parseChecksum(text: string, file: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const [hash, name] = line.trim().split(/\s+\*?/)
    if (name === file && /^[0-9a-f]{64}$/i.test(hash)) return hash.toLowerCase()
  }
  return null
}

async function text(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`blender.org answered ${res.status}`)
  return res.text()
}

/** The newest Blender release blender.org has for this computer, or null when it makes none for it. */
export async function latestBlenderRelease(): Promise<BlenderRelease | null> {
  const build = blenderBuild()
  if (!build) return null
  // The newest folder can briefly have no build for every system, so look a little further back.
  for (const folder of parseReleaseFolders(await text(RELEASES)).slice(0, 3)) {
    const base = `${RELEASES}Blender${folder}/`
    const [version] = parseBuilds(await text(base), build)
    if (!version) continue
    const file = `blender-${version}-${build.suffix}.${build.ext}`
    const sha256 = parseChecksum(await text(`${base}blender-${version}.sha256`), file)
    if (!sha256) throw new Error(`blender.org lists no checksum for ${file}`)
    return { version, file, url: base + file, sha256 }
  }
  return null
}

const mb = (n: number) => Math.round(n / 1024 ** 2)

async function freeBytes(dir: string): Promise<number | null> {
  try { const s = await fs.statfs(dir); return s.bavail * s.bsize } catch { return null }
}

/**
 * Downloads, checks and unpacks `release` into data/tools/blender/<version>, reporting progress through `say`.
 * Returns the new Blender's path. Older copies Take One installed are removed once the new one starts.
 */
export async function installBlenderRelease(release: BlenderRelease, say: (line: string) => void, signal?: AbortSignal): Promise<string> {
  const root = OWN_BLENDER_DIR
  const downloads = path.join(root, '.download')
  await fs.mkdir(downloads, { recursive: true })
  const free = await freeBytes(root)
  if (free !== null && free < NEEDS_BYTES) throw new Error(`Blender needs about 3 GB free to install, and there’s ${(free / 1024 ** 3).toFixed(1)} GB. Free up some space, then try again.`)

  const archive = path.join(downloads, release.file)
  const part = `${archive}.part`
  try {
    const res = await fetch(release.url, { signal: signal ?? AbortSignal.timeout(60 * 60_000) })
    if (!res.ok || !res.body) throw new Error(`blender.org answered ${res.status}`)
    const total = Number(res.headers.get('content-length')) || 0
    const hash = createHash('sha256')
    let got = 0, shown = 0
    const count = new Transform({
      transform(chunk: Buffer, _enc, done) {
        hash.update(chunk)
        got += chunk.length
        if (got - shown > 8 * 1024 ** 2 || got === total) {
          shown = got
          say(total ? `Downloading Blender ${release.version}: ${mb(got)} of ${mb(total)} MB` : `Downloading Blender ${release.version}: ${mb(got)} MB`)
        }
        done(null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(res.body as WebReadableStream<Uint8Array>), count, createWriteStream(part))
    if (hash.digest('hex') !== release.sha256) throw new Error('the download didn’t match blender.org’s checksum')
    await fs.rename(part, archive)
  } catch (e) {
    await fs.rm(part, { force: true })
    throw new Error(`Blender didn’t download (${(e as Error).message}). Check the internet connection and try again.`)
  }

  const target = path.join(root, release.version)
  const unpacking = `${target}.part`
  await fs.rm(unpacking, { recursive: true, force: true })
  await fs.mkdir(unpacking, { recursive: true })
  try {
    say(`Unpacking Blender ${release.version}`)
    // tar unpacks both: .tar.xz on Linux, and .zip with the tar that ships with Windows 10 and 11.
    await runProgram('tar', ['-xf', archive, '-C', unpacking], { timeout: 20 * 60_000 })
    await fs.rm(target, { recursive: true, force: true })
    await fs.rename(unpacking, target)
  } catch (e) {
    await fs.rm(unpacking, { recursive: true, force: true })
    throw new Error(`Blender didn’t unpack (${(e as Error).message.split('\n')[0]}). Free up some space and try again.`)
  } finally {
    await fs.rm(archive, { force: true })
  }

  const [bin] = ownBlenders().filter(b => b.startsWith(target + path.sep))
  if (!bin) throw new Error('Blender unpacked, but its program wasn’t where blender.org puts it.')
  say(`Checking Blender ${release.version}`)
  try {
    await runProgram(bin, ['--version'], { timeout: 60_000 })
  } catch (e) {
    await fs.rm(target, { recursive: true, force: true })
    const help = missingLibraryHelp((e as Error).message)
    throw new Error(help ?? `Blender ${release.version} installed but wouldn’t start (${(e as Error).message.split('\n')[0]}).`)
  }
  // The new one works: older copies Take One installed can go. One still running (Windows keeps its files locked)
  // stays until the next update; the newest copy is the one used either way.
  for (const old of await fs.readdir(root).catch(() => [] as string[])) {
    if (old === release.version || old.startsWith('.')) continue
    await fs.rm(path.join(root, old), { recursive: true, force: true })
      .catch(e => console.warn(`[setup] couldn’t remove the older Blender in ${old} yet:`, (e as Error).message))
  }
  return bin
}

/** The libraries Blender needs to render without a window, as install.sh installs them. */
const LINUX_LIBRARIES = {
  apt: 'sudo apt install libgl1 libegl1 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 libsm6 libx11-6',
  dnf: 'sudo dnf install mesa-libGL mesa-libEGL libXi libXxf86vm libXfixes libXrender libxkbcommon libSM libX11',
}

/** What to do when Blender won't start on Linux because a system library is missing, or null for any other reason. */
export function missingLibraryHelp(message: string): string | null {
  const lib = /error while loading shared libraries: ([^\s:]+)/.exec(message)?.[1]
  if (!lib) return null
  return `Blender needs ${lib}, which isn’t installed on this computer. Install Blender’s libraries with `
    + `“${LINUX_LIBRARIES.apt}” (Ubuntu, Debian) or “${LINUX_LIBRARIES.dnf}” (Fedora), then try again.`
}

/** Whether a Blender path is one Take One installed (so Take One can update it). */
export const isOwnBlender = (bin: string | null) => !!bin && path.resolve(bin).startsWith(path.resolve(OWN_BLENDER_DIR) + path.sep)
