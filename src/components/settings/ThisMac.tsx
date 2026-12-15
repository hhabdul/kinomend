'use client'
import { useEffect, useState, type ReactNode } from 'react'
import { api } from '@/lib/client/api'
import { copyText } from '@/lib/client/clipboard'
import type { AssistantStatus, MacSetup, ToolStatus } from '@/lib/types'
import { useApp } from '../AppState'
import { Icon, type IconName } from '../Icon'
import { AppUpdateRow } from '../setup/AppUpdate'
import { useComputer } from '../Computer'

const BLENDER_DOWNLOAD = 'https://www.blender.org/download/'

/**
 * What this computer has for Kinomend, as a short checklist: Kinomend's own version and updates, an AI plan, Blender
 * (optional, recommended) and ffmpeg, each kept on its newest release, and the one command that lets Claude Code or
 * Codex use the studio.
 */
export function ThisMac({ assistants }: { assistants: AssistantStatus[] | null }) {
  const { os, here, Here } = useComputer()
  const { codex, setConnectOpen, setBlenderOpen, blenderOpen, openSettings, toast } = useApp()
  const [mac, setMac] = useState<MacSetup | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState<{ id: string; how: 'copied' | 'selected' } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const updating = mac?.tools.some(t => t.updating) ?? false

  // Read on open, on Try again, when the Blender setup closes, and every 3 seconds while an update runs.
  useEffect(() => {
    if (blenderOpen) return
    let alive = true
    const read = (fresh: boolean) => api.setup.mac(fresh).then(m => { if (alive) { setMac(m); setError(null) } }, e => { if (alive) setError((e as Error).message) })
    void read(attempt > 0)
    const timer = updating ? setInterval(() => { void read(false) }, 3000) : undefined
    return () => { alive = false; clearInterval(timer) }
  }, [blenderOpen, attempt, updating])

  // Home's "Connect another" links to the AI part; it sits below the tools, which only take their height once read.
  const loaded = mac !== null
  useEffect(() => {
    if (!loaded || window.location.hash !== '#from-your-ai') return
    document.getElementById('from-your-ai')?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [loaded])

  const copyKey = os === 'mac' ? '⌘C' : 'Ctrl+C'
  // Where copying is blocked, the command shown beside the button is selected instead, for one ⌘C.
  const copy = async (id: string, text: string, shown?: Element | null) => {
    const how = await copyText(text, shown)
    if (how === 'failed') { setError(`Couldn’t copy. The command is: ${text}`); return }
    const mine = { id, how }
    setCopied(mine)
    setTimeout(() => setCopied(c => c === mine ? null : c), how === 'copied' ? 1800 : 4000)
  }
  const copyLabel = (id: string, idle: string) => copied?.id !== id ? idle : copied.how === 'copied' ? 'Copied' : `Press ${copyKey}`
  const update = async (t: ToolStatus) => {
    setError(null)
    try { setMac(await api.setup.updateTool(t.id)) } catch (e) { setError((e as Error).message) }
  }
  const setAuto = async (on: boolean) => {
    setError(null)
    try { setMac(await api.setup.autoUpdate(on)); toast({ text: on ? 'Tools will stay up to date.' : 'Tools won’t update by themselves.' }) } catch (e) { setError((e as Error).message) }
  }

  const plans = (codex?.signedIn ? 1 : 0) + (assistants?.filter(a => a.installed && a.signedIn).length ?? 0)
  const tool = (id: ToolStatus['id']) => mac?.tools.find(t => t.id === id) ?? null
  const blender = tool('blender'), ffmpeg = tool('ffmpeg')

  return (
    <>
      <div className="panel-intro">
        <h2>{Here}</h2>
        <p>What Kinomend uses on {here}, set up and kept current for you. Nothing leaves {here} except the requests you make.</p>
      </div>

      <ul className="plan-list mac-list">
        <AppUpdateRow />

        <li className={`plan-row${plans ? ' ready' : ''}`}>
          <div className="plan-main">
            <span className="plan-mark" aria-hidden="true"><Icon name="sparkle" /></span>
            <span className="plan-text">
              <strong>AI plan</strong>
              <span className="plan-sub">{plans ? `${plans} connected, each updated by itself` : 'Connect ChatGPT, Claude or Gemini to create without paying per run.'}</span>
            </span>
            <span className="plan-action">
              {plans ? <button className="secondary" onClick={() => openSettings('plans')}>Manage</button>
                : <button className="primary" onClick={() => setConnectOpen(true)}>Connect</button>}
            </span>
          </div>
        </li>

        <ToolRow t={blender} name="Blender" icon="models" recommended
          what="Builds real 3D sets for action shots."
          missing="Optional. Builds real 3D sets for action shots: exact poses, real shadows, fewer pictures from your plan."
          missingAction={<button className="primary" onClick={() => setBlenderOpen(true)} disabled={!mac}>Set up</button>}
          readyAction={<button className="quiet" onClick={() => setBlenderOpen(true)}>Test</button>}
          manual={<a className="button secondary" href={BLENDER_DOWNLOAD} target="_blank" rel="noreferrer">Get {blender?.latest}</a>}
          onUpdate={update} />

        <ToolRow t={ffmpeg} name="ffmpeg" icon="film"
          what="Cuts, joins and finishes every video."
          missing={`Needed for videos. Run ${mac?.ffmpegInstall ?? 'the install command'} in ${os === 'windows' ? 'a terminal' : 'Terminal'}, then come back.`}
          missingAction={<button className="secondary" disabled={!mac} onClick={() => { if (mac) void copy('ffmpeg', mac.ffmpegInstall) }}>{copyLabel('ffmpeg', 'Copy command')}</button>}
          onUpdate={update} />
      </ul>

      <div className="setting-line mac-auto">
        <span className="text"><strong>Keep tools up to date</strong><span className="help">Blender and ffmpeg update to their newest release while nothing is being made.</span></span>
        <button className="switch" role="switch" aria-checked={mac?.autoUpdate ?? true} aria-label="Keep tools up to date" disabled={!mac} onClick={() => { if (mac) void setAuto(!mac.autoUpdate) }} />
      </div>

      <div className="setting-block mac-ai" id="from-your-ai">
        <h3>Use Kinomend from your AI<span className="badge-soft">Recommended</span></h3>
        <p className="help">The best way to use Kinomend: your AI runs the studio while you watch. Run its command once in a terminal, then ask it, for example, “Use Kinomend to make a 10-second video of my product.”</p>
        {mac ? (
          <div className="mac-commands">
            {([['claude', 'Claude Code', mac.mcp.claude], ['codex', 'Codex', mac.mcp.codex]] as const).map(([id, name, cmd]) => (
              <div key={id} className="mac-command">
                <span className="label">{name}{mac.ai[id] === 'connected' && <span className="state-ok"><Icon name="check" />Connected</span>}{mac.ai[id] === 'not-installed' && <span className="faint small">Not on {here}</span>}</span>
                <code className="mono">{cmd}</code>
                <button className="secondary" onClick={e => copy(id, cmd, e.currentTarget.parentElement?.querySelector('code'))} aria-label={`Copy the ${name} command`}>{copyLabel(id, 'Copy')}</button>
              </div>
            ))}
          </div>
        ) : <p className="help"><span className="spinner inline" />Loading</p>}
        {/* The buttons keep their names; what a press did is said here. */}
        <p className="visually-hidden" aria-live="polite">{copied ? copied.how === 'copied' ? 'Copied.' : `Command selected. Press ${copyKey} to copy it.` : ''}</p>
      </div>

      {error && <p className="inline-error" role="alert">{error} <button className="link" onClick={() => setAttempt(a => a + 1)}>Try again</button></p>}
    </>
  )
}

/** One tool: its version, an update when a newer release is out, or how to get it. */
function ToolRow({ t, name, icon, recommended, what, missing, missingAction, readyAction, manual, onUpdate }: {
  t: ToolStatus | null; name: string; icon: IconName; recommended?: boolean; what: string; missing: string
  missingAction: ReactNode; readyAction?: ReactNode; manual?: ReactNode; onUpdate: (t: ToolStatus) => void
}) {
  return (
    <li className={`plan-row${t?.installed ? ' ready' : ''}`}>
      <div className="plan-main">
        <span className="plan-mark" aria-hidden="true"><Icon name={icon} /></span>
        <span className="plan-text">
          <strong>{name}{t?.version && <span className="faint tool-version"> {t.version}</span>}{recommended && <span className="badge-soft">Recommended</span>}</strong>
          <span className="plan-sub">{!t ? 'Checking' : !t.installed ? missing : t.updating ? (t.line ?? 'Updating') : t.updateAvailable ? `${name} ${t.latest} is out.` : what}</span>
        </span>
        <span className="plan-action">
          {!t ? null
            : !t.installed ? missingAction
            : t.updating ? <span className="state-busy"><span className="spinner inline" />Updating</span>
            : t.updateAvailable ? (t.canUpdate ? <button className="primary" onClick={() => onUpdate(t)}>Update to {t.latest}</button> : manual)
            : t.system ? <><span className="state-ok"><Icon name="check" />Updated by your system</span>{readyAction}</>
            : !t.checked ? <><span className="faint small">Couldn’t check for updates</span>{readyAction}</>
            : <><span className="state-ok"><Icon name="check" />Up to date</span>{readyAction}</>}
        </span>
      </div>
      {t?.error && <p className="inline-error" role="alert">{t.error}</p>}
    </li>
  )
}
