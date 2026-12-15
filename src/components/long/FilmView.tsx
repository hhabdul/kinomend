import { useEffect, useState } from 'react'
import { api, type ShotEdit } from '@/lib/client/api'
import { isActive, motionBy, PAYS, SHOT_MOVES, STYLES, THREE_D_CAN, type PublicFilm, type PublicShot } from '@/lib/films'
import { formatUsd } from '@/lib/pricing'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { statusLabel } from './LongView'

const MOVE_LABEL: Record<string, string> = { push_in: 'Push in', pull_out: 'Pull back', pan_left: 'Pan left', pan_right: 'Pan right', tilt_up: 'Tilt up', tilt_down: 'Tilt down', drift: 'Drift', static: 'Hold' }

const clock = (s: number) => {
  const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, x = t % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`
}

/** One film: its plan to approve, live progress shot by shot, and the finished film. */
export function FilmView({ id, onBack }: { id: string; onBack: () => void }) {
  const { toast } = useApp()
  const [film, setFilm] = useState<PublicFilm | null>(null)
  const [missing, setMissing] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [budgetDraft, setBudgetDraft] = useState<string | null>(null)

  // Reload now, then every few seconds while the film is being worked on.
  const live = !!film && isActive(film) && !film.paused
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = () => api.films.get(id)
      .then(f => { if (!alive) return; setFilm(f); setMissing(null); if (isActive(f) && !f.paused) timer = setTimeout(load, 2500) })
      .catch(e => { if (!alive) return; if ((e as { status?: number }).status === 404) setMissing('This film was deleted.'); else { setMissing((e as Error).message); timer = setTimeout(load, 6000) } })
    load()
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [id, tick, live])

  async function act(label: string, fn: () => Promise<unknown>) {
    setBusy(label)
    try { await fn(); setTick(t => t + 1) } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) } finally { setBusy(null) }
  }

  if (!film) {
    return (
      <div className="long-film-page">
        <button className="quiet long-back" onClick={onBack}><Icon name="left" />All films</button>
        <p className="long-empty">{missing ?? <><span className="spinner" /> Loading the film</>}</p>
      </div>
    )
  }

  const shots = film.shots ?? []
  const pct = film.progress.total ? Math.round(100 * film.progress.done / film.progress.total) : 0
  const planSeconds = shots.reduce((n, s) => n + s.seconds, 0)
  const failed = shots.filter(s => s.status === 'failed')
  const moving = shots.filter(s => s.video).length
  const scenes3d = shots.filter(s => motionBy(film.brief, s) === '3d').length
  const estimate = film.estimate
  const free = !!estimate && estimate.high === 0
  const over = !!estimate && estimate.low > film.brief.budget + 1e-6

  return (
    <div className="long-film-page">
      <button className="quiet long-back" onClick={onBack}><Icon name="left" />All films</button>

      <header className="long-film-head">
        <h1>{film.title}</h1>
        <p className="muted long-meta">
          <span>{film.brief.minutes < 1 ? `${Math.round(film.brief.minutes * 60)} seconds` : `${film.brief.minutes} minute${film.brief.minutes === 1 ? '' : 's'}`}</span>
          <span>{STYLES.find(s => s.id === film.brief.style)?.label}</span>
          <span>{PAYS.find(p => p.id === film.brief.pay)?.label}</span>
          {film.brief.aspect === '9:16' && <span>Tall</span>}
        </p>
      </header>

      {/* What's happening, and the one thing to do next. */}
      <section className={`long-status ${film.status}`} aria-live="polite">
        {film.status === 'done' && film.output ? (
          <div className="long-done">
            <video className="long-player" src={film.output} controls playsInline preload="metadata" poster={shots.find(s => s.keyframe)?.keyframe ? `${shots.find(s => s.keyframe)!.keyframe}?w=960` : undefined}>
              {film.subtitles && <track kind="subtitles" src={film.subtitles} srcLang="en" label="English" />}
            </video>
            <div className="long-done-bar">
              <div>
                <strong className="long-big num">{clock(film.seconds ?? 0)}</strong>
                <span className="muted small">{film.spent > 0 ? `${formatUsd(film.spent)} spent` : 'Free'}</span>
              </div>
              <div className="long-actions">
                {film.subtitles && <a className="button secondary" href={film.subtitles} download={`${film.title}.srt`}>Subtitles</a>}
                <a className="button primary" href={film.output} download={`${film.title}.mp4`}><Icon name="download" />Download</a>
              </div>
            </div>
            {film.checks && <Checks checks={film.checks} />}
          </div>
        ) : film.status === 'review' ? (
          <div className="long-review">
            <div>
              <span className="long-k">Plan ready</span>
              <strong className="long-big num">{free ? 'Free' : estimate ? `${formatUsd(estimate.low)}${estimate.high > estimate.low ? ` to ${formatUsd(estimate.high)}` : ''}` : 'Pricing'}</strong>
              <p className="muted small">
                {shots.length} shots, about {clock(planSeconds)}{scenes3d ? `, ${scenes3d === 1 ? 'one as a 3D scene' : `${scenes3d} as 3D scenes`}` : moving ? `, ${moving} with real motion` : ''}.{estimate?.pictures ? ` Uses about ${estimate.pictures} of your plan’s pictures.` : ''} Read it below and change anything first.
              </p>
            </div>
            <Budget film={film} draft={budgetDraft} setDraft={setBudgetDraft} busy={busy} act={act} warn={over} />
            <div className="long-actions">
              <button className="secondary" disabled={!!busy} onClick={() => act('replan', () => api.films.act(id, { action: 'replan' }))}>Write it again</button>
              <button className="primary large" disabled={!!busy || over} onClick={() => act('make', () => api.films.act(id, { action: 'make' }))}>
                {busy === 'make' && <span className="spinner" />}Make the film
              </button>
            </div>
          </div>
        ) : (
          <div className="long-progress">
            <div className="long-progress-top">
              <div>
                <span className="long-k">{statusLabel(film)}</span>
                <strong className="long-stage">{film.status === 'failed' ? film.error ?? 'Something went wrong.' : film.stage}</strong>
              </div>
              <div className="long-actions">
                {live && <button className="secondary" disabled={!!busy} onClick={() => act('pause', () => api.films.act(id, { action: 'pause' }))}><Icon name="pause" />Pause</button>}
                {(film.paused || film.status === 'failed' || film.status === 'stopped') && (
                  <button className="primary" disabled={!!busy} onClick={() => act('resume', () => api.films.act(id, { action: 'resume' }))}>
                    {busy === 'resume' && <span className="spinner" />}{failed.length ? `Retry ${failed.length === 1 ? 'the shot' : `${failed.length} shots`}` : film.status === 'planning' || (film.status === 'failed' && !shots.length) ? 'Try again' : 'Resume'}
                  </button>
                )}
              </div>
            </div>
            {film.status !== 'planning' && film.progress.total > 0 && (
              <div className="long-meter">
                <span className="long-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Shots made"><i style={{ width: `${pct}%` }} /></span>
                <span className="num small">{film.progress.done} of {film.progress.total} shots</span>
                {film.brief.budget > 0 && <span className="num small muted">{formatUsd(film.spent)} of {formatUsd(film.brief.budget)}</span>}
              </div>
            )}
            {film.paused && /budget/i.test(film.stage) && <Budget film={film} draft={budgetDraft} setDraft={setBudgetDraft} busy={busy} act={act} warn />}
          </div>
        )}
      </section>

      {film.notes?.length ? <ul className="long-notes">{film.notes.map(n => <li key={n} className="small muted">{n}</li>)}</ul> : null}

      {/* The plan, scene by scene. */}
      {film.scenes.length > 0 && (
        <section className="long-plan" aria-label="The plan">
          {film.characters.length > 0 && (
            <div className="long-cast">
              {film.characters.map(c => (
                <figure key={c.id} className="long-castmember" title={c.look}>
                  {c.ref ? <img src={`${c.ref}?w=320`} alt="" /> : <span className="long-ph">{c.status === 'making' ? <span className="spinner" /> : <Icon name="user" />}</span>}
                  <figcaption className="small">{c.name}</figcaption>
                </figure>
              ))}
            </div>
          )}
          {film.scenes.map((sc, i) => {
            const list = shots.filter(s => s.scene === i)
            return (
              <div key={sc.id} className="long-scene">
                <header>
                  <h2><span className="num faint">{i + 1}</span>{sc.title}</h2>
                  <p className="muted small">{sc.summary}</p>
                </header>
                {list.length === 0 ? <p className="small muted"><span className="spinner" /> Writing this scene</p> : (
                  <ol className="long-shots">
                    {list.map(s => <li key={s.id}><ShotTile shot={s} threeD={motionBy(film.brief, s) === '3d'} onOpen={() => setOpen(s.id)} /></li>)}
                  </ol>
                )}
              </div>
            )
          })}
        </section>
      )}
      {film.status === 'planning' && !film.scenes.length && <p className="long-empty"><span className="spinner" /> {film.stage}</p>}

      {film.ledger?.length ? (
        <details className="long-diary">
          <summary>What happened</summary>
          <ol>{film.ledger.map((l, i) => <li key={i} className="small"><time className="num faint">{new Date(l.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>{l.text}</li>)}</ol>
        </details>
      ) : null}

      <div className="long-foot">
        {(isActive(film) || film.status === 'review') && <button className="quiet" disabled={!!busy} onClick={() => act('stop', () => api.films.act(id, { action: 'stop' }))}>Stop this film</button>}
        <button className="quiet danger" onClick={() => setConfirmDelete(true)}>Delete film</button>
      </div>

      {open && <ShotSheet film={film} shot={shots.find(s => s.id === open)} onClose={() => setOpen(null)} onChanged={() => setTick(t => t + 1)} />}
      {confirmDelete && (
        <Dialog title="Delete this film?" onClose={() => setConfirmDelete(false)}>
          <p className="muted">Its plan and working files are deleted. The finished video and the shots’ pictures stay in your library.</p>
          <div className="long-actions end">
            <button className="secondary" onClick={() => setConfirmDelete(false)}>Keep it</button>
            <button className="primary long-delete" onClick={() => act('delete', async () => { await api.films.remove(id); onBack() })}>Delete film</button>
          </div>
        </Dialog>
      )}
    </div>
  )
}

function Budget({ film, draft, setDraft, busy, act, warn }: { film: PublicFilm; draft: string | null; setDraft: (v: string | null) => void; busy: string | null; act: (label: string, fn: () => Promise<unknown>) => void; warn?: boolean }) {
  const value = draft ?? String(film.brief.budget)
  const n = Number(value)
  const ok = value !== '' && Number.isFinite(n) && n >= 0 && n <= 5000
  const changed = ok && Math.abs(n - film.brief.budget) > 1e-6
  return (
    <div className={`long-budget inline${warn ? ' warn' : ''}`}>
      <label htmlFor="film-budget">Budget</label>
      <span className="long-money"><span aria-hidden="true">$</span><input id="film-budget" inputMode="decimal" value={value} onChange={e => setDraft(e.target.value.replace(/[^\d.]/g, '').slice(0, 7))} aria-invalid={!ok} /></span>
      {changed && (
        <button className="secondary" disabled={!!busy} onClick={() => act('budget', async () => {
          await api.films.act(film.id, { budget: n })
          if (film.paused) await api.films.act(film.id, { action: 'resume' })
          setDraft(null)
        })}>{film.paused ? 'Save and resume' : 'Save'}</button>
      )}
      {warn && !changed && <span className="long-note warn">{film.status === 'review' ? 'The plan costs more than this. Raise it to start.' : 'Raise it to finish the film.'}</span>}
    </div>
  )
}

function Checks({ checks }: { checks: NonNullable<PublicFilm['checks']> }) {
  const bad = checks.filter(c => !c.ok)
  return (
    <details className="long-checks" open={bad.length > 0}>
      <summary>
        <Icon name={bad.length ? 'close' : 'check'} />
        {bad.length ? `${bad.length} check${bad.length === 1 ? '' : 's'} to look at` : `All ${checks.length} checks passed`}
      </summary>
      <ul>{checks.map(c => <li key={c.name} className={c.ok ? 'ok' : 'bad'}><Icon name={c.ok ? 'check' : 'close'} /><span>{c.name}</span><span className="muted">{c.detail}</span></li>)}</ul>
    </details>
  )
}

function ShotTile({ shot: s, threeD, onOpen }: { shot: PublicShot; threeD: boolean; onOpen: () => void }) {
  return (
    <button className={`long-shot ${s.status}`} onClick={onOpen} aria-label={`Shot ${s.order + 1}${s.video ? (threeD ? ', 3D scene' : ', real motion') : ''}${s.status === 'failed' ? ', needs you' : ''}: ${s.line || s.picture}`}>
      <span className="long-shot-pic">
        {s.keyframe ? <img src={`${s.keyframe}?w=480`} alt="" loading="lazy" decoding="async" /> : <span className="long-ph num">{s.order + 1}</span>}
        {s.status === 'working' && <span className="long-shot-state"><span className="spinner" />{s.step ?? 'Working'}</span>}
        {s.status === 'failed' && <span className="long-shot-state bad">Needs you</span>}
        {s.video && <span className="long-shot-tag">{threeD ? '3D' : 'Motion'}</span>}
      </span>
      <span className="long-shot-line small">{s.line || <span className="muted">{s.picture}</span>}</span>
    </button>
  )
}

function ShotSheet({ film, shot, onClose, onChanged }: { film: PublicFilm; shot?: PublicShot; onClose: () => void; onChanged: () => void }) {
  const { toast } = useApp()
  const [line, setLine] = useState(shot?.line ?? '')
  const [picture, setPicture] = useState(shot?.picture ?? '')
  const [move, setMove] = useState(shot?.move ?? 'drift')
  const [video, setVideo] = useState(!!shot?.video)
  const [busy, setBusy] = useState<string | null>(null)
  const [dropArmed, setDropArmed] = useState(false)
  if (!shot) return null
  const narrated = film.brief.style === 'narrated' && film.brief.voice !== 'none'
  const dirty = line.trim() !== shot.line || picture.trim() !== shot.picture || move !== shot.move || video !== shot.video
  const done = film.status === 'done'
  // In a plan film a moving shot is a 3D scene made on this computer; elsewhere it's a paid video clip.
  const planFilm = film.brief.pay === 'plan'
  const shotIs3d = motionBy(film.brief, shot) === '3d'

  async function send(label: string, edit: ShotEdit) {
    setBusy(label)
    try {
      await api.films.editShot(film.id, shot!.id, edit)
      onChanged()
      toast({ text: done ? 'Changed. The film is being rebuilt with it.' : 'Changed.' })
      onClose()
    } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) } finally { setBusy(null) }
  }

  return (
    <Dialog title={`Shot ${shot.order + 1}`} onClose={onClose} className="long-sheet">
      <div className="long-sheet-pic">
        {shot.clip ? <video src={shot.clip} muted loop autoPlay playsInline /> : shot.keyframe ? <img src={shot.keyframe} alt="" /> : <span className="long-ph">Not drawn yet</span>}
      </div>
      {shot.error && <p className="long-note bad">{shot.error}</p>}
      {narrated && (
        <label className="long-field">
          <span>Narration</span>
          <textarea value={line} onChange={e => setLine(e.target.value)} rows={3} maxLength={600} />
        </label>
      )}
      <label className="long-field">
        <span>Picture</span>
        <textarea value={picture} onChange={e => setPicture(e.target.value)} rows={4} maxLength={900} />
      </label>
      <div className="long-field-row">
        <label className="long-field">
          <span>Camera</span>
          <span className="long-select"><select value={move} onChange={e => setMove(e.target.value as typeof move)}>{SHOT_MOVES.map(m => <option key={m} value={m}>{MOVE_LABEL[m]}</option>)}</select><Icon name="down" /></span>
        </label>
        <div className="long-field">
          <span id="motion-k">{planFilm ? '3D scene' : 'Real motion'}</span>
          <span className="long-switch-row">
            <button className="switch" role="switch" aria-checked={video} aria-labelledby="motion-k" aria-describedby={planFilm ? 'motion-3d' : undefined} onClick={() => setVideo(v => !v)} />
            <span className="small muted">{!video ? 'Camera move over the picture' : planFilm ? 'Animated on this computer, free' : `About ${formatUsd(Math.max(4, Math.ceil(shot.seconds)) * 0.1)}`}</span>
          </span>
        </div>
      </div>
      {planFilm && <p className="long-note" id="motion-3d">{THREE_D_CAN}</p>}
      <div className="long-sheet-actions">
        <div className="long-actions">
          {shotIs3d
            ? shot.clip && <button className="secondary" disabled={!!busy} onClick={() => send('take', { redo: 'motion' })}>New 3D take</button>
            : <button className="secondary" disabled={!!busy || !shot.keyframe} onClick={() => send('picture', { redo: 'picture' })}>New picture</button>}
          {narrated && shot.line && <button className="secondary" disabled={!!busy || !shot.hasVoice} onClick={() => send('voice', { redo: 'voice' })}>New voice</button>}
          <button className={`quiet danger${dropArmed ? ' armed' : ''}`} disabled={!!busy} onClick={() => dropArmed ? send('drop', { drop: true }) : setDropArmed(true)}>{dropArmed ? 'Tap again to drop it' : 'Drop shot'}</button>
        </div>
        <button className="primary" disabled={!dirty || !!busy || !picture.trim()} onClick={() => send('save', { line: line.trim(), picture: picture.trim(), move, video })}>
          {busy === 'save' && <span className="spinner" />}Save changes
        </button>
      </div>
    </Dialog>
  )
}
