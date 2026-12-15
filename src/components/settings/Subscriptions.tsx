import { useEffect, useState } from 'react'
import { api } from '@/lib/client/api'
import type { AssistantId, AssistantStatus } from '@/lib/types'
import { useApp } from '../AppState'
import { Icon } from '../Icon'
import { PlanUsage, planAllowance, planName } from '../codex/PlanUsage'

const MONO: Record<AssistantId, string> = { chatgpt: 'G', claude: 'C', gemini: 'Ge', copilot: 'Co', grok: 'X' }

/** Every AI plan the studio can use, each with one clear next step: install, sign in, update, or nothing. */
export function Subscriptions({ assistants, error, reload }: { assistants: AssistantStatus[] | null; error: string | null; reload: (fresh?: boolean) => Promise<AssistantStatus[] | null> }) {
  const { openSettings } = useApp()
  return (
    <>
      <div className="panel-intro">
        <h2>Subscriptions</h2>
        <p>Use the AI plans you already pay for. The studio tries your plans first and only charges an API key for what they can’t make.</p>
      </div>
      <ul className="plan-list">
        <ChatGPTRow />
        {assistants === null && !error && <li className="plan-row loading"><span className="spinner" />Checking Claude, Gemini, Copilot and Grok</li>}
        {assistants?.map(a => <AssistantRow key={a.id} a={a} reload={reload} />)}
      </ul>
      {error && <p className="inline-error" role="alert">{error} <button className="quiet" onClick={() => void reload(true)}>Try again</button></p>}
      <p className="panel-foot">Prefer to pay per run? <button className="link-button" onClick={() => openSettings('keys')}>Add an API key</button></p>
    </>
  )
}

/** ChatGPT has its own guided sign-in (it also makes the images and video), so it opens that sheet. */
function ChatGPTRow() {
  const { codex, reloadCodex, reloadSettings, setConnectOpen, toast } = useApp()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<null | 'update' | 'auto' | 'signout'>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { void reloadCodex(true) }, [reloadCodex])
  const act = async (what: NonNullable<typeof busy>, fn: () => Promise<unknown>) => {
    setBusy(what); setError(null)
    try { await fn() } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }
  const ready = !!codex?.signedIn
  const atLimit = ready && !!planAllowance(codex.limits)?.atLimit
  return (
    <li className={`plan-row${ready ? ' ready' : ''}`}>
      <div className="plan-main">
        <span className="plan-mark chatgpt" aria-hidden>{MONO.chatgpt}</span>
        <span className="plan-text">
          <strong>ChatGPT{ready && codex?.plan ? ` ${planName(codex.plan)}` : ''}</strong>
          <span className="plan-sub">{!codex ? 'Checking' : ready ? codex.email ?? 'Signed in' : 'Plus, Pro, Business or Enterprise'}</span>
          <span className="plan-can">Images, edits, motion video and the Director</span>
        </span>
        <span className="plan-action">
          {!codex ? <span className="spinner" aria-label="Checking" />
            : !ready ? <button className="primary" onClick={() => setConnectOpen(true)}>{codex.installed ? 'Sign in' : 'Set up'}</button>
              : codex.updateAvailable && !codex.updating ? <button className="secondary" disabled={!!busy} onClick={() => act('update', async () => { await api.codex.update(); await reloadCodex(true); toast({ text: 'Codex is up to date.' }) })}>{busy === 'update' ? <><span className="spinner" />Updating</> : 'Update'}</button>
                : atLimit ? <span className="state-wait">At its limit</span> : <span className="state-ok"><Icon name="check" />Ready</span>}
          {ready && <button className="icon-button disclose" aria-expanded={open} aria-label="ChatGPT details" onClick={() => setOpen(o => !o)}><Icon name="down" /></button>}
        </span>
      </div>
      {ready && codex.limits && <div className="plan-usage-wrap"><PlanUsage limits={codex.limits} pictures={codex.picturesToday} compact /></div>}
      {open && codex && (
        <div className="plan-details">
          <div className="setting-line">
            <span className="text"><strong>Keep Codex up to date</strong><span className="help">{codex.updating ? 'Updating now' : codex.updateAvailable ? `Version ${codex.latest} is out (you have ${codex.version})` : `Version ${codex.version ?? 'unknown'}, up to date`}</span></span>
            <button className="switch" role="switch" aria-checked={codex.autoUpdate} aria-label="Keep Codex up to date" disabled={!!busy} onClick={() => act('auto', async () => { await api.saveSettings({ codexAutoUpdate: !codex.autoUpdate }); await reloadCodex(true) })} />
          </div>
          <div className="setting-line">
            <span className="text"><strong>Account</strong><span className="help">{codex.email ?? 'Signed in'}</span></span>
            <button className="quiet" disabled={!!busy} onClick={() => act('signout', async () => { await api.codex.logout(); await Promise.all([reloadCodex(true), reloadSettings()]); toast({ text: 'Signed out of ChatGPT.' }) })}>{busy === 'signout' ? 'Signing out' : 'Sign out'}</button>
          </div>
        </div>
      )}
      {(error || codex?.updateError) && <p className="inline-error" role="alert">{error ?? codex?.updateError}</p>}
    </li>
  )
}

function AssistantRow({ a, reload }: { a: AssistantStatus; reload: (fresh?: boolean) => Promise<AssistantStatus[] | null> }) {
  const { toast } = useApp()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<null | 'act' | 'auto' | 'signout' | 'check'>(null)
  const [error, setError] = useState<string | null>(null)
  // After opening Terminal for a sign-in or install, the row checks by itself until it's done.
  const [watching, setWatching] = useState<null | 'login' | 'install'>(null)

  const ready = a.installed && a.signedIn === true && !a.error
  useEffect(() => {
    if (!watching && !a.busy) return
    let alive = true
    let tries = 0
    const timer = setInterval(async () => {
      if (document.hidden) return
      tries++
      const list = await reload(tries % 5 === 0)
      const now = list?.find(x => x.id === a.id)
      if (!alive || !now) return
      const done = watching === 'login' ? now.signedIn === true : watching === 'install' ? now.installed : !now.busy
      if (done || tries > 150) {
        setWatching(null)
        if (done && watching === 'login') toast({ text: `${a.name} is connected.` })
        if (done && !watching && !now.error) toast({ text: `${a.name} is up to date.` })
      }
    }, 2000)
    return () => { alive = false; clearInterval(timer) }
  }, [watching, a.busy, a.id, a.name, reload, toast])

  const act = async (what: NonNullable<typeof busy>, fn: () => Promise<unknown>) => {
    setBusy(what); setError(null)
    try { await fn(); await reload() } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }
  const run = (action: 'install' | 'update' | 'login') => act('act', async () => {
    await api.assistants.act(a.id, action)
    if (action === 'login') setWatching('login')
    if (action === 'install' && a.installInTerminal) setWatching('install')
  })

  const status = a.busy === 'install' ? 'Installing' : a.busy === 'update' ? 'Updating'
    : !a.installed ? (watching === 'install' ? 'Finish installing in Terminal' : 'Not installed')
      : watching === 'login' ? 'Finish signing in in the Terminal window'
        : a.signedIn === true ? a.account ?? 'Signed in' : a.signedIn === null ? 'Can’t tell if it’s signed in' : 'Not signed in'

  let action: React.ReactNode
  if (a.busy) action = <span className="spinner" aria-label={status} />
  else if (!a.installed) action = <button className="secondary" disabled={!!busy} onClick={() => run('install')}>{busy === 'act' ? <span className="spinner" /> : null}{a.installInTerminal ? 'Install in Terminal' : 'Install'}</button>
  else if (a.signedIn !== true || a.error) action = <button className="primary" disabled={!!busy} onClick={() => run('login')}>{watching === 'login' ? 'Open again' : a.signedIn ? 'Fix sign-in' : 'Sign in'}</button>
  else if (a.updateAvailable) action = <button className="secondary" disabled={!!busy} onClick={() => run('update')}>Update</button>
  else action = <span className="state-ok"><Icon name="check" />Ready</span>

  return (
    <li className={`plan-row${ready ? ' ready' : ''}`}>
      <div className="plan-main">
        <span className={`plan-mark ${a.id}`} aria-hidden>{MONO[a.id]}</span>
        <span className="plan-text">
          <strong>{a.name}</strong>
          <span className="plan-sub" aria-live="polite">{status}</span>
          <span className="plan-can">{a.plans}. Runs the Director</span>
        </span>
        <span className="plan-action">
          {action}
          {a.installed && <button className="icon-button disclose" aria-expanded={open} aria-label={`${a.name} details`} onClick={() => setOpen(o => !o)}><Icon name="down" /></button>}
        </span>
      </div>
      {open && a.installed && (
        <div className="plan-details">
          <div className="setting-line">
            <span className="text">
              <strong>Keep {a.name.replace(/ \(.*\)$/, '')} up to date</strong>
              <span className="help">{a.updateAvailable ? `Version ${a.latest} is out (you have ${a.version})` : a.version ? `Version ${a.version}${a.latest ? ', up to date' : ''}` : 'Version unknown'}</span>
            </span>
            <button className="switch" role="switch" aria-checked={a.autoUpdate} aria-label={`Keep ${a.name} up to date`} disabled={!!busy} onClick={() => act('auto', () => api.assistants.act(a.id, 'autoUpdate', !a.autoUpdate))} />
          </div>
          <div className="setting-line">
            <span className="text"><strong>Check for updates</strong><span className="help">New models arrive with new versions.</span></span>
            <button className="quiet" disabled={!!busy || !!a.busy} onClick={() => act('check', async () => {
              const list = await reload(true)
              const now = list?.find(x => x.id === a.id)
              if (now?.updateAvailable) toast({ text: `${a.name} ${now.latest} is out.`, action: { label: 'Update', run: () => run('update') } })
              else if (!now?.latest) await api.assistants.act(a.id, 'update')
              else toast({ text: `${a.name} is up to date.` })
            })}>{busy === 'check' ? <><span className="spinner" />Checking</> : 'Check now'}</button>
          </div>
          {a.signedIn && (
            <div className="setting-line">
              <span className="text"><strong>Account</strong><span className="help">{a.account ?? 'Signed in'}</span></span>
              <button className="quiet" disabled={!!busy} onClick={() => act('signout', async () => { await api.assistants.act(a.id, 'logout'); toast({ text: `Signed out of ${a.name}.` }) })}>{busy === 'signout' ? 'Signing out' : 'Sign out'}</button>
            </div>
          )}
        </div>
      )}
      {(error || a.error) && <p className="inline-error" role="alert">{error ?? a.error}</p>}
    </li>
  )
}
