import 'server-only'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { FADE, FINISH_ENDPOINT, placeCutout, shownBetween, type FinishSettings } from '../finish'
import type { Job } from '../types'
import { cutoutPortable } from './cutoutPortable'
import { missingProgram, USE_APPLE } from './platform'
import { DATA_DIR, MEDIA_DIR, mediaFile, newId, saveJob } from './store'

const run = promisify(execFile)
const g = globalThis as unknown as { __cutTool?: Promise<string>; __cuts?: Map<string, Promise<Cutout>> }

export type Cutout = { url: string; width: number; height: number }

const SOURCE = path.join(process.cwd(), 'native', 'cutout.swift')

const fail = (message: string, status = 500) => Object.assign(new Error(message), { status })

/** Compiles native/cutout.swift once (about 20 seconds), keyed by its contents so edits rebuild it. */
function cutoutTool(): Promise<string> {
  g.__cutTool ??= (async () => {
    const code = await fs.readFile(SOURCE)
    const bin = path.join(DATA_DIR, 'bin', `cutout-${createHash('sha1').update(code).digest('hex').slice(0, 10)}`)
    if (await fs.stat(bin).then(s => s.size > 0, () => false)) return bin
    await fs.mkdir(path.dirname(bin), { recursive: true })
    try {
      await run('swiftc', ['-O', SOURCE, '-o', `${bin}.part`], { timeout: 5 * 60_000 })
      await fs.rename(`${bin}.part`, bin)
    } catch (e) {
      await fs.rm(`${bin}.part`, { force: true })
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw fail('Cutting out needs Apple’s command line tools. Install them with: xcode-select --install')
      throw fail(`Couldn’t build the cutout tool: ${String((e as { stderr?: string }).stderr || (e as Error).message).trim().split('\n').pop()}`)
    }
    return bin
  })()
  g.__cutTool.catch(() => { g.__cutTool = undefined })
  return g.__cutTool
}

/** The library file behind a /api/media URL, or null for anything else (remote links, paths outside the media folder). */
async function libraryFile(url: string): Promise<string | null> {
  const m = url.match(/^\/api\/media\/(.+)$/)
  if (!m) return null
  const parts = m[1].split('/').map(p => { try { return decodeURIComponent(p) } catch { return '' } })
  if (parts.some(p => !p || p === '..' || p === '.')) return null
  return mediaFile(parts)
}

async function pngSize(file: string): Promise<{ width: number; height: number }> {
  const head = Buffer.alloc(24)
  const fh = await fs.open(file, 'r')
  try { await fh.read(head, 0, 24, 0) } finally { await fh.close() }
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) }
}

/** Cuts the subject out on this computer: Apple's Vision framework on a Mac, a small open model elsewhere. */
async function cutOut(src: string, out: string) {
  if (!USE_APPLE) return cutoutPortable(src, out)
  await run(await cutoutTool(), [src, out], { timeout: 2 * 60_000 })
}

/**
 * The dish cut out of a library photo, as a transparent PNG in media/cutouts. Made on this computer,
 * free and offline. The same photo is only cut out once.
 */
export async function cutout(photoUrl: string): Promise<Cutout> {
  const src = await libraryFile(photoUrl)
  if (!src) throw fail('Choose the photo from your library, or upload it here.', 400)
  const st = await fs.stat(src)
  const key = createHash('sha1').update(`${src}:${st.size}:${st.mtimeMs}`).digest('hex').slice(0, 16)
  const name = `${key}.png`
  const out = path.join(MEDIA_DIR, 'cutouts', name)
  const cuts = (g.__cuts ??= new Map())
  if (!cuts.has(key)) {
    cuts.set(key, (async () => {
      if (!(await fs.stat(out).then(s => s.size > 0, () => false))) {
        await fs.mkdir(path.dirname(out), { recursive: true })
        try {
          await cutOut(src, `${out}.part.png`)
          await fs.rename(`${out}.part.png`, out)
        } catch (e) {
          await fs.rm(`${out}.part.png`, { force: true })
          if ((e as { status?: number }).status) throw e
          const code = (e as { code?: number }).code
          if (code === 5) throw fail('Couldn’t find a dish in that photo. Try one with a clear subject, or a PNG with the background already removed.', 422)
          if (code === 3) throw fail('That photo couldn’t be read. Try a JPG or PNG.', 422)
          throw fail(`Cutting out failed: ${String((e as { stderr?: string }).stderr || (e as Error).message).trim().split('\n').pop()}`)
        }
      }
      return { url: `/api/media/cutouts/${name}`, ...(await pngSize(out)) }
    })().finally(() => cuts.delete(key)))
  }
  return cuts.get(key)!
}

type Probe = { width: number; height: number; duration: number; fps: string }

async function probe(file: string): Promise<Probe> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate:format=duration', '-of', 'json', file])
  const j = JSON.parse(stdout) as { streams?: { width?: number; height?: number; r_frame_rate?: string }[]; format?: { duration?: string } }
  const s = j.streams?.[0]
  const duration = Number(j.format?.duration)
  if (!s?.width || !s.height || !Number.isFinite(duration) || duration <= 0) throw fail('That video couldn’t be read.', 422)
  const fps = /^\d+(\/\d+)?$/.test(s.r_frame_rate ?? '') && s.r_frame_rate !== '0/0' ? s.r_frame_rate! : '30'
  return { width: s.width, height: s.height, duration, fps }
}

const num = (n: number) => n.toFixed(3)

/**
 * Makes the finished video: the generated clip, the real dish on top (exactly where the start frame
 * put it), and the code-drawn name and price. Saved as a new video in the library, H.264 8-bit 4:2:0
 * with faststart so it plays everywhere, LED players included.
 */
export async function finishVideo(job: Job, index: number, settings: FinishSettings, textPng: Buffer | null): Promise<Job> {
  const o = job.outputs[index]
  if (!o || o.kind !== 'video') throw fail('Only videos can be finished.', 400)
  const src = await mediaFile([job.id, o.fileName])
  if (!src) throw fail('That video isn’t in the library any more.', 404)
  if (!settings.lock && !textPng) throw fail('Turn on the real dish, or add a name or price.', 400)
  const started = Date.now()

  const v = await probe(src).catch(e => { if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw fail(missingProgram('ffmpeg')); throw e })
  const cut = settings.lock ? await cutout(settings.lock.photo) : null
  const cutFile = cut ? await libraryFile(cut.url) : null

  const id = newId('j')
  const dir = path.join(MEDIA_DIR, id)
  await fs.mkdir(dir, { recursive: true })
  const textFile = textPng ? path.join(dir, 'text.png') : null
  if (textFile && textPng) await fs.writeFile(textFile, textPng)

  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', src]
  const still = (file: string) => args.push('-loop', '1', '-framerate', v.fps, '-t', num(v.duration), '-i', file)
  const graph: string[] = [`[0:v]format=yuv420p,setsar=1[b0]`]
  let base = 'b0'
  let input = 1
  if (settings.lock && cut && cutFile) {
    still(cutFile)
    const p = placeCutout(v.width, v.height, cut.width, cut.height, settings.lock)
    const w = shownBetween(settings.lock.when, settings.lock.hold, v.duration)
    const fade = settings.lock.when === 'start' ? `,fade=t=out:st=${num(w.off)}:d=${FADE}:alpha=1` : settings.lock.when === 'end' ? `,fade=t=in:st=${num(w.on)}:d=${FADE}:alpha=1` : ''
    graph.push(`[${input}:v]format=rgba,scale=${p.w}:${p.h}:flags=lanczos${fade}[cut]`, `[${base}][cut]overlay=${p.x}:${p.y}:format=auto[b1]`)
    base = 'b1'
    input++
  }
  if (textFile && settings.text) {
    still(textFile)
    const w = shownBetween(settings.text.when, settings.text.hold, v.duration)
    const fade = settings.text.when === 'end' ? `,fade=t=in:st=${num(w.on)}:d=${FADE}:alpha=1` : ''
    graph.push(`[${input}:v]format=rgba,scale=${v.width}:${v.height}${fade}[txt]`, `[${base}][txt]overlay=0:0:format=auto[b2]`)
    base = 'b2'
  }
  graph.push(`[${base}]scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p[v]`)

  const out = path.join(dir, '01.mp4')
  const tmp = `${out}.part.mp4`
  args.push('-filter_complex', graph.join(';'), '-map', '[v]', '-map', '0:a:0?',
    '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '17',
    '-movflags', '+faststart', '-tag:v', 'avc1', '-c:a', 'aac', '-b:a', '192k', '-t', num(v.duration), tmp)
  try {
    await run('ffmpeg', args, { timeout: 15 * 60_000, maxBuffer: 8 * 1024 * 1024 })
    await fs.rename(tmp, out)
  } catch (e) {
    await fs.rm(dir, { recursive: true, force: true })
    const err = e as NodeJS.ErrnoException & { stderr?: string }
    if (err.code === 'ENOENT') throw fail(missingProgram('ffmpeg'))
    throw fail(`ffmpeg couldn’t make the video: ${(err.stderr || err.message).trim().split('\n').pop()}`)
  }
  if (textFile) await fs.rm(textFile, { force: true })

  return saveJob({
    id,
    endpoint: FINISH_ENDPOINT,
    modelTitle: 'Finished video',
    mode: 'video',
    prompt: job.prompt,
    input: { source: `job:${job.id}#${index + 1}`, sourceJob: job.id, sourceIndex: index, settings },
    status: 'done',
    source: 'studio',
    createdAt: started,
    finishedAt: Date.now(),
    estCost: 0,
    outputs: [{ kind: 'video', url: `/api/media/${id}/01.mp4`, contentType: 'video/mp4', width: v.width - (v.width % 2), height: v.height - (v.height % 2), fileName: '01.mp4' }],
  })
}
