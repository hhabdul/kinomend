'use client'
import { useEffect, useEffectEvent, useState } from 'react'
import { api } from '@/lib/client/api'
import type { AppUpdate } from '@/lib/types'
import { useApp } from '../AppState'
import { BrandMark } from '../Icon'

const SEEN = 'kinomend.version'
/** The version a restart is meant to bring, so the page can say if it didn't. */
const EXPECT = 'kinomend.expect'
const store = {
  get: (k: string) => { try { return localStorage.getItem(k) } catch { return null } },
  set: (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v) } catch { /* private window: nothing to remember */ } },
}
const busy = (u: AppUpdate | null) => !!u && (u.state === 'checking' || u.state === 'downloading' || u.state === 'installing' || u.state === 'building')
const STEP: Partial<Record<AppUpdate['state'], string>> = { checking: 'Checking', downloading: 'Downloading', installing: 'Installing', building: 'Building' }

/** Waits for Kinomend to come back after a restart, then reloads the page. False if it hasn't come back in two minutes. */
async function reloadWhenBack(): Promise<boolean> {
  await new Promise(r => setTimeout(r, 2500))
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch('/api/app/update', { cache: 'no-store' })).ok) { window.location.reload(); return true } } catch { /* still restarting */ }
    await new Promise(r => setTimeout(r, 1000))
  }
  return false
}

/** Kinomend's own version in Settings: up to date, an update being prepared, ready to take over, or a way back. */
export function AppUpdateRow() {
  const { toast } = useApp()
  const [u, setU] = useState<AppUpdate | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notesOpen, setNotesOpen] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [savingAuto, setSavingAuto] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const preparing = busy(u)

  useEffect(() => {
    let alive = true
    const read = () => api.setup.update().then(x => {
      if (!alive) return
      setU(x); setError(null)
      // After a restart: say so if the version it was meant to bring didn't arrive.
      const expected = store.get(EXPECT)
      if (expected) { store.set(EXPECT, null); if (expected !== x.current) setError(`Kinomend restarted, but version ${expected} didn’t take over. It’s still on ${x.current}.`) }
    }, e => { if (alive) setError((e as Error).message) })
    void read()
    const timer = preparing ? setInterval(() => { void read() }, 2000) : undefined
    return () => { alive = false; clearInterval(timer) }
  }, [preparing, attempt])

  const act = async (run: () => Promise<AppUpdate | { ok: true }>): Promise<boolean> => {
    setError(null)
    try { const r = await run(); if ('state' in r) setU(r); return true } catch (e) { setError((e as Error).message); return false }
  }
  const restart = async (action: 'restart' | 'back') => {
    setError(null)
    try {
      await api.setup.updateAction(action)
      store.set(EXPECT, (action === 'restart' ? u?.latest : u?.previous) ?? null)
      setRestarting(true)
      if (!(await reloadWhenBack())) {
        setRestarting(false)
        setError('Kinomend hasn’t come back yet. Wait a moment and reload this page; if it stays away, its log is in your Kinomend logs folder.')
      }
    } catch (e) { setError((e as Error).message) }
  }
  const setAuto = async (on: boolean) => {
    setSavingAuto(true)
    if (await act(() => api.setup.updateAuto(on))) toast({ text: on ? 'Updates will get ready by themselves.' : 'Updates wait for you.' })
    setSavingAuto(false)
  }

  const skipped = u?.skipped && u.skipped.version === u.latest ? u.skipped : null
  const notes = u?.latest ? u.notes : u?.currentNotes
  const sub = !u ? (error ? 'Couldn’t read the update status.' : 'Checking')
    : restarting ? 'Restarting. This page comes back by itself.'
    : !u.installed ? 'Running from source. Update it with git pull.'
    : preparing ? (u.latest ? `Getting ${u.latest} ready. Keep working; it takes a few minutes.` : `${STEP[u.state]}…`)
    : u.state === 'ready' ? `${u.latest} is ready. It takes over the next time Kinomend starts.`
    : skipped?.why === 'stopped' ? `Version ${skipped.version} kept stopping, so Kinomend went back to ${u.current}. It won’t install by itself.`
    : skipped ? `You went back from version ${skipped.version}. It won’t install by itself.`
    : u.latest ? `Version ${u.latest} is out.`
    : u.state === 'error' ? 'Couldn’t check for updates.'
    : 'Up to date.'

  return (
    <>
      <li className={`plan-row${u && !u.latest && u.state !== 'error' ? ' ready' : ''}`}>
        <div className="plan-main">
          <span className="plan-mark brand" aria-hidden="true"><BrandMark /></span>
          <span className="plan-text">
            <strong>Kinomend<span className="faint tool-version"> {u?.current}</span></strong>
            <span className="plan-sub">{sub}</span>
          </span>
          <span className="plan-action">
            {!u ? (error ? <button className="quiet" onClick={() => setAttempt(a => a + 1)}>Try again</button> : null)
              : !u.installed || restarting ? null
              : preparing ? <span className="state-busy"><span className="spinner inline" />{STEP[u.state]}</span>
              : u.state === 'ready' ? <button className="primary" onClick={() => restart('restart')}>Restart now</button>
              : u.latest ? <button className={skipped ? 'secondary' : 'primary'} onClick={() => act(() => api.setup.updateAction('prepare'))}>{skipped ? `Try ${u.latest} again` : `Get ${u.latest}`}</button>
              : <button className="quiet" onClick={() => act(() => api.setup.update(true))}>Check now</button>}
          </span>
        </div>
        {(notes || u?.previous) && !restarting && (
          <div className="update-more">
            {notes && <button className="link" aria-expanded={notesOpen} onClick={() => setNotesOpen(o => !o)}>{u?.latest ? `What’s new in ${u.latest}` : 'What’s new in this version'}</button>}
            {u?.previous && !preparing && <button className="link" onClick={() => { if (window.confirm(`Go back to version ${u.previous}? Kinomend restarts, and your library stays as it is.`)) void restart('back') }}>Go back to {u.previous}</button>}
          </div>
        )}
        {notesOpen && notes && <div className="update-notes">{notes.split('\n').filter(l => l.trim()).map((l, i) => <p key={i}>{l.replace(/^[-*]\s+/, '')}</p>)}</div>}
        {(error ?? (u?.state === 'error' ? u.error : null)) && <p className="inline-error" role="alert">{error ?? u?.error}</p>}
      </li>
      {u?.installed && (
        <li className="setting-line mac-auto">
          <span className="text"><strong>Get updates ready by themselves</strong><span className="help">New versions download and build in the background, then take over the next time Kinomend starts.</span></span>
          <button className="switch" role="switch" aria-checked={u.auto} aria-label="Get updates ready by themselves" disabled={savingAuto} onClick={() => setAuto(!u.auto)} />
        </li>
      )}
    </>
  )
}

/** A quiet note in the status line when an update is ready, and a hello after one has taken over. */
export function UpdateChip() {
  const { openSettings, toast } = useApp()
  const [u, setU] = useState<AppUpdate | null>(null)
  const arrived = useEffectEvent((x: AppUpdate) => {
    setU(x)
    const seen = store.get(SEEN)
    if (seen && seen !== x.current) {
      if (x.skipped?.why === 'stopped' && x.skipped.version === seen) {
        toast({ text: `Version ${seen} kept stopping, so Kinomend went back to ${x.current}.`, tone: 'error', action: { label: 'Details', run: () => openSettings('mac') } })
      } else if (x.skipped?.why !== 'back') {
        toast({ text: `Kinomend is now version ${x.current}.`, action: x.currentNotes ? { label: 'What’s new', run: () => openSettings('mac') } : undefined })
      }
    }
    store.set(SEEN, x.current)
  })
  useEffect(() => {
    let alive = true
    // When the check fails, the status line shows no update note; Settings shows the reason.
    const read = () => api.setup.update().then(x => { if (alive) arrived(x) }, e => console.warn('[update] status check failed', e))
    void read()
    const timer = setInterval(() => { void read() }, 30 * 60_000)
    return () => { alive = false; clearInterval(timer) }
  }, [])
  if (!u?.installed || (u.state !== 'ready' && !(u.latest && !u.auto && u.skipped?.version !== u.latest))) return null
  return (
    <button className="plan-chip" onClick={() => openSettings('mac')}>
      <span className="dot live" />{u.state === 'ready' ? `Update ready: ${u.latest}` : `Version ${u.latest} is out`}
    </button>
  )
}
