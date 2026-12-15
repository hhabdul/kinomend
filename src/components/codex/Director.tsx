'use client'
import { usePathname } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { api } from '@/lib/client/api'
import { applyChatEvent, onDirectorEvents, type ChatEvent } from '@/lib/client/directorEvents'
import type { AssistantId, AssistantStatus, ChatEntry, ChatSummary, ChatThread, Job } from '@/lib/types'
import { useApp } from '../AppState'
import { Icon } from '../Icon'
import { planAllowance, planName, resets } from './PlanUsage'
import { Prose, type OpenJob } from './Prose'

const CHAT = 'kinomend.director.chat'
const DRAFT = 'kinomend.director.draft'
const PREFS = 'kinomend.director.prefs'
const EFFORTS = [{ id: 'low', label: 'Quick' }, { id: 'medium', label: 'Balanced' }, { id: 'high', label: 'Deep' }] as const
/** Where the panel covers the whole screen (matches codex.css). */
const PHONE = '(max-width: 860px)'
const FOCUSABLE = 'button:not(:disabled), textarea, select, a[href], input, [tabindex]:not([tabindex="-1"])'

const store = {
  get: (k: string, area: 'local' | 'session' = 'local') => { try { return (area === 'local' ? localStorage : sessionStorage).getItem(k) } catch { return null } },
  set: (k: string, v: string | null, area: 'local' | 'session' = 'local') => {
    try { const s = area === 'local' ? localStorage : sessionStorage; if (v === null) s.removeItem(k); else s.setItem(k, v) } catch { /* private mode */ }
  },
}

const onPhoneChange = (fn: () => void) => { const m = window.matchMedia(PHONE); m.addEventListener('change', fn); return () => m.removeEventListener('change', fn) }
const onPhone = () => window.matchMedia(PHONE).matches

/** The panel's own copy of a message until the saved one arrives. */
const localEntry = (text: string, images: string[]): ChatEntry => ({ kind: 'user', id: `local-${Date.now()}`, text, images, at: Date.now() })
const blankThread = (first: ChatEntry): ChatThread => ({ id: '', title: 'New chat', createdAt: first.at, updatedAt: first.at, running: true, model: null, effort: null, entries: [first] })
/** Whether the server kept this message (it saves it before asking Codex, so a failure can come after). */
const holds = (t: ChatThread | null, text: string, since: number) => !!t?.entries.some(x => x.kind === 'user' && x.text === text && x.at >= since)

const firstMedia = (j: Job | undefined) => j?.outputs.find(o => o.kind === 'image' || o.kind === 'video')

/**
 * The Director: a chat on the ChatGPT plan that runs the whole studio. It makes, looks, fixes and
 * edits by itself, opens what it made in this window, and learns what the user keeps. A panel on
 * the right on wide screens, the full screen on phones. ⌘J opens and closes it.
 */
export function Director() {
  const { directorOpen, setDirectorOpen, codex, setConnectOpen, jobs, viewer, setViewer, dock, upsertJob, toast, reloadCodex, settings, openSettings } = useApp()
  const pathname = usePathname()
  const phone = useSyncExternalStore(onPhoneChange, onPhone, () => false)
  const [chats, setChats] = useState<ChatSummary[]>([])
  const [thread, setThread] = useState<ChatThread | null>(null)
  const [draft, setDraft] = useState(() => (typeof window === 'undefined' ? '' : store.get(DRAFT) ?? ''))
  const [attached, setAttached] = useState<string[]>([])
  const [tray, setTray] = useState(false)
  const [history, setHistory] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const [prefs, setPrefs] = useState<{ model: string; effort: string; assistant?: AssistantId; models?: Partial<Record<AssistantId, string>> }>(() => {
    try { return { model: '', effort: 'low', ...JSON.parse(store.get(PREFS) ?? '{}') } } catch { return { model: '', effort: 'low' } }
  })
  // The other plans (Claude, Gemini, Copilot, Grok) the Director can run on, read when the panel opens.
  const [assistants, setAssistants] = useState<AssistantStatus[]>([])
  // Which choice of chat is on screen. Bumped whenever a different chat is chosen (or a new one
  // started), so anything still loading for an earlier choice is dropped instead of shown.
  const ticket = useRef(0)
  const [view, setView] = useState(0)
  /** The choice a send is waiting on, so "Sending" shows only on the chat it belongs to. */
  const [sendingFor, setSendingFor] = useState<number | null>(null)
  const chatId = useRef<string | null>(null)
  // Updates for a chat the server is still creating arrive before its id does: kept until it's known.
  const early = useRef<ChatEvent[]>([])
  const startingNew = useRef(0)
  // Chats deleted but still inside their Undo window: hidden from every reload of the list.
  const doomed = useRef(new Set<string>())
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const historyButton = useRef<HTMLButtonElement>(null)
  const historyList = useRef<HTMLUListElement>(null)
  const trayButton = useRef<HTMLButtonElement>(null)
  const pinned = useRef(true)
  const others = assistants.filter(a => a.installed && a.signedIn === true)
  const ready: { id: AssistantId; name: string; models: { id: string; label: string }[] }[] = [
    ...(codex?.signedIn ? [{ id: 'chatgpt' as const, name: `ChatGPT ${planName(codex.plan)}`.trim(), models: [{ id: '', label: 'Best' }, ...codex.models.map(m => ({ id: m.id, label: m.name }))] }] : []),
    ...others.map(a => ({ id: a.id, name: a.name.replace(/ \(.*\)$/, ''), models: a.models })),
  ]
  const signedIn = ready.length > 0
  const open = directorOpen
  // An open chat stays on the plan it started on; a new one uses the choice here, then Settings' default.
  const wanted = prefs.assistant ?? settings?.directorAssistant ?? 'chatgpt'
  const runsOn: AssistantId = thread?.id ? thread.assistant ?? 'chatgpt' : ready.some(r => r.id === wanted) ? wanted : ready[0]?.id ?? 'chatgpt'
  const plan = ready.find(r => r.id === runsOn)
  const sending = sendingFor !== null && sendingFor === view
  // A model saved earlier that the plan no longer offers falls back to "Best", here and in what's sent.
  const model = runsOn === 'chatgpt'
    ? (codex?.models.some(m => m.id === prefs.model) ? prefs.model : '')
    : (plan?.models.some(m => m.id === prefs.models?.[runsOn]) ? prefs.models?.[runsOn] ?? '' : '')

  const choose = () => { const n = ++ticket.current; setView(n); return n }
  const loadChats = useCallback(() => api.codex.chats().then(cs => setChats(cs.filter(c => !doomed.current.has(c.id)))).catch(() => {}), [])
  const openChat = useCallback(async (id: string | null) => {
    setHistory(false); setError(null)
    const mine = ++ticket.current
    setView(mine)
    chatId.current = id
    store.set(CHAT, id, 'session')
    setThread(null)
    setOpening(!!id)
    requestAnimationFrame(() => input.current?.focus())
    if (!id) return
    try {
      const t = await api.codex.chat(id)
      if (mine === ticket.current) { setThread(t); setOpening(false); pinned.current = true }
    } catch (e) {
      if (mine !== ticket.current) return
      setOpening(false)
      chatId.current = null; store.set(CHAT, null, 'session')
      setError(/not found|no longer|404/i.test((e as Error).message) ? 'That chat was deleted.' : `That chat couldn’t be opened: ${(e as Error).message}`)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    let alive = true
    api.assistants.list().then(r => { if (alive) setAssistants(r.assistants) }, () => { /* ChatGPT still works; Settings shows the problem */ })
    return () => { alive = false }
  }, [open])

  // On opening: the chat list, and the conversation that was open before.
  useEffect(() => {
    if (!open || !signedIn) return
    void loadChats()
    const last = chatId.current ? null : store.get(CHAT, 'session')
    if (last) {
      const mine = ticket.current
      api.codex.chat(last)
        .then(t => { if (!chatId.current && mine === ticket.current) { chatId.current = t.id; setThread(t) } })
        .catch(() => store.set(CHAT, null, 'session'))
    }
    requestAnimationFrame(() => input.current?.focus())
  }, [open, signedIn, loadChats])

  // Focus goes back where it was when the panel closes (or to the Director button).
  useEffect(() => {
    if (!open) return
    const before = document.activeElement as HTMLElement | null
    return () => {
      const back = before && before !== document.body && document.contains(before) ? before : document.querySelector<HTMLElement>('.nav-director')
      back?.focus()
    }
  }, [open])

  // History closes on a press anywhere outside it.
  useEffect(() => {
    if (!history) return
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (!historyList.current?.contains(t) && !historyButton.current?.contains(t)) setHistory(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [history])

  // Live updates for the open chat; after a dropped connection, reload it whole.
  useEffect(() => onDirectorEvents({
    chat: e => {
      if (e.type === 'title') setChats(cs => cs.map(c => (c.id === e.chatId ? { ...c, title: e.title } : c)))
      if (e.chatId !== chatId.current) {
        if (startingNew.current) early.current = [...early.current.slice(-400), e]
        return
      }
      setThread(t => (t?.id === e.chatId ? applyChatEvent(t, e) : t))
      if (e.type === 'running' && !e.running) { void loadChats(); void reloadCodex() }
    },
    reconnect: () => {
      const id = chatId.current
      const mine = ticket.current
      if (id) void api.codex.chat(id).then(t => { if (mine === ticket.current && chatId.current === id) setThread(t) }).catch(() => { /* the next event or reopen reloads it */ })
      void loadChats()
    },
  }), [loadChats, reloadCodex])

  // Follow new messages while the reader is at the bottom; stop following when they scroll up.
  useEffect(() => {
    const el = list.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [thread?.entries, open])

  useEffect(() => { store.set(DRAFT, draft || null) }, [draft])
  // Home's "Ask the Director" hands over what was typed there; it lands in the box, ready to send.
  useEffect(() => {
    const onAsk = (e: Event) => { const text = (e as CustomEvent<unknown>).detail; if (typeof text === 'string' && text) { setThread(null); setDraft(text.slice(0, 4000)) } }
    window.addEventListener('kinomend:ask', onAsk)
    return () => window.removeEventListener('kinomend:ask', onAsk)
  }, [])
  useEffect(() => { store.set(PREFS, JSON.stringify(prefs)) }, [prefs])

  // Grow the box with what's typed, up to about eight lines.
  useEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }, [draft, open])

  const openJob = useCallback<OpenJob>(async (id, index = 0) => {
    const known = jobs.find(j => j.id === id)
    try {
      const job = known ?? await api.job(id)
      if (!known) upsertJob(job)
      setViewer({ job, index: Math.min(index, Math.max(0, job.outputs.length - 1)) })
    } catch (e) {
      toast({ text: /not found|404/i.test((e as Error).message) ? 'That result isn’t in the library any more.' : `Couldn’t open that result: ${(e as Error).message}`, tone: 'error' })
    }
  }, [jobs, upsertJob, setViewer, toast])

  /** What the Director should know about this window, so "this" and "the last one" mean something. */
  const context = useMemo(() => {
    const recent = jobs.filter(j => !j.trashedAt).slice(0, 6)
      .map(j => `job:${j.id} ${j.mode} ${j.status}${j.favorite ? ' favourite' : ''} "${j.prompt.replace(/\s+/g, ' ').slice(0, 70)}"`)
    return [
      `Page: ${pathname}`,
      viewer ? `Open in the viewer: job:${viewer.job.id} (${viewer.job.mode}, ${viewer.job.modelTitle}, item ${viewer.index + 1})` : '',
      dock ? `Editor panel open: project ${dock}` : '',
      recent.length ? `Latest in the library:\n${recent.join('\n')}` : 'The library is empty.',
    ].filter(Boolean).join('\n')
  }, [pathname, viewer, dock, jobs])

  const send = async (text = draft) => {
    const body = text.trim()
    if ((!body && !attached.length) || sending || thread?.running) return
    const sentTo = chatId.current
    // A first message starts a new chat: anything still loading for an earlier choice is dropped.
    const mine = sentTo ? ticket.current : choose()
    if (!sentTo) startingNew.current++
    setSendingFor(mine); setError(null); setTray(false)
    const images = attached
    const optimistic = localEntry(body, images)
    // Clock leeway for matching the copy the server saved.
    const since = optimistic.at - 5000
    setThread(t => (t ? { ...t, running: true, entries: [...t.entries, optimistic] } : blankThread(optimistic)))
    setDraft(''); setAttached([]); pinned.current = true
    try {
      const t = await api.codex.send(sentTo, { text: body, images, context, model: model || undefined, effort: runsOn === 'chatgpt' ? prefs.effort : undefined, assistant: sentTo ? undefined : runsOn })
      void loadChats()
      // Another chat was chosen meanwhile: this one carries on and is in the history.
      if (mine !== ticket.current) return
      chatId.current = t.id
      store.set(CHAT, t.id, 'session')
      const caught = early.current.filter(e => e.chatId === t.id)
      // Keep whichever copy is newer, then add what streamed in before the chat's id was known.
      setThread(prev => caught.reduce(applyChatEvent, prev && prev.id === t.id && (prev.seq ?? 0) > (t.seq ?? 0) ? prev : t))
    } catch (e) {
      const message = (e as Error).message
      // The server may have kept the message (and, for a first message, made the chat) before failing.
      const id = sentTo ?? early.current.find(x => x.type === 'entry' && x.entry.kind === 'user' && x.entry.text === body && x.entry.at >= since)?.chatId ?? null
      const saved = id ? await api.codex.chat(id).catch(() => null) : null
      const kept = holds(saved, body, since)
      if (mine !== ticket.current) { toast({ text: kept ? `That message hit a problem: ${message}` : `Not sent: ${message}`, tone: 'error' }); return }
      if (saved) { chatId.current = saved.id; store.set(CHAT, saved.id, 'session'); setThread(saved) } else setThread(null)
      // A kept message shows its error in the chat; one that never arrived goes back in the box.
      if (!kept) { setError(message); setDraft(body); setAttached(images) }
    } finally {
      if (!sentTo && !--startingNew.current) early.current = []
      setSendingFor(s => (s === mine ? null : s))
    }
  }

  const stop = () => { if (chatId.current) void api.codex.stop(chatId.current).catch(e => toast({ text: `Couldn’t stop it: ${(e as Error).message}`, tone: 'error' })) }

  // Removing a chat takes effect after the Undo window closes.
  const remove = (c: ChatSummary, row: number) => {
    doomed.current.add(c.id)
    setChats(cs => cs.filter(x => x.id !== c.id))
    if (chatId.current === c.id) void openChat(null)
    // Focus moves to the next chat's delete button, or back to the History button when none is left.
    requestAnimationFrame(() => {
      const rows = historyList.current?.querySelectorAll<HTMLButtonElement>('.dr-history-row .icon-button')
      ;(rows?.[Math.min(row, rows.length - 1)] ?? historyButton.current)?.focus()
    })
    const timer = setTimeout(() => {
      api.codex.remove(c.id)
        .then(() => doomed.current.delete(c.id))
        .catch(e => { doomed.current.delete(c.id); toast({ text: `Couldn’t delete that chat: ${(e as Error).message}`, tone: 'error' }); void loadChats() })
    }, 8000)
    toast({ text: `Deleted “${c.title}”.`, action: { label: 'Undo', run: () => { clearTimeout(timer); doomed.current.delete(c.id); void loadChats() } } })
  }

  // Escape closes the innermost thing first. On phones the panel is a dialog, so Tab stays inside it.
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Tab' && phone && panel.current) {
      const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(el => el.offsetParent !== null)
      const first = items[0], last = items.at(-1)
      if (first && last && e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      else if (first && last && !e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
      return
    }
    if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
    e.stopPropagation()
    if (history) { setHistory(false); historyButton.current?.focus() }
    else if (tray) { setTray(false); trayButton.current?.focus() }
    else setDirectorOpen(false)
  }

  if (!open) return null

  const running = !!thread?.running || sending
  // Until the server has the chat there is nothing to stop yet.
  const canStop = !!thread?.id
  const entries = thread?.entries ?? []
  const library = jobs.filter(j => !j.trashedAt && j.status === 'done' && firstMedia(j)?.kind === 'image').slice(0, 18)
  const allowance = runsOn === 'chatgpt' ? planAllowance(codex?.limits) : null
  const back = allowance?.resetsAt ? `, back ${resets(allowance.resetsAt)}` : ''
  const suggestions = [
    viewer ? 'Make the open result golden hour, keep everything else' : 'A product photo of a glass perfume bottle on wet black stone',
    'A 9:16 ad for a coffee brand: three shots, then cut it in the Editor',
    jobs.some(j => firstMedia(j)?.kind === 'image') ? 'Turn my latest image into a 6-second video' : 'A cinematic city street at blue hour, 16:9',
    'What did I make this week, and which did I keep?',
  ]

  return (
    <div ref={panel} className="director" role={phone ? 'dialog' : 'complementary'} aria-modal={phone || undefined} aria-label="Director" onKeyDown={onKeyDown}>
      <header className="dr-head">
        <button ref={historyButton} className="dr-title" onClick={() => setHistory(h => !h)} aria-expanded={history} aria-controls="dr-history" disabled={!signedIn}>
          <span className="dr-mark" aria-hidden="true"><Icon name="sparkle" /></span>
          <span className="dr-name">{thread?.title && thread.id ? thread.title : 'Director'}</span>
          {signedIn && <Icon name="down" />}
        </button>
        <span className="dr-head-actions">
          {signedIn && <button className="icon-button" onClick={() => openChat(null)} aria-label="New chat" disabled={!thread}><Icon name="plus" /></button>}
          <button className="icon-button" onClick={() => setDirectorOpen(false)} aria-label="Close the Director"><Icon name="close" /></button>
        </span>
        {history && (
          <ul ref={historyList} id="dr-history" className="dr-history" aria-label="Chats">
            <li><button className="dr-history-new" onClick={() => openChat(null)}><Icon name="plus" />New chat</button></li>
            {chats.length ? chats.map((c, i) => (
              <li key={c.id} className={`dr-history-row${c.id === thread?.id ? ' current' : ''}`}>
                <button onClick={() => openChat(c.id)} aria-current={c.id === thread?.id || undefined}><span className="t">{c.title}</span><span className="faint small">{new Date(c.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span></button>
                <button className="icon-button" onClick={() => remove(c, i)} aria-label={`Delete ${c.title}`}><Icon name="trash" /></button>
              </li>
            )) : <li className="faint small dr-history-empty">Your chats appear here.</li>}
          </ul>
        )}
      </header>

      {!signedIn ? (
        <div className="dr-connect">
          <span className="dr-orb" aria-hidden="true"><Icon name="sparkle" /></span>
          <h2>A director that runs the studio</h2>
          <p className="faint">Ask for an image, an ad or an edit in one message. It picks the model, makes it, checks it and shows you, on the AI plan you already pay for.</p>
          <button className="primary" onClick={() => setConnectOpen(true)}>Connect ChatGPT</button>
          <button className="quiet" onClick={() => { setDirectorOpen(false); openSettings('plans') }}>Use Claude, Gemini, Copilot or Grok</button>
        </div>
      ) : (
        <>
          <div className="dr-list" ref={list} aria-busy={running} onScroll={e => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }}
            onLoadCapture={e => { if (pinned.current) e.currentTarget.scrollTop = e.currentTarget.scrollHeight }}
            onLoadedMetadataCapture={e => { if (pinned.current) e.currentTarget.scrollTop = e.currentTarget.scrollHeight }}>
            {opening && !thread ? <p className="dr-thinking"><span className="spinner" />Opening the chat</p> : !entries.length ? (
              <div className="dr-empty">
                <h2>What are we making?</h2>
                <p className="faint small">{runsOn === 'chatgpt' ? 'Images, edits and motion run on your ChatGPT plan.' : `${plan?.name ?? 'Your plan'} directs; the studio’s models make the media.`} It asks before anything costs more than $1.</p>
                <div className="dr-suggest">
                  {suggestions.map(s => <button key={s} onClick={() => send(s)}>{s}</button>)}
                </div>
              </div>
            ) : entries.map(e => <Entry key={e.id} entry={e} jobs={jobs} onJob={openJob} />)}
            {running && entries.at(-1)?.kind === 'user' && <p className="dr-thinking"><span className="spinner" />Thinking</p>}
          </div>
          {/* One short announcement per reply, not every streamed word. */}
          <p className="visually-hidden" aria-live="polite">{running ? 'The Director is working.' : entries.length ? 'The Director is done.' : ''}</p>

          <div className="dr-compose">
            {error && <p className="inline-error" role="alert">{error}</p>}
            {allowance?.atLimit
              ? <p className="help warn">{plan?.name ?? 'This plan'} is at its limit{back}.{ready.length > 1 && !thread?.id ? ' Pick another plan below to keep going.' : ''}</p>
              : allowance && allowance.left <= 15 && <p className="help warn">{allowance.left}% of this plan’s allowance left {allowance.span}. Big batches will wait or move to paid models.</p>}
            {attached.length > 0 && (
              <div className="dr-attached">
                {attached.map(url => (
                  <span key={url} className="dr-chip-media">
                    <img src={url} alt="" />
                    <button className="icon-button" onClick={() => setAttached(a => a.filter(x => x !== url))} aria-label="Remove attachment"><Icon name="close" /></button>
                  </span>
                ))}
              </div>
            )}
            {tray && (
              <div className="dr-tray" role="group" aria-label="Attach from the library">
                {library.length ? library.map(j => {
                  const m = firstMedia(j)!
                  const on = attached.includes(m.url)
                  return (
                    <button key={j.id} className={on ? 'on' : ''} aria-pressed={on} aria-label={j.prompt || j.modelTitle}
                      onClick={() => setAttached(a => (on ? a.filter(x => x !== m.url) : [...a, m.url].slice(0, 8)))}>
                      <img src={m.url} alt="" loading="lazy" />{on && <span className="tick"><Icon name="check" /></span>}
                    </button>
                  )
                }) : <p className="faint small">Images you make appear here to attach.</p>}
              </div>
            )}
            <div className="dr-box">
              <textarea ref={input} rows={1} value={draft} placeholder="Ask the Director" aria-label="Message the Director"
                onChange={e => setDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }} />
              <div className="dr-box-row">
                <button ref={trayButton} className={`icon-button${tray ? ' on' : ''}`} onClick={() => setTray(t => !t)} aria-label="Attach from the library" aria-expanded={tray}><Icon name="plus" /></button>
                {ready.length > 1 && !thread?.id && (
                  <select className="dr-select" value={runsOn} onChange={e => setPrefs(p => ({ ...p, assistant: e.target.value as AssistantId }))} aria-label="Runs on">
                    {ready.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                )}
                {runsOn === 'chatgpt' && (
                  <select className="dr-select" value={prefs.effort} onChange={e => setPrefs(p => ({ ...p, effort: e.target.value }))} aria-label="How hard it thinks">
                    {EFFORTS.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
                  </select>
                )}
                {(plan?.models.length ?? 0) > 1 && (
                  <select className="dr-select" value={model} aria-label="Model"
                    onChange={e => { const v = e.target.value; setPrefs(p => runsOn === 'chatgpt' ? { ...p, model: v } : { ...p, models: { ...p.models, [runsOn]: v } }) }}>
                    {plan!.models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>
                )}
                <span className="grow" />
                {running
                  ? <button className="dr-send stop" onClick={stop} disabled={!canStop} aria-label={canStop ? 'Stop' : 'Starting'} title={canStop ? 'Stop' : 'Starting'}><Icon name="stop" /></button>
                  : <button className="dr-send" onClick={() => send()} disabled={!draft.trim() && !attached.length} aria-label="Send"><Icon name="play" /></button>}
              </div>
            </div>
            <p className="dr-foot faint small">
              {plan?.name ?? 'Director'}{allowance && !allowance.atLimit ? <span className="num">, {allowance.left}% left {allowance.span}</span> : null}
            </p>
          </div>
        </>
      )}
    </div>
  )
}

function Entry({ entry: e, jobs, onJob }: { entry: ChatEntry; jobs: Job[]; onJob: OpenJob }) {
  if (e.kind === 'user') {
    return (
      <div className="dr-user">
        {!!e.images?.length && <div className="dr-user-media">{e.images.map(u => <img key={u} src={u} alt="" />)}</div>}
        {e.text && <p>{e.text}</p>}
      </div>
    )
  }
  if (e.kind === 'assistant') return <div className="dr-assistant"><Prose text={e.text} onJob={onJob} /></div>
  if (e.kind === 'error') return <p className="dr-error">{e.text}</p>
  if (e.kind === 'image') {
    return (
      <div className={`dr-image ${e.status}`}>
        {e.status === 'running' && <div className="dr-image-wait"><span className="spinner" />Drawing</div>}
        {e.status === 'done' && e.url && (
          <button onClick={() => e.jobId && onJob(e.jobId)} disabled={!e.jobId} aria-label={e.prompt ? `Open: ${e.prompt}` : 'Open the image'}>
            <img src={e.url} alt={e.prompt ?? ''} />
          </button>
        )}
        {e.status === 'failed' && <p className="dr-error">{e.error ?? 'The image didn’t come out. It can try again.'}</p>}
      </div>
    )
  }
  const thumbs = (e.jobIds ?? []).map(id => ({ id, job: jobs.find(j => j.id === id) }))
  return (
    <div className={`dr-tool ${e.status}`}>
      <span className="dr-tool-line">
        <span className="dr-tool-icon" aria-hidden="true">{e.status === 'running' ? <span className="spinner" /> : <Icon name={e.status === 'done' ? 'check' : 'close'} />}</span>
        <span className="dr-tool-label">{e.label}</span>
        {e.status === 'failed' && e.detail && <span className="dr-tool-detail">{e.detail}</span>}
      </span>
      {thumbs.length > 0 && (
        <span className="dr-thumbs">
          {thumbs.map(({ id, job }) => {
            const m = firstMedia(job)
            const busy = job && (job.status === 'queued' || job.status === 'running')
            return (
              <button key={id} className="dr-thumb" onClick={() => onJob(id)} aria-label={job?.prompt ? `Open: ${job.prompt}` : 'Open the result'}>
                {m?.kind === 'image' ? <img src={m.url} alt="" loading="lazy" />
                  : m?.kind === 'video' ? <video src={m.url} muted playsInline preload="metadata" />
                    : <span className="dr-thumb-wait">{busy ? <><span className="spinner" />{job?.stage ?? 'Working'}</> : job?.status === 'failed' ? 'Failed' : 'Open'}</span>}
              </button>
            )
          })}
        </span>
      )}
    </div>
  )
}
