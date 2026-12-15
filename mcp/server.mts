/**
 * Kinomend for Claude: an MCP server that lets Claude run the studio end to end.
 *
 * Claude can browse every model with live prices (fal, Higgsfield and OpenRouter), read each model's
 * exact settings, estimate cost, generate images, video and audio, look at the results
 * (images are returned inline; videos as a strip of frames), edit, animate, upscale, and
 * organise the library. Everything goes through the running studio's local API, so the
 * studio's daily spending limit and history apply to Claude too, and Claude's work shows
 * up in the studio tagged "Claude".
 *
 * Run: npm run mcp   (stdio). Starts the studio itself if it isn't running.
 */
import { execFile } from 'node:child_process'
import { existsSync, promises as fs, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import sharp from 'sharp'
import { z } from 'zod'
import { clipAt, clipLength, projectLength, starts, timecode, type Project, type Stack, type Take } from '../src/lib/editor/model'
import { ALIGNS, LAYOUTS, PRESETS, BLENDS, FONTS, onScreen, pieceEnd, pieceName, type Brand } from '../src/lib/editor/pieces'
import { CHORD_SOUNDS, DRUM_PARTS, KEYS, PROGRESSIONS, SOUND_EFFECTS, STEPS, STYLES, styleSpec, type BeatSpec, type StyleId } from '../src/lib/audio/synth'

const LAYOUT_IDS = LAYOUTS.map(l => l.id) as [string, ...string[]]
const PRESET_IDS = PRESETS.map(x => x.id) as [string, ...string[]]
const ALIGN_IDS = ALIGNS.map(x => x.id) as [string, ...string[]]
const FONT_IDS = FONTS.map(x => x.id) as [string, ...string[]]
import { actionMoves, blenderGuidance } from '../src/lib/blender-guide'
import { listReferences, listSkills, planFor, readReference, readSkill } from '../src/lib/server/blenderSkills'
import { PROVIDER_LABEL, providerOfId, sameModelOn } from '../src/lib/featured'
import { planAllowance } from '../src/lib/plan'
import { ACTIONS, drawnBy, stageLabel, type MotionAbilities, type PublicActionShot } from '../src/lib/motion'
import { STUDIO_PATH } from '../src/lib/studio-paths'
import type { BlenderSetup, CodexLimits } from '../src/lib/types'
import { OS_NAME, startDetached, startServiceCommands } from '../src/lib/server/platform'
import { APP_NAME, APP_SLUG, brandEnv, CONFIG_FILE, LEGACY } from '../src/lib/brand'

const run = promisify(execFile)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// The Blender Skills pack is found from here, not from whatever folder the AI client started this server in.
process.env.KINOMEND_ROOT ??= ROOT
/**
 * An installed copy (from install.sh) keeps its address and data folder in kinomend.json beside the app, or in the
 * older settings file (LEGACY.config) for installs made by older versions.
 */
const INSTALL = ((): { url?: string; data?: string } => {
  for (const name of [CONFIG_FILE, LEGACY.config]) {
    const file = path.join(ROOT, '..', name)
    let text: string
    try { text = readFileSync(file, 'utf8') } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw new Error(`Couldn't read ${file}: ${(e as Error).message}. Run the installer again to repair it.`)
    }
    // A broken settings file must not quietly point the AI at another library.
    try { return JSON.parse(text) as { url?: string; data?: string } } catch (e) {
      throw new Error(`${file} isn't valid JSON (${(e as Error).message}). Run the installer again to repair it.`)
    }
  }
  return {}
})()
const STUDIO = (process.env.STUDIO_URL ?? INSTALL.url ?? 'http://127.0.0.1:3777').replace(/\/$/, '')
const DATA = process.env.STUDIO_DATA_DIR ?? INSTALL.data ?? path.join(ROOT, 'data')
const MEDIA = path.join(DATA, 'media')
const DEFAULT_MAX_COST = Number(brandEnv('MAX_COST_USD') ?? 3)
/** Who is driving: Claude, or the Codex Director chat inside the studio (which sets KINOMEND_SOURCE=codex). */
const SOURCE: 'claude' | 'codex' = brandEnv('SOURCE') === 'codex' ? 'codex' : 'claude'

// ---------------------------------------------------------------- studio access

type Json = Record<string, unknown>
type Output = { kind: 'image' | 'video' | 'audio' | 'other'; url: string; fileName: string; width?: number; height?: number }
type Job = {
  id: string; endpoint: string; modelTitle: string; mode: string; prompt: string; input: Json; status: string
  provider?: string; source?: string; error?: string; createdAt: number; finishedAt?: number; estCost: number | null
  outputs: Output[]; text?: string; favorite?: boolean; queuePosition?: number
}
type Field = { name: string; label: string; kind: string; role: string; required: boolean; options?: unknown[]; default?: unknown; min?: number; max?: number; media?: string; description?: string }
type CatalogModel = { id: string; provider?: string; title: string; category: string; lab: string | null; description: string; withImage?: string; pricing: { unit: string; base: number; tiers: { price: number; res?: string; audio?: boolean }[]; note: string } }

let starting: Promise<void> | null = null

async function ensureStudio() {
  const up = async () => { try { return (await fetch(`${STUDIO}/api/settings`, { signal: AbortSignal.timeout(4000) })).ok } catch { return false } }
  if (await up()) return
  starting ??= (async () => {
    // An installed Kinomend is kept running by the system (launchd, systemd or a logon task): ask it to start now.
    // A source copy with the Mac login item starts that; otherwise it starts the way `npm run dev` does.
    // (The service has the current name, or the older one on installs made by older versions: the first that starts wins.)
    const loginItem = [`com.${APP_SLUG}.studio`, LEGACY.sourceService].find(l => existsSync(path.join(os.homedir(), 'Library', 'LaunchAgents', `${l}.plist`)))
    const services: (readonly [string, string[]])[] = INSTALL.url ? startServiceCommands()
      : OS_NAME === 'mac' && loginItem ? [['launchctl', ['kickstart', `gui/${process.getuid?.() ?? 501}/${loginItem}`]] as const] : []
    let asked = false
    const failures: string[] = []
    for (const [file, args] of services) {
      try { await run(file, args, { timeout: 10_000 }); asked = true; break } catch (e) { failures.push(`${file} ${args.join(' ')}: ${(e as Error).message.trim()}`) }
    }
    // Only one of the names exists on a given install, so a miss is expected; say so only when none started.
    if (!services.length) startDetached('npm', ['run', 'dev'], { cwd: ROOT, env: { ...process.env } })
    else if (!asked) console.error(`[mcp] couldn’t ask the system to start the studio; waiting in case it starts by itself.\n${failures.join('\n')}`)
    for (let i = 0; i < 90; i++) {
      await new Promise(r => setTimeout(r, 1000))
      if (await up()) return
    }
    throw new Error(INSTALL.url
      ? `The studio didn't start. Open ${APP_NAME} once to start it, or run its installer again to repair it.${failures.length ? ` (${failures.at(-1)})` : ''}`
      : `The studio didn't start. Run "npm run dev" in ${ROOT} and try again.`)
  })().finally(() => { starting = null })
  await starting
}

async function api<T>(route: string, init?: RequestInit): Promise<T> {
  await ensureStudio()
  const res = await fetch(`${STUDIO}${route}`, { ...init, headers: init?.body instanceof FormData ? init.headers : { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } })
  const body = await res.json().catch(() => ({})) as T & { error?: string }
  if (!res.ok) throw new Error(body?.error ?? `Studio request failed (${res.status}).`)
  return body
}

let catalogCache: { at: number; models: CatalogModel[] } | null = null
async function catalog(): Promise<CatalogModel[]> {
  if (catalogCache && Date.now() - catalogCache.at < 10 * 60 * 1000) return catalogCache.models
  const c = await api<{ models: CatalogModel[] }>('/api/catalog')
  catalogCache = { at: Date.now(), models: c.models }
  return c.models
}

// ---------------------------------------------------------------- media references

/**
 * Anywhere an input takes a file, Claude can pass:
 *   "job:<id>" or "job:<id>#2"   a creation from the library (output number, 1-based)
 *   "/absolute/path.png", "~/…"  a file on this Mac (uploaded into the studio)
 *   "https://…"                  any public URL
 *   "/api/media/…"               a studio media URL
 */
async function resolveRef(ref: string): Promise<string> {
  const v = ref.trim()
  if (/^https?:\/\//.test(v) || v.startsWith('/api/media/')) return v
  const job = v.match(/^job:([\w-]+)(?:#(\d+))?$/)
  if (job) {
    const j = await api<Job>(`/api/jobs/${job[1]}`)
    const o = j.outputs[(Number(job[2] ?? 1) || 1) - 1]
    if (!o) throw new Error(`Creation ${job[1]} has no output #${job[2] ?? 1}.`)
    return o.url
  }
  const file = expandHome(v)
  if (path.isAbsolute(file) && existsSync(file)) {
    await checkReadable(file)
    const data = await fs.readFile(file)
    const form = new FormData()
    form.append('file', new Blob([data], { type: mimeOf(file) }), path.basename(file))
    return (await api<{ url: string }>('/api/upload', { method: 'POST', body: form })).url
  }
  throw new Error(`"${ref}" isn't a creation (job:<id>), an existing file path, or a URL.`)
}

async function resolveInput(input: Json, fields: Field[]): Promise<Json> {
  const mediaNames = new Set(fields.filter(f => f.role === 'media').map(f => f.name))
  const out: Json = {}
  for (const [k, v] of Object.entries(input)) {
    const isMedia = mediaNames.has(k) || /_urls?$/.test(k)
    if (isMedia && typeof v === 'string') out[k] = await resolveRef(v)
    else if (isMedia && Array.isArray(v)) out[k] = await Promise.all(v.map(x => typeof x === 'string' ? resolveRef(x) : x))
    else out[k] = v
  }
  return out
}

const expandHome = (p: string) => p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p

/**
 * The Director (Codex) reads web pages and other text it didn't write, so a hidden instruction could
 * try to make it upload a private file. When Codex drives, only pictures, videos and sound from the
 * studio's library and the usual media folders can be read; Claude keeps full access as before.
 */
const MEDIA_FOLDERS = [MEDIA, ...['Downloads', 'Desktop', 'Pictures', 'Movies', 'Music'].map(d => path.join(os.homedir(), d))]
async function checkReadable(file: string) {
  if (SOURCE !== 'codex') return
  const real = await fs.realpath(file)
  const type = mimeOf(real)
  if (!/^(image|video|audio)\//.test(type)) throw new Error(`Only pictures, videos and sound can be used here (${path.basename(file)} isn't one).`)
  const roots = await Promise.all(MEDIA_FOLDERS.map(d => fs.realpath(d).catch(() => null)))
  const inside = roots.some(r => r && !path.relative(r, real).startsWith('..') && !path.isAbsolute(path.relative(r, real)))
  if (!inside) throw new Error(`For safety the Director can only use files from Downloads, Desktop, Pictures, Movies, Music or the studio library. Move ${path.basename(file)} into one of those and try again.`)
}

function mimeOf(file: string) {
  const ext = path.extname(file).toLowerCase().slice(1)
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/opus', aif: 'audio/aiff', aiff: 'audio/aiff' } as Record<string, string>)[ext] ?? 'application/octet-stream'
}

function localPath(url: string) {
  const rel = decodeURIComponent(url.replace(/^\/api\/media\//, ''))
  const file = path.resolve(MEDIA, rel)
  return path.relative(MEDIA, file).startsWith('..') ? null : file
}

// ---------------------------------------------------------------- seeing results

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
const tmp = () => path.join(os.tmpdir(), `kinomend-${process.pid}-${Math.random().toString(36).slice(2)}`)

/** A JPEG no larger than `max` px on its long side, so results stay light in the conversation. */
async function thumbnail(file: string, max = 1024): Promise<Content> {
  try {
    const jpeg = await sharp(file).rotate().resize(max, max, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 80 }).toBuffer()
    return { type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' }
  } catch (e) {
    if (OS_NAME !== 'mac') throw e
    // The Mac can also read formats sharp's build can't (HEIC photos from an iPhone, say).
    const out = `${tmp()}.jpg`
    try {
      await run('sips', ['-Z', String(max), '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', file, '--out', out])
      return { type: 'image', data: (await fs.readFile(out)).toString('base64'), mimeType: 'image/jpeg' }
    } finally { fs.rm(out, { force: true }).catch(() => {}) }
  }
}

/** A few frames across a video (start, middle, end) so Claude can judge motion and framing. */
async function videoFrames(file: string, count = 4, max = 640): Promise<Content[]> {
  let duration = 5
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])
    duration = Number.parseFloat(stdout) || duration
  } catch { /* use default */ }
  const frames: Content[] = []
  for (let i = 0; i < count; i++) {
    const t = Math.max(0, Math.min(duration - 0.05, duration * (i + 0.5) / count))
    const out = `${tmp()}.jpg`
    try {
      await run('ffmpeg', ['-v', 'error', '-ss', t.toFixed(2), '-i', file, '-frames:v', '1', '-vf', `scale='min(${max},iw)':-2`, '-q:v', '4', '-y', out])
      frames.push({ type: 'text', text: `Frame at ${t.toFixed(1)}s of ${duration.toFixed(1)}s:` })
      frames.push({ type: 'image', data: (await fs.readFile(out)).toString('base64'), mimeType: 'image/jpeg' })
    } catch { /* skip frame */ } finally { fs.rm(out, { force: true }).catch(() => {}) }
  }
  return frames
}

async function look(job: Job, which: number[] | 'all' = 'all', opts: { frames?: number } = {}): Promise<Content[]> {
  const content: Content[] = []
  const list = which === 'all' ? job.outputs.map((_, i) => i) : which
  for (const i of list) {
    const o = job.outputs[i]
    if (!o) continue
    const file = localPath(o.url)
    if (!file || !existsSync(file)) continue
    content.push({ type: 'text', text: `Output #${i + 1} (${o.kind}${o.width && o.height ? `, ${o.width}×${o.height}` : ''}): ${file}` })
    if (o.kind === 'image') content.push(await thumbnail(file))
    else if (o.kind === 'video') content.push(...await videoFrames(file, opts.frames ?? 4))
    else if (o.kind === 'audio') content.push({ type: 'text', text: 'Audio file. Claude can’t listen to it; open it in the studio or play the file.' })
  }
  return content
}

// ---------------------------------------------------------------- formatting

const usd = (n: number | null | undefined) => n == null ? 'unknown' : `$${n < 0.1 ? n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') : n.toFixed(2)}`
function priceLine(m: CatalogModel) {
  const p = m.pricing
  if (!p.base) return p.unit === 'tokens' ? 'billed by tokens' : 'price not published'
  const unit = ({ second: '/sec', image: '/image', megapixel: '/MP', video: '/video', minute: '/min', kchars: '/1k chars', request: '/run' } as Record<string, string>)[p.unit] ?? ''
  const seen = new Set<string>()
  const tiers = p.tiers.filter(t => t.res && !seen.has(`${t.res}${t.audio}`) && seen.add(`${t.res}${t.audio}`)).map(t => `${t.res} ${usd(t.price)}${t.audio === false ? ' (no audio)' : t.audio ? ' (audio)' : ''}`)
  return tiers.length > 1 ? `${tiers.join(', ')} ${unit}` : `${p.tiers.length > 1 ? 'from ' : ''}${usd(p.base)}${unit}`
}

function jobSummary(j: Job) {
  const lines = [
    `Creation ${j.id}: ${j.status}${j.queuePosition ? ` (queue position ${j.queuePosition})` : ''}`,
    `Model: ${j.modelTitle} [${j.endpoint}]${j.provider ? ` on ${j.provider}` : ''}`,
    `Studio: ${j.mode}${j.source === 'claude' ? ', made by Claude' : j.source === 'codex' ? ', made by the Director' : ''}${j.favorite ? ', favourite' : ''}`,
    `Estimated cost: ${usd(j.estCost)}`,
    j.prompt ? `Prompt: ${j.prompt}` : '',
    j.error ? `Error: ${j.error}` : '',
    j.outputs.length ? `Outputs: ${j.outputs.map((o, i) => `#${i + 1} ${o.kind} (ref "job:${j.id}#${i + 1}")`).join(', ')}` : '',
    j.text ? `Text result: ${j.text}` : '',
    `Settings: ${JSON.stringify(Object.fromEntries(Object.entries(j.input).filter(([k]) => k !== 'prompt')))}`,
  ]
  return lines.filter(Boolean).join('\n')
}

async function waitFor(id: string, seconds: number): Promise<Job> {
  const deadline = Date.now() + Math.min(Math.max(seconds, 0), 900) * 1000
  let job = await api<Job>(`/api/jobs/${id}`)
  while ((job.status === 'queued' || job.status === 'running') && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 3000))
    job = await api<Job>(`/api/jobs/${id}`)
  }
  return job
}

const ok = (content: Content[]) => ({ content })
const text = (t: string) => ok([{ type: 'text', text: t }])
const fail = (e: unknown) => ({ content: [{ type: 'text' as const, text: `Error: ${(e as Error).message}` }], isError: true })

// ---------------------------------------------------------------- model routing

const label = (id: string) => PROVIDER_LABEL[providerOfId(id)]
type ProviderChoice = 'auto' | 'fal' | 'higgsfield' | 'openrouter' | 'codex'

/** The same model on the other providers (fal "x", Higgsfield "higgsfield:x", OpenRouter "openrouter:…"). */
function twinsOf(models: CatalogModel[], id: string, withImage = false) {
  const m = models.find(x => x.id === id)
  const mode = m?.category === 'image-to-image' || m?.category === 'video-to-video' ? 'edit' : 'image'
  return sameModelOn(id, mode, withImage).slice(1).map(t => models.find(x => x.id === t)).filter((x): x is CatalogModel => !!x)
}

/**
 * Providers name fields differently (fal "image_urls", OpenRouter "input_references"), so a twin
 * only counts when it has every field this input uses.
 */
async function fitting(models: CatalogModel[], id: string, input: Json) {
  const keys = Object.keys(input)
  const twins = twinsOf(models, id, keys.some(k => /image|reference/.test(k)))
  if (!keys.length) return twins
  const fits = await Promise.all(twins.map(async t => {
    try { const names = new Set((await api<{ fields: Field[] }>(`/api/schema?id=${encodeURIComponent(t.id)}`)).fields.map(f => f.name)); return keys.every(k => names.has(k)) } catch { return false }
  }))
  return twins.filter((_, i) => fits[i])
}

async function estimate(endpoint: string, input: Json) {
  return (await api<{ usd: number | null }>('/api/estimate', { method: 'POST', body: JSON.stringify({ endpoint, input }) })).usd
}

type Settings = { hasKey: boolean; hasHiggsfield: boolean; hasOpenRouter: boolean; hasCodex?: boolean; canCreate: boolean; dailyBudget?: number; planOnly?: boolean }

/** Choose the provider: what was asked for, else the cheapest one with a connected key. */
async function route(model: string, input: Json, provider: ProviderChoice) {
  const models = await catalog()
  const twins = await fitting(models, model, input)
  const titleOf = (id: string) => models.find(m => m.id === id)?.title ?? id
  const settings = await api<Settings>('/api/settings')
  // Plans only leaves the per-run services out; the plan itself is out while it's at its limit (it can't run until then).
  const allowance = settings.hasCodex ? await api<{ limits: CodexLimits | null }>('/api/codex/status').then(c => planAllowance(c.limits), () => null) : null
  const planAtLimit = !!allowance?.atLimit
  const paid = !settings.planOnly
  const usable = (id: string) => ({ fal: paid && settings.hasKey, higgsfield: paid && settings.hasHiggsfield, openrouter: paid && settings.hasOpenRouter, codex: !!settings.hasCodex && !planAtLimit, custom: true })[providerOfId(id)]
  // A service that doesn't list the model (fal sometimes drops one others still sell) isn't an option.
  const listed = models.some(m => m.id === model)
  const options = listed || !twins.length ? [model, ...twins.map(t => t.id)] : twins.map(t => t.id)
  if (provider !== 'auto') {
    const want = options.find(o => providerOfId(o) === provider)
    if (!want) throw new Error(`${model} isn't offered on ${provider} with these fields.${twins.length ? '' : ' Leave provider on "auto".'}`)
    return { endpoint: want, title: titleOf(want), cost: await estimate(want, input), compared: [] as string[] }
  }
  const priced = await Promise.all(options.map(async o => ({ id: o, cost: await estimate(o, input), usable: usable(o) })))
  const open = priced.filter(p => p.usable)
  // Only the plan could run it and the plan is at its limit: say so, rather than pick a service that will refuse.
  if (!open.length && planAtLimit && priced.some(p => providerOfId(p.id) === 'codex')) {
    throw new Error(`The ChatGPT plan is at its limit${allowance?.resetsAt ? ` until ${new Date(allowance.resetsAt).toLocaleTimeString()}` : ''}, and nothing else connected can run ${titleOf(model)}${settings.planOnly ? ' (plans only is on)' : ''}. Try again then, or pick another model.`)
  }
  const pool = open.length ? open : priced
  const best = pool.sort((a, b) => (a.cost ?? Infinity) - (b.cost ?? Infinity))[0]
  const why = (id: string) => providerOfId(id) === 'codex' && planAtLimit ? ' (plan at its limit)' : settings.planOnly && providerOfId(id) !== 'codex' && providerOfId(id) !== 'custom' ? ' (plans only)' : ' (no key)'
  return { endpoint: best.id, title: titleOf(best.id), cost: best.cost, compared: priced.length > 1 ? priced.map(p => `${label(p.id)} ${usd(p.cost)}${p.usable ? '' : why(p.id)}`) : [] }
}

// ---------------------------------------------------------------- server

const server = new McpServer(
  { name: APP_SLUG, version: '1.1.1' },
  {
    instructions: [
      'Kinomend is the user’s own AI production studio (images, video, music, voice, editing and long films), running on their computer.',
      'You are its recommended operator: the user asks you, and you do the studio work for them (choose models, make, check, redo, edit and organise) while they watch. If the user doesn’t know this, tell them they can simply ask you to make or edit things with Kinomend.',
      'Keep the user in the loop visually: the studio address is in studio_status. If you have a built-in browser, open the studio there so the user can watch, and use studio_window to show what you made (a creation, an editor project, a studio page). Look at every result with view_creation before you present it.',
      'Workflow: list_models → get_model (read its exact fields) → estimate_cost → generate → view_creation to look at the result → iterate (edit_media, animate_image, upscale, or generate again).',
      'Runs on paid models cost the user real money. Prefer the plan models (codex:) and "Best value" models unless asked for top quality, say the estimated cost before expensive runs (over $1), and respect max_cost_usd.',
      'Files: pass "job:<id>" (or "job:<id>#2") for a library creation, an absolute file path on this computer, or a public URL, in any image/video/audio field.',
      'fal, Higgsfield and OpenRouter often sell the same model; provider "auto" picks the cheapest one with a connected key. OpenRouter models are image models whose ids start with "openrouter:".',
      blenderGuidance(),
      'Long videos (a minute to hours: documentaries, explainers, stories, ambient films): long_video_start plans the film, long_video reads the plan, long_video_control action "make" makes it after the user approves the price. Use these instead of chaining many generate calls.',
      'Models whose ids start with "codex:" run on the user’s ChatGPT plan through Codex and cost nothing per run (they use the plan’s Codex allowance): codex:gpt-image (images), codex:gpt-image/edit (one-prompt edits), codex:motion (storyboarded motion video), codex:loop (animated loops), codex:video-edit (edit a video with words), codex:photo-pass (make a Blender or other 3D render look photographed: layout checked and lined back up, a white keep_mask_url pastes labels and logos back exactly; one or two plan pictures), codex:design (an ad, promo or explainer made in code like a motion designer would: the user’s real footage and pictures in media_urls, their logo in logo_url, kinetic type, a 3D phone with app screens, a voice-over and music, rendered in Blender; no pictures at all, a few plan turns). Prefer them when they can do the job, unless the allowance is nearly used up (see studio_status).',
    ].join('\n'),
  },
)

const MODE = z.enum(['image', 'video', 'edit', 'audio'])

type BlenderCheck = Pick<BlenderSetup, 'found' | 'version' | 'reason' | 'installing' | 'installError' | 'test' | 'sandbox'>

/** One line on Blender for studio_status. A failed check says so instead of hiding the line. */
async function blenderLine(): Promise<string> {
  try {
    const b = await api<BlenderCheck>('/api/setup/blender')
    const line = blenderState(b)
    return b.sandbox && !b.sandbox.ok ? `${line}\n${sandboxLine(b.sandbox)}` : line
  } catch (e) { return `Blender: couldn’t check just now (${(e as Error).message}).` }
}

/**
 * What the 3D film scenes still need on this computer, as a step for the user's AI to do: the sandbox Blender runs
 * in is set up per system (bubblewrap on Linux, AppArmor on Ubuntu, Windows' own sandbox), and the AI on that
 * computer is the one that can do it.
 */
function sandboxLine(s: BlenderSetup['sandbox']): string {
  const head = `3D film scenes (the motion shots of "plan" films): not ready. ${s.why ?? ''}`
  if (!s.fix) return `${head} Tell the user 3D film scenes can’t run on this system.`
  return s.command
    ? `${head} Set it up for the user: run this in a terminal on this computer (it asks for their password; if you can’t type it, ask them to run it), then call studio_status again: ${s.fix}`
    : `${head} Set it up for the user: ${s.fix} Then call studio_status again.`
}

function blenderState(b: BlenderCheck): string {
  if (b.installing) return 'Blender: installing now. Action shots can use it once it finishes (check studio_status again).'
  if (!b.found) return `Blender: not set up (${b.installError ? `the install failed: ${b.installError}` : b.reason ?? 'not found'}). It is free and makes action shots precise; the user can set it up in the studio’s Settings.`
  const use = `Use it for precise motion: action_shot_start (${actionMoves()}).`
  if (b.test && !b.test.ok) return `Blender ${b.version ?? ''}: installed, but its last test render failed (${b.test.error ?? 'no reason given'}). Ask the user to test it again in the studio’s Settings before relying on it.`
  return `Blender ${b.version ?? ''}: ${b.test?.ok ? 'ready, test render passed' : 'ready (no test render yet; Settings can run one)'}. ${use}`
}

server.registerTool('studio_status', {
  title: 'Studio status',
  description: 'Which API keys are connected (fal, Higgsfield, OpenRouter), whether the user chose plans only (no runs charged per use), today’s and this month’s estimated spend, the daily limit, whether Blender is ready for precise action shots, whether 3D film scenes can run here (and the setup step for this computer if not), and anything still rendering. Call this first.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, async () => {
  try {
    const [s, spend, active, blender] = await Promise.all([api<Settings>('/api/settings'), api<{ today: number; month: number; total: number }>('/api/spend'), api<Job[]>('/api/jobs?active=1'), blenderLine()])
    return text([
      `Studio: ${STUDIO} (open it in your built-in browser, or ask the user to open Kinomend, so they can watch you work; studio_window shows them what you made)`,
      blender,
      `fal key: ${s.hasKey ? 'connected' : 'missing'}; Higgsfield key: ${s.hasHiggsfield ? 'connected' : 'missing'}; OpenRouter key: ${s.hasOpenRouter ? 'connected' : 'missing'}; ChatGPT plan (codex: models, included): ${s.hasCodex ? 'connected' : 'not connected'}${s.canCreate ? '' : s.planOnly ? ' (connect the ChatGPT plan in the studio’s Settings before generating)' : ' (add a key in the studio’s Settings before generating)'}`,
      ...(s.hasCodex ? [await codexUsageLine()] : []),
      ...(s.planOnly ? ['Plans only: the user chose to use their plans only. Anything charged per run (fal, Higgsfield, OpenRouter, paid film steps) is refused; use codex: models.'] : []),
      `Spend (estimated): today ${usd(spend.today)}, this month ${usd(spend.month)}, all time ${usd(spend.total)}; daily limit ${s.dailyBudget ? usd(s.dailyBudget) : 'none'}`,
      active.length ? `Rendering: ${active.map(j => `${j.id} ${j.modelTitle} (${j.status})`).join('; ')}` : 'Nothing rendering.',
    ].join('\n'))
  } catch (e) { return fail(e) }
})

server.registerTool('blender_skills', {
  title: 'Blender Skills',
  description: 'The Blender Skills pack (95 specialist guides: hard surface, rigging, animation, materials, lighting, cameras, environments, art styles, QA) that every Blender build follows, whether it is made with this studio or with a Blender MCP. Call it BEFORE you build anything in Blender: with task (what you are about to make) it returns the guides to read, director first; with read it returns one guide in full; with reference it returns a shared checklist or note (asset-pipeline, validation-checklist, ...); with nothing it lists every guide. Follow the director’s pipeline, then run its validation checklist before you call the build done.',
  inputSchema: {
    task: z.string().optional().describe('What you are about to build, in your own words: "a detailed robot with animation, textures and a workshop". Returns which guides to read, in order.'),
    read: z.string().optional().describe('A guide name to read in full, e.g. "blender-director" or "hard-surface".'),
    reference: z.string().optional().describe('A shared note to read, e.g. "validation-checklist" or "asset-pipeline"; for one of a guide’s own notes, "<guide>/<note>" such as "prop-artist/prop-tiers".'),
  },
  annotations: { readOnlyHint: true },
}, async ({ task, read, reference }) => {
  try {
    if ([task, read, reference].filter(v => v !== undefined).length > 1) return fail(new Error('Give one of task, read or reference, or none to list the guides.'))
    if (read !== undefined) {
      const body = await readSkill(read)
      return body === null ? fail(new Error(`No guide called "${read}". Call blender_skills with nothing to list them.`)) : text(body)
    }
    if (reference !== undefined) {
      const parts = reference.split('/')
      if (parts.length > 2) return fail(new Error('A note is "<note>" or "<guide>/<note>".'))
      const body = parts.length === 2 ? await readReference(parts[1], parts[0]) : await readReference(parts[0])
      return body === null ? fail(new Error(`No note called "${reference}". Notes: ${(await listReferences()).join(', ')}.`)) : text(body)
    }
    if (task !== undefined) return text(await planFor(task))
    const skills = await listSkills()
    return text(skills.map(s => `- ${s.name}: ${s.description}`).join('\n'))
  } catch (e) { return fail(e) }
})

server.registerTool('list_models', {
  title: 'List models',
  description: 'Recommended models for a studio (with quality score and live prices on fal, Higgsfield and OpenRouter), or search all ~1,500 models. Use the returned id with get_model and generate.',
  inputSchema: {
    mode: MODE.optional().describe('image, video, edit or audio'),
    query: z.string().optional().describe('Search words, e.g. "kling", "upscale", "lip sync", "seedance 1080p"'),
    provider: z.enum(['any', 'fal', 'higgsfield', 'openrouter', 'codex']).optional(),
    sort: z.enum(['recommended', 'cheapest', 'newest']).optional(),
    limit: z.number().int().min(1).max(60).optional(),
  },
  annotations: { readOnlyHint: true },
}, async ({ mode, query, provider = 'any', sort = 'recommended', limit = 20 }) => {
  try {
    const { PICKS, MODES, ELO_SOURCE } = await import('../src/lib/featured')
    const models = await catalog()
    const byId = new Map(models.map(m => [m.id, m]))
    const lines: string[] = []
    if (sort === 'recommended' && !query) {
      const picks = PICKS.filter(p => !mode || p.mode === mode)
      lines.push(`Recommended (quality = ${ELO_SOURCE}; higher is better):`)
      for (const p of picks.slice(0, limit)) {
        const m = byId.get(p.id)
        const others = twinsOf(models, p.id).map(t => `; ${label(t.id)} "${t.id}": ${priceLine(t)}`).join('')
        lines.push(`- ${p.name} (${p.maker}) id "${p.id}" [${p.mode}${p.group ? `, ${p.group}` : ''}]${p.badge ? ` ${p.badge}.` : ''} ${p.elo ? `Quality ${p.elo}.` : ''} fal: ${m ? priceLine(m) : 'n/a'}${others}${p.withImage ? `; with an image it uses "${p.withImage}"` : ''}. ${p.blurb}`)
      }
    } else {
      const cats = mode ? MODES.find(m => m.mode === mode)?.categories ?? [] : []
      const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
      let hits = models.filter(m => (!cats.length || cats.includes(m.category) || (mode === 'audio' && /audio|speech/.test(m.category))) && (provider === 'any' || (m.provider ?? 'fal') === provider) && words.every(w => `${m.title} ${m.id} ${m.lab ?? ''} ${m.category}`.toLowerCase().includes(w)))
      if (sort === 'cheapest') hits = hits.filter(m => m.pricing.base > 0).sort((a, b) => a.pricing.base - b.pricing.base)
      lines.push(`${hits.length} models${query ? ` matching "${query}"` : ''}${hits.length > limit ? `, showing ${limit}` : ''}:`)
      for (const m of hits.slice(0, limit)) lines.push(`- ${m.title} id "${m.id}" (${m.provider ?? 'fal'}, ${m.category}${m.lab ? `, ${m.lab}` : ''}): ${priceLine(m)}`)
    }
    return text(lines.join('\n'))
  } catch (e) { return fail(e) }
})

server.registerTool('get_model', {
  title: 'Get model settings',
  description: 'A model’s exact input fields (names, types, options, defaults, required), its live price, and whether the same model is cheaper on another provider. Read this before generate.',
  inputSchema: { model: z.string().describe('Model id from list_models, e.g. "bytedance/seedance-2.5/text-to-video" or "higgsfield:alibaba/wan-3.0/text-to-video"') },
  annotations: { readOnlyHint: true },
}, async ({ model }) => {
  try {
    const [schema, models] = await Promise.all([api<{ fields: Field[] }>(`/api/schema?id=${encodeURIComponent(model)}`), catalog()])
    const m = models.find(x => x.id === model)
    const twins = twinsOf(models, model)
    const lines = [
      `${m?.title ?? model} id "${model}" (${m?.provider ?? providerOfId(model)}, ${m?.category ?? 'unknown category'})`,
      m?.description ? m.description : '',
      `Price: ${m ? priceLine(m) : 'unknown'}${m?.pricing.note ? `\nPrice note: ${m.pricing.note.slice(0, 600)}` : ''}`,
      ...twins.map(t => `Also on ${label(t.id)} as "${t.id}": ${priceLine(t)}. generate(provider:"auto") picks the cheapest whose fields fit the input.`),
      m?.withImage ? `To start from an image, use "${m.withImage}" (or pass an image to animate_image).` : '',
      'Fields:',
      ...schema.fields.map(f => `- ${f.name}${f.required ? ' (required)' : ''}: ${f.kind}${f.media ? ` ${f.media}` : ''}${f.options ? ` one of ${JSON.stringify(f.options)}` : ''}${f.min !== undefined || f.max !== undefined ? ` range ${f.min ?? ''}–${f.max ?? ''}` : ''}${f.default !== undefined ? ` default ${JSON.stringify(f.default)}` : ''}${f.description ? `. ${f.description.slice(0, 160)}` : ''}`),
    ]
    return text(lines.filter(Boolean).join('\n'))
  } catch (e) { return fail(e) }
})

server.registerTool('estimate_cost', {
  title: 'Estimate cost',
  description: 'Estimated USD cost of one run with these settings, on each provider that offers the model.',
  inputSchema: { model: z.string(), input: z.record(z.string(), z.unknown()).optional() },
  annotations: { readOnlyHint: true },
}, async ({ model, input = {} }) => {
  try {
    const models = await catalog()
    const twins = await fitting(models, model, input)
    const rows = await Promise.all([model, ...twins.map(t => t.id)].map(async id => `${label(id)} "${id}": ${usd(await estimate(id, input))}`))
    return text(`${rows.join('\n')}\nEstimates use each provider’s published price; resolution, length, count and audio change it.`)
  } catch (e) { return fail(e) }
})

server.registerTool('generate', {
  title: 'Generate',
  description: 'Run any model: image, video, edit, upscale, voice, music, lip sync. Pass the model’s own fields in `input` (see get_model). Files in media fields can be "job:<id>", a file path, or a URL. Returns the creation; with wait_seconds it waits and shows the result.',
  inputSchema: {
    model: z.string().describe('Model id from list_models/get_model'),
    prompt: z.string().optional().describe('Goes into the model’s prompt (or text) field'),
    input: z.record(z.string(), z.unknown()).optional().describe('Exact model fields, e.g. {"resolution":"1080p","duration":10,"aspect_ratio":"9:16"}'),
    provider: z.enum(['auto', 'fal', 'higgsfield', 'openrouter', 'codex']).optional().describe('auto = cheapest with a connected key (codex = the ChatGPT plan, included)'),
    wait_seconds: z.number().int().min(0).max(900).optional().describe('Wait for the result (images ~10–60 s, video 1–8 min). 0 returns right away.'),
    max_cost_usd: z.number().min(0).optional().describe(`Refuse if the estimate is higher (default $${DEFAULT_MAX_COST}). 0 allows only runs included in a plan.`),
  },
}, async ({ model, prompt, input = {}, provider = 'auto', wait_seconds = 0, max_cost_usd = DEFAULT_MAX_COST }) => {
  try {
    const chosen = await route(model, input, provider)
    const schema = await api<{ fields: Field[] }>(`/api/schema?id=${encodeURIComponent(chosen.endpoint)}`)
    const promptField = schema.fields.find(f => f.role === 'prompt')
    const full: Json = { ...input }
    if (prompt && promptField && full[promptField.name] === undefined) full[promptField.name] = prompt
    const known = new Set(schema.fields.map(f => f.name))
    const unknown = Object.keys(full).filter(k => !known.has(k))
    if (unknown.length) throw new Error(`${chosen.endpoint} has no field ${unknown.map(u => `"${u}"`).join(', ')}. Fields: ${[...known].join(', ')}`)
    const missing = schema.fields.filter(f => f.required && f.default === undefined && full[f.name] === undefined).map(f => f.name)
    if (missing.length) throw new Error(`Missing required field(s): ${missing.join(', ')}.`)
    const resolved = await resolveInput(full, schema.fields)
    const cost = await estimate(chosen.endpoint, resolved)
    if ((cost != null && cost > max_cost_usd) || (cost == null && max_cost_usd === 0)) {
      return text(`Not started: the estimate is ${usd(cost)}, above max_cost_usd ${usd(max_cost_usd)}. Ask the user, then call again with a higher max_cost_usd or cheaper settings.${chosen.compared.length ? ` (${chosen.compared.join(', ')})` : ''}`)
    }
    const job = await api<Job>('/api/generate', { method: 'POST', body: JSON.stringify({ endpoint: chosen.endpoint, modelTitle: chosen.title, prompt: String(resolved[promptField?.name ?? 'prompt'] ?? prompt ?? ''), input: resolved, estCost: cost, source: SOURCE }) })
    const head = `Started on ${label(chosen.endpoint)} for about ${usd(cost)}${chosen.compared.length > 1 ? ` (compared: ${chosen.compared.join(', ')})` : ''}.`
    if (!wait_seconds) return text(`${head}\n${jobSummary(job)}\nCheck with get_job("${job.id}", wait_seconds) or view_creation when it’s done.`)
    const done = await waitFor(job.id, wait_seconds)
    const content: Content[] = [{ type: 'text', text: `${head}\n${jobSummary(done)}` }]
    if (done.status === 'done') content.push(...await look(done))
    else if (done.status === 'queued' || done.status === 'running') content.push({ type: 'text', text: `Still ${done.status}. Call get_job("${done.id}", wait_seconds) to keep waiting.` })
    return ok(content)
  } catch (e) { return fail(e) }
})

server.registerTool('get_job', {
  title: 'Get creation status',
  description: 'Status of a creation; optionally wait for it to finish. When done, shows the result (images inline, videos as frames).',
  inputSchema: { job_id: z.string(), wait_seconds: z.number().int().min(0).max(900).optional() },
  annotations: { readOnlyHint: true },
}, async ({ job_id, wait_seconds = 0 }) => {
  try {
    const job = wait_seconds ? await waitFor(job_id, wait_seconds) : await api<Job>(`/api/jobs/${job_id}`)
    return ok([{ type: 'text', text: jobSummary(job) }, ...(job.status === 'done' ? await look(job) : [])])
  } catch (e) { return fail(e) }
})

server.registerTool('list_creations', {
  title: 'List creations',
  description: 'The library: recent creations with prompt, model, cost and status. Filter by studio, words in the prompt, favourites, or trash.',
  inputSchema: {
    mode: MODE.optional(), query: z.string().optional(), favorites_only: z.boolean().optional(),
    trash: z.boolean().optional(), limit: z.number().int().min(1).max(300).optional(),
  },
  annotations: { readOnlyHint: true },
}, async ({ mode, query, favorites_only, trash, limit = 20 }) => {
  try {
    const jobs = await api<Job[]>(`/api/jobs?limit=2000${mode ? `&mode=${mode}` : ''}${trash ? '&trash=1' : ''}`)
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const hits = jobs.filter(j => (!favorites_only || j.favorite) && words.every(w => `${j.prompt} ${j.modelTitle} ${j.endpoint}`.toLowerCase().includes(w)))
    if (!hits.length) return text('No creations match.')
    return text(hits.slice(0, limit).map(j => `- ${j.id} [${j.status}] ${new Date(j.createdAt).toLocaleString()} ${j.modelTitle} (${j.mode}${j.source === 'claude' ? ', by Claude' : j.source === 'codex' ? ', by the Director' : ''}${j.favorite ? ', ♥' : ''}) ${usd(j.estCost)}: ${j.prompt.slice(0, 140) || '(no prompt)'}${j.outputs.length ? ` [${j.outputs.length} ${j.outputs[0].kind}${j.outputs.length > 1 ? 's' : ''}]` : ''}`).join('\n') + (hits.length > limit ? `\n…and ${hits.length - limit} more.` : ''))
  } catch (e) { return fail(e) }
})

server.registerTool('view_creation', {
  title: 'View creation',
  description: 'Look at a creation: images are returned as pictures, videos as frames across the clip. Use this to check results and decide what to change.',
  inputSchema: { job_id: z.string(), output: z.number().int().min(1).optional().describe('Which output (1-based); default all'), video_frames: z.number().int().min(1).max(12).optional() },
  annotations: { readOnlyHint: true },
}, async ({ job_id, output, video_frames }) => {
  try {
    const job = await api<Job>(`/api/jobs/${job_id}`)
    if (job.status !== 'done') return text(`${jobSummary(job)}\nNothing to view yet.`)
    return ok([{ type: 'text', text: jobSummary(job) }, ...await look(job, output ? [output - 1] : 'all', { frames: video_frames })])
  } catch (e) { return fail(e) }
})

server.registerTool('view_file', {
  title: 'View a file',
  description: 'Look at any image or video file on this Mac (e.g. a reference the user mentions) before using it.',
  inputSchema: { path: z.string(), video_frames: z.number().int().min(1).max(12).optional() },
  annotations: { readOnlyHint: true },
}, async ({ path: p, video_frames }) => {
  try {
    const file = expandHome(p)
    if (!existsSync(file)) throw new Error(`No file at ${file}.`)
    await checkReadable(file)
    const type = mimeOf(file)
    if (type.startsWith('image/')) return ok([await thumbnail(file)])
    if (type.startsWith('video/')) return ok(await videoFrames(file, video_frames ?? 4))
    return text(`${file} is ${type}; only images and videos can be viewed.`)
  } catch (e) { return fail(e) }
})

server.registerTool('upload_media', {
  title: 'Add a file to the studio',
  description: 'Copy a file from this Mac into the studio so it can be used as a reference. Returns a URL usable in any media field (file paths also work directly in generate).',
  inputSchema: { path: z.string() },
}, async ({ path: p }) => {
  try { return text(`Added: ${await resolveRef(p)}`) } catch (e) { return fail(e) }
})

server.registerTool('edit_media', {
  title: 'Edit an image or video',
  description: 'Change an existing image or video with an instruction ("make it night", "replace the jacket with red leather"). Defaults to Nano Banana 2 for images and FLUX 3 video edit for videos.',
  inputSchema: {
    source: z.string().describe('"job:<id>", file path, or URL'),
    instruction: z.string(),
    model: z.string().optional(),
    extra_input: z.record(z.string(), z.unknown()).optional(),
    wait_seconds: z.number().int().min(0).max(900).optional(),
    max_cost_usd: z.number().min(0).optional(),
  },
}, async ({ source, instruction, model, extra_input = {}, wait_seconds = 180, max_cost_usd = DEFAULT_MAX_COST }) => {
  try {
    const url = await resolveRef(source)
    const isVideo = /\.(mp4|mov|webm|mkv)$/i.test(url)
    const id = model ?? (isVideo ? 'blackforestlabs/flux-3/edit-video' : 'fal-ai/nano-banana-2/edit')
    const schema = await api<{ fields: Field[] }>(`/api/schema?id=${encodeURIComponent(id)}`)
    const field = schema.fields.find(f => f.role === 'media' && (f.media === (isVideo ? 'video' : 'image') || f.media === 'any'))
    if (!field) throw new Error(`${id} has no ${isVideo ? 'video' : 'image'} input.`)
    return await callGenerate(id, instruction, { ...extra_input, [field.name]: field.kind === 'media-list' ? [url] : url }, wait_seconds, max_cost_usd)
  } catch (e) { return fail(e) }
})

server.registerTool('animate_image', {
  title: 'Animate an image',
  description: 'Turn an image into a video. Defaults to MiniMax H3 Max (best value); pass model for another image-to-video model, e.g. "bytedance/seedance-2.5/image-to-video".',
  inputSchema: {
    image: z.string().describe('"job:<id>", file path, or URL'),
    prompt: z.string().describe('What happens in the shot, camera movement, sound'),
    model: z.string().optional(),
    extra_input: z.record(z.string(), z.unknown()).optional().describe('e.g. {"duration":10,"resolution":"1080P"}'),
    wait_seconds: z.number().int().min(0).max(900).optional(),
    max_cost_usd: z.number().min(0).optional(),
  },
}, async ({ image, prompt, model = 'minimax/h3-max/image-to-video', extra_input = {}, wait_seconds = 0, max_cost_usd = DEFAULT_MAX_COST }) => {
  try {
    const url = await resolveRef(image)
    const schema = await api<{ fields: Field[] }>(`/api/schema?id=${encodeURIComponent(model)}`)
    const names = schema.fields.map(f => f.name)
    const field = ['image_url', 'start_image_url', 'first_frame_url', 'image_urls'].find(n => names.includes(n)) ?? schema.fields.find(f => f.role === 'media' && f.media === 'image')?.name
    if (!field) throw new Error(`${model} doesn’t take an image. Use an image-to-video model.`)
    return await callGenerate(model, prompt, { ...extra_input, [field]: field.endsWith('_urls') ? [url] : url }, wait_seconds, max_cost_usd)
  } catch (e) { return fail(e) }
})

server.registerTool('upscale', {
  title: 'Upscale',
  description: 'Enlarge and sharpen an image (Topaz, about $0.08) or a video (Topaz video, about $0.01–0.06/sec).',
  inputSchema: { source: z.string(), factor: z.number().min(1).max(6).optional(), wait_seconds: z.number().int().min(0).max(900).optional() },
}, async ({ source, factor = 2, wait_seconds = 240 }) => {
  try {
    const url = await resolveRef(source)
    const video = /\.(mp4|mov|webm|mkv)$/i.test(url)
    const id = video ? 'topaz/upscale/video/precision' : 'topaz/upscale/image/precision'
    return await callGenerate(id, undefined, { [video ? 'video_url' : 'image_url']: url, upscale_factor: factor }, wait_seconds, DEFAULT_MAX_COST)
  } catch (e) { return fail(e) }
})

// ---------------------------------------------------------------- sounds made on this computer (free)

type Made = { job: Job; ref: string }
const madeText = (what: string, m: Made) => text(`${what} saved to the library as ${m.ref} ("${m.job.prompt}"). Nothing was charged. Put it in a project with editor_edit: music.add with ref "${m.ref}"${what === 'Voiceover' ? ', voice true and start at the moment it should be said' : ''}.`)

server.registerTool('make_music', {
  title: 'Make music',
  description: 'Write original music on this computer, free and instant: a beat with bass, chords and a melody in a style, then saved to the library as a sound for the music lane. Start from a style and change only what you need. The user can open the same settings in the editor (Add > Make music).',
  inputSchema: {
    style: z.enum(STYLES.map(x => x.id) as [StyleId, ...StyleId[]]).describe(STYLES.map(x => `${x.id} (${x.spec.bpm} BPM)`).join(', ')),
    seconds: z.number().min(2).max(3 * 3600).describe('How long; the music repeats smoothly to fill it and fades out at the end'),
    bpm: z.number().int().min(60).max(180).optional(),
    key: z.enum(KEYS).optional().describe('The key note'),
    minor: z.boolean().optional(),
    chords: z.enum(PROGRESSIONS.map(x => x.id) as [string, ...string[]]).optional().describe(PROGRESSIONS.map(x => `${x.id} = ${x.label}`).join(', ')),
    sound: z.enum(CHORD_SOUNDS.map(x => x.id) as [string, ...string[]]).optional().describe('The chord instrument'),
    parts: z.object({ drums: z.boolean().optional(), bass: z.boolean().optional(), chords: z.boolean().optional(), melody: z.boolean().optional() }).optional().describe('Turn parts on or off'),
    drums: z.object(Object.fromEntries(DRUM_PARTS.map(d => [d.id, z.string().regex(/^[x.]{16}$/).optional()])) as Record<string, z.ZodOptional<z.ZodString>>).optional()
      .describe(`Your own pattern per drum (${DRUM_PARTS.map(d => d.id).join(', ')}): ${STEPS} characters, x = a hit on that 16th note, . = rest, e.g. kick "x.....x...x....."`),
    tape: z.boolean().optional().describe('Warm, dusty tape sound'),
    swing: z.number().min(0).max(1).optional(),
    seed: z.number().int().min(1).optional().describe('Another number gives another melody over the same chords'),
  },
}, async ({ style, seconds, bpm, key, minor, chords, sound, parts, drums, tape, swing, seed }) => {
  try {
    const spec: BeatSpec = styleSpec(style, seed ?? 1)
    if (bpm !== undefined) spec.bpm = bpm
    if (key !== undefined) spec.root = KEYS.indexOf(key as (typeof KEYS)[number])
    if (minor !== undefined) spec.minor = minor
    if (chords) spec.progression = chords as BeatSpec['progression']
    if (sound) spec.chordSound = sound as BeatSpec['chordSound']
    if (parts) spec.parts = { ...spec.parts, ...Object.fromEntries(Object.entries(parts).filter(([, v]) => typeof v === 'boolean')) }
    if (drums) for (const d of DRUM_PARTS) { const row = drums[d.id]; if (row) spec.drums[d.id] = [...row].map(c => c === 'x') }
    if (tape !== undefined) spec.lofi = tape
    if (swing !== undefined) spec.swing = swing
    return madeText('Music', await api<Made>('/api/audio/beat', { method: 'POST', body: JSON.stringify({ spec, seconds }) }))
  } catch (e) { return fail(e) }
})

server.registerTool('make_voiceover', {
  title: 'Make a voiceover',
  description: 'Read words aloud with a voice installed on this computer (free, offline) and save it to the library. Leave voice empty for the best one; an unknown voice returns the list.',
  inputSchema: { text: z.string().min(1).max(5000), voice: z.string().optional().describe('A voice name on this computer, e.g. "Samantha"'), speed: z.enum(['slow', 'normal', 'fast']).optional() },
}, async ({ text: words, voice, speed }) => {
  try {
    if (voice) {
      const { voices } = await api<{ voices: { id: string; name: string; lang: string }[] }>('/api/audio/voice')
      if (!voices.some(v => v.id === voice)) return text(`No voice called "${voice}" here. Voices on this computer: ${voices.slice(0, 40).map(v => `${v.id} (${v.lang})`).join(', ')}.`)
    }
    return madeText('Voiceover', await api<Made>('/api/audio/voice', { method: 'POST', body: JSON.stringify({ text: words, voice, speed }) }))
  } catch (e) { return fail(e) }
})

server.registerTool('make_sound_effect', {
  title: 'Make a sound effect',
  description: `A ready sound effect, made on this computer (free) and saved to the library: ${SOUND_EFFECTS.map(x => `${x.id} (${x.hint.toLowerCase()})`).join(', ')}.`,
  inputSchema: { effect: z.enum(SOUND_EFFECTS.map(x => x.id) as [string, ...string[]]) },
}, async ({ effect }) => {
  try {
    return madeText('Sound effect', await api<Made>('/api/audio/effect', { method: 'POST', body: JSON.stringify({ effect }) }))
  } catch (e) { return fail(e) }
})

async function callGenerate(model: string, prompt: string | undefined, input: Json, wait: number, max: number) {
  const chosen = await route(model, input, 'auto')
  const schema = await api<{ fields: Field[] }>(`/api/schema?id=${encodeURIComponent(chosen.endpoint)}`)
  const promptField = schema.fields.find(f => f.role === 'prompt')
  const full: Json = { ...input }
  if (prompt && promptField) full[promptField.name] = prompt
  const cost = await estimate(chosen.endpoint, full)
  if ((cost != null && cost > max) || (cost == null && max === 0)) return text(`Not started: the estimate is ${usd(cost)}, above max_cost_usd ${usd(max)}. Ask the user first.`)
  const job = await api<Job>('/api/generate', { method: 'POST', body: JSON.stringify({ endpoint: chosen.endpoint, modelTitle: chosen.title, prompt: prompt ?? '', input: full, estCost: cost, source: SOURCE }) })
  const done = wait ? await waitFor(job.id, wait) : job
  const content: Content[] = [{ type: 'text', text: `Started ${chosen.title} for about ${usd(cost)}.\n${jobSummary(done)}` }]
  if (done.status === 'done') content.push(...await look(done))
  else if (done.status === 'queued' || done.status === 'running') content.push({ type: 'text', text: `Still ${done.status}. Call get_job("${done.id}", wait_seconds).` })
  return ok(content)
}

server.registerTool('enhance_prompt', {
  title: 'Enhance a prompt',
  description: 'Rewrite a short idea into a detailed prompt for the given studio (uses a cheap language model on fal; needs a fal key).',
  inputSchema: { prompt: z.string(), mode: MODE.optional() },
}, async ({ prompt, mode = 'image' }) => {
  try { return text((await api<{ prompt: string }>('/api/enhance', { method: 'POST', body: JSON.stringify({ prompt, mode }) })).prompt) } catch (e) { return fail(e) }
})

server.registerTool('organize_creation', {
  title: 'Organise a creation',
  description: 'Favourite or unfavourite a creation, move it to the trash, or restore it (all reversible).',
  inputSchema: { job_id: z.string(), action: z.enum(['favorite', 'unfavorite', 'trash', 'restore']) },
}, async ({ job_id, action }) => {
  try {
    const patch = action === 'favorite' ? { favorite: true } : action === 'unfavorite' ? { favorite: false } : { trashed: action === 'trash' }
    await api(`/api/jobs/${job_id}`, { method: 'PATCH', body: JSON.stringify(patch) })
    return text(`Done: ${action} ${job_id}.`)
  } catch (e) { return fail(e) }
})

server.registerTool('collections', {
  title: 'Collections',
  description: 'Collections are the user’s own folders in the library. list shows them; add puts creations in a collection by name (made if it doesn’t exist); remove takes creations out. The creations themselves are never deleted.',
  inputSchema: { action: z.enum(['list', 'add', 'remove']), name: z.string().optional(), job_ids: z.array(z.string()).optional() },
}, async ({ action, name, job_ids }) => {
  try {
    type Collection = { id: string; name: string; jobIds: string[] }
    const all = await api<Collection[]>('/api/collections')
    if (action === 'list') return text(all.length ? all.map(c => `- ${c.name}: ${c.jobIds.length} ${c.jobIds.length === 1 ? 'item' : 'items'}`).join('\n') : 'No collections yet.')
    if (!name?.trim() || !job_ids?.length) throw new Error('Pass the collection name and at least one job id.')
    // "job:<id>#2" and plain ids both name a creation.
    const ids = [...new Set(job_ids.map(x => x.replace(/^job:/, '').split('#')[0]))]
    const found = all.find(c => c.name.toLowerCase() === name.trim().toLowerCase())
    const before = new Set(found?.jobIds ?? [])
    const n = (k: number) => `${k} ${k === 1 ? 'creation' : 'creations'}`
    if (action === 'remove') {
      if (!found) throw new Error(`There is no collection called ${name}.`)
      const after = await api<Collection>(`/api/collections/${found.id}`, { method: 'PATCH', body: JSON.stringify({ remove: ids }) })
      return text(`Took ${n(before.size - after.jobIds.length)} out of ${found.name}; it has ${n(after.jobIds.length)} now.`)
    }
    const after = found
      ? await api<Collection>(`/api/collections/${found.id}`, { method: 'PATCH', body: JSON.stringify({ add: ids }) })
      : await api<Collection>('/api/collections', { method: 'POST', body: JSON.stringify({ name: name.trim(), jobIds: ids }) })
    const added = after.jobIds.filter(id => !before.has(id)).length
    const unknown = ids.filter(id => !after.jobIds.includes(id))
    return text(`${found ? 'Added' : `Made ${after.name} and added`} ${n(added)}${found ? ` to ${after.name}` : ''}${unknown.length ? `. Not found in the library: ${unknown.join(', ')}` : ''}.`)
  } catch (e) { return fail(e) }
})

server.registerTool('cancel_job', {
  title: 'Stop a creation',
  description: 'Stop a creation that is still queued or rendering.',
  inputSchema: { job_id: z.string() },
}, async ({ job_id }) => {
  try { return text(jobSummary(await api<Job>(`/api/jobs/${job_id}/cancel`, { method: 'POST' }))) } catch (e) { return fail(e) }
})

server.registerTool('characters', {
  title: 'Characters',
  description: 'Saved characters (a name plus reference images) for consistent faces and products. list, save (name + images as job refs/paths/URLs), or delete.',
  inputSchema: { action: z.enum(['list', 'save', 'delete']), name: z.string().optional(), images: z.array(z.string()).optional(), id: z.string().optional() },
}, async ({ action, name, images, id }) => {
  try {
    if (action === 'list') {
      const cast = await api<{ id: string; name: string; images: string[] }[]>('/api/cast')
      return text(cast.length ? cast.map(c => `- ${c.name} (id ${c.id}): ${c.images.join(', ')}`).join('\n') + '\nUse these image URLs in a model’s reference field.' : 'No saved characters yet.')
    }
    if (action === 'delete') { if (!id) throw new Error('Pass the character id.'); await api(`/api/cast?id=${encodeURIComponent(id)}`, { method: 'DELETE' }); return text('Deleted.') }
    if (!name || !images?.length) throw new Error('Saving needs a name and at least one image.')
    const urls = await Promise.all(images.map(resolveRef))
    const saved = await api<{ id: string }>('/api/cast', { method: 'POST', body: JSON.stringify({ id, name, images: urls }) })
    return text(`Saved ${name} (id ${saved.id}).`)
  } catch (e) { return fail(e) }
})

server.registerTool('set_daily_limit', {
  title: 'Set daily spending limit',
  description: 'Set the studio’s daily spending limit in USD (0 = no limit). Only change this when the user asks.',
  inputSchema: { usd: z.number().min(0) },
}, async ({ usd: limit }) => {
  try { await api('/api/settings', { method: 'PUT', body: JSON.stringify({ dailyBudget: limit }) }); return text(limit ? `Daily limit set to ${usd(limit)}.` : 'Daily limit removed.') } catch (e) { return fail(e) }
})

// ---------------------------------------------------------------- editor

type HistoryItem = { label: string; author: 'you' | 'claude'; at: number }
type ProjectView = { project: Project; undo: HistoryItem[]; redo: HistoryItem[]; trashedAt?: number; stacks?: Record<string, Stack> }
type EngineQuote = { id: string; title: string; blurb: string; modelTitle: string; endpoint: string; available: boolean; reason?: string; from: number; to: number; seconds: number; resolutions: string[]; resolution: string; costs: Record<string, number | null> }
type Quote = { clipId: string; selection: { from: number; to: number }; stack: string | null; basePrompt: string; engines: EngineQuote[] }

/** A take in words: its state, what the free seam check said, and its cost. */
function takeLine(t: Take, showing: boolean) {
  const check = t.check?.verdict ? ` Seam check: ${t.check.verdict === 'good' ? 'looks right' : t.check.verdict === 'small' ? 'small flaw' : 'should be redone'}${t.check.advice ? ` (${t.check.advice})` : ''}.` : t.check?.state === 'looking' ? ' Seam check still looking.' : ''
  const match = t.check?.match ? ` Joins measure ${t.check.match.start.toFixed(2)} / ${t.check.match.end.toFixed(2)} alike (1 = identical).` : ''
  const state = t.state === 'making' ? 'being made' : t.state === 'finishing' ? 'being blended in' : t.state === 'failed' ? `failed: ${t.error ?? 'unknown'}` : 'ready'
  return `take ${t.n} (id ${t.id}, ${t.engine}, ${t.resolution ?? ''}, ${usd(t.cost)}${t.author === 'claude' ? ', by Claude' : ''}): ${state}${showing ? ', SHOWN' : ''}.${t.change ? ` Asked: "${t.change}".` : ''}${check}${match}`
}
type ProjectSummary = { id: string; name: string; updatedAt: number; length: number; clips: number; canvas: Project['canvas']; trashedAt?: number }
type RenderState = { id: string; progress: number; state: 'running' | 'done' | 'failed'; job?: Job; error?: string }

/** The timeline as text: what plays when, and from which part of which file. */
function timeline(v: ProjectView) {
  const p = v.project
  const at = starts(p)
  const fps = p.canvas.fps
  const lines = [
    `Project ${p.id} "${p.name}" (version ${p.version}): ${projectLength(p).toFixed(3)} s, ${p.canvas.width}×${p.canvas.height} at ${fps} fps, background ${p.background ?? '#000000'}${p.wall ? `, LED wall of ${p.wall.across}×${p.wall.down} panels (lines in the preview only)` : ''}, ${p.clips.length} clip${p.clips.length === 1 ? '' : 's'} on the main lane, ${p.pieces?.length ?? 0} piece${p.pieces?.length === 1 ? '' : 's'} on top.`,
    ...(p.clips.length ? ['Main lane (plays behind the pieces, one clip after another):'] : []),
    ...p.clips.map((c, i) => {
      const line = `${i + 1}. clip ${c.id}: ${at[i].toFixed(3)}–${(at[i] + clipLength(c)).toFixed(3)} s on the timeline (${timecode(at[i], fps)}). Plays ${c.in.toFixed(3)}–${c.out.toFixed(3)} s of ${c.source.kind} "${c.source.title}" [${c.source.ref}], file length ${c.source.kind === 'image' ? 'still' : `${c.source.duration.toFixed(3)} s`}, ${c.source.width}×${c.source.height}${c.source.kind === 'video' ? `, ${c.source.fps} fps${c.source.hasAudio ? ', sound' : ', no sound'}` : ''}.`
      const st = c.stack ? v.stacks?.[c.stack] : undefined
      if (!st) return line
      return `${line}\n   Redone seconds ${st.from.toFixed(3)}–${st.to.toFixed(3)} of "${st.source.title}" [${st.source.ref}]. Shows ${c.take === 'original' ? 'the ORIGINAL' : `take ${st.takes.find(t => t.id === c.take)?.n ?? '?'}`}. Takes:${st.takes.length ? '' : ' none yet.'}${st.takes.map(t => `\n   - ${takeLine(t, t.id === c.take)}`).join('')}`
    }),
    ...pieceLines(p),
    ...musicLines(p),
    p.markers?.length ? `Markers: ${p.markers.slice(0, 60).map(m => `${m.id} "${m.name}" at ${m.t.toFixed(3)} s (${timecode(m.t, fps)})`).join('; ')}${p.markers.length > 60 ? ` and ${p.markers.length - 60} more` : ''}.` : 'No markers.',
    v.undo.length ? `Last changes: ${v.undo.slice(-5).map(h => `${h.label} (${h.author === 'claude' ? 'Claude' : 'the user'})`).join('; ')}.` : 'No changes yet.',
  ]
  return lines.join('\n')
}

/** The music lane in words: each track's place, level, fades and beats. */
function musicLines(p: Project): string[] {
  const s = p.sound
  if (!s?.tracks.length) return [`Music lane: empty (add a soundtrack with music.add). The video’s own sound is at ${Math.round((s?.clipVolume ?? 1) * 100)}%.`]
  const end = projectLength(p)
  return [
    `Music lane (under everything; the video’s own sound is at ${Math.round(s.clipVolume * 100)}%):`,
    ...s.tracks.map(t => {
      const len = t.out - t.in
      const beats = (t.beats ?? []).filter(b => b >= t.in && b <= t.out).map(b => t.start + b - t.in)
      const shown = beats.filter(b => b <= end).slice(0, 24).map(b => b.toFixed(2)).join(', ')
      return `- music ${t.id} "${t.name || t.source.title}" [${t.source.ref}]: ${t.start.toFixed(3)}–${(t.start + len).toFixed(3)} s on the timeline, plays ${t.in.toFixed(3)}–${t.out.toFixed(3)} s of a ${t.source.duration.toFixed(1)} s file, volume ${Math.round(t.volume * 100)}%, fades ${t.fadeIn}s in / ${t.fadeOut}s out${t.voice ? ', a voice (ducking music drops under it)' : ''}${t.duck ? ', ducks under the video’s sound and voices' : ''}${t.start + len > end + 0.01 ? ', runs past the end (fades out there)' : ''}.${t.bpm ? ` ${t.bpm} BPM; beats on the timeline at ${shown}${beats.length > 24 ? ' …' : ''} s.` : ' No steady beat found.'}`
    }),
  ]
}

/** The pieces on top, back to front, in words: where, how big, what they look like and how they move. */
function pieceLines(p: Project): string[] {
  const list = p.pieces ?? []
  if (!list.length) return []
  const r = (n: number) => Math.round(n)
  return ['Pieces on top (first = at the back, last = in front; x, y = top-left corner in canvas px):', ...list.map((k, i) => {
    const b = k.box
    const look = [
      k.shape === 'circle' ? 'circle' : k.radius ? `corners ${r(k.radius)} px` : '',
      k.fit === 'fit' ? 'shows it all' : '',
      k.zoom > 1 ? `zoom ${k.zoom.toFixed(2)}` : '',
      k.rotation ? `turned ${r(k.rotation)}°` : '',
      k.opacity < 1 ? `opacity ${k.opacity.toFixed(2)}` : '',
      (k.feather.l || k.feather.r || k.feather.t || k.feather.b) ? `soft edges l${r(k.feather.l)} r${r(k.feather.r)} t${r(k.feather.t)} b${r(k.feather.b)}` : '',
      k.border.width ? `border ${r(k.border.width)} px ${k.border.color}` : '',
      k.blend !== 'normal' ? `blend ${k.blend} (${BLENDS.find(x => x.id === k.blend)?.label})` : '',
      k.backdrop ? 'blurred fill behind' : '',
      k.shadow ? `shadow ${r(k.shadow.x)},${r(k.shadow.y)} blur ${r(k.shadow.blur)} ${k.shadow.color} ${k.shadow.opacity.toFixed(2)}` : '',
      k.group ? `in group ${k.group}` : '',
      k.locked ? 'LOCKED (the user can’t click it on the preview)' : '',
      k.hidden ? 'HIDDEN' : '',
    ].filter(Boolean).join(', ')
    const t = k.text
    const what = t ? `WORDS "${t.text.replace(/\n/g, ' / ')}" in ${t.font} ${t.weight}, ${r(t.size)} px, ${t.color}, ${t.align}${t.caps ? ', capitals' : ''}${t.width ? `, wraps at ${r(t.width)} px` : ''}${t.bg ? `, tag ${t.bg.color}` : ''}${t.stroke ? `, outline ${t.stroke.width} px ${t.stroke.color}` : ''}`
      : k.fill ? `COLOUR ${k.fill.color2 ? `gradient ${k.fill.color} to ${k.fill.color2} at ${k.fill.angle}°` : k.fill.color}` : ''
    const media = what ? `${what}${t ? ' (the box takes the words’ own size; change them with set.text)' : ''}` : k.source.kind === 'video' ? `plays ${k.in.toFixed(2)}–${k.out.toFixed(2)} s of the video${k.loop ? ' on a loop' : ''}${k.source.hasAudio ? `, volume ${k.volume}` : ''}` : 'still'
    const keys = k.keys?.length ? ` Motion keys (s from its start: dx,dy px, scale, turn, opacity, ease): ${k.keys.map(x => `${x.t.toFixed(2)}: ${r(x.dx)},${r(x.dy)} ×${x.scale.toFixed(2)} ${r(x.rotation)}° ${x.opacity.toFixed(2)} ${x.ease}`).join('; ')}.` : ' No motion.'
    return `${i + 1}. piece ${k.id} "${pieceName(k)}" [${k.source.ref}], ${k.source.kind} ${k.source.width}×${k.source.height}: box x ${r(b.x)}, y ${r(b.y)}, ${r(b.w)}×${r(b.h)}; shows ${k.start.toFixed(2)}–${pieceEnd(k).toFixed(2)} s, ${media}.${look ? ` Look: ${look}.` : ''}${keys}`
  })]
}

/** Frames of the finished canvas at the given times (main lane, pieces, blends and motion), as the export would show them. */
async function timelineFrames(p: Project, times: number[], max = 960): Promise<Content[]> {
  try {
    const frames = await api<{ t: number; jpeg: string }[]>(`/api/projects/${p.id}/frames?t=${times.slice(0, 12).map(t => t.toFixed(3)).join(',')}&max=${max}`)
    return frames.flatMap(f => {
      const on = (p.pieces ?? []).filter(k => onScreen(k, f.t)).map(k => k.id)
      return [{ type: 'text' as const, text: `Timeline ${f.t.toFixed(3)} s (${timecode(f.t, p.canvas.fps)})${on.length ? `, pieces showing: ${on.join(', ')}` : ''}:` }, { type: 'image' as const, data: f.jpeg, mimeType: 'image/jpeg' }]
    })
  } catch { return laneFrames(p, times) }
}

/** Frames of the main lane only, straight from the files (used if the canvas can't be drawn). */
async function laneFrames(p: Project, times: number[], max = 640): Promise<Content[]> {
  const out: Content[] = []
  for (const t of times.slice(0, 12)) {
    const hit = clipAt(p, t)
    if (!hit) continue
    const file = localPath(hit.clip.source.url)
    if (!file || !existsSync(file)) continue
    out.push({ type: 'text', text: `Timeline ${t.toFixed(3)} s (${timecode(t, p.canvas.fps)}), clip ${hit.index + 1}, ${hit.sourceTime.toFixed(3)} s into "${hit.clip.source.title}":` })
    if (hit.clip.source.kind === 'image') { out.push(await thumbnail(file, max)); continue }
    const jpg = `${tmp()}.jpg`
    try {
      await run('ffmpeg', ['-v', 'error', '-ss', hit.sourceTime.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale='min(${max},iw)':-2`, '-q:v', '4', '-y', jpg])
      out.push({ type: 'image', data: (await fs.readFile(jpg)).toString('base64'), mimeType: 'image/jpeg' })
    } catch { out.push({ type: 'text', text: '(that frame couldn’t be read)' }) } finally { fs.rm(jpg, { force: true }).catch(() => {}) }
  }
  return out
}

const BOX = z.object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() }).describe('Canvas pixels: x, y = top-left corner; w, h = size. It may hang off the frame')
const HEX = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const TEXT = z.object({
  text: z.string().min(1).max(2000).describe('The words; \n for a new line'),
  font: z.enum(FONT_IDS).optional().describe('Mac fonts, exactly as drawn in the export. Geeza Pro for Arabic'),
  weight: z.number().int().min(100).max(900).optional().describe('300 light … 400 regular … 700 bold … 900 black'),
  size: z.number().min(6).max(2000).optional().describe('Font size in canvas px'),
  color: HEX.optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  line: z.number().min(0.7).max(3).optional().describe('Line height, 1.2 = normal'),
  tracking: z.number().optional().describe('Extra px between letters'),
  width: z.number().min(0).optional().describe('Wrap lines at this many px; 0 = only where you put \n'),
  caps: z.boolean().optional(),
  bg: z.object({ color: HEX, padX: z.number().min(0), padY: z.number().min(0), radius: z.number().min(0) }).nullable().optional().describe('A rounded tag behind the words (price tags); null removes it'),
  stroke: z.object({ width: z.number().min(0), color: HEX }).nullable().optional().describe('An outline round each letter; null removes it'),
})
const FILL = z.object({ color: HEX, color2: HEX.nullable().optional().describe('A second colour makes a gradient; null makes it flat'), angle: z.number().optional().describe('Gradient direction in degrees, 90 = left to right') })
const PIECE_SET = z.object({
  ref: z.string().optional().describe('Swap the picture or video, keeping the place and motion'),
  name: z.string().max(80).optional(),
  box: z.object({ x: z.number().optional(), y: z.number().optional(), w: z.number().positive().optional(), h: z.number().positive().optional() }).optional(),
  rotation: z.number().optional().describe('Degrees, clockwise'),
  opacity: z.number().min(0).max(1).optional(),
  fit: z.enum(['fill', 'fit']).optional().describe('fill = fill the box (crops), fit = show it all'),
  focus: z.object({ x: z.number().min(0).max(1).optional(), y: z.number().min(0).max(1).optional() }).optional().describe('Which part stays in view when filling: 0..1 across and down'),
  zoom: z.number().min(1).max(4).optional(),
  shape: z.enum(['rect', 'circle']).optional(),
  radius: z.number().min(0).optional().describe('Corner rounding in px'),
  feather: z.object({ l: z.number().min(0).optional(), r: z.number().min(0).optional(), t: z.number().min(0).optional(), b: z.number().min(0).optional() }).optional().describe('Soft edges in px per side, so it melts into what’s behind'),
  border: z.object({ width: z.number().min(0).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() }).optional(),
  blend: z.enum(['normal', 'screen', 'multiply', 'overlay', 'add']).optional().describe('screen = black disappears (sparks, steam, light passing over a menu); multiply = white disappears; overlay; add = glow'),
  start: z.number().min(0).optional(), length: z.number().positive().optional(),
  in: z.number().min(0).optional(), out: z.number().min(0).optional().describe('Seconds of the source video it plays'),
  loop: z.boolean().optional().describe('Play the video again and again while it shows'),
  volume: z.number().min(0).max(2).optional(),
  hidden: z.boolean().optional(),
  locked: z.boolean().optional().describe('Locked pieces can’t be clicked on the preview (good for backgrounds)'),
  backdrop: z.boolean().optional().describe('With fit "fit": fill the empty bars with a blurred, dimmed copy instead of the background colour'),
  shadow: z.object({ x: z.number().optional(), y: z.number().optional(), blur: z.number().min(0).optional(), color: HEX.optional(), opacity: z.number().min(0).max(1).optional() }).nullable().optional().describe('Drop shadow under its shape (and its cut-out shape); null removes it. Defaults 0, 24, 48, #000000, 0.55'),
  text: TEXT.partial().optional().describe('For words pieces: only the fields to change; they are re-drawn and the box takes their new size'),
  fill: FILL.partial().optional().describe('For colour pieces'),
  keys: z.array(z.object({ t: z.number().min(0).describe('Seconds from the piece’s start'), dx: z.number().optional().describe('Px moved from the box'), dy: z.number().optional(), scale: z.number().positive().optional(), rotation: z.number().optional(), opacity: z.number().min(0).max(1).optional(), ease: z.enum(['smooth', 'linear', 'in', 'out']).optional().describe('How it eases INTO the next key') })).max(60).nullable().optional().describe('Motion keys, relative to the box; it holds before the first and after the last. null = no motion'),
}).describe('Only the fields to change')
const OP = z.discriminatedUnion('type', [
  z.object({ type: z.literal('add'), ref: z.string().describe('"job:<id>" or "job:<id>#2" from the library, or a file path on this Mac'), index: z.number().int().min(0).optional().describe('Position (0 = first); default the end'), in: z.number().min(0).optional().describe('Seconds into the file to start'), out: z.number().min(0).optional().describe('Seconds into the file to end (for a still: how long to show it)') }),
  z.object({ type: z.literal('split'), at: z.number().min(0).describe('Timeline seconds; snapped to a frame') }),
  z.object({ type: z.literal('trim'), clipId: z.string(), in: z.number().min(0).optional(), out: z.number().min(0).optional() }).describe('Change which part of the file a clip plays (seconds into the file)'),
  z.object({ type: z.literal('move'), clipId: z.string(), index: z.number().int().min(0) }),
  z.object({ type: z.literal('remove'), clipId: z.string() }),
  z.object({ type: z.literal('duplicate'), clipId: z.string() }),
  z.object({ type: z.literal('rename'), name: z.string() }),
  z.object({ type: z.literal('canvas'), width: z.number().int().optional(), height: z.number().int().optional(), fps: z.number().optional(), background: HEX.optional().describe('Colour behind everything, like "#14110f"'), wall: z.object({ across: z.number().int().min(1).max(24), down: z.number().int().min(1).max(24) }).nullable().optional().describe('LED wall panel grid, shown as lines in the user’s preview only (never exported); null hides it') }).describe('Output size, frame rate, background and LED wall panels; LED walls are 3840×1160 and 2080×624. To make the same board in another size as a NEW project, use editor_resize'),
  z.object({ type: z.literal('take'), clipId: z.string(), take: z.string().describe('A ready take id, or "original"') }).describe('Show another take of a redone clip (see editor_redo)'),
  z.object({ type: z.literal('piece.add'), ref: z.string().optional().describe('"job:<id>" or a file path on this Mac. Leave out for words or colour'), text: TEXT.optional().describe('Words instead of a file: headings, prices, labels. Drawn sharp on this Mac in real fonts; the box takes their size (box gives only x, y). Missing fields come from the brand (see editor_brand)'), fill: FILL.optional().describe('A block of colour or a gradient instead of a file (panels, bars behind words)'), id: z.string().regex(/^k[a-z0-9]{4,30}$/).optional().describe('Your own id (k + 4–30 lowercase letters/digits) so later edits in the same call can name it'), start: z.number().min(0).optional().describe('Timeline seconds it appears; default 0'), length: z.number().positive().optional().describe('Seconds it shows; default: a video plays once, a still lasts to the end of the project'), in: z.number().min(0).optional(), out: z.number().min(0).optional(), box: BOX.optional().describe('Where it sits; default half the frame, centred, in its own shape'), loop: z.boolean().optional().describe('Play the video again and again; on by default when length is longer than the video') }).describe('Put a picture or video ON TOP, anywhere on the canvas (a piece). Added last = in front'),
  z.object({ type: z.literal('piece.set'), pieceId: z.string(), set: PIECE_SET, label: z.string().max(40).optional().describe('Short verb for the history, like "Move" or "Round"') }).describe('Change any of a piece’s fields; only the ones you send'),
  z.object({ type: z.literal('piece.remove'), pieceId: z.string() }),
  z.object({ type: z.literal('piece.duplicate'), pieceId: z.string(), id: z.string().regex(/^k[a-z0-9]{4,30}$/).optional() }).describe('A copy, nudged and in front'),
  z.object({ type: z.literal('piece.order'), pieceId: z.string(), index: z.number().int().min(0).describe('0 = the back') }).describe('Bring forward or send back'),
  z.object({ type: z.literal('piece.split'), pieceId: z.string(), at: z.number().min(0), id: z.string().regex(/^k[a-z0-9]{4,30}$/).optional().describe('Id for the right half') }).describe('Cut a piece in two in time at timeline seconds'),
  z.object({ type: z.literal('piece.centre'), pieceId: z.string() }).describe('For a picture that fills its box: finds the dish (the main subject) and moves the picture so it sits in the middle of the box'),
  z.object({ type: z.literal('group'), pieceIds: z.array(z.string()).min(2).max(40) }).describe('Group pieces so they are picked and dragged together (a dish and its price tag)'),
  z.object({ type: z.literal('ungroup'), pieceIds: z.array(z.string()).min(1).max(40) }),
  z.object({ type: z.literal('align'), pieceIds: z.array(z.string()).min(1).max(40), how: z.enum(ALIGN_IDS).describe('left/centre/right/top/middle/bottom line up edges or centres; across/down space 3+ evenly. One piece lines up with the frame') }).describe('Line pieces up with each other, or space them evenly'),
  z.object({ type: z.literal('reveal'), pieceIds: z.array(z.string()).min(1).max(40), preset: z.enum(PRESET_IDS).describe('pop, price-pop or wipe read best'), step: z.number().min(0).max(5).optional().describe('Seconds between each one; default 0.35') }).describe('Bring pieces in one after another in reading order (top row first, left to right), with the same motion'),
  z.object({ type: z.literal('arrange'), pieceIds: z.array(z.string()).min(1).max(40).describe('In the order to place them'), boxes: z.array(z.object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() })).max(40).optional().describe('Your own places as FRACTIONS of the frame (0..1), one per piece in order, instead of a layout'), layout: z.enum(LAYOUT_IDS).optional().describe('centre = wide middle with the rest at the sides (a menu in the middle, videos left and right); three = three across; side = side by side; stack = stacked; hero = one big and two small; grid; corner = small ones up the right side; full = each fills the frame'), gap: z.number().min(0).optional().describe('Pixels between pieces'), margin: z.number().min(0).optional().describe('Pixels to the frame edge') }).describe('Lay pieces out in one step (a layout sorts them left to right first; boxes keep your order)'),
  z.object({ type: z.literal('music.add'), ref: z.string().describe('A sound file path on this Mac (WAV, MP3, M4A, AAC, FLAC, OGG, Opus), "job:<id>" for a sound or a video with sound in the library, or a library URL'), title: z.string().max(80).optional().describe('What to call it on the timeline; default the file or creation name'), id: z.string().regex(/^m[a-z0-9]{4,30}$/).optional().describe('Your own id (m + 4–30 lowercase letters/digits) so later edits in the same call can name it'), start: z.number().min(0).optional().describe('Timeline seconds it starts; default 0'), in: z.number().min(0).optional().describe('Seconds into the file to start playing'), out: z.number().min(0).optional().describe('Seconds into the file to stop; default the end (music past the end of the video fades out there)'), volume: z.number().min(0).max(2).optional().describe('1 = as recorded; default 0.8'), fadeIn: z.number().min(0).optional().describe('Seconds; default 0'), fadeOut: z.number().min(0).optional().describe('Seconds; default 1'), duck: z.boolean().optional().describe('Drop under the video’s own sound and any voice track (narration, dialogue); default false'), voice: z.boolean().optional().describe('This is a voiceover: it is never ducked, and music that ducks drops under it; default volume 1') }).describe('Put music, a voiceover or a sound bed on the MUSIC LANE under the video. Its beats are found by listening; read them with editor_open'),
  z.object({ type: z.literal('music.set'), trackId: z.string(), set: z.object({ name: z.string().max(80).optional(), start: z.number().min(0).optional(), in: z.number().min(0).optional(), out: z.number().min(0).optional(), volume: z.number().min(0).max(2).optional(), fadeIn: z.number().min(0).optional(), fadeOut: z.number().min(0).optional(), duck: z.boolean().optional() }).describe('Only the fields to change'), label: z.string().max(40).optional() }).describe('Change a music track'),
  z.object({ type: z.literal('music.remove'), trackId: z.string() }),
  z.object({ type: z.literal('mix'), clipVolume: z.number().min(0).max(2).describe('0 = silent, 1 = as recorded') }).describe('How loud the video’s own sound (clips and pieces) is under the music'),
  z.object({ type: z.literal('beat.cut'), trackId: z.string(), every: z.number().int().min(1).max(16).optional().describe('1 = every beat (default), 2 = every other, 4 = on the bar in 4/4') }).describe('Re-time the main lane so every cut lands on a beat of that track: each clip ends on the beat nearest to where it ends now (never longer than its file; redone seconds keep their length)'),
  z.object({ type: z.literal('motion'), pieceId: z.string(), preset: z.enum(PRESET_IDS).describe('across = travels to the other side of the frame (passes over what’s behind); slide-left/slide-right/slide-up = comes in from off that edge; pop; price-pop = bouncy with a tilt, for prices; wipe = slides in a little while fading; fade; push = slow zoom in; float; still = no motion'), delay: z.number().min(0).optional().describe('Seconds into the piece before it starts moving') }).describe('Replace a piece’s motion with a ready one; fine-tune with piece.set keys'),
  z.object({ type: z.literal('marker.add'), t: z.number().min(0).describe('Timeline seconds (snaps to a frame)'), name: z.string().max(60).optional().describe('A chapter title or a note, e.g. "Intro"; default "Marker n"'), color: z.enum(['yellow', 'red', 'green', 'blue', 'purple']).optional(), id: z.string().regex(/^n[a-z0-9]{4,30}$/).optional().describe('Your own id (n + 4–30 lowercase letters/digits)') }).describe('Put a named marker on the timeline: a chapter, a beat to hit, a note for the user. The user can copy markers as video chapters'),
  z.object({ type: z.literal('marker.set'), markerId: z.string(), set: z.object({ t: z.number().min(0).optional(), name: z.string().max(60).optional(), color: z.enum(['yellow', 'red', 'green', 'blue', 'purple']).optional() }) }).describe('Move, rename or recolour a marker'),
  z.object({ type: z.literal('marker.remove'), markerId: z.string() }).describe('Remove a marker'),
])

// ---------------------------------------------------------------- action shots

const ACTION_IDS = ACTIONS.map(a => a.id) as [string, ...string[]]
const SHOT_ID = z.string().regex(/^a[a-z0-9]{6,40}$/)
const LIST_SHOTS = 15

function shotText(s: PublicActionShot, detail: boolean) {
  const by = drawnBy(s.brief)
  const drawn = s.drawings.filter(d => d.url).length
  const missed = s.drawings.filter(d => d.escalated).length
  const kept = s.drawings.filter(d => d.blenderFrame).length
  const lines = [
    `${s.id} "${s.title}": ${s.status}${s.status === 'working' ? `, ${stageLabel(s.stage, by)}` : ''}.${s.note && s.note.toLowerCase() !== s.status ? ` ${s.note}` : ''}${s.error ? ` Error: ${s.error}` : ''}`,
    s.waitingUntil && s.status === 'working' ? `Waiting for the ChatGPT plan’s picture limit; it carries on by itself at ${new Date(s.waitingUntil).toLocaleTimeString()}.` : '',
    `Drawn by: ${by}; pose guides: ${s.brief.poseGuides}${s.blender ? ` (Blender ${s.blender})` : ''}. Drawings ready: ${drawn}.`,
    missed ? `${missed} drawing${missed === 1 ? '' : 's'} never matched the pose and use the closest try${kept ? ` (${kept} kept Blender’s own frame)` : ''}: look before presenting it.` : '',
    s.lookNote ? `Colours: ${s.lookNote}` : '',
    s.output ? `Finished video: library job:${s.output.jobId} (${s.output.seconds.toFixed(1)} s). Look at it with view_creation; show it with studio_window open.` : '',
    `Open it: ${STUDIO}/long?shot=${s.id}`,
  ]
  if (detail) lines.push(`Character: ${s.brief.character || '(from the character sheet)'}`, `Setting: ${s.brief.setting || '(from the background picture)'}`)
  return lines.filter(Boolean).join('\n')
}

/** A still picture for an action shot: "job:<id>" or a file on this computer, as a studio media link. */
async function libraryPicture(ref: string | undefined, what: string) {
  if (!ref) return undefined
  const url = await resolveRef(ref)
  if (!url.startsWith('/api/media/')) throw new Error(`The ${what} must be a picture in the library ("job:<id>") or a file on this computer, not a web link.`)
  if (!/\.(png|jpe?g|webp|avif)$/i.test(url.split(/[?#]/)[0])) throw new Error(`The ${what} must be a still picture (PNG, JPEG or WebP), not a video or a sound.`)
  return url
}

const words = (v: string | undefined) => (v ?? '').trim().replace(/\s+/g, ' ')

server.registerTool('action_shot_start', {
  title: 'Start an action shot',
  description: `A character performing a move with precise, frame-by-frame motion: Blender sets every pose and the timing, then the user’s ChatGPT plan draws the frames, and the studio adds the camera, effects and sound. Use this instead of generate or a paid video model whenever the request is one of these moves: ${ACTIONS.map(a => `"${a.id}" = ${a.label} (${a.seconds} s, vertical)`).join('; ')}. It runs on the ChatGPT plan (no charge per run) and takes about 15 minutes with drawn_by "redraw". Start it once, then poll action_shot with the id. Blender must be ready (studio_status) for every drawn_by except "plan" with pose_guides "off".`,
  inputSchema: {
    action: z.enum(ACTION_IDS).default(ACTION_IDS[0]),
    character: z.string().max(1500).optional().describe('Who does the move, in words: build, skin, hair, clothes and their colours, hand wraps or gloves. Blender builds the character from these words. Required unless drawn_by is "plan" with a sheet.'),
    setting: z.string().max(1500).optional().describe('Where it happens, in words: place, light, palette. Required unless background is given.'),
    background: z.string().optional().describe('A background picture to use instead of painting one: "job:<id>" or an image file on this computer'),
    drawn_by: z.enum(['redraw', 'blender', 'plan']).default('redraw').describe('redraw (recommended) = Blender poses every frame, the plan redraws them in a hand-drawn style; blender = Blender’s own toon frames (fastest, simpler look); plan = the plan draws every frame over Blender pose guides'),
    sheet: z.string().optional().describe('drawn_by "plan" only: a character sheet picture that fixes how the character looks ("job:<id>" or an image file on this computer)'),
    pose_guides: z.enum(['blender', 'off']).optional().describe('drawn_by "plan" only (default "blender"): trace every drawing over a Blender pose and check it. "off" works without Blender but the motion is far less precise'),
  },
}, async (a) => {
  try {
    const character = words(a.character), setting = words(a.setting)
    if (a.drawn_by !== 'plan' && (a.sheet || a.pose_guides)) throw new Error(`sheet and pose_guides only apply to drawn_by "plan": with "${a.drawn_by}", Blender builds the character from the words and always poses every frame. Leave them out, or use drawn_by "plan".`)
    if (character.length < 3 && !(a.drawn_by === 'plan' && a.sheet)) throw new Error(a.drawn_by === 'plan' ? 'Describe who does the move (character), or pass a character sheet.' : 'Describe who does the move (character): Blender builds the character from the words.')
    if (setting.length < 3 && !a.background) throw new Error('Describe the setting (a few words or more), or pass a background picture.')
    const [background, sheet] = await Promise.all([libraryPicture(a.background, 'background'), libraryPicture(a.sheet, 'character sheet')])
    const s = await api<PublicActionShot>('/api/motion', { method: 'POST', body: JSON.stringify({
      action: a.action, character, setting, background, sheet, drawnBy: a.drawn_by, poseGuides: a.drawn_by === 'plan' ? a.pose_guides ?? 'blender' : 'blender',
    }) })
    return text(`Action shot started. Show it to the user with studio_window navigate /long?shot=${s.id}, and read its progress with action_shot.\n${shotText(s, false)}`)
  } catch (e) { return fail(e) }
})

server.registerTool('action_shot', {
  title: 'Read action shots',
  description: `Without shot_id: the newest ${LIST_SHOTS} action shots with their status, and whether Blender and the ChatGPT plan are ready. With shot_id: that shot’s stage, progress, what it is waiting for, drawings that missed their pose, and the finished video’s library id (look at it with view_creation).`,
  inputSchema: { shot_id: SHOT_ID.optional() },
  annotations: { readOnlyHint: true },
}, async ({ shot_id }) => {
  try {
    if (!shot_id) {
      const { shots, can } = await api<{ shots: PublicActionShot[]; can: MotionAbilities }>('/api/motion')
      const head = `Blender: ${can.blender.found ? `ready (${can.blender.version ?? 'version unknown'})` : `not ready (${can.blender.reason ?? 'not found'})`}. ChatGPT plan: ${can.plan === true ? 'connected' : can.plan === false ? 'not connected (action shots need it)' : `couldn’t check${can.planError ? ` (${can.planError})` : ''}`}.`
      const more = shots.length > LIST_SHOTS ? `\n\n${shots.length - LIST_SHOTS} older shots not shown; read one by its id.` : ''
      return text([head, shots.length ? shots.slice(0, LIST_SHOTS).map(s => shotText(s, false)).join('\n\n') + more : 'No action shots yet. Start one with action_shot_start.'].join('\n\n'))
    }
    return text(shotText(await api<PublicActionShot>(`/api/motion/${shot_id}`), true))
  } catch (e) { return fail(e) }
})

server.registerTool('action_shot_control', {
  title: 'Stop or retry an action shot',
  description: 'action "stop" stops a shot that is still working (its pictures so far are kept); "retry" picks a failed or stopped shot up where it left off. A finished shot can’t be retried: start a new one to change it.',
  inputSchema: { shot_id: SHOT_ID, action: z.enum(['stop', 'retry']) },
}, async ({ shot_id, action }) => {
  try {
    const s = await api<PublicActionShot>(`/api/motion/${shot_id}`, { method: 'PATCH', body: JSON.stringify({ action }) })
    return text(`${action === 'stop' ? 'Stopped' : 'Picked up again'}.\n${shotText(s, false)}`)
  } catch (e) { return fail(e) }
})

// ---------------------------------------------------------------- long video

type FilmShot = { id: string; order: number; scene: number; line: string; picture: string; size: string; move: string; video: boolean; seconds: number; status: string; step?: string; error?: string; keyframe?: string; clip?: string }
type FilmDoc = {
  id: string; title: string; status: string; paused: boolean; stage: string; error?: string; spent: number
  brief: { idea: string; minutes: number; style: string; pay: string; budget: number; voice: string; aspect: string }
  estimate?: { low: number; high: number }; progress: { done: number; total: number }
  scenes: { title: string; summary: string; seconds: number }[]; characters: { id: string; name: string; status: string }[]
  shots?: FilmShot[]; output?: string; seconds?: number; checks?: { name: string; ok: boolean; detail: string }[]; notes?: string[]
  ledger?: { at: number; text: string }[]
}

function filmText(f: FilmDoc, detail: boolean) {
  const lines = [
    `${f.id} "${f.title}": ${f.status}${f.paused ? ' (paused)' : ''}.${f.stage && f.stage.toLowerCase() !== f.status ? ` ${f.stage}` : ''}${f.error ? ` Error: ${f.error}` : ''}`,
    `Brief: ${f.brief.minutes} min ${f.brief.style}, pictures: ${f.brief.pay}, voice: ${f.brief.voice}, ${f.brief.aspect}. Budget ${usd(f.brief.budget)}, spent ${usd(f.spent)}${f.estimate ? `, plan estimate ${f.estimate.high > 0 ? `${usd(f.estimate.low)}–${usd(f.estimate.high)}` : 'included in the plan (no paid runs)'}` : ''}.`,
    f.progress.total ? `Progress: ${f.progress.done}/${f.progress.total} shots.` : '',
    f.output ? `Finished film: ${STUDIO}${f.output} (${Math.round(f.seconds ?? 0)} s). Checks: ${f.checks?.map(c => `${c.ok ? 'ok' : 'FAIL'} ${c.name} (${c.detail})`).join('; ')}` : '',
    f.notes?.length ? `Notes: ${f.notes.join(' ')}` : '',
    `Open it: ${STUDIO}/long?film=${f.id}`,
  ]
  if (detail && f.shots?.length) {
    f.scenes.forEach((sc, i) => {
      lines.push(`\nScene ${i + 1}: ${sc.title} (${Math.round(sc.seconds)} s). ${sc.summary}`)
      for (const s of f.shots!.filter(x => x.scene === i)) lines.push(`  shot ${s.id} #${s.order + 1} [${s.status}${s.step ? `: ${s.step}` : ''}${s.error ? `: ${s.error}` : ''}] ${s.size}/${s.move}${s.video ? '/motion' : ''} ${s.seconds.toFixed(1)}s | "${s.line}" | ${s.picture}`)
    })
  }
  return lines.filter(Boolean).join('\n')
}

server.registerTool('long_video_start', {
  title: 'Start a long video',
  description: 'Plan a long film (30 seconds to 3 hours) from an idea: the studio writes the outline and every shot, then WAITS for approval. Nothing is made or charged until long_video_control action "make". Pictures: "plan" = stills from the user’s ChatGPT plan with smooth camera moves, and its motion shots are animated 3D scenes rendered in Blender on this computer (free; sets, props, vehicles, animals and simple stylised characters, not photo-real people), "mix" = plus real video for key moments, "full" = real video for every shot (about $0.10 per second of film). voice: "mac" (free, this Mac), "studio" (natural narrator, about 10 cents a minute), "none". budget_usd is a hard cap the film never spends past. Poll long_video with the id to read the plan.',
  inputSchema: {
    idea: z.string().min(3).max(6000), minutes: z.number().min(0.5).max(180),
    style: z.enum(['narrated', 'cinematic', 'ambient']).default('narrated'), pictures: z.enum(['plan', 'mix', 'full']).default('plan'),
    aspect: z.enum(['16:9', '9:16']).default('16:9'), voice: z.enum(['mac', 'studio', 'none']).optional(),
    narrator: z.enum(['Brian', 'George', 'Daniel', 'Alice', 'Charlotte', 'Lily', 'Eric', 'Will', 'Sarah', 'Bill']).optional(),
    music: z.string().optional().describe('A music track: "job:<id>", a file path or URL'), compose_music: z.boolean().optional().describe('Compose an instrumental score (about $0.60 per minute of music, up to 10 minutes, looped)'),
    references: z.array(z.string()).max(6).optional().describe('Photos of the main subject to keep exactly'), budget_usd: z.number().min(0).max(5000).default(0),
    max_cost_usd: z.number().min(0).optional().describe(`Refuse a budget above this (default $${DEFAULT_MAX_COST}). Raise it only after the user agreed to the budget.`),
  },
}, async (a) => {
  try {
    const cap = a.max_cost_usd ?? DEFAULT_MAX_COST
    if (a.budget_usd > cap) return text(`Not started: a budget of ${usd(a.budget_usd)} is above max_cost_usd ${usd(cap)}. Ask the user, then call again with a higher max_cost_usd, or start with a smaller budget.`)
    const music = a.music ? await resolveRef(a.music) : undefined
    const references = a.references ? await Promise.all(a.references.map(resolveRef)) : undefined
    const f = await api<FilmDoc>('/api/films', { method: 'POST', body: JSON.stringify({
      idea: a.idea, minutes: a.minutes, style: a.style, pay: a.pictures, aspect: a.aspect, voice: a.voice, narrator: a.narrator,
      music, makeMusic: a.compose_music, references, budget: a.budget_usd,
    }) })
    return text(`Planning started. The plan takes a few minutes; read it with long_video, then approve with long_video_control action "make".\n${filmText(f, false)}`)
  } catch (e) { return fail(e) }
})

server.registerTool('long_video', {
  title: 'Read a long video',
  description: 'Without film_id: every film with its status. With film_id: the film’s status, cost, progress and its whole plan (scenes and shots with ids), or the finished film’s link and quality checks. Pass look_at shot ids to see their pictures.',
  inputSchema: { film_id: z.string().optional(), look_at: z.array(z.string()).max(8).optional() },
  annotations: { readOnlyHint: true },
}, async ({ film_id, look_at }) => {
  try {
    if (!film_id) {
      const { films } = await api<{ films: FilmDoc[] }>('/api/films')
      return text(films.length ? films.map(f => filmText(f, false)).join('\n\n') : 'No long videos yet. Start one with long_video_start.')
    }
    const f = await api<FilmDoc>(`/api/films/${encodeURIComponent(film_id)}`)
    const pics = (look_at ?? []).map(id => f.shots?.find(s => s.id === id)?.keyframe).filter((u): u is string => !!u)
    const images = await Promise.all(pics.map(async u => {
      const res = await fetch(`${STUDIO}${u}?w=960`)
      return { type: 'image' as const, data: Buffer.from(await res.arrayBuffer()).toString('base64'), mimeType: res.headers.get('content-type') ?? 'image/jpeg' }
    }))
    return ok([{ type: 'text', text: filmText(f, true) }, ...images])
  } catch (e) { return fail(e) }
})

server.registerTool('long_video_control', {
  title: 'Run or change a long video',
  description: 'action: "make" approves the plan and starts making it (spends up to the budget; tell the user the estimate first), "pause", "resume" (also retries failed shots), "stop", "replan" (write the plan again, before making). budget_usd changes the cap. shot_id with line/picture/move/motion changes one shot (only what depends on it is remade; a finished film is rebuilt), redo remakes a part as is, drop removes it.',
  inputSchema: {
    film_id: z.string(), action: z.enum(['make', 'pause', 'resume', 'stop', 'replan']).optional(), budget_usd: z.number().min(0).max(5000).optional(),
    shot_id: z.string().optional(), line: z.string().max(600).optional(), picture: z.string().max(900).optional(),
    move: z.enum(['push_in', 'pull_out', 'pan_left', 'pan_right', 'tilt_up', 'tilt_down', 'drift', 'static']).optional(),
    motion: z.boolean().optional().describe('Real video for this shot (paid) instead of a camera move over its picture'),
    redo: z.enum(['picture', 'voice', 'motion', 'all']).optional(), drop: z.boolean().optional(),
    max_cost_usd: z.number().min(0).optional().describe(`Refuse to make, resume or change a film whose budget is above this (default $${DEFAULT_MAX_COST}). Raise it only after the user agreed to the budget.`),
  },
}, async (a) => {
  try {
    const id = encodeURIComponent(a.film_id)
    const cap = a.max_cost_usd ?? DEFAULT_MAX_COST
    // Making, resuming, raising the budget or changing a shot can all spend: the budget must be one the caller may approve.
    if (a.action === 'make' || a.action === 'resume' || a.budget_usd !== undefined || a.shot_id) {
      const now = await api<FilmDoc>(`/api/films/${id}`)
      const budget = a.budget_usd ?? now.brief.budget
      if (budget > cap) return text(`Not changed: the film’s budget is ${usd(budget)}, above max_cost_usd ${usd(cap)}${now.estimate ? ` (plan estimate ${usd(now.estimate.low)}–${usd(now.estimate.high)})` : ''}. Ask the user, then call again with a higher max_cost_usd.`)
    }
    if (a.shot_id) {
      await api(`/api/films/${id}/shots/${encodeURIComponent(a.shot_id)}`, { method: 'PATCH', body: JSON.stringify({ line: a.line, picture: a.picture, move: a.move, video: a.motion, redo: a.redo, drop: a.drop || undefined }) })
    }
    const f = a.action || a.budget_usd !== undefined
      ? await api<FilmDoc>(`/api/films/${id}`, { method: 'PATCH', body: JSON.stringify({ action: a.action, budget: a.budget_usd }) })
      : await api<FilmDoc>(`/api/films/${id}`)
    return text(filmText(f, false))
  } catch (e) { return fail(e) }
})

server.registerTool('editor_projects', {
  title: 'List editor projects',
  description: 'The user’s editor projects (timelines of clips cut from the library), newest first.',
  inputSchema: { include_trash: z.boolean().optional() },
  annotations: { readOnlyHint: true },
}, async ({ include_trash }) => {
  try {
    const list = (await api<ProjectSummary[]>('/api/projects')).filter(p => include_trash || !p.trashedAt)
    if (!list.length) return text('No editor projects yet. Make one with editor_create.')
    return text(list.map(p => `- ${p.id} "${p.name}": ${p.length.toFixed(1)} s, ${p.clips} clips, ${p.canvas.width}×${p.canvas.height}, edited ${new Date(p.updatedAt).toLocaleString()}${p.trashedAt ? ' (in the trash)' : ''}`).join('\n'))
  } catch (e) { return fail(e) }
})

server.registerTool('editor_open', {
  title: 'Open an editor project',
  description: 'Read a project: every main-lane clip (id, where it sits, which seconds of which file it plays) and every piece on top (id, box, look, timing, motion keys). Pass look_at (timeline seconds) to see those exact finished frames, pieces and all.',
  inputSchema: { project_id: z.string(), look_at: z.array(z.number().min(0)).max(12).optional().describe('Timeline times in seconds to show as pictures') },
  annotations: { readOnlyHint: true },
}, async ({ project_id, look_at }) => {
  try {
    const v = await api<ProjectView>(`/api/projects/${project_id}`)
    return ok([{ type: 'text', text: timeline(v) }, ...(look_at?.length ? await timelineFrames(v.project, look_at) : [])])
  } catch (e) { return fail(e) }
})

server.registerTool('editor_create', {
  title: 'New editor project',
  description: 'Start a project, optionally with clips in order. The first clip sets the size and frame rate. The user sees it in the Editor tab.',
  inputSchema: { name: z.string().optional(), clips: z.array(z.string()).max(50).optional().describe('"job:<id>" refs or file paths, in order') },
}, async ({ name, clips = [] }) => {
  try {
    const refs = await Promise.all(clips.map(r => /^job:/.test(r.trim()) ? r.trim() : resolveRef(r)))
    const p = await api<Project>('/api/projects', { method: 'POST', body: JSON.stringify({ name, refs }) })
    return text(`${timeline({ project: p, undo: [], redo: [] })}\nOpen it at ${STUDIO}/editor?p=${p.id}`)
  } catch (e) { return fail(e) }
})

server.registerTool('editor_edit', {
  title: 'Edit a project',
  description: 'Apply edits, live in the user’s editor, as one undoable step labelled as yours. Edits run in order, each on the result of the one before: after a split, read the new ids with editor_open. Times are seconds; splits and trims snap to frames. Pass base_version (from editor_open) so the edit is refused if the user changed the project meanwhile.\n\nTwo layers: the MAIN LANE (add/split/trim/move/remove clips) plays one clip after another, filling the frame; PIECES (piece.*) are pictures and videos placed anywhere on top, any size, shape, blend and motion, each with its own time. A board like "a wide menu in the middle, a video on each side, steam drifting across the menu" is: canvas (size, background) → piece.add each (give them ids) → arrange layout "centre" → piece.set the look (blend "screen" lets a dark-backed video pass light over the menu; feather melts edges; radius/border) → motion "across" or keys. Words and colour are pieces too: piece.add with text (a heading, a price tag with bg, a label) or fill (a colour block or gradient); group a dish with its price, align and reveal them in order, centre a picture on its dish, add a shadow. The MUSIC LANE (music.*) holds soundtracks under everything: music.add a WAV/MP3 file or a library sound, set volume and fades, duck it under narration, set the video’s own level with mix, and beat.cut to land the cuts on its beats. MARKERS (marker.*) name moments on the timeline, like chapters of a long video. Exports are levelled to −14 LUFS. Pass look_at to see the finished frames (they are the export, exactly).',
  inputSchema: { project_id: z.string(), ops: z.array(OP).min(1).max(100), base_version: z.number().int().optional(), label: z.string().max(80).optional().describe('What this step does, shown in the history (e.g. "Cut the shaky start")'), look_at: z.array(z.number().min(0)).max(12).optional() },
}, async ({ project_id, ops, base_version, label, look_at }) => {
  try {
    const local = async (ref: string) => /^job:/.test(ref.trim()) ? ref.trim() : resolveRef(ref)
    const wire = await Promise.all(ops.map(async op =>
      op.type === 'add' ? { ...op, ref: await local(op.ref) }
      : op.type === 'piece.add' ? (op.ref ? { ...op, ref: await local(op.ref) } : op)
      : op.type === 'piece.set' && op.set.ref ? { ...op, set: { ...op.set, ref: await local(op.set.ref) } }
      : op.type === 'music.add' ? { ...op, ref: await local(op.ref), title: op.title ?? (/^job:|^https?:|^\/api\//.test(op.ref.trim()) ? undefined : path.parse(op.ref.trim()).name) }
      : op))
    const v = await api<ProjectView>(`/api/projects/${project_id}/ops`, { method: 'POST', body: JSON.stringify({ ops: wire, author: 'claude', baseVersion: base_version, label }) })
    return ok([{ type: 'text', text: `Done. The user can undo it in the editor.\n${timeline(v)}` }, ...(look_at?.length ? await timelineFrames(v.project, look_at) : [])])
  } catch (e) { return fail(e) }
})

server.registerTool('editor_undo', {
  title: 'Undo or redo in a project',
  description: 'Step back (or forward) one change in a project’s history, whoever made it.',
  inputSchema: { project_id: z.string(), step: z.enum(['undo', 'redo']).optional() },
}, async ({ project_id, step = 'undo' }) => {
  try {
    const v = await api<ProjectView & { label: string | null }>(`/api/projects/${project_id}/history`, { method: 'POST', body: JSON.stringify({ step }) })
    return text(`${v.label ? `${step === 'undo' ? 'Undid' : 'Redid'}: ${v.label}.` : `Nothing to ${step}.`}\n${timeline(v)}`)
  } catch (e) { return fail(e) }
})

server.registerTool('editor_redo_quote', {
  title: 'Price redoing some seconds',
  description: 'Before editor_redo: the ways to remake some seconds of a video clip, what each would replace (padded so the joins blend), and what each costs at each quality. Spends nothing. For a clip that already has takes, leave from/to out: the span is fixed. Bridge builds new seconds between the frame before and after (best match); Rework keeps the motion and changes what is asked.',
  inputSchema: { project_id: z.string(), clip_id: z.string(), from: z.number().min(0).optional().describe('Timeline seconds'), to: z.number().min(0).optional().describe('Timeline seconds') },
  annotations: { readOnlyHint: true },
}, async ({ project_id, clip_id, from, to }) => {
  try {
    const q = await api<Quote>(`/api/projects/${project_id}/redo`, { method: 'POST', body: JSON.stringify({ clipId: clip_id, from, to }) })
    return text([
      `Seconds ${q.selection.from.toFixed(3)}–${q.selection.to.toFixed(3)} into the clip's file${q.stack ? ' (fixed: this clip already has takes)' : ''}.${q.basePrompt ? ` Original prompt, kept for every take: "${q.basePrompt.slice(0, 300)}".` : ''}`,
      ...q.engines.map(e => `- ${e.id} (${e.title}, ${e.modelTitle}, endpoint ${e.endpoint}): ${e.available ? `remakes ${e.from.toFixed(3)}–${e.to.toFixed(3)} s of the file, bills ${e.seconds} s. ${e.resolutions.map(r => `${r} ${usd(e.costs[r])}`).join(', ')} (default ${e.resolution}). ${e.blurb}` : `not available: ${e.reason}`}`),
      'Tell the user the cost before making a take, unless they already agreed to it.',
    ].join('\n'))
  } catch (e) { return fail(e) }
})

server.registerTool('editor_redo', {
  title: 'Redo some seconds (costs money)',
  description: 'Make a new take of some seconds of a video clip: the span becomes its own clip, the take is made in the background, cut to the span, colour-matched and blended in, and replaces what the clip shows when it is ready (one undoable step). Every take is kept; switch with editor_edit {type:"take"}. Price it with editor_redo_quote first and pass max_cost_usd: a take that would cost more is not started. The daily limit applies. Follow the take with editor_takes.',
  inputSchema: {
    project_id: z.string(), clip_id: z.string(),
    from: z.number().min(0).optional().describe('Timeline seconds (not needed when the clip already has takes)'), to: z.number().min(0).optional(),
    engine: z.string().describe('From editor_redo_quote: bridge, bridge-quick or rework'),
    endpoint: z.string().optional().describe('From editor_redo_quote: the service and model it quoted, so the take runs there and nowhere else'),
    resolution: z.string().optional(),
    change: z.string().max(1000).optional().describe('What should be different in these seconds. The original prompt is kept; only this is added.'),
    max_cost_usd: z.number().min(0).describe('The most this take may cost'),
  },
}, async ({ project_id, clip_id, from, to, engine, endpoint, resolution, change, max_cost_usd }) => {
  try {
    const v = await api<ProjectView>(`/api/projects/${project_id}/takes`, { method: 'POST', body: JSON.stringify({ clipId: clip_id, from, to, engine, endpoint, resolution, change, author: 'claude', maxCost: max_cost_usd }) })
    return text(`Started. It runs in the background and shows up in the user's editor; follow it with editor_takes.\n${timeline(v)}`)
  } catch (e) { return fail(e) }
})

server.registerTool('editor_takes', {
  title: 'Follow takes',
  description: 'The takes of redone clips: state, cost and the free seam check (measured join likeness plus a look by Claude on the user\'s plan). Waits up to wait_seconds for takes still being made or checked. Pass look_at (timeline seconds) to see frames.',
  inputSchema: { project_id: z.string(), wait_seconds: z.number().int().min(0).max(900).optional(), look_at: z.array(z.number().min(0)).max(12).optional() },
  annotations: { readOnlyHint: true },
}, async ({ project_id, wait_seconds = 0, look_at }) => {
  try {
    const busy = (v: ProjectView) => Object.values(v.stacks ?? {}).some(st => st.takes.some(t => t.state === 'making' || t.state === 'finishing' || t.check?.state === 'looking'))
    let v = await api<ProjectView>(`/api/projects/${project_id}`)
    const end = Date.now() + wait_seconds * 1000
    while (busy(v) && Date.now() < end) {
      await new Promise(res => setTimeout(res, 3000))
      v = await api<ProjectView>(`/api/projects/${project_id}`)
    }
    return ok([{ type: 'text', text: `${busy(v) ? 'Some takes are still going.' : 'Nothing is still going.'}\n${timeline(v)}` }, ...(look_at?.length ? await timelineFrames(v.project, look_at) : [])])
  } catch (e) { return fail(e) }
})

server.registerTool('editor_take_action', {
  title: 'Stop or re-check a take',
  description: 'stop: stop a take still being made. check: run the free seam check on a ready take again.',
  inputSchema: { project_id: z.string(), take_id: z.string(), action: z.enum(['stop', 'check']) },
}, async ({ project_id, take_id, action }) => {
  try {
    const v = await api<ProjectView>(`/api/projects/${project_id}/takes/${take_id}`, { method: 'POST', body: JSON.stringify({ action }) })
    return text(`${action === 'stop' ? 'Stopped.' : 'Checking again.'}\n${timeline(v)}`)
  } catch (e) { return fail(e) }
})

server.registerTool('editor_resize', {
  title: 'Make a project in another size',
  description: 'A NEW project copied from this one at another size (vertical 1080×1920, square, LED wall…): everything is moved to the same place in the new frame and scaled to fit, words re-drawn sharp, full-frame backgrounds still fill it. The original is left as it is. Check it with look_at and fix anything with editor_edit.',
  inputSchema: { project_id: z.string(), width: z.number().int().min(64).max(7680), height: z.number().int().min(64).max(4320), name: z.string().max(80).optional(), look_at: z.array(z.number().min(0)).max(12).optional() },
}, async ({ project_id, width, height, name, look_at }) => {
  try {
    const p = await api<Project>(`/api/projects/${project_id}/resize`, { method: 'POST', body: JSON.stringify({ width, height, name }) })
    return ok([{ type: 'text', text: `${timeline({ project: p, undo: [], redo: [] })}\nOpen it at ${STUDIO}/editor?p=${p.id}` }, ...(look_at?.length ? await timelineFrames(p, look_at) : [])])
  } catch (e) { return fail(e) }
})

server.registerTool('editor_brand', {
  title: 'Brand colours and fonts',
  description: 'The user’s brand: colours (offered beside every colour picker; the first is the accent, then dark, then light) and the fonts for headings and text, used for new words. Leave the fields out to read it; send any to change them for every project.',
  inputSchema: { colors: z.array(HEX).max(12).optional(), heading: z.enum(FONT_IDS).optional(), body: z.enum(FONT_IDS).optional() },
}, async ({ colors, heading, body }) => {
  try {
    const change = { ...(colors ? { colors } : {}), ...(heading ? { heading } : {}), ...(body ? { body } : {}) }
    const b = Object.keys(change).length ? await api<Brand>('/api/brand', { method: 'PUT', body: JSON.stringify(change) }) : await api<Brand>('/api/brand')
    return text(`Brand colours: ${b.colors.join(', ') || 'none'}. Headings in ${b.heading}, text in ${b.body}. Fonts available: ${FONTS.map(f => f.id).join(', ')}.`)
  } catch (e) { return fail(e) }
})

server.registerTool('editor_export', {
  title: 'Export a project',
  description: 'Render the timeline to one MP4 (H.264, plays everywhere) saved in the library. Free, made on this Mac. Waits up to wait_seconds and shows frames of the result.',
  inputSchema: { project_id: z.string(), wait_seconds: z.number().int().min(0).max(900).optional() },
}, async ({ project_id, wait_seconds = 300 }) => {
  try {
    let r = await api<RenderState>(`/api/projects/${project_id}/render`, { method: 'POST', body: '{}' })
    const end = Date.now() + wait_seconds * 1000
    while (r.state === 'running' && Date.now() < end) {
      await new Promise(res => setTimeout(res, 1000))
      r = (await api<{ render: RenderState | null }>(`/api/projects/${project_id}/render`)).render ?? r
    }
    if (r.state === 'failed') return text(r.error ?? 'The export failed.')
    if (r.state === 'running') return text(`Still exporting (${Math.round(r.progress * 100)}%). Call editor_export again to keep waiting; it won’t start a second export.`)
    return ok([{ type: 'text', text: `Exported to the library as creation ${r.job!.id} (ref "job:${r.job!.id}").` }, ...await look(r.job!)])
  } catch (e) { return fail(e) }
})

// ---------------------------------------------------------------- ChatGPT plan, memory and the studio window

type CodexWindow = { usedPercent: number; minutes: number | null; resetsAt: number | null }
async function codexUsageLine() {
  try {
    const c = await api<{ limits: { fiveHour: CodexWindow | null; week: CodexWindow | null } | null; plan: string | null; picturesToday?: number; picturesPausedUntil?: number | null }>('/api/codex/status')
    const w = (x: CodexWindow | null, name: string) => x ? `${name} ${x.usedPercent}% used${x.resetsAt ? ` (resets ${new Date(x.resetsAt).toLocaleString()})` : ''}` : null
    const parts = [w(c.limits?.fiveHour ?? null, '5-hour window'), w(c.limits?.week ?? null, 'week')].filter(Boolean)
    const pictures = c.picturesToday !== undefined ? ` Pictures made on the plan today: ${c.picturesToday} (the plan has a daily picture limit it doesn’t publish${c.picturesPausedUntil ? `; it is reached until ${new Date(c.picturesPausedUntil).toLocaleString()}` : ''}).` : ''
    return `ChatGPT ${c.plan ?? ''} plan, Codex allowance: ${parts.length ? parts.join('; ') : 'unknown'}.${pictures} Above about 85% of the 5-hour window, prefer cheap paid models for big batches.`
  } catch { return 'ChatGPT plan usage: unavailable right now.' }
}

server.registerTool('remember', {
  title: 'Remember a preference',
  description: 'Save something the user wants every future creation to follow (taste, brand rules, things to avoid). Only when the user says so or clearly states a lasting preference. Every Codex run and the Director read these.',
  inputSchema: { note: z.string().min(2).max(300) },
}, async ({ note }) => {
  try { await api('/api/codex/brain', { method: 'POST', body: JSON.stringify({ text: note, by: 'director' }) }); return text(`Remembered: ${note}`) } catch (e) { return fail(e) }
})

server.registerTool('preferences', {
  title: 'What the studio has learned',
  description: 'The user’s saved preferences (with ids for forget) and what they keep, by model: made, favourited, thrown away, failed. Use it to choose models and write prompts they will like.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, async () => {
  try {
    const b = await api<{ notes: { id: string; text: string; by: string }[]; board: { title: string; made: number; kept: number; trashed: number; failed: number }[] }>('/api/codex/brain')
    return text([
      b.notes.length ? `Preferences:\n${b.notes.map(n => `- (${n.id}) ${n.text}${n.by === 'director' ? ' [saved by the Director]' : ''}`).join('\n')}` : 'No saved preferences yet.',
      b.board.length ? `What they keep (made / favourited / thrown away / failed):\n${b.board.slice(0, 15).map(r => `- ${r.title}: ${r.made} / ${r.kept} / ${r.trashed} / ${r.failed}`).join('\n')}` : '',
    ].filter(Boolean).join('\n\n'))
  } catch (e) { return fail(e) }
})

server.registerTool('forget', {
  title: 'Forget a preference',
  description: 'Remove a saved preference by its id (from preferences). Only when the user asks.',
  inputSchema: { id: z.string() },
}, async ({ id }) => {
  try { await api(`/api/codex/brain?id=${encodeURIComponent(id)}`, { method: 'DELETE' }); return text('Forgotten.') } catch (e) { return fail(e) }
})

server.registerTool('studio_window', {
  title: 'Control the studio window',
  description: 'Drive the studio the user is looking at: open a page (/image, /video, /edit, /audio, /editor, /library, /models, /long, /long?film=<id>, /long?mode=action, /long?shot=<id>), show a creation full screen, open an editor project, fill a studio with a model, prompt and files for the user to review, or show a short message.',
  inputSchema: {
    action: z.enum(['navigate', 'open', 'prefill', 'editor', 'toast']),
    path: z.string().optional().describe('navigate: a studio path like /video'),
    job_id: z.string().optional().describe('open: the creation to show'),
    project_id: z.string().optional().describe('editor: the project to open'),
    mode: MODE.optional().describe('prefill: which studio'),
    model: z.string().optional().describe('prefill: model id'),
    prompt: z.string().optional().describe('prefill: the prompt'),
    media: z.array(z.string()).optional().describe('prefill: "job:<id>" refs to attach'),
    text: z.string().optional().describe('toast: the message'),
  },
}, async (a) => {
  try {
    let cmd: Json
    if (a.action === 'navigate') {
      if (!a.path || !STUDIO_PATH.test(a.path)) throw new Error('path must be /, /image, /video, /edit, /audio, /editor, /library, /models, /long, /long?film=<id>, /long?mode=action or /long?shot=<id>.')
      cmd = { type: 'navigate', path: a.path }
    } else if (a.action === 'open') {
      if (!a.job_id) throw new Error('job_id is required.')
      cmd = { type: 'open', jobId: a.job_id }
    } else if (a.action === 'editor') {
      if (!a.project_id) throw new Error('project_id is required.')
      cmd = { type: 'editor', projectId: a.project_id }
    } else if (a.action === 'prefill') {
      if (!a.mode) throw new Error('mode is required.')
      const media = await Promise.all((a.media ?? []).map(m => resolveRef(m)))
      cmd = { type: 'prefill', mode: a.mode, endpoint: a.model, prompt: a.prompt, media }
    } else {
      cmd = { type: 'toast', text: (a.text ?? '').slice(0, 200) }
    }
    await api('/api/codex/ui', { method: 'POST', body: JSON.stringify(cmd) })
    return text('Done: the studio window was updated.')
  } catch (e) { return fail(e) }
})

await server.connect(new StdioServerTransport())
