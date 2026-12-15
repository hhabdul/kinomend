import 'server-only'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { cleanText } from '../editor/model'
import { drawFillPortable, drawTextPortable, PORTABLE_CARD_VERSION } from './cardsPortable'
import { USE_APPLE } from './platform'
import type { FillSpec, TextSpec } from '../editor/pieces'
import { DATA_DIR, MEDIA_DIR } from './store'

const run = promisify(execFile)
const g = globalThis as unknown as { __cardTool?: { hash: string; bin: Promise<string> }; __cards?: Map<string, Promise<string>> }
const SOURCE = path.join(process.cwd(), 'native', 'card.swift')
const fail = (message: string, status = 500) => Object.assign(new Error(message), { status })

/** Compiles native/card.swift once, keyed by its contents so edits rebuild it. */
/** A fingerprint of the drawing code, so pictures drawn by an older version aren't reused. */
async function toolHash() {
  if (!USE_APPLE) return PORTABLE_CARD_VERSION
  return createHash('sha1').update(await fs.readFile(SOURCE)).digest('hex').slice(0, 10)
}

async function cardTool(): Promise<string> {
  const hash = await toolHash()
  if (g.__cardTool?.hash === hash) return g.__cardTool.bin
  const tool = (async () => {
    const bin = path.join(DATA_DIR, 'bin', `card-${hash}`)
    if (await fs.stat(bin).then(s => s.size > 0, () => false)) return bin
    await fs.mkdir(path.dirname(bin), { recursive: true })
    try {
      await run('swiftc', ['-O', SOURCE, '-o', `${bin}.part`], { timeout: 5 * 60_000 })
      await fs.rename(`${bin}.part`, bin)
    } catch (e) {
      await fs.rm(`${bin}.part`, { force: true })
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw fail('Drawing words needs Apple’s command line tools. Install them with: xcode-select --install')
      throw fail(`Couldn’t build the type tool: ${String((e as { stderr?: string }).stderr || (e as Error).message).trim().split('\n').pop()}`)
    }
    return bin
  })()
  g.__cardTool = { hash, bin: tool }
  tool.catch(() => { if (g.__cardTool?.bin === tool) g.__cardTool = undefined })
  return tool
}

/**
 * The picture for a piece's words or colour, as a library URL. The same words in the same style are
 * drawn once and reused (the file name is the fingerprint of the style and of the drawing code).
 */
export async function cardUrl(job: { text: TextSpec } | { fill: FillSpec }): Promise<string> {
  const spec = 'text' in job ? { text: cleanText(job.text) } : { fill: job.fill }
  const key = createHash('sha1').update(`${await toolHash()}:${JSON.stringify(spec)}`).digest('hex').slice(0, 20)
  const cache = (g.__cards ??= new Map())
  if (!cache.has(key)) {
    const p = (async () => {
      const dir = path.join(MEDIA_DIR, 'cards')
      const out = path.join(dir, `${key}.png`)
      if (await fs.stat(out).then(s => s.size > 0, () => false)) return `/api/media/cards/${key}.png`
      await fs.mkdir(dir, { recursive: true })
      if (!USE_APPLE) {
        // Windows and Linux: drawn with sharp's type engine.
        const drawn = 'text' in job ? await drawTextPortable(cleanText(job.text)) : await drawFillPortable(job.fill)
        await fs.writeFile(`${out}.part.png`, drawn.png)
        await fs.rename(`${out}.part.png`, out)
        return `/api/media/cards/${key}.png`
      }
      const bin = await cardTool()
      await new Promise<void>((resolve, reject) => {
        const proc = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] })
        let err = ''
        proc.stderr.on('data', b => { err += b })
        proc.on('error', reject)
        proc.on('close', code => (code === 0 ? resolve() : reject(fail(`The words couldn’t be drawn${err ? `: ${err.trim()}` : '.'}`))))
        proc.stdin.end(JSON.stringify({ ...spec, out: `${out}.part.png` }))
      })
      await fs.rename(`${out}.part.png`, out)
      return `/api/media/cards/${key}.png`
    })()
    cache.set(key, p)
    p.catch(() => cache.delete(key))
  }
  return cache.get(key)!
}
