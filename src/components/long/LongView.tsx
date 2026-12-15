'use client'
import { useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useState } from 'react'
import { api } from '@/lib/client/api'
import { isActive, LENGTHS, MAX_MINUTES, PAYS, paidSteps, roughCost, STYLES, THREE_D_CAN, type Brief, type FilmAbilities, type FilmPay, type FilmStyle, type PublicFilm } from '@/lib/films'
import { formatUsd } from '@/lib/pricing'
import { useApp } from '../AppState'
import { Icon } from '../Icon'
import { MediaSlot } from '../studio/MediaSlot'
import { ActionShotView, ActionStart } from './ActionView'
import { FilmView } from './FilmView'
import { useComputer } from '../Computer'

/** Long video: write a brief, approve the plan, and the studio makes the film scene by scene. */
export function LongView() {
  const params = useSearchParams()
  const router = useRouter()
  const filmId = params.get('film')
  const shotId = params.get('shot')
  const mode = params.get('mode') === 'action' ? 'action' : 'film'
  const open = (id: string | null) => router.push(id ? `/long?film=${encodeURIComponent(id)}` : '/long')
  const openShot = (id: string | null) => router.push(id ? `/long?shot=${encodeURIComponent(id)}` : '/long?mode=action')
  return (
    <main className="page long">
      {filmId ? <FilmView id={filmId} onBack={() => open(null)} />
        : shotId ? <ActionShotView key={shotId} id={shotId} onBack={() => openShot(null)} />
        : (
          <>
            <div className="segmented long-mode" role="group" aria-label="What to make">
              <button aria-pressed={mode === 'film'} onClick={() => router.replace('/long')}>Film</button>
              <button aria-pressed={mode === 'action'} onClick={() => router.replace('/long?mode=action')}>Action shot</button>
            </div>
            {mode === 'action' ? <ActionStart onOpen={openShot} /> : <Start idea={params.get('idea') ?? ''} onOpen={open} />}
          </>
        )}
    </main>
  )
}

const NARRATORS = ['Brian', 'George', 'Daniel', 'Alice', 'Charlotte', 'Lily']

function Start({ idea: initialIdea, onOpen }: { idea: string; onOpen: (id: string) => void }) {
  const { Here, here } = useComputer()
  const { toast, settings } = useApp()
  const plansOnly = !!settings?.planOnly
  const [films, setFilms] = useState<PublicFilm[] | null>(null)
  const [can, setCan] = useState<FilmAbilities | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const [idea, setIdea] = useState(initialIdea)
  const [minutes, setMinutes] = useState(5)
  const [custom, setCustom] = useState('')
  const [style, setStyle] = useState<FilmStyle>('narrated')
  const [pay, setPay] = useState<FilmPay>('plan')
  const [aspect, setAspect] = useState<Brief['aspect']>('16:9')
  const [voice, setVoice] = useState<Brief['voice']>('mac')
  const [narrator, setNarrator] = useState('Brian')
  const [music, setMusic] = useState<'none' | 'make' | 'file'>('none')
  const [musicFile, setMusicFile] = useState<string[]>([])
  const [refs, setRefs] = useState<string[]>([])
  const [budget, setBudget] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    api.films.list()
      .then(r => { if (alive) { setFilms(r.films); setCan(r.can); setFailed(false) } })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [attempt])

  // Films being made keep their rows current.
  const working = films?.some(f => isActive(f) && !f.paused)
  useEffect(() => {
    if (!working) return
    let alive = true
    const t = setInterval(() => { api.films.list().then(r => { if (alive) setFilms(r.films) }).catch(() => {}) }, 4000)
    return () => { alive = false; clearInterval(t) }
  }, [working])

  const shownPay: FilmPay = plansOnly ? 'plan' : pay
  const shownVoice: Brief['voice'] = plansOnly && voice === 'studio' ? 'mac' : voice
  const shownMusic = plansOnly && music === 'make' ? 'none' : music
  const length = custom ? Number(custom) : minutes
  const lengthOk = Number.isFinite(length) && length >= 0.5 && length <= MAX_MINUTES
  const narrated = style === 'narrated'
  const brief: Brief = {
    idea: idea.trim(), minutes: lengthOk ? length : minutes, style, aspect, pay: shownPay,
    voice: narrated ? shownVoice : 'none', narrator: narrated && shownVoice === 'studio' ? narrator : undefined,
    makeMusic: shownMusic === 'make', music: shownMusic === 'file' ? musicFile[0] : undefined,
    references: refs.length ? refs : undefined, captions: true, budget: 0,
  }
  const rough = roughCost(brief, !!can?.plan)
  const suggested = rough.high > 0 ? Math.max(1, Math.ceil(rough.high)) : 0
  const spend = budget === null ? suggested : Number(budget)
  const budgetOk = Number.isFinite(spend) && spend >= 0 && spend <= 5000
  const short = budgetOk && spend + 1e-6 < rough.low
  const ready = brief.idea.length >= 3 && lengthOk && budgetOk && (shownMusic !== 'file' || !!musicFile[0]) && !!can?.writer && !(plansOnly && paidSteps(brief).length)

  async function go() {
    if (!ready || busy) return
    setBusy(true)
    try {
      const f = await api.films.create({ ...brief, budget: spend })
      onOpen(f.id)
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'error' })
      setBusy(false)
    }
  }

  return (
    <>
      <section className="long-start" aria-labelledby="long-title">
        <header className="long-head">
          <h1 id="long-title">Long video</h1>
          <p className="muted">From one minute to three hours. You read the plan and its price before anything is made.</p>
        </header>

        <div className="long-brief">
          <label className="visually-hidden" htmlFor="long-idea">What is the film about?</label>
          <textarea id="long-idea" className="long-idea" value={idea} onChange={e => setIdea(e.target.value)} rows={4} maxLength={6000}
            placeholder="A 10-minute documentary about the night New York went dark in 1977, calm narration" autoFocus={!initialIdea} />

          <div className="long-row">
            <span className="long-k" id="len-k">Length</span>
            <div className="chips" role="group" aria-labelledby="len-k">
              {LENGTHS.map(m => (
                <button key={m} className="chip" aria-pressed={!custom && minutes === m} onClick={() => { setMinutes(m); setCustom('') }}>{m < 60 ? `${m} min` : `${m / 60} hour`}</button>
              ))}
              <label className="chip long-custom" data-on={!!custom}>
                <span className="visually-hidden">Custom length in minutes</span>
                <input inputMode="decimal" placeholder="Custom" value={custom} onChange={e => setCustom(e.target.value.replace(/[^\d.]/g, '').slice(0, 5))} aria-invalid={!!custom && !lengthOk} />
                {custom && <span aria-hidden="true">min</span>}
              </label>
            </div>
          </div>
          {custom && !lengthOk && <p className="long-note bad">Pick between 0.5 and {MAX_MINUTES} minutes.</p>}

          <Choice label="Style" value={style} onChange={v => setStyle(v as FilmStyle)} options={STYLES.map(s => ({ id: s.id, label: s.label }))} hint={STYLES.find(s => s.id === style)?.hint} />
          <Choice label="Pictures" value={shownPay} onChange={v => setPay(v as FilmPay)} options={PAYS.map(p => ({ id: p.id, label: p.label, paid: p.id !== 'plan' }))} plansOnly={plansOnly} explain={plansOnly}
            hint={plansOnly || (pay === 'plan' && can?.plan) ? `${PAYS.find(p => p.id === 'plan')?.hint} ${THREE_D_CAN}` : !can?.plan && pay !== 'full' ? 'Connect your ChatGPT plan in Settings for free pictures. Without it, pictures cost a few cents each.' : PAYS.find(p => p.id === pay)?.hint}
            warn={shownPay === 'plan' && can?.scenes3d ? can.scenes3d : undefined} />
          {narrated && (
            <Choice label="Narrator" value={shownVoice} onChange={v => setVoice(v as Brief['voice'])} plansOnly={plansOnly}
              options={[{ id: 'mac', label: Here }, { id: 'studio', label: 'Studio voice', paid: true }, { id: 'none', label: 'None' }]}
              hint={shownVoice === 'mac' ? `Free, made on ${here}${can?.macVoice ? ` with ${can.macVoice}` : ''}.` : shownVoice === 'studio' ? 'A natural studio narrator, about 10 cents a minute of narration.' : 'Pictures and music only.'}>
              {shownVoice === 'studio' && (
                <label className="long-select">
                  <span className="visually-hidden">Narrator voice</span>
                  <select value={narrator} onChange={e => setNarrator(e.target.value)}>{NARRATORS.map(n => <option key={n}>{n}</option>)}</select>
                  <Icon name="down" />
                </label>
              )}
            </Choice>
          )}
          <Choice label="Music" value={shownMusic} onChange={v => setMusic(v as typeof music)} plansOnly={plansOnly}
            options={[{ id: 'none', label: 'None' }, { id: 'make', label: 'Compose it', paid: true }, { id: 'file', label: 'Use a track' }]}
            hint={shownMusic === 'make' ? 'An instrumental score for the film, about 60 cents a minute of music (up to 10 minutes, looped).' : shownMusic === 'file' ? 'It loops under the film and dips when the narrator speaks.' : narrated ? 'Narration only.' : 'A film with no narrator and no music is silent.'} />
          {shownMusic === 'file' && <div className="long-slot"><MediaSlot label="Music track" kind="audio" urls={musicFile} onChange={setMusicFile} /></div>}
          <Choice label="Frame" value={aspect} onChange={v => setAspect(v as Brief['aspect'])} options={[{ id: '16:9', label: 'Wide' }, { id: '9:16', label: 'Tall' }]} />

          <details className="long-more">
            <summary>Reference photos <span className="faint">{refs.length ? `${refs.length} added` : 'optional'}</span></summary>
            <p className="muted small">A person, product or place the film must show exactly. The first one becomes the main character.</p>
            <MediaSlot label="Reference photos" kind="image" urls={refs} onChange={setRefs} multiple max={6} showCast />
          </details>

          <div className="long-go">
            <div className="long-budget">
              <label htmlFor="long-budget">Budget</label>
              <span className="long-money">
                <span aria-hidden="true">$</span>
                <input id="long-budget" inputMode="decimal" value={budget ?? String(suggested)} onChange={e => setBudget(e.target.value.replace(/[^\d.]/g, '').slice(0, 7))} aria-describedby="long-budget-note" aria-invalid={!budgetOk} />
              </span>
              <span id="long-budget-note" className={`long-note${short ? ' warn' : ''}`}>
                {rough.low === 0 ? 'This film is free. Nothing is ever charged past your budget.'
                  : short ? `This length usually costs about ${formatUsd(rough.low)}. It will pause at your budget.`
                  : `About ${formatUsd(rough.low)}. It stops at your budget, never past it.`}
              </span>
            </div>
            <div className="long-go-btn">
              <button className="primary large" onClick={go} disabled={!ready || busy} aria-describedby="long-go-note">
                {busy ? <span className="spinner" /> : null}{busy ? 'Starting' : 'Write the plan'}
              </button>
              <p id="long-go-note" className="long-note">
                {can && !can.writer ? (plansOnly ? 'Connect your ChatGPT plan in Settings so the studio can write films.' : 'Connect your ChatGPT plan or add a key in Settings so the studio can write films.')
                  : brief.idea.length < 3 ? 'Say what the film is about first.'
                  : shownMusic === 'file' && !musicFile[0] ? 'Add the music track, or pick another music option.'
                  : 'Writing the plan is free. Nothing is made until you approve it.'}
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="long-films" aria-labelledby="long-films-title">
        <h2 id="long-films-title">Your films</h2>
        {failed ? (
          <p className="long-empty">Couldn’t load your films. <button className="quiet" onClick={() => setAttempt(a => a + 1)}>Try again</button></p>
        ) : films === null ? (
          <p className="long-empty"><span className="spinner" /> Loading</p>
        ) : films.length === 0 ? (
          <p className="long-empty muted">Your films appear here as they’re planned and made.</p>
        ) : (
          <ul className="long-list">
            {films.map(f => <li key={f.id}><FilmRow film={f} onOpen={() => onOpen(f.id)} /></li>)}
          </ul>
        )}
      </section>
    </>
  )
}

/** The one line that says why paid choices are off; every such choice points to it. */
const PLANS_ONLY_NOTE = 'long-plans-only'

/** One row of choices. With plans only on, a choice that's charged per run stays visible but can't be picked; `explain` shows the reason under this row. */
function Choice({ label, value, options, onChange, hint, warn, plansOnly, explain, children }: { label: string; value: string; options: { id: string; label: string; paid?: boolean }[]; onChange: (v: string) => void; hint?: string; warn?: string; plansOnly?: boolean; explain?: boolean; children?: React.ReactNode }) {
  const id = `long-${label.toLowerCase()}`
  return (
    <div className="long-row">
      <span className="long-k" id={id}>{label}</span>
      <div className="long-choice">
        <div className="segmented" role="group" aria-labelledby={id}>
          {options.map(o => {
            const off = !!(plansOnly && o.paid)
            // Still focusable, so keyboard and screen-reader users reach it and hear why it's off.
            return <button key={o.id} aria-pressed={value === o.id} aria-disabled={off || undefined} aria-describedby={off ? PLANS_ONLY_NOTE : undefined} onClick={() => { if (!off) onChange(o.id) }}>{o.label}</button>
          })}
        </div>
        {children}
        {hint && <p className="long-note">{hint}</p>}
        {warn && <p className="long-note warn" role="status">{warn}</p>}
        {explain && <p className="long-note" id={PLANS_ONLY_NOTE}>Choices charged per run are off, because you’ve chosen plans only in Settings.</p>}
      </div>
    </div>
  )
}

export function statusLabel(f: Pick<PublicFilm, 'status' | 'paused'>) {
  if (f.paused && isActive(f)) return 'Paused'
  return { planning: 'Writing the plan', review: 'Plan ready', making: 'Making', assembling: 'Finishing', done: 'Done', failed: 'Stopped by a problem', stopped: 'Stopped' }[f.status]
}

function FilmRow({ film: f, onOpen }: { film: PublicFilm; onOpen: () => void }) {
  const pct = f.progress.total ? Math.round(100 * f.progress.done / f.progress.total) : 0
  const tone = f.status === 'done' ? 'ok' : f.status === 'failed' ? 'bad' : f.status === 'review' || f.paused ? 'wait' : isActive(f) ? 'live' : ''
  return (
    <button className="long-film" onClick={onOpen}>
      <span className="long-film-text">
        <strong>{f.title}</strong>
        <span className="muted small">{f.brief.minutes < 1 ? `${Math.round(f.brief.minutes * 60)} s` : `${f.brief.minutes} min`} {STYLES.find(s => s.id === f.brief.style)?.label.toLowerCase()}</span>
      </span>
      <span className="long-film-state">
        <span className={`long-dot ${tone}`} aria-hidden="true" />
        <span className="small">{statusLabel(f)}{f.status === 'making' && f.progress.total ? ` ${pct}%` : ''}</span>
      </span>
      {f.status === 'making' && <span className="long-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span>}
      <Icon name="chevron" />
    </button>
  )
}
