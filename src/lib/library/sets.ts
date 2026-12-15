import type { Job } from '../types'

/**
 * The library's sets: creations that belong together, shown as one stack.
 * - production: a finished film or action shot (its pieces live behind it, not in the library)
 * - variations: one prompt sent to several models at once
 * - takes: the same idea made again (similar prompts within two days), and edits, animations,
 *   upscales and retries of a creation, which stack on the creation they came from
 * - single: anything that stands alone
 */
export type SetKind = 'production' | 'variations' | 'takes' | 'single'
export type LibrarySet = { id: string; kind: SetKind; title: string; cover: Job; items: Job[]; updatedAt: number }

const WINDOW = 48 * 3600_000
const SIMILAR = 0.6

/** Studio pieces made by a film or an action shot, kept with it rather than listed on their own. */
export const isPiece = (j: { id: string; batchId?: string }) =>
  (!!j.batchId?.startsWith('film:') && !j.id.startsWith('film-')) || (!!j.batchId?.startsWith('motion:') && !j.id.startsWith('motion-'))

/** A run that can be sent again as it was: a model run that didn't finish (not a film, shot or edit export). */
export const canRetry = (j: Job) => (j.status === 'failed' || j.status === 'canceled') && !isPiece(j) && !j.endpoint.startsWith('kinomend/')

/** The film or action shot a production result belongs to ("motion-abc" to "abc"), or null. */
export const productionOf = (j: Job) => /^(?:film|motion)-([a-z0-9]{6,40})$/.exec(j.id)?.[1] ?? null

/** Failed or stopped: kept out of the grid, in the "Didn't finish" tray. */
export const unfinished = (j: Job) => j.status === 'failed' || j.status === 'canceled'
const production = (j: Job) => j.endpoint === 'kinomend/action-shot' || j.endpoint === 'kinomend/long-video'

/** A prompt's words, lower case, without punctuation. */
export function promptWords(prompt: string): string[] {
  return prompt.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(w => w.length > 1)
}

/** Two prompts say much the same thing: at least 60% of their distinct words are shared. */
export function similarPrompts(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false
  const A = new Set(a), B = new Set(b)
  let both = 0
  for (const w of A) if (B.has(w)) both++
  return both / (A.size + B.size - both) >= SIMILAR
}

/** The library creations a job was made from: its retry parent, and any "job:<id>" or /api/media/<id>/ in its settings. */
export function sourcesOf(j: Job, known: Set<string>): string[] {
  const found = new Set<string>()
  if (j.parentId) found.add(j.parentId)
  const walk = (v: unknown, depth: number) => {
    if (depth > 4) return
    if (typeof v === 'string') {
      for (const m of v.matchAll(/job:([a-z0-9-]+)|\/api\/media\/([a-z0-9-]+)\//g)) found.add(m[1] ?? m[2])
    } else if (Array.isArray(v)) v.forEach(x => walk(x, depth + 1))
    else if (v && typeof v === 'object') Object.values(v).forEach(x => walk(x, depth + 1))
  }
  walk(j.input, 0)
  found.delete(j.id)
  return [...found].filter(id => known.has(id))
}

/** Cuts long text at a word, with an ellipsis. */
export function shorten(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, '')}…`
}

/** Groups the library into sets, newest first. Trashed, failed and stopped creations are left out. */
export function buildSets(jobs: Job[]): LibrarySet[] {
  const made = jobs.filter(j => !j.trashedAt && !unfinished(j))
  const index = new Map(made.map((j, i) => [j.id, i]))
  const parent = made.map((_, i) => i)
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] } return i }
  const join = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb) }

  // Variations: one batch.
  const batches = new Map<string, number>()
  made.forEach((j, i) => {
    if (!j.batchId) return
    const first = batches.get(j.batchId)
    if (first === undefined) batches.set(j.batchId, i); else join(first, i)
  })

  // Lineage: edits, animations, upscales, finishes and retries stack on what they came from.
  const known = new Set(index.keys())
  made.forEach((j, i) => { for (const id of sourcesOf(j, known)) join(i, index.get(id)!) })

  // Takes: similar prompts in the same mode within two days of each other.
  const order = made.map((j, i) => ({ i, at: j.createdAt, words: production(j) ? [] : promptWords(j.prompt) })).sort((a, b) => a.at - b.at)
  for (let x = 0; x < order.length; x++) {
    const cur = order[x]
    if (!cur.words.length) continue
    for (let y = x - 1; y >= 0 && cur.at - order[y].at <= WINDOW; y--) {
      const prev = order[y]
      if (made[prev.i].mode === made[cur.i].mode && similarPrompts(cur.words, prev.words)) { join(cur.i, prev.i); break }
    }
  }

  const groups = new Map<number, Job[]>()
  made.forEach((j, i) => { const r = find(i); const g = groups.get(r); if (g) g.push(j); else groups.set(r, [j]) })

  const sets: LibrarySet[] = []
  for (const items of groups.values()) {
    items.sort((a, b) => b.createdAt - a.createdAt)
    const shown = items.filter(j => j.outputs.length > 0)
    const cover = shown.find(j => j.favorite) ?? items.find(production) ?? shown[0] ?? items[0]
    const kind: SetKind = items.some(production) ? 'production'
      : items.length === 1 ? 'single'
      : items.every(j => j.batchId && j.batchId === items[0].batchId) ? 'variations'
      : 'takes'
    const oldest = items[items.length - 1]
    sets.push({
      id: `set-${oldest.id}`, kind, cover, items,
      title: shorten((cover.prompt || cover.modelTitle).replace(/\s+/g, ' ').trim(), 90),
      updatedAt: Math.max(...items.map(j => j.finishedAt ?? j.createdAt)),
    })
  }
  return sets.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Words that describe a set's size: "12 takes", "3 variations". */
export function setCount(s: LibrarySet): string | null {
  const n = s.items.length
  if (n < 2) return null
  return s.kind === 'variations' ? `${n} variations` : s.kind === 'production' ? `${n} versions` : `${n} takes`
}
