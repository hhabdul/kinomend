'use client'
import { useEffect, useSyncExternalStore } from 'react'
import type { Collection } from '../types'
import { api } from './api'

/** The user's collections, shared by every screen that shows them, kept current after each change. */
type Snapshot = { list: Collection[] | null; error: string | null }
let snap: Snapshot = { list: null, error: null }
let loading: Promise<void> | null = null
/** Bumped by every local change, so a list asked for before it can't overwrite it when it arrives. */
let generation = 0
const subs = new Set<() => void>()
const set = (next: Partial<Snapshot>) => { snap = { ...snap, ...next }; subs.forEach(f => f()) }
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }
const read = () => snap

export function reloadCollections(): Promise<void> {
  loading ??= (async () => {
    const asked = generation
    try {
      const list = await api.collections.list()
      if (asked === generation) set({ list, error: null })
      else { loading = null; await reloadCollections() } // something changed meanwhile: ask again
    } catch (e) { set({ error: (e as Error).message }) }
  })().finally(() => { loading = null })
  return loading
}

/** Replaces one collection in the shared list with the server's copy (or drops it). */
export function putCollection(c: Collection | { id: string; removed: true }) {
  generation++
  // Without the full list yet, a one-item list would hide the others: load it all instead.
  if (!snap.list) { void reloadCollections(); return }
  const list = snap.list
  if ('removed' in c) set({ list: list.filter(x => x.id !== c.id), error: null })
  else set({ list: list.some(x => x.id === c.id) ? list.map(x => x.id === c.id ? c : x) : [c, ...list], error: null })
}

export function useCollections(): Snapshot {
  const s = useSyncExternalStore(subscribe, read, read)
  useEffect(() => { if (!snap.list && !loading) void reloadCollections() }, [])
  return s
}
