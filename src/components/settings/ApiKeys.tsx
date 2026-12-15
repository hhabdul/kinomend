import { useCallback, useEffect, useState } from 'react'
import { api, type ProviderPreset } from '@/lib/client/api'
import { formatUsd } from '@/lib/pricing'
import type { OrBalance, PublicCustomProvider } from '@/lib/types'
import { useApp } from '../AppState'
import { Icon } from '../Icon'
import { ProviderDialog } from './ProviderDialog'
import { useComputer } from '../Computer'

type Which = 'fal' | 'higgsfield' | 'openrouter'
const KEYS: { id: Which; name: string; for: string; field: string; clear: string; placeholder: string; get: string; getLabel: string }[] = [
  { id: 'fal', name: 'fal', for: 'Most image, video and audio models', field: 'falKey', clear: 'clearKey', placeholder: 'Paste your fal key', get: 'https://fal.ai/dashboard/keys', getLabel: 'fal.ai/dashboard/keys' },
  { id: 'higgsfield', name: 'Higgsfield', for: 'Often cheaper for Seedance, Kling, Wan and MiniMax', field: 'higgsfieldKey', clear: 'clearHiggsfield', placeholder: 'KEY_ID:KEY_SECRET', get: 'https://open.higgsfield.ai', getLabel: 'open.higgsfield.ai' },
  { id: 'openrouter', name: 'OpenRouter', for: 'Image and video models, and Enhance', field: 'openrouterKey', clear: 'clearOpenRouter', placeholder: 'sk-or-…', get: 'https://openrouter.ai/settings/keys', getLabel: 'openrouter.ai/settings/keys' },
]

/** Pay-per-run keys: the three built-in services, then any provider the user added. Each saves on its own. */
export function ApiKeys() {
  const { here } = useComputer()
  const [providers, setProviders] = useState<PublicCustomProvider[] | null>(null)
  const [presets, setPresets] = useState<ProviderPreset[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [editing, setEditing] = useState<PublicCustomProvider | 'new' | null>(null)
  const load = useCallback(() => api.providers.list().then(r => { setProviders(r.providers); setPresets(r.presets); setLoadError(null) }, e => setLoadError((e as Error).message)), [])
  useEffect(() => { void load() }, [load])

  return (
    <>
      <div className="panel-intro">
        <h2>API keys</h2>
        <p>Optional. Pay per run for models your plans don’t include, like Kling, Seedance or Veo. Keys are checked with the service, then kept only on {here}.</p>
      </div>
      <ul className="key-list">
        {KEYS.map(k => <KeyRow key={k.id} k={k} />)}
      </ul>

      <div className="subhead">
        <h3>Your own providers</h3>
        <button className="secondary" onClick={() => setEditing('new')}><Icon name="plus" />Add a provider</button>
      </div>
      <p className="help">Any service that works like OpenAI’s API (OpenAI, xAI, Together, Fireworks, a server on your network) or Replicate. Its models show up in every studio.</p>
      {loadError && <p className="inline-error" role="alert">{loadError} <button className="quiet" onClick={() => void load()}>Try again</button></p>}
      {providers === null && !loadError ? <p className="help"><span className="spinner inline" />Loading</p> : providers?.length ? (
        <ul className="key-list">
          {providers.map(p => (
            <li key={p.id} className="key-row">
              <div className="key-main">
                <span className="key-text">
                  <strong>{p.name}</strong>
                  <span className="help">{p.models.length ? `${p.models.length} model${p.models.length === 1 ? '' : 's'}` : 'No models yet'}{p.keyHint ? `, key ending ${p.keyHint.slice(1)}` : ', no key'}</span>
                </span>
                <button className="quiet" onClick={() => setEditing(p)}>Edit</button>
              </div>
            </li>
          ))}
        </ul>
      ) : providers && <p className="empty-line">None yet. Add one to use its models here.</p>}
      {editing && <ProviderDialog provider={editing === 'new' ? null : editing} presets={presets} onClose={() => setEditing(null)} onSaved={load} />}
    </>
  )
}

function KeyRow({ k }: { k: (typeof KEYS)[number] }) {
  const { here } = useComputer()
  const { settings, reloadSettings, toast } = useApp()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState<null | 'save' | 'remove' | 'switch'>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const has = k.id === 'fal' ? settings?.hasKey : k.id === 'higgsfield' ? settings?.hasHiggsfield : settings?.hasOpenRouter
  const hint = k.id === 'fal' ? settings?.keyHint : k.id === 'higgsfield' ? settings?.higgsfieldHint : settings?.openrouterHint
  const source = k.id === 'fal' ? settings?.keySource : k.id === 'higgsfield' ? settings?.higgsfieldSource : settings?.openrouterSource
  const off = k.id === 'higgsfield' && settings?.higgsfieldOff

  const run = async (what: NonNullable<typeof busy>, patch: Record<string, unknown>, done: string) => {
    setBusy(what); setError(null)
    try { await api.saveSettings(patch); await reloadSettings(); toast({ text: done }); return true } catch (e) { setError((e as Error).message); return false } finally { setBusy(null) }
  }
  const save = async () => {
    if (!value.trim()) return
    if (await run('save', { [k.field]: value.trim() }, `${k.name} key saved.`)) { setEditing(false); setValue('') }
  }

  return (
    <li className={`key-row${has ? ' ready' : ''}`}>
      <div className="key-main">
        <span className={`dot${has && !off ? ' on' : ''}`} aria-hidden />
        <span className="key-text">
          <strong>{k.name}</strong>
          <span className="help">{has ? <>{off ? 'Turned off. ' : ''}Key ending <span className="mono">{hint?.slice(1)}</span>{source === 'env' ? ' (from the environment)' : ''}</> : k.for}</span>
        </span>
        {!editing && !confirmRemove && (
          <span className="key-actions">
            {has && source === 'settings' && <button className="quiet" onClick={() => setConfirmRemove(true)}>Remove</button>}
            <button className={has ? 'quiet' : 'secondary'} onClick={() => { setEditing(true); setError(null) }}>{has ? 'Replace' : 'Add key'}</button>
          </span>
        )}
      </div>
      {confirmRemove && (
        <div className="confirm-line" role="alert">
          <span>Remove the {k.name} key from {here}? Its models stop working until you add it again.</span>
          <span className="key-actions">
            <button className="quiet" onClick={() => setConfirmRemove(false)}>Keep it</button>
            <button className="danger" disabled={!!busy} onClick={async () => { if (await run('remove', { [k.clear]: true }, `${k.name} key removed.`)) setConfirmRemove(false) }}>{busy === 'remove' ? <span className="spinner" /> : null}Remove key</button>
          </span>
        </div>
      )}
      {editing && (
        <form className="key-form" onSubmit={e => { e.preventDefault(); void save() }}>
          <label className="visually-hidden" htmlFor={`key-${k.id}`}>{k.name} API key</label>
          <input id={`key-${k.id}`} type="password" autoComplete="off" spellCheck={false} autoFocus placeholder={k.placeholder} value={value} onChange={e => setValue(e.target.value)} />
          <button type="button" className="quiet" onClick={() => { setEditing(false); setValue(''); setError(null) }}>Cancel</button>
          <button type="submit" className="primary" disabled={!value.trim() || !!busy}>{busy === 'save' ? <><span className="spinner" />Checking</> : 'Save'}</button>
          <p className="help">Get one at <a href={k.get} target="_blank" rel="noreferrer">{k.getLabel}</a>{k.id === 'fal' ? ' and add credit under Billing' : k.id === 'higgsfield' ? ': the key ID and secret, joined by a colon' : ''}.</p>
        </form>
      )}
      {k.id === 'higgsfield' && has && (
        <div className="setting-line nested">
          <span className="text"><strong>Use Higgsfield</strong><span className="help">Off: no runs there and no files sent to its storage.</span></span>
          <button className="switch" role="switch" aria-checked={!off} aria-label="Use Higgsfield" disabled={!!busy} onClick={() => void run('switch', { higgsfieldOff: !off }, off ? 'Higgsfield is on.' : 'Higgsfield is off. Nothing will be sent to it.')} />
        </div>
      )}
      {k.id === 'openrouter' && has && <OrBalanceLine />}
      {error && <p className="inline-error" role="alert">{error}</p>}
    </li>
  )
}

/** What the OpenRouter key can still spend, read fresh each time the section opens. */
function OrBalanceLine() {
  const [b, setB] = useState<OrBalance | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { api.balance(true).then(r => setB(r.openrouter)).catch(e => setError((e as Error).message)) }, [])
  if (error) return <p className="help warn">Couldn’t read the balance: {error}</p>
  if (b === undefined) return <p className="help"><span className="spinner inline" />Checking balance</p>
  if (!b) return null
  const parts = [
    // The key's own limit only when it isn't the number already said ("$47.69 left to spend").
    b.keyRemaining != null && (b.left == null || formatUsd(b.keyRemaining) !== formatUsd(b.left)) && `${formatUsd(b.keyRemaining)} left on this key’s limit`,
    b.usageToday != null && `${formatUsd(b.usageToday)} spent today (UTC)`,
  ].filter(Boolean)
  return (
    <p className="help num balance-line">
      {b.left != null && <strong>{formatUsd(b.left)} left to spend. </strong>}
      {parts.join(', ')}{parts.length ? '.' : ''}{b.accountNote ? ` ${b.accountNote}` : ''}
    </p>
  )
}
