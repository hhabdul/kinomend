import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/client/api'
import { setPrefs, usePrefs, type ThemeChoice } from '@/lib/client/prefs'
import { formatUsd } from '@/lib/pricing'
import type { AssistantId, AssistantStatus } from '@/lib/types'
import { useApp } from '../AppState'
import { Icon } from '../Icon'
import { useComputer } from '../Computer'

type Note = { id: string; text: string; at: number; by: 'you' | 'director' }

/** Which plan the Director runs on, what it has learned, and the prompt helper. */
export function DirectorSettings({ assistants }: { assistants: AssistantStatus[] | null }) {
  const { settings, reloadSettings, codex, toast, openSettings } = useApp()
  const [notes, setNotes] = useState<Note[] | null>(null)
  const [note, setNote] = useState('')
  const [helper, setHelper] = useState<string | null>(null)
  const [busy, setBusy] = useState<null | 'note' | 'helper' | 'runs'>(null)
  const [error, setError] = useState<string | null>(null)
  const loadNotes = useCallback(() => api.codex.brain().then(b => setNotes(b.notes)).catch(e => { setNotes([]); setError((e as Error).message) }), [])
  useEffect(() => { void loadNotes() }, [loadNotes])

  const options: { id: AssistantId; name: string; ready: boolean }[] = [
    { id: 'chatgpt', name: 'ChatGPT', ready: !!codex?.signedIn },
    ...(assistants ?? []).map(a => ({ id: a.id, name: a.name.replace(/ \(.*\)$/, ''), ready: a.installed && a.signedIn === true })),
  ]
  const current = settings?.directorAssistant ?? 'chatgpt'
  const act = async (what: NonNullable<typeof busy>, fn: () => Promise<unknown>) => {
    setBusy(what); setError(null)
    try { await fn() } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }
  const removeNote = (n: Note) => {
    setNotes(ns => ns?.filter(x => x.id !== n.id) ?? null)
    api.codex.forget(n.id).then(() => toast({
      text: 'Forgotten.',
      action: { label: 'Undo', run: () => { api.codex.remember(n.text).then(loadNotes, e => toast({ text: `Couldn’t bring that back: ${(e as Error).message}`, tone: 'error' })) } },
    })).catch(e => { setError((e as Error).message); void loadNotes() })
  }

  return (
    <>
      <div className="panel-intro">
        <h2>Director</h2>
        <p>The chat that runs the whole studio for you. Open it anywhere with ⌘J.</p>
      </div>

      <div className="setting-block">
        <h3>Runs on</h3>
        <div className="choice-grid" role="radiogroup" aria-label="The Director runs on">
          {options.map(o => (
            <button key={o.id} role="radio" aria-checked={current === o.id} className="choice" disabled={!!busy}
              onClick={() => o.ready ? act('runs', async () => { await api.saveSettings({ directorAssistant: o.id }); await reloadSettings(); toast({ text: `New Director chats run on ${o.name}.` }) }) : openSettings('plans')}>
              <strong>{o.name}</strong>
              <span className="help">{o.ready ? (current === o.id ? 'In use' : 'Ready') : 'Connect first'}</span>
            </button>
          ))}
        </div>
        <p className="help">Every plan gets the same studio tools. ChatGPT can also make images with its own tool, included in the plan.</p>
      </div>

      <div className="setting-block">
        <h3>What it learned</h3>
        <p className="help">Your taste and rules. It reads these before every request.</p>
        {notes === null ? <p className="help"><span className="spinner inline" />Loading</p> : notes.length ? (
          <ul className="brain-list">
            {notes.map(n => (
              <li key={n.id}>
                <span>{n.text}</span>
                <button className="icon-button" onClick={() => removeNote(n)} aria-label={`Forget: ${n.text}`}><Icon name="close" /></button>
              </li>
            ))}
          </ul>
        ) : <p className="empty-line">Nothing yet. Tell it in a chat (“always 9:16 for ads”) or add it here.</p>}
        <form className="brain-add" onSubmit={e => { e.preventDefault(); const text = note.trim(); if (text) void act('note', async () => { await api.codex.remember(text); setNote(''); await loadNotes() }) }}>
          <input value={note} onChange={e => setNote(e.target.value)} placeholder="Always shoot products on warm stone" aria-label="Teach the Director" maxLength={300} />
          <button className="secondary" type="submit" disabled={!note.trim() || busy === 'note'}>Add</button>
        </form>
      </div>

      <div className="setting-block">
        <h3>Prompt helper</h3>
        <form className="brain-add" onSubmit={e => { e.preventDefault(); const v = helper?.trim(); if (v) void act('helper', async () => { await api.saveSettings({ enhancerModel: v }); await reloadSettings(); setHelper(null); toast({ text: 'Prompt helper saved.' }) }) }}>
          <input aria-label="Prompt helper model" value={helper ?? settings?.enhancerModel ?? ''} onChange={e => setHelper(e.target.value)} spellCheck={false} />
          <button className="secondary" type="submit" disabled={helper === null || !helper.trim() || busy === 'helper'}>Save</button>
        </form>
        <p className="help">The OpenRouter model behind Enhance. A fraction of a cent per use.</p>
      </div>
      {error && <p className="inline-error" role="alert">{error}</p>}
    </>
  )
}

const LIMITS = [5, 20, 50]

/** Today's spend first, then the daily limit and how files reach the models. */
export function Spending() {
  const { here } = useComputer()
  const { settings, reloadSettings, spend, toast } = useApp()
  const [custom, setCustom] = useState('')
  // Each control waits on its own save only: opening the private link can take 45 s and shouldn't lock the rest.
  const [busy, setBusy] = useState<Partial<Record<'limit' | 'links' | 'plans', boolean>>>({})
  // Which way the links are being switched, so only opening the private link says it can take a while.
  const [linksTo, setLinksTo] = useState<'provider' | 'tunnel' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const limit = settings?.dailyBudget ?? 0
  const save = async (what: keyof typeof busy, patch: Record<string, unknown>, done: string) => {
    setBusy(b => ({ ...b, [what]: true })); setError(null)
    try { await api.saveSettings(patch); await reloadSettings(); toast({ text: done }); return true } catch (e) { setError((e as Error).message); return false } finally { setBusy(b => ({ ...b, [what]: false })) }
  }
  const setLimit = (n: number) => save('limit', { dailyBudget: n }, n ? `Daily limit set to ${formatUsd(n)}.` : 'No daily limit.')
  return (
    <>
      <div className="panel-intro">
        <h2>Spending and files</h2>
        <p>What API keys have cost. Runs on your plans are included and don’t count here.</p>
      </div>
      <div className="setting-line">
        <span className="text">
          <strong>Use my plans only</strong>
          <span className="help" id="plans-only-help">Nothing that’s charged per run will start. Studios, films and your AI use your subscriptions and the tools on {here}.</span>
        </span>
        <button
          // Not disabled while saving: that would drop keyboard focus. A press while busy is ignored instead.
          className="switch" role="switch" aria-checked={!!settings?.planOnly} aria-label="Use my plans only" aria-describedby="plans-only-help"
          aria-disabled={!settings || busy.plans || undefined} aria-busy={busy.plans || undefined}
          onClick={() => !settings || busy.plans ? undefined : void save('plans', { planOnly: !settings?.planOnly }, settings?.planOnly ? 'Paid models can run again.' : 'Plans only. Nothing will be charged per run.')}
        />
      </div>
      <div className="spend-figures num">
        <div><span className="figure">{spend ? formatUsd(spend.today) : '…'}</span><span className="help">today{limit ? ` of ${formatUsd(limit)}` : ''}</span></div>
        <div><span className="figure small">{spend ? formatUsd(spend.month) : '…'}</span><span className="help">this month</span></div>
      </div>

      <div className="setting-block">
        <h3>Daily limit</h3>
        <p className="help">The studio stops before a run would take today’s estimated spend over this.</p>
        <div className="chip-row" role="group" aria-label="Daily limit">
          <button className="chip" aria-pressed={!limit} disabled={busy.limit} onClick={() => void setLimit(0)}>No limit</button>
          {LIMITS.map(n => <button key={n} className="chip" aria-pressed={limit === n} disabled={busy.limit} onClick={() => void setLimit(n)}>{formatUsd(n)}</button>)}
          <form className="custom-limit" onSubmit={async e => { e.preventDefault(); const n = Number(custom); if (Number.isFinite(n) && n >= 0 && await setLimit(n)) setCustom('') }}>
            <input aria-label="Custom daily limit in dollars" inputMode="decimal" placeholder={limit && !LIMITS.includes(limit) ? String(limit) : 'Other'} value={custom} onChange={e => setCustom(e.target.value.replace(/[^\d.]/g, ''))} />
            {custom && <button className="secondary" type="submit" disabled={busy.limit}>Set</button>}
          </form>
        </div>
      </div>

      <div className="setting-block">
        <h3>Links to your files</h3>
        <p className="help" aria-live="polite">
          {busy.links && linksTo === 'tunnel'
            ? 'Opening a private link. This can take up to 45 seconds.'
            : settings?.publicLinks === 'tunnel'
            ? 'Private tunnel: models get a signed link to one file that expires after 6 hours. Nothing is copied to a provider.'
            : 'Models that need a link get a copy in the provider’s storage, or the file inline.'}
        </p>
        <div className="segmented" role="group" aria-label="Links to your files">
          <button aria-pressed={settings?.publicLinks !== 'tunnel'} disabled={busy.links} onClick={() => { setLinksTo('provider'); void save('links', { publicLinks: 'provider' }, 'Files go to provider storage when a model needs a link.') }}>Provider storage</button>
          <button aria-pressed={settings?.publicLinks === 'tunnel'} disabled={busy.links} onClick={() => { setLinksTo('tunnel'); void save('links', { publicLinks: 'tunnel' }, `Private tunnel open. Your files stay on ${here}.`) }}>{busy.links && linksTo === 'tunnel' ? <span className="spinner" /> : null}Private tunnel</button>
        </div>
      </div>
      {error && <p className="inline-error" role="alert">{error}</p>}
    </>
  )
}

export function Appearance() {
  const prefs = usePrefs()
  return (
    <>
      <div className="panel-intro"><h2>Appearance</h2><p>Saved on this browser.</p></div>
      <div className="setting-line">
        <span className="text"><strong>Theme</strong></span>
        <div className="segmented" role="group" aria-label="Theme">
          {(['light', 'dark', 'system'] as ThemeChoice[]).map(t => (
            <button key={t} aria-pressed={prefs.theme === t} onClick={() => setPrefs({ theme: t })}>{t === 'system' ? 'Auto' : t[0].toUpperCase() + t.slice(1)}</button>
          ))}
        </div>
      </div>
      <div className="setting-line">
        <span className="text"><strong>Cursor effects</strong><span className="help">Magnetic buttons and tilting cards</span></span>
        <button className="switch" role="switch" aria-checked={prefs.cursorEffects} aria-label="Cursor effects" onClick={() => setPrefs({ cursorEffects: !prefs.cursorEffects })} />
      </div>
      <div className="setting-line">
        <span className="text"><strong>3D scenes</strong><span className="help">The interactive studio on the home page</span></span>
        <button className="switch" role="switch" aria-checked={prefs.scenes3d} aria-label="3D scenes" onClick={() => setPrefs({ scenes3d: !prefs.scenes3d })} />
      </div>
    </>
  )
}
