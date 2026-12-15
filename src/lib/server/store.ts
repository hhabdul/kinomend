import 'server-only'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { CastMember, Collection, Job, Settings } from '../types'
import { currentJobType } from '../brand'

/**
 * Everything lives in ./data next to the app: small JSON files plus a media folder.
 * Writes are atomic (temp file + rename) and serialised through one in-process lock,
 * which is plenty for a single-person studio.
 */
export const DATA_DIR = process.env.STUDIO_DATA_DIR ?? path.join(process.cwd(), 'data')
export const MEDIA_DIR = path.join(DATA_DIR, 'media')

/**
 * The real path of a file inside the media folder, or null. Symlinks are followed before the check,
 * so a link placed in data/media can't hand out files from elsewhere on this Mac.
 */
export async function mediaFile(parts: string[]): Promise<string | null> {
  const file = path.resolve(MEDIA_DIR, ...parts)
  try {
    const [real, root] = await Promise.all([fs.realpath(file), fs.realpath(MEDIA_DIR)])
    const inside = path.relative(root, real)
    return inside && !inside.startsWith('..') && !path.isAbsolute(inside) ? real : null
  } catch { return null }
}

const g = globalThis as unknown as { __studioLock?: Promise<unknown> }

async function locked<T>(fn: () => Promise<T>): Promise<T> {
  const prev = g.__studioLock ?? Promise.resolve()
  let release!: () => void
  const next = new Promise<void>(r => (release = r))
  g.__studioLock = prev.then(() => next)
  await prev.catch(() => {})
  try { return await fn() } finally { release() }
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  let value: T
  try { value = JSON.parse(await fs.readFile(path.join(DATA_DIR, file), 'utf8')) as T } catch { return fallback }
  // Library entries saved by older versions carry the studio's own job types under an older prefix.
  if (file === 'jobs.json' && Array.isArray(value)) for (const j of value as Job[]) if (typeof j.endpoint === 'string') j.endpoint = currentJobType(j.endpoint)
  return value
}

async function writeJson(file: string, value: unknown) {
  const target = path.join(DATA_DIR, file)
  await fs.mkdir(path.dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(value, null, 1))
  await fs.rename(tmp, target)
}

/** Read-modify-write under the lock. */
export function update<T>(file: string, fallback: T, fn: (value: T) => T | void): Promise<T> {
  return locked(async () => {
    const value = await readJson(file, fallback)
    const next = (fn(value) ?? value) as T
    await writeJson(file, next)
    return next
  })
}

export const read = readJson

// ---------- Jobs ----------
export const listJobs = () => readJson<Job[]>('jobs.json', [])
export async function getJob(id: string) { return (await listJobs()).find(j => j.id === id) }
export async function saveJob(job: Job) {
  await update<Job[]>('jobs.json', [], jobs => {
    const i = jobs.findIndex(j => j.id === job.id)
    if (i >= 0) jobs[i] = job
    else jobs.unshift(job)
  })
  return job
}
/** Apply a patch, optionally only while `onlyIf` holds (so a cancel can't be overwritten). Returns the job as stored. */
export async function patchJob(id: string, patch: Partial<Job>, onlyIf?: (job: Job) => boolean) {
  let out: Job | undefined
  await update<Job[]>('jobs.json', [], jobs => {
    const j = jobs.find(x => x.id === id)
    if (j && (!onlyIf || onlyIf(j))) Object.assign(j, patch)
    out = j
  })
  return out
}
export async function removeJobs(ids: string[]) {
  const set = new Set(ids)
  let removed: Job[] = []
  await update<Job[]>('jobs.json', [], jobs => {
    removed = jobs.filter(j => set.has(j.id))
    return jobs.filter(j => !set.has(j.id))
  })
  return removed
}

// ---------- Settings ----------
export const DEFAULT_SETTINGS: Settings = { enhancerModel: 'google/gemini-2.5-flash', pinned: {} }
export async function getSettings(): Promise<Settings> {
  return { ...DEFAULT_SETTINGS, ...(await readJson<Partial<Settings>>('settings.json', {})) }
}
export function saveSettings(patch: Partial<Settings>) {
  return update<Settings>('settings.json', DEFAULT_SETTINGS, s => ({ ...DEFAULT_SETTINGS, ...s, ...patch }))
}

// ---------- Cast (saved characters) ----------
export const listCast = () => readJson<CastMember[]>('cast.json', [])
export function saveCast(fn: (cast: CastMember[]) => CastMember[] | void) { return update<CastMember[]>('cast.json', [], fn) }

export function newId(prefix = '') {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

// ---------- Collections ----------
export const listCollections = () => readJson<Collection[]>('collections.json', [])
export function saveCollections(fn: (list: Collection[]) => Collection[] | void) { return update<Collection[]>('collections.json', [], fn) }
