import 'server-only'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Film, FilmWithShots, Shot } from '@/lib/films'
import { DATA_DIR } from '../store'

/**
 * Films live in SQLite (data/films.db), not the JSON stores: a long film has hundreds of shots that
 * change one at a time, and every change must survive a restart. Each row keeps its object as JSON;
 * writes are single statements or short transactions, so a crash never leaves a half-written film.
 */

const g = globalThis as unknown as { __filmsDb?: DatabaseSync }

function db(): DatabaseSync {
  if (g.__filmsDb) return g.__filmsDb
  mkdirSync(DATA_DIR, { recursive: true })
  const d = new DatabaseSync(path.join(DATA_DIR, 'films.db'))
  d.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS films (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS shots (film TEXT NOT NULL, id TEXT NOT NULL, ord INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (film, id));
    CREATE INDEX IF NOT EXISTS shots_by_order ON shots (film, ord);
    CREATE TABLE IF NOT EXISTS ledger (film TEXT NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL, cost REAL);
    CREATE INDEX IF NOT EXISTS ledger_by_film ON ledger (film, at);
  `)
  g.__filmsDb = d
  return d
}

const parse = <T>(s: unknown): T => JSON.parse(String(s)) as T

export function listFilms(): Film[] {
  return db().prepare('SELECT data FROM films ORDER BY updated DESC').all().map(r => parse<Film>(r.data))
}

export function getFilm(id: string): Film | null {
  const r = db().prepare('SELECT data FROM films WHERE id = ?').get(id)
  return r ? parse<Film>(r.data) : null
}

export function getShots(film: string): Shot[] {
  return db().prepare('SELECT data FROM shots WHERE film = ? ORDER BY ord').all(film).map(r => parse<Shot>(r.data))
}

export function getFilmWithShots(id: string): FilmWithShots | null {
  const f = getFilm(id)
  return f ? { ...f, shots: getShots(id) } : null
}

export function saveFilm(f: Film) {
  f.updatedAt = Date.now()
  db().prepare('INSERT INTO films (id, data, updated) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated = excluded.updated')
    .run(f.id, JSON.stringify(f), f.updatedAt)
}

/** Changes a film from its stored value (read and write in one transaction). Returns the new film, or null if it's gone. */
export function patchFilm(id: string, fn: (f: Film) => Partial<Film> | void): Film | null {
  return tx(() => {
    const f = getFilm(id)
    if (!f) return null
    const next = { ...f, ...(fn(f) ?? {}) }
    saveFilm(next)
    return next
  })
}

/** Replaces all of a film's shots (after planning or a plan edit). */
export function setShots(film: string, shots: Shot[]) {
  tx(() => {
    db().prepare('DELETE FROM shots WHERE film = ?').run(film)
    const put = db().prepare('INSERT INTO shots (film, id, ord, data) VALUES (?, ?, ?, ?)')
    for (const s of shots) put.run(film, s.id, s.order, JSON.stringify(s))
  })
}

/** Changes one shot from its stored value. Returns the new shot, or null if it's gone. */
export function patchShot(film: string, id: string, fn: (s: Shot) => Partial<Shot> | void): Shot | null {
  return tx(() => {
    const r = db().prepare('SELECT data FROM shots WHERE film = ? AND id = ?').get(film, id)
    if (!r) return null
    const s = parse<Shot>(r.data)
    const next = { ...s, ...(fn(s) ?? {}) }
    db().prepare('UPDATE shots SET data = ?, ord = ? WHERE film = ? AND id = ?').run(JSON.stringify(next), next.order, film, id)
    return next
  })
}

export function deleteFilm(id: string) {
  tx(() => {
    db().prepare('DELETE FROM shots WHERE film = ?').run(id)
    db().prepare('DELETE FROM ledger WHERE film = ?').run(id)
    db().prepare('DELETE FROM films WHERE id = ?').run(id)
  })
}

/** The film's diary: what ran, what it cost and why, for the user to read. */
export function note(film: string, text: string, cost?: number) {
  db().prepare('INSERT INTO ledger (film, at, text, cost) VALUES (?, ?, ?, ?)').run(film, Date.now(), text.slice(0, 500), cost ?? null)
}

export function ledger(film: string, limit = 200): { at: number; text: string; cost: number | null }[] {
  return db().prepare('SELECT at, text, cost FROM ledger WHERE film = ? ORDER BY at DESC LIMIT ?').all(film, limit)
    .map(r => ({ at: Number(r.at), text: String(r.text), cost: r.cost == null ? null : Number(r.cost) }))
}

let depth = 0
function tx<T>(fn: () => T): T {
  // Nested calls join the outer transaction.
  if (depth > 0) return fn()
  const d = db()
  d.exec('BEGIN IMMEDIATE')
  depth++
  try {
    const out = fn()
    d.exec('COMMIT')
    return out
  } catch (e) {
    d.exec('ROLLBACK')
    throw e
  } finally {
    depth--
  }
}
