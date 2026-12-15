import { useState } from 'react'
import { api, type ProviderPreset } from '@/lib/client/api'
import type { CustomModel, CustomProviderKind, PublicCustomProvider } from '@/lib/types'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'

const MODE_LABEL: Record<CustomModel['mode'], string> = { image: 'Makes images', edit: 'Edits images', video: 'Makes video' }
type Row = { id: string; mode: CustomModel['mode']; price: string }
const toRows = (ms: { id: string; mode: CustomModel['mode']; price?: number | null }[]): Row[] => ms.map(m => ({ id: m.id, mode: m.mode, price: m.price != null ? String(m.price) : '' }))

/**
 * Add or change a provider in one sheet: pick a known service (or "Other"), paste the key, choose
 * models. Saving checks the key with the service first, so a typo shows here and not mid-run.
 */
export function ProviderDialog({ provider, presets, onClose, onSaved }: { provider: PublicCustomProvider | null; presets: ProviderPreset[]; onClose: () => void; onSaved: () => void }) {
  const { toast } = useApp()
  const [preset, setPreset] = useState<ProviderPreset | null>(null)
  const [saved, setSaved] = useState<PublicCustomProvider | null>(provider)
  const [name, setName] = useState(provider?.name ?? '')
  const [kind, setKind] = useState<CustomProviderKind>(provider?.kind ?? 'openai')
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '')
  const [key, setKey] = useState('')
  const [rows, setRows] = useState<Row[]>(provider ? toRows(provider.models) : [])
  const [busy, setBusy] = useState<null | 'save' | 'find' | 'remove'>(null)
  const [error, setError] = useState<string | null>(null)
  const [found, setFound] = useState<{ id: string; mode: CustomModel['mode'] | null }[] | null>(null)
  const [filter, setFilter] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)

  const choose = (p: ProviderPreset) => {
    setPreset(p); setName(p.id === 'custom' ? '' : p.name); setKind(p.kind); setBaseUrl(p.baseUrl); setRows(toRows(p.models)); setError(null)
  }
  const picking = !saved && !preset

  const models = (): CustomModel[] => rows.filter(r => r.id.trim()).map(r => ({ id: r.id.trim(), mode: r.mode, price: r.price.trim() === '' ? null : Number(r.price) }))
  const save = async () => {
    setBusy('save'); setError(null)
    try {
      const body = { name: name.trim(), kind, baseUrl: baseUrl.trim(), key: key.trim() || undefined, models: models() }
      const p = saved ? await api.providers.change(saved.id, body) : await api.providers.add(body)
      setSaved(p); setKey('')
      onSaved()
      toast({ text: `${p.name} saved. ${p.models.length ? 'Its models are in the studio pickers.' : 'Add a model to use it.'}` })
      if (p.models.length) onClose()
    } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }
  const find = async () => {
    if (!saved) return
    setBusy('find'); setError(null)
    try { setFound((await api.providers.discover(saved.id)).models) } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }
  const remove = async () => {
    if (!saved) return
    setBusy('remove')
    try { await api.providers.remove(saved.id); onSaved(); toast({ text: `${saved.name} removed.` }); onClose() } catch (e) { setError((e as Error).message); setBusy(null) }
  }
  const add = (id: string, mode: CustomModel['mode']) => setRows(rs => rs.some(r => r.id === id && r.mode === mode) ? rs : [...rs, { id, mode, price: '' }])

  if (picking) {
    return (
      <Dialog title="Add a provider" onClose={onClose}>
        <p className="help">Pick the service. Anything that works like OpenAI’s API fits under Other.</p>
        <div className="preset-grid">
          {presets.map(p => (
            <button key={p.id} className="preset" onClick={() => choose(p)}>
              <strong>{p.name}</strong>
              <span className="help">{p.kind === 'replicate' ? 'Thousands of open models' : p.id === 'custom' ? 'Your own address' : new URL(p.baseUrl).host}</span>
            </button>
          ))}
        </div>
      </Dialog>
    )
  }

  const keyUrl = preset?.keyUrl
  const filtered = (found ?? []).filter(m => !filter || m.id.toLowerCase().includes(filter.toLowerCase())).slice(0, 60)
  return (
    <Dialog title={saved ? saved.name : `Add ${preset?.id === 'custom' ? 'a provider' : preset?.name}`} onClose={onClose}>
      <form onSubmit={e => { e.preventDefault(); void save() }} className="provider-form">
        <div className="form-row">
          <label className="field-label" htmlFor="pv-name">Name</label>
          <input id="pv-name" value={name} onChange={e => setName(e.target.value)} placeholder="My model server" maxLength={40} required />
        </div>
        {kind === 'openai' && (
          <div className="form-row">
            <label className="field-label" htmlFor="pv-url">Address <span className="faint">Ends in /v1 for most services</span></label>
            <input id="pv-url" value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" inputMode="url" spellCheck={false} required />
          </div>
        )}
        <div className="form-row">
          <label className="field-label" htmlFor="pv-key">API key {saved?.keyHint && <span className="faint">Saved, ending {saved.keyHint.slice(1)}. Paste a new one to replace it</span>}</label>
          <input id="pv-key" type="password" autoComplete="off" spellCheck={false} value={key} onChange={e => setKey(e.target.value)} placeholder={saved ? 'Leave empty to keep it' : kind === 'replicate' ? 'r8_…' : 'Paste the key (leave empty for a local server without one)'} />
          {keyUrl && <p className="help">Get one at <a href={keyUrl} target="_blank" rel="noreferrer">{new URL(keyUrl).host}</a>.</p>}
        </div>

        <div className="form-row">
          <span className="field-label">Models</span>
          {rows.length ? (
            <ul className="model-rows">
              {rows.map((r, i) => (
                <li key={i}>
                  <input aria-label="Model id" value={r.id} onChange={e => setRows(rs => rs.map((x, j) => j === i ? { ...x, id: e.target.value } : x))} placeholder={kind === 'replicate' ? 'owner/model' : 'model-id'} spellCheck={false} />
                  <select aria-label="What it does" value={r.mode} onChange={e => setRows(rs => rs.map((x, j) => j === i ? { ...x, mode: e.target.value as CustomModel['mode'] } : x))}>
                    {(Object.keys(MODE_LABEL) as CustomModel['mode'][]).map(m => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
                  </select>
                  <input aria-label={`Your price per ${r.mode === 'video' ? 'second' : 'image'} in dollars`} className="price" value={r.price} onChange={e => setRows(rs => rs.map((x, j) => j === i ? { ...x, price: e.target.value } : x))} placeholder={r.mode === 'video' ? '$/sec' : '$/image'} inputMode="decimal" />
                  <button type="button" className="icon-button" aria-label={`Remove ${r.id || 'this model'}`} onClick={() => setRows(rs => rs.filter((_, j) => j !== i))}><Icon name="close" /></button>
                </li>
              ))}
            </ul>
          ) : <p className="help">No models yet.</p>}
          <div className="row-actions">
            <button type="button" className="quiet" onClick={() => setRows(rs => [...rs, { id: '', mode: 'image', price: '' }])}><Icon name="plus" />Add a model</button>
            {saved && <button type="button" className="quiet" disabled={!!busy} onClick={() => void find()}>{busy === 'find' ? <span className="spinner" /> : <Icon name="search" />}Find its models</button>}
          </div>
          <p className="help">A price is optional. With one, the studio shows estimates and keeps runs inside your daily limit.</p>
        </div>

        {found && (
          <div className="found">
            <input aria-label="Filter models" placeholder={`Filter ${found.length} models`} value={filter} onChange={e => setFilter(e.target.value)} />
            <ul>
              {filtered.map(m => (
                <li key={m.id}>
                  <span className="mono">{m.id}</span>
                  <span className="key-actions">
                    {(m.mode ? [m.mode] : (['image', 'video'] as const)).map(mode => (
                      <button key={mode} type="button" className="chip" onClick={() => add(m.id, mode)} aria-pressed={rows.some(r => r.id === m.id && r.mode === mode)}>{MODE_LABEL[mode]}</button>
                    ))}
                  </span>
                </li>
              ))}
              {!filtered.length && <li className="help">No models match.</li>}
            </ul>
          </div>
        )}

        {error && <p className="inline-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          {saved && (confirmRemove
            ? <span className="confirm-inline">Remove {saved.name}? <button type="button" className="quiet" onClick={() => setConfirmRemove(false)}>Keep</button><button type="button" className="danger" disabled={!!busy} onClick={() => void remove()}>Remove</button></span>
            : <button type="button" className="quiet danger-text" onClick={() => setConfirmRemove(true)}>Remove provider</button>)}
          <span className="spacer" />
          {!saved && <button type="button" className="secondary" onClick={() => setPreset(null)}>Back</button>}
          <button type="submit" className="primary" disabled={!!busy || !name.trim()}>{busy === 'save' ? <><span className="spinner" />Checking</> : 'Save'}</button>
        </div>
      </form>
    </Dialog>
  )
}
