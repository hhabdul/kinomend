'use client'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/lib/client/api'
import type { BlenderSetup as Status } from '@/lib/types'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { useComputer } from '../Computer'

type Step = 'checking' | 'get' | 'check' | 'ready'
const STEPS: { id: Exclude<Step, 'checking'>; label: string }[] = [{ id: 'get', label: 'Get Blender' }, { id: 'check', label: 'Test it' }, { id: 'ready', label: 'Create' }]
const DOWNLOAD = 'https://www.blender.org/download/'

export const blenderStep = (s: Status | null): Step => !s ? 'checking' : !s.found ? 'get' : s.test?.ok ? 'ready' : 'check'

/**
 * Sets up Blender in three steps: get it (installed for you when Homebrew or blender.org can, otherwise one
 * download, and this window notices when it lands), a test render that proves it works, then create.
 * Blender is optional; it's what lets action shots build a real 3D set.
 */
export function BlenderSetup() {
  const { blenderOpen } = useApp()
  // Mounted only while open, so every opening starts from a fresh look for Blender.
  return blenderOpen ? <Setup /> : null
}

function Setup() {
  const { os, here } = useComputer()
  const { setBlenderOpen, toast } = useApp()
  const router = useRouter()
  const [status, setStatus] = useState<Status | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [checking, setChecking] = useState(false)
  const tested = useRef<string | null>(null)
  const step = blenderStep(status)

  const test = useCallback(async () => {
    setBusy(true); setError(null)
    try {
      const s = await api.setup.blenderAction('test')
      setStatus(s)
      if (s.test && !s.test.ok) setError(s.test.error ?? 'The test picture didn’t come out.')
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }, [])

  // A newly found Blender is tested straight away, once per version.
  const seen = useCallback((s: Status) => {
    setStatus(s)
    if (s.found && s.version && !s.test && !s.testing && tested.current !== s.version) { tested.current = s.version; void test() }
  }, [test])

  const load = useCallback(async (fresh: boolean) => {
    try { seen(await api.setup.blender(fresh)) } catch (e) { setError((e as Error).message) }
  }, [seen])

  useEffect(() => {
    let alive = true
    api.setup.blender(true).then(s => { if (alive) seen(s) }, e => { if (alive) setError((e as Error).message) })
    return () => { alive = false }
  }, [seen])

  // While Blender is missing or installing, look again every 3 seconds, so a download that lands in
  // Applications is picked up without a reload. A test render started earlier (before this popup was reopened)
  // is followed the same way until it finishes.
  const testingElsewhere = !!status?.testing && !busy
  useEffect(() => {
    if (step !== 'get' && !testingElsewhere) return
    const timer = setInterval(() => { void load(step === 'get' && !status?.installing) }, 3000)
    return () => clearInterval(timer)
  }, [step, status?.installing, testingElsewhere, load])


  const close = useCallback(() => setBlenderOpen(false), [setBlenderOpen])
  const shownError = error ?? (step === 'get' ? status?.installError : null)

  const install = async () => {
    setBusy(true); setError(null)
    try { setStatus(await api.setup.blenderAction('install')) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  const start = () => {
    close()
    toast({ text: 'Blender is ready. Action shots now build a real 3D set.' })
    router.push('/long?mode=action')
  }

  const copyFix = async (fix: string) => {
    try { await navigator.clipboard.writeText(fix); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { setError('Couldn’t copy. Select the command and copy it yourself.') }
  }

  const current = step === 'checking' ? 0 : STEPS.findIndex(s => s.id === step)
  const testing = busy || status?.testing

  return (
    <Dialog onClose={close} hideHead label="Set up Blender" className="connect blender-setup">
      <button className="icon-button close connect-close" onClick={close} aria-label="Close"><Icon name="close" /></button>
      <div className="connect-hero" aria-hidden="true"><span className="connect-mark"><Icon name="models" /></span></div>
      <h2 className="connect-title">{step === 'ready' ? 'Blender is ready' : 'Add Blender, your stage crew'}</h2>
      <p className="connect-lede">
        {step === 'ready'
          ? <>Every action shot now gets a real 3D set built by Blender {status?.version}.</>
          : <>Optional, and well worth it. Blender builds a real 3D set for every action shot: exact poses, shadows that land on the floor, and far fewer pictures from your plan.</>}
      </p>

      <ol className="connect-steps" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s.id} className={i < current ? 'done' : i === current ? 'now' : ''} aria-current={i === current ? 'step' : undefined}>
            <span className="n">{i < current ? <Icon name="check" /> : i + 1}</span>{s.label}
          </li>
        ))}
      </ol>

      <div className="connect-body" aria-live="polite">
        {step === 'checking' && <p className="connect-wait"><span className="spinner" />Looking for Blender on {here}</p>}

        {step === 'get' && status?.canInstall && (
          <>
            <button className="primary wide" onClick={install} disabled={busy || status.installing}>
              {status.installing ? <><span className="spinner" />Installing Blender, a few minutes</> : 'Install Blender for me'}
            </button>
            {status.installing && status.installLine && <p className="faint small blender-line">{status.installLine}</p>}
            {!status.installing && <a className="button quiet wide" href={DOWNLOAD} target="_blank" rel="noreferrer">Download it from blender.org instead</a>}
            <p className="faint small">Free and open source, about 400 MB. You can keep using Take One while it installs.</p>
          </>
        )}

        {step === 'get' && status && !status.canInstall && (
          <>
            <a className="button primary wide" href={DOWNLOAD} target="_blank" rel="noreferrer">Download Blender, free</a>
            <p className="faint small">{os === 'mac' ? 'Open the download and drag Blender into Applications.' : os === 'windows' ? 'Run the installer you download.' : 'Or install it with your software manager.'} This window notices by itself.</p>
            <p className="connect-wait faint small"><span className="spinner" />Waiting for Blender</p>
          </>
        )}

        {status?.found && !status.sandbox.ok && (
          <div className="blender-sandbox">
            <p className="help warn">{status.sandbox.why} Action shots work without it.</p>
            <p className="help">Ask your AI to set it up: it can see what {here} needs. Or do it yourself:</p>
            {status.sandbox.fix && (status.sandbox.command
              ? (
                <div className="mac-commands">
                  <div className="mac-command">
                    <code className="mono" aria-label="Command to run in a terminal">{status.sandbox.fix}</code>
                    <button className="secondary" onClick={() => void copyFix(status.sandbox.fix ?? '')} aria-label="Copy the command">{copied ? 'Copied' : 'Copy'}</button>
                  </div>
                </div>
              )
              : <p className="help">{status.sandbox.fix}</p>)}
            <button className="quiet" disabled={checking} onClick={async () => { setChecking(true); try { await load(true) } finally { setChecking(false) } }}>
              {checking ? <><span className="spinner" />Checking</> : 'Check again'}
            </button>
          </div>
        )}

        {step === 'check' && (
          <>
            <p>Blender {status?.version} is on {here}. A quick test picture makes sure it can build sets.</p>
            <button className="primary wide" onClick={test} disabled={!!testing}>
              {testing ? <><span className="spinner" />Rendering a test picture</> : 'Run the test again'}
            </button>
          </>
        )}

        {step === 'ready' && status?.test && (
          <>
            <div className="connect-account">
              <span className="avatar ok" aria-hidden="true"><Icon name="check" /></span>
              <span className="who"><strong>Blender {status.version}</strong><span className="faint small">Test picture made in {(status.test.ms / 1000).toFixed(1)} seconds</span></span>
            </div>
            <div className="connect-row end">
              <button className="secondary" onClick={close}>Done</button>
              <button className="primary" onClick={start}>Make an action shot</button>
            </div>
          </>
        )}

        {shownError && (
          <p className="inline-error" role="alert">{shownError} <button className="link" onClick={() => { setError(null); tested.current = null; void load(true) }}>Try again</button></p>
        )}
        {step === 'get' && status?.reason && !status.reason.startsWith('Blender isn’t') && <p className="help warn">{status.reason}</p>}
      </div>

      <p className="connect-foot faint small">
        {step === 'ready' ? 'Blender runs in the background; you never have to open it.' : <>Not now? Action shots still work without it. <button className="link" onClick={close}>Maybe later</button></>}
      </p>
    </Dialog>
  )
}
