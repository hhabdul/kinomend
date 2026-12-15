import 'server-only'
import { createHash } from 'node:crypto'
import { createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { findProgram, runProgram, searchDirs, type ProgramError } from './platform'
import { DATA_DIR } from './store'

/**
 * Background cut-out on Windows and Linux: a small open model (silueta, from the U²-Net family) run with ONNX Runtime.
 * Neither ships with Kinomend. Both are fetched into data/tools/cutout the first time someone cuts out a photo,
 * and only this computer's own runtime files are kept (about 90 to 130 MB with the model).
 */

const ENGINE_DIR = path.join(DATA_DIR, 'tools', 'cutout')
const RUNTIME = 'onnxruntime-node@^1.31.1'
const MODEL = {
  url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/silueta.onnx',
  file: path.join(ENGINE_DIR, 'silueta.onnx'),
  sha256: '75da6c8d2f8096ec743d071951be73b4a8bc7b3e51d9a6625d63644f90ffeedb',
}
const SCRIPT = path.join(process.cwd(), 'scripts', 'cutout.mjs')

const fail = (message: string, status = 500) => Object.assign(new Error(message), { status })
const g = globalThis as unknown as { __cutEngine?: Promise<void> }

const exists = (p: string) => fs.stat(p).then(s => s.size > 0, () => false)

async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of (await fs.open(file)).createReadStream()) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** ONNX Runtime ships every system's files in one package; keep only this computer's. */
async function keepOnlyThisSystem(pkg: string) {
  const bin = path.join(pkg, 'bin')
  for (const napi of await fs.readdir(bin).catch(() => [] as string[])) {
    for (const platform of await fs.readdir(path.join(bin, napi)).catch(() => [] as string[])) {
      const dir = path.join(bin, napi, platform)
      if (platform !== process.platform) { await fs.rm(dir, { recursive: true, force: true }); continue }
      for (const arch of await fs.readdir(dir).catch(() => [] as string[])) {
        if (arch !== process.arch) await fs.rm(path.join(dir, arch), { recursive: true, force: true })
      }
    }
  }
}

async function installRuntime() {
  const pkg = path.join(ENGINE_DIR, 'node_modules', 'onnxruntime-node')
  if (await exists(path.join(pkg, 'package.json'))) return
  const npm = findProgram('npm', searchDirs([path.dirname(process.execPath)]))
  if (!npm) throw fail('Cutting out needs npm, which comes with Node.js. Reinstall Node.js from nodejs.org, then try again.')
  console.log('[cutout] fetching the cut-out engine (one time)')
  try {
    // --ignore-scripts: the package's own install step only adds optional GPU files.
    await runProgram(npm, ['install', '--prefix', ENGINE_DIR, '--no-save', '--no-package-lock', '--ignore-scripts', '--no-audit', '--no-fund', RUNTIME], {
      timeout: 15 * 60_000, env: process.env,
    })
  } catch (e) {
    await fs.rm(path.join(ENGINE_DIR, 'node_modules'), { recursive: true, force: true })
    throw fail(`Couldn’t fetch the cut-out engine. Check the internet connection and try again. (${(e as Error).message.split('\n')[0]})`)
  }
  await keepOnlyThisSystem(pkg)
}

async function installModel() {
  if (await exists(MODEL.file) && await sha256(MODEL.file) === MODEL.sha256) return
  const part = `${MODEL.file}.part`
  try {
    const res = await fetch(MODEL.url, { signal: AbortSignal.timeout(15 * 60_000) })
    if (!res.ok || !res.body) throw new Error(`download answered ${res.status}`)
    await pipeline(Readable.fromWeb(res.body as WebReadableStream<Uint8Array>), createWriteStream(part))
    if (await sha256(part) !== MODEL.sha256) throw new Error('the download didn’t match the expected file')
    await fs.rename(part, MODEL.file)
  } catch (e) {
    await fs.rm(part, { force: true })
    throw fail(`Couldn’t fetch the cut-out model. Check the internet connection and try again. (${(e as Error).message})`)
  }
}

/** Fetches the engine and model once; later calls return at once. */
function ensureEngine(): Promise<void> {
  g.__cutEngine ??= (async () => {
    await fs.mkdir(ENGINE_DIR, { recursive: true })
    await installRuntime()
    await installModel()
  })()
  g.__cutEngine.catch(() => { g.__cutEngine = undefined })
  return g.__cutEngine
}

/** Cuts the subject out of `src` into `out` (a PNG). Same exit codes as the Mac tool: 3 unreadable, 5 no subject. */
export async function cutoutPortable(src: string, out: string): Promise<void> {
  await ensureEngine()
  try {
    await runProgram(process.execPath, [SCRIPT, ENGINE_DIR, MODEL.file, src, out], { timeout: 2 * 60_000, env: process.env })
  } catch (e) {
    const err = e as ProgramError
    throw Object.assign(new Error(err.stderr?.trim().split('\n').pop() || err.message), { code: err.code, stderr: err.stderr })
  }
}
