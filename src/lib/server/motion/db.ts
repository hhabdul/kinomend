import 'server-only'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ActionShot } from '@/lib/motion'
import { DATA_DIR } from '../store'

/**
 * Action shots live in SQLite (data/motion.db): a shot changes dozens of times while it is drawn (one record per
 * drawing round) and every change must survive a restart. Each row keeps the shot as JSON; every change is one
 * read-and-write transaction, so two drawings finishing together never lose each other's record.
 */

const g = globalThis as unknown as { __motionDb?: DatabaseSync }

function db(): DatabaseSync {
  if (g.__motionDb) return g.__motionDb
  mkdirSync(DATA_DIR, { recursive: true })
  const d = new DatabaseSync(path.join(DATA_DIR, 'motion.db'))
  d.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS shots (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
  `)
  g.__motionDb = d
  return d
}

const parse = (s: unknown) => JSON.parse(String(s)) as ActionShot

export function listShots(): ActionShot[] {
  return db().prepare('SELECT data FROM shots ORDER BY updated DESC').all().map(r => parse(r.data))
}

export function getShot(id: string): ActionShot | null {
  const r = db().prepare('SELECT data FROM shots WHERE id = ?').get(id)
  return r ? parse(r.data) : null
}

export function saveShot(s: ActionShot) {
  s.updatedAt = Date.now()
  db().prepare('INSERT INTO shots (id, data, updated) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated = excluded.updated')
    .run(s.id, JSON.stringify(s), s.updatedAt)
}

/** Changes a shot from its stored value in one transaction. Returns the new shot, or null if it's gone. */
export function patchShot(id: string, fn: (s: ActionShot) => Partial<ActionShot> | void): ActionShot | null {
  const d = db()
  d.exec('BEGIN IMMEDIATE')
  try {
    const s = getShot(id)
    if (!s) { d.exec('COMMIT'); return null }
    const next = { ...s, ...(fn(s) ?? {}) }
    saveShot(next)
    d.exec('COMMIT')
    return next
  } catch (e) {
    try { d.exec('ROLLBACK') } catch (r) { console.error('[motion] rollback failed:', r) } // the original error is what matters
    throw e
  }
}

export function deleteShot(id: string) {
  db().prepare('DELETE FROM shots WHERE id = ?').run(id)
}
