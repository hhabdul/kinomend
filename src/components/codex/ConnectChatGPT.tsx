'use client'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/lib/client/api'
import type { CodexStatus } from '@/lib/types'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { PlanUsage, planName } from './PlanUsage'
import { useComputer } from '../Computer'

const SEEN = 'kinomend.chatgpt.offered'
const LOGIN_TIMEOUT = 10 * 60_000

type Step = 'checking' | 'setup' | 'signin' | 'ready'
const stepOf = (s: CodexStatus | null): Step => !s ? 'checking' : !s.installed ? 'setup' : !s.signedIn ? 'signin' : 'ready'
const STEPS: { id: Exclude<Step, 'checking'>; label: string }[] = [{ id: 'setup', label: 'Set up' }, { id: 'signin', label: 'Sign in' }, { id: 'ready', label: 'Create' }]

/**
 * Connect a ChatGPT plan in three guided steps: set up Codex on this computer (once, automatic), sign in
 * with ChatGPT in a window that opens for you (or with a code), and start creating. It offers itself
 * once on the first visit when nothing is connected; after that it opens only when asked.
 */
export function ConnectChatGPT() {
  const { here } = useComputer()
  const { connectOpen, setConnectOpen, setBlenderOpen, codex, reloadCodex, reloadSettings, settings, settingsOpen, setDirectorOpen, toast } = useApp()
  const router = useRouter()
  const [busy, setBusy] = useState<null | 'setup' | 'browser' | 'device' | 'signout'>(null)
  const [error, setError] = useState<string | null>(null)
  const [waiting, setWaiting] = useState<{ method: 'browser' | 'device'; since: number; code?: string; url?: string; authUrl?: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const popup = useRef<Window | null>(null)
  const step = stepOf(codex)

  // Offered once, on a first visit with nothing connected, and never over another dialog.
  useEffect(() => {
    if (!settings || !codex || settingsOpen) return
    if (codex.signedIn || settings.canCreate) return
    try { if (localStorage.getItem(SEEN)) return; localStorage.setItem(SEEN, '1') } catch { return }
    setConnectOpen(true)
  }, [settings, codex, settingsOpen, setConnectOpen])

  useEffect(() => { if (connectOpen) void reloadCodex(true) }, [connectOpen, reloadCodex])

  // While a sign-in is open, check every 2 seconds (one check at a time); give up after 10 minutes,
  // or after three checks in a row that couldn't reach the studio.
  useEffect(() => {
    if (!waiting) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let misses = 0
    const check = async () => {
      if (Date.now() - waiting.since > LOGIN_TIMEOUT) { setWaiting(null); setError('That sign-in timed out. Start it again when you’re ready.'); return }
      const s = await reloadCodex()
      if (!alive) return
      if (s?.signedIn) {
        setWaiting(null)
        try { popup.current?.close() } catch { /* already closed */ }
        await Promise.all([reloadSettings(), reloadCodex(true)])
        toast({ text: `Connected to ChatGPT${s.plan ? ` ${planName(s.plan)}` : ''}.` })
        return
      }
      if (s?.login?.done && !s.login.success) { setWaiting(null); setError(s.login.error ?? 'Sign-in didn’t finish. Try again.'); return }
      misses = s ? 0 : misses + 1
      if (misses >= 3) { setWaiting(null); setError('Can’t reach the studio to check the sign-in. Make sure it’s still running, then try again.'); return }
      timer = setTimeout(check, 2000)
    }
    timer = setTimeout(check, 2000)
    return () => { alive = false; clearTimeout(timer) }
  }, [waiting, reloadCodex, reloadSettings, toast])

  const cancel = () => {
    api.codex.cancelLogin().catch(e => console.warn('[connect] cancel sign-in failed', e))
    setWaiting(null)
  }

  const close = useCallback(() => {
    if (waiting) api.codex.cancelLogin().catch(e => console.warn('[connect] cancel sign-in failed', e))
    setWaiting(null); setError(null); setBusy(null); setConnectOpen(false)
  }, [waiting, setConnectOpen])

  if (!connectOpen) return null

  const setup = async () => {
    setBusy('setup'); setError(null)
    try { await api.codex.update(); await reloadCodex(true) } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }

  const signIn = async () => {
    setBusy('browser'); setError(null)
    // Opened now, inside the click, so the browser doesn't block it; it gets the address a moment later.
    const w = window.open('', 'chatgpt-sign-in', 'popup,width=520,height=720')
    popup.current = w
    try {
      const l = await api.codex.login('browser')
      if (w && l.authUrl) w.location.href = l.authUrl
      setWaiting({ method: 'browser', since: Date.now(), authUrl: l.authUrl })
    } catch (e) {
      try { w?.close() } catch { /* fine */ }
      setError((e as Error).message)
    } finally { setBusy(null) }
  }

  const withCode = async () => {
    setBusy('device'); setError(null)
    try {
      const l = await api.codex.login('device')
      setWaiting({ method: 'device', since: Date.now(), code: l.userCode, url: l.verificationUrl })
    } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }

  const signOut = async () => {
    setBusy('signout'); setError(null)
    try { await api.codex.logout(); await Promise.all([reloadCodex(true), reloadSettings()]) } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }

  const copy = async (code: string) => {
    try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1800) } catch { setError('Couldn’t copy. Select the code and copy it.') }
  }

  const go = (path: string) => { close(); router.push(path) }
  const current = step === 'checking' ? 0 : STEPS.findIndex(s => s.id === step)

  return (
    <Dialog onClose={close} hideHead label="Connect ChatGPT" className="connect">
      <button className="icon-button close connect-close" onClick={close} aria-label="Close"><Icon name="close" /></button>
      <div className="connect-hero" aria-hidden="true"><span className="connect-mark"><Icon name="sparkle" /></span></div>
      <h2 className="connect-title">{step === 'ready' ? 'You’re connected' : 'Create with your ChatGPT plan'}</h2>
      <p className="connect-lede">
        {step === 'ready'
          ? <>Images, edits and videos now run on your ChatGPT{codex?.plan ? ` ${planName(codex.plan)}` : ''} plan, with nothing charged per run.</>
          : <>Images, one-prompt edits and motion video, included in the plan you already pay for.</>}
      </p>

      <ol className="connect-steps" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s.id} className={i < current ? 'done' : i === current ? 'now' : ''} aria-current={i === current ? 'step' : undefined}>
            <span className="n">{i < current ? <Icon name="check" /> : i + 1}</span>{s.label}
          </li>
        ))}
      </ol>

      <div className="connect-body" aria-live="polite">
        {step === 'checking' && <p className="connect-wait"><span className="spinner" />Checking {here}</p>}

        {step === 'setup' && (
          <>
            <p>Kinomend uses Codex, OpenAI’s app for your ChatGPT plan. It installs once, by itself.</p>
            <button className="primary wide" onClick={setup} disabled={!!busy}>{busy === 'setup' ? <><span className="spinner" />Installing, about a minute</> : 'Set up Codex'}</button>
          </>
        )}

        {step === 'signin' && !waiting && (
          <>
            <button className="primary wide" onClick={signIn} disabled={!!busy}>{busy === 'browser' ? <><span className="spinner" />Opening ChatGPT</> : 'Sign in with ChatGPT'}</button>
            <button className="quiet wide" onClick={withCode} disabled={!!busy}>{busy === 'device' ? <><span className="spinner" />Getting a code</> : 'Sign in with a code instead'}</button>
            <p className="faint small">A ChatGPT window opens. Sign in there and come back; this page notices by itself.</p>
          </>
        )}

        {step === 'signin' && waiting?.method === 'browser' && (
          <>
            <p className="connect-wait"><span className="spinner" />Waiting for you to finish in the ChatGPT window</p>
            <div className="connect-row">
              {waiting.authUrl && <a className="button secondary" href={waiting.authUrl} target="chatgpt-sign-in" rel="noreferrer">Open it again</a>}
              <button className="quiet" onClick={cancel}>Cancel</button>
            </div>
          </>
        )}

        {step === 'signin' && waiting?.method === 'device' && (
          <>
            <p>Open the ChatGPT page, sign in, and type this code:</p>
            <button className="connect-code mono" onClick={() => waiting.code && copy(waiting.code)} aria-label={`Code ${waiting.code}. Copy`}>
              {waiting.code}<span className="small">{copied ? 'Copied' : 'Copy'}</span>
            </button>
            <div className="connect-row">
              {waiting.url && <a className="button primary" href={waiting.url} target="_blank" rel="noreferrer">Open ChatGPT</a>}
              <button className="quiet" onClick={cancel}>Cancel</button>
            </div>
            <p className="connect-wait faint"><span className="spinner" />Waiting for the code</p>
          </>
        )}

        {step === 'ready' && codex && (
          <>
            <div className="connect-account">
              <span className="avatar" aria-hidden="true">{(codex.email || 'C')[0].toUpperCase()}</span>
              <span className="who"><strong>{codex.email || 'ChatGPT account'}</strong><span className="faint small">ChatGPT {planName(codex.plan)}</span></span>
            </div>
            <PlanUsage limits={codex.limits} pictures={codex.picturesToday} />
            <div className="connect-uses">
              <button onClick={() => go('/image')}><Icon name="image" /><span><strong>Images</strong><span className="faint small">GPT Image, checked and fixed</span></span></button>
              <button onClick={() => go('/edit')}><Icon name="edit" /><span><strong>One-prompt edits</strong><span className="faint small">Pictures and videos</span></span></button>
              <button onClick={() => go('/video')}><Icon name="video" /><span><strong>Video</strong><span className="faint small">Storyboarded motion and loops</span></span></button>
              <button onClick={() => { close(); setBlenderOpen(true) }}><Icon name="models" /><span><strong>Add Blender</strong><span className="faint small">Recommended: real 3D sets for action shots</span></span></button>
            </div>
            <div className="connect-row end">
              <button className="secondary" onClick={() => { close(); setDirectorOpen(true) }}>Open the Director</button>
              <button className="primary" onClick={() => go('/image')}>Start creating</button>
            </div>
          </>
        )}

        {error && (
          <p className="inline-error" role="alert">{error}{step !== 'ready' && <> <button className="link" onClick={() => { setError(null); void reloadCodex(true) }}>Try again</button></>}</p>
        )}
        {codex?.error && step !== 'ready' && <p className="help warn">{codex.error}</p>}
      </div>

      <p className="connect-foot faint small">
        Your sign-in stays with Codex on {here}; Kinomend never sees your password.
        {step === 'ready' && <> <button className="link" onClick={signOut} disabled={!!busy}>{busy === 'signout' ? 'Signing out' : 'Sign out'}</button></>}
      </p>
    </Dialog>
  )
}
