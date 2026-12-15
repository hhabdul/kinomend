'use client'
import { usePathname, useRouter } from 'next/navigation'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api } from '@/lib/client/api'
import { planAllowance } from '@/lib/plan'
import type { FinishSettings } from '@/lib/finish'
import type { CastMember, CodexStatus, Job, PublicSettings, Spend } from '@/lib/types'

export type Toast = { id: number; text: string; tone?: 'error'; action?: { label: string; run: () => void } }
export type Viewer = { job: Job; index: number } | null
/** The Finish dialog: a video to finish, with earlier settings when re-opening a finished one. */
export type Finishing = { job: Job; index: number; settings?: FinishSettings } | null

type AppState = {
  settings: PublicSettings | null
  reloadSettings: () => Promise<void>
  spend: Spend | null
  reloadSpend: () => Promise<void>
  jobs: Job[]
  jobsLoaded: boolean
  upsertJob: (job: Job) => void
  dropJob: (id: string) => void
  reloadJobs: () => Promise<void>
  cast: CastMember[]
  reloadCast: () => Promise<void>
  toast: (t: Omit<Toast, 'id'>) => void
  dismiss: (id: number) => void
  toasts: Toast[]
  paletteOpen: boolean
  setPaletteOpen: (open: boolean) => void
  /** The Settings page is showing. */
  settingsOpen: boolean
  /** Goes to Settings, at one section when given. */
  openSettings: (section?: SettingsSection) => void
  viewer: Viewer
  setViewer: (v: Viewer) => void
  finishing: Finishing
  setFinishing: (f: Finishing) => void
  /** The editor project open in the side panel (wide screens), or null. */
  dock: string | null
  setDock: (id: string | null) => void
  /** A hand-off between pages: "animate this image", "reuse these settings". */
  handoff: Handoff | null
  setHandoff: (h: Handoff | null) => void
  /** The ChatGPT plan through Codex: sign-in, usage, models. null until first read. */
  codex: CodexStatus | null
  reloadCodex: (fresh?: boolean) => Promise<CodexStatus | null>
  connectOpen: boolean
  setConnectOpen: (open: boolean) => void
  /** Creations being added to a collection (the popup is open while this is set). */
  collecting: string[] | null
  setCollecting: (ids: string[] | null) => void
  /** The guided Blender setup popup. */
  blenderOpen: boolean
  setBlenderOpen: (open: boolean) => void
  directorOpen: boolean
  setDirectorOpen: (open: boolean | ((o: boolean) => boolean)) => void
}

export type SettingsSection = 'plans' | 'keys' | 'director' | 'spending' | 'look' | 'mac'

export type Handoff = { id: number; mode: Job['mode']; endpoint?: string; prompt?: string; input?: Record<string, unknown>; media?: { field?: string; url: string }[] }

const DOCK = 'kinomend.editor.dock'
const DIRECTOR = 'kinomend.director.open'

const Ctx = createContext<AppState | null>(null)

export function useApp() {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('useApp must be used inside <AppProvider>')
  return ctx
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<PublicSettings | null>(null)
  const [spend, setSpend] = useState<Spend | null>(null)
  const [jobs, setJobs] = useState<Job[]>([])
  const [jobsLoaded, setJobsLoaded] = useState(false)
  const [cast, setCast] = useState<CastMember[]>([])
  const [toasts, setToasts] = useState<Toast[]>([])
  const [paletteOpen, setPaletteOpen] = useState(false)
  const router = useRouter()
  const settingsOpen = usePathname() === '/settings'
  const openSettings = useCallback((section?: SettingsSection) => router.push(section ? `/settings?s=${section}` : '/settings'), [router])
  const [viewer, setViewer] = useState<Viewer>(null)
  const [finishing, setFinishing] = useState<Finishing>(null)
  const [handoff, setHandoff] = useState<Handoff | null>(null)
  const [codex, setCodex] = useState<CodexStatus | null>(null)
  const [connectOpen, setConnectOpen] = useState(false)
  const [blenderOpen, setBlenderOpen] = useState(false)
  const [collecting, setCollecting] = useState<string[] | null>(null)
  const [directorOpen, setDirectorOpenState] = useState(false)
  const [dock, setDockState] = useState<string | null>(() => { try { return typeof window === 'undefined' ? null : localStorage.getItem(DOCK) } catch { return null } })
  const nextToast = useRef(1)

  // The side panel stays open across reloads.
  const setDock = useCallback((id: string | null) => {
    setDockState(id)
    try { if (id) localStorage.setItem(DOCK, id); else localStorage.removeItem(DOCK) } catch { /* private mode */ }
  }, [])

  const dismiss = useCallback((id: number) => setToasts(t => t.filter(x => x.id !== id)), [])
  const toast = useCallback((t: Omit<Toast, 'id'>) => {
    const id = nextToast.current++
    setToasts(list => [...list.slice(-2), { ...t, id }])
    setTimeout(() => dismiss(id), t.action ? 6500 : t.tone === 'error' ? 7000 : 3800)
  }, [dismiss])

  // Saves can overlap (a 45-second private link and a quick switch): only the newest read is shown.
  const settingsRead = useRef(0)
  const reloadSettings = useCallback(async () => {
    const mine = ++settingsRead.current
    try { const s = await api.settings(); if (mine === settingsRead.current) setSettings(s) } catch { /* shown by status bar */ }
  }, [])
  const reloadCodex = useCallback(async (fresh = false) => {
    try { const s = await api.codex.status(fresh); setCodex(s); return s } catch { return null }
  }, [])
  const setDirectorOpen = useCallback((open: boolean | ((o: boolean) => boolean)) => {
    setDirectorOpenState(prev => {
      const next = typeof open === 'function' ? open(prev) : open
      try { sessionStorage.setItem(DIRECTOR, next ? '1' : '') } catch { /* private mode */ }
      return next
    })
  }, [])
  const reloadSpend = useCallback(async () => { try { setSpend(await api.spend()) } catch { /* optional */ } }, [])
  const reloadCast = useCallback(async () => { try { setCast(await api.cast()) } catch { /* optional */ } }, [])
  const reloadJobs = useCallback(async () => {
    try { setJobs(await api.jobs({ limit: 600 })) } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) } finally { setJobsLoaded(true) }
  }, [toast])

  const upsertJob = useCallback((job: Job) => {
    setJobs(list => {
      const i = list.findIndex(j => j.id === job.id)
      if (job.trashedAt) return i >= 0 ? list.filter(j => j.id !== job.id) : list
      if (i < 0) return [job, ...list]
      const copy = list.slice(); copy[i] = job; return copy
    })
  }, [])
  const dropJob = useCallback((id: string) => setJobs(list => list.filter(j => j.id !== id)), [])

  // First load: everything in parallel, applied once it arrives.
  useEffect(() => {
    let alive = true
    Promise.allSettled([api.settings(), api.spend(), api.jobs({ limit: 600 }), api.cast()]).then(([s, sp, j, c]) => {
      if (!alive) return
      if (s.status === 'fulfilled') setSettings(s.value)
      if (sp.status === 'fulfilled') setSpend(sp.value)
      if (j.status === 'fulfilled') setJobs(j.value)
      else toast({ text: (j.reason as Error).message, tone: 'error' })
      if (c.status === 'fulfilled') setCast(c.value)
      setJobsLoaded(true)
    })
    return () => { alive = false }
  }, [toast])

  // The ChatGPT connection: read on load, then every minute (usage moves as you create).
  useEffect(() => {
    let alive = true
    api.codex.status().then(s => { if (alive) setCodex(s) }, () => { /* not set up: the connect sheet says so */ })
      .finally(() => {
        // The Director reopens where it was left, once the page is live.
        try { if (alive && sessionStorage.getItem(DIRECTOR)) setDirectorOpenState(true) } catch { /* private mode */ }
      })
    const timer = setInterval(() => { if (!document.hidden) void reloadCodex() }, 60_000)
    return () => { alive = false; clearInterval(timer) }
  }, [reloadCodex])

  // At the limit, read the plan fresh just after it should be back, so no screen keeps a reset time that has passed.
  const allowance = planAllowance(codex?.limits)
  const backAt = allowance?.atLimit ? allowance.resetsAt : null
  useEffect(() => {
    if (!backAt) return
    const timer = setTimeout(() => { void reloadCodex(true) }, Math.min(Math.max(backAt - Date.now(), 0) + 5000, 2 ** 31 - 1))
    return () => clearTimeout(timer)
  }, [backAt, reloadCodex])

  // Poll fal (through our server) while anything is rendering.
  const activeCount = jobs.filter(j => j.status === 'queued' || j.status === 'running').length
  const jobsRef = useRef(jobs)
  useEffect(() => { jobsRef.current = jobs }, [jobs])
  useEffect(() => {
    if (!activeCount) return
    let stopped = false
    const tick = async () => {
      try {
        const before = new Map(jobsRef.current.map(j => [j.id, j.status]))
        const fresh = await api.activeJobs()
        if (stopped) return
        const ids = new Set(fresh.map(j => j.id))
        // Jobs that left the active list finished (or failed): fetch their final state.
        const finished = jobsRef.current.filter(j => (j.status === 'queued' || j.status === 'running') && !ids.has(j.id))
        const finals = await Promise.all(finished.map(j => fetch(`/api/jobs/${j.id}`).then(r => r.ok ? r.json() as Promise<Job> : null).catch(() => null)))
        let finishedNow = false
        for (const j of [...fresh, ...finals]) {
          if (!j) continue
          upsertJob(j)
          const was = before.get(j.id)
          if (was === j.status) continue
          if (j.status === 'done') { finishedNow = true; toast({ text: `${j.modelTitle} is ready.` }) }
          if (j.status === 'failed') { finishedNow = true; toast({ text: `${j.modelTitle}: ${j.error ?? 'failed'}`, tone: 'error' }) }
        }
        if (finishedNow) reloadSpend()
      } catch { /* try again next tick */ }
    }
    const timer = setInterval(tick, 2500)
    tick()
    return () => { stopped = true; clearInterval(timer) }
  }, [activeCount, upsertJob, toast, reloadSpend])

  // Creations can start outside this tab (Claude through MCP, another window): check now and then.
  useEffect(() => {
    let alive = true
    const timer = setInterval(async () => {
      if (document.hidden) return
      try {
        const latest = await api.jobs({ limit: 600 })
        if (!alive) return
        setJobs(prev => {
          const known = new Map(prev.map(j => [j.id, j]))
          const changed = latest.length !== prev.length || latest.some(j => { const k = known.get(j.id); return !k || k.status !== j.status || k.favorite !== j.favorite })
          return changed ? latest : prev
        })
      } catch { /* next time */ }
    }, 8000)
    return () => { alive = false; clearInterval(timer) }
  }, [])

  // ⌘K / Ctrl+K opens the palette anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPaletteOpen(o => !o) }
      if ((e.metaKey || e.ctrlKey) && e.key === ',') { e.preventDefault(); openSettings() }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') { e.preventDefault(); setDirectorOpen(o => !o) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setDirectorOpen, openSettings])

  const value = useMemo<AppState>(() => ({
    settings, reloadSettings, spend, reloadSpend, jobs, jobsLoaded, upsertJob, dropJob, reloadJobs, cast, reloadCast,
    toast, dismiss, toasts, paletteOpen, setPaletteOpen, settingsOpen, openSettings, viewer, setViewer, finishing, setFinishing, handoff, setHandoff, dock, setDock,
    codex, reloadCodex, connectOpen, setConnectOpen, blenderOpen, setBlenderOpen, collecting, setCollecting, directorOpen, setDirectorOpen,
  }), [settings, reloadSettings, spend, reloadSpend, jobs, jobsLoaded, upsertJob, dropJob, reloadJobs, cast, reloadCast, toast, dismiss, toasts, paletteOpen, settingsOpen, openSettings, viewer, finishing, handoff, dock, setDock, codex, reloadCodex, connectOpen, blenderOpen, collecting, directorOpen, setDirectorOpen])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
