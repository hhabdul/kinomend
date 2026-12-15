import type { ChatEntry, ChatThread } from '../types'

/** What the server streams about Director chats (mirrors ChatEvent in the server's chat module). */
export type ChatEvent = (
  | { type: 'entry'; chatId: string; entry: ChatEntry }
  | { type: 'delta'; chatId: string; id: string; delta: string }
  | { type: 'running'; chatId: string; running: boolean }
  | { type: 'title'; chatId: string; title: string }
) & { seq?: number }

type Listener = { chat: (e: ChatEvent) => void; reconnect: () => void }
const listeners = new Set<Listener>()

/** The Director panel listens here; the one live connection (DirectorLink) feeds it. */
export function onDirectorEvents(l: Listener) { listeners.add(l); return () => { listeners.delete(l) } }
export function emitChat(e: ChatEvent) { listeners.forEach(l => l.chat(e)) }
export function emitReconnect() { listeners.forEach(l => l.reconnect()) }

/** Applies one streamed change to the open chat. A change the copy already includes is skipped. */
export function applyChatEvent(t: ChatThread, e: ChatEvent): ChatThread {
  if (e.seq != null && t.seq != null && e.seq <= t.seq) return t
  return { ...change(t, e), ...(e.seq != null ? { seq: e.seq } : {}) }
}

function change(t: ChatThread, e: ChatEvent): ChatThread {
  if (e.type === 'running') return { ...t, running: e.running }
  if (e.type === 'title') return { ...t, title: e.title }
  if (e.type === 'entry') {
    const i = t.entries.findIndex(x => x.id === e.entry.id)
    // The panel's own optimistic message gives way to the saved one.
    const entries = i >= 0 ? t.entries.map((x, k) => (k === i ? e.entry : x)) : [...t.entries.filter(x => !(e.entry.kind === 'user' && x.id.startsWith('local-'))), e.entry]
    return { ...t, entries }
  }
  const i = t.entries.findIndex(x => x.id === e.id)
  if (i >= 0) {
    const x = t.entries[i]
    if (x.kind !== 'assistant') return t
    return { ...t, entries: t.entries.map((y, k) => (k === i ? { ...x, text: x.text + e.delta } : y)) }
  }
  return { ...t, entries: [...t.entries, { kind: 'assistant', id: e.id, text: e.delta, at: Date.now() }] }
}
