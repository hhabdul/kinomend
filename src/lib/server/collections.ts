import 'server-only'
import type { Collection } from '../types'
import { listCollections, listJobs, newId, saveCollections } from './store'

const err = (message: string, status: number) => Object.assign(new Error(message), { status })
const MAX = 200

/** A collection name: trimmed, one line, 1 to 60 characters. */
export function cleanName(name: unknown): string {
  const n = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
  if (!n) throw err('Give the collection a name.', 400)
  return n
}

export async function createCollection(name: unknown, jobIds: unknown = []): Promise<Collection> {
  const clean = cleanName(name)
  const ids = await existingIds(jobIds)
  const now = Date.now()
  const c: Collection = { id: newId('c'), name: clean, jobIds: ids, createdAt: now, updatedAt: now }
  await saveCollections(list => {
    if (list.length >= MAX) throw err(`You can have up to ${MAX} collections.`, 409)
    list.unshift(c)
  })
  return c
}

/** Renames, adds or removes creations. Added ones go first; ones already there stay where they are. */
export async function changeCollection(id: string, change: { name?: unknown; add?: unknown; remove?: unknown }): Promise<Collection> {
  const name = change.name === undefined ? undefined : cleanName(change.name)
  const add = await existingIds(change.add ?? [])
  const remove = new Set(Array.isArray(change.remove) ? change.remove.filter((x): x is string => typeof x === 'string') : [])
  let out: Collection | undefined
  await saveCollections(list => {
    const c = list.find(x => x.id === id)
    if (!c) throw err('That collection no longer exists.', 404)
    if (name) c.name = name
    c.jobIds = [...add.filter(x => !c.jobIds.includes(x)), ...c.jobIds].filter(x => !remove.has(x))
    c.updatedAt = Date.now()
    out = c
  })
  return out!
}

export async function deleteCollection(id: string): Promise<void> {
  await saveCollections(list => {
    const i = list.findIndex(x => x.id === id)
    if (i < 0) throw err('That collection no longer exists.', 404)
    list.splice(i, 1)
  })
}

/** Only ids of creations that exist, each once. */
async function existingIds(ids: unknown): Promise<string[]> {
  if (!Array.isArray(ids)) throw err('Send the creations as a list of ids.', 400)
  const want = [...new Set(ids.filter((x): x is string => typeof x === 'string'))]
  if (!want.length) return []
  const have = new Set((await listJobs()).map(j => j.id))
  return want.filter(x => have.has(x))
}

export { listCollections }
