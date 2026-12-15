import { useEffect, useRef, useState } from 'react'
import { motionApi } from '@/lib/client/motion'
import { ACTIONS, blenderDraws, DRAWINGS_PER_SHOT, drawnBy, isWorking, redrawPictures, stageLabel, type ActionStage, type DrawnBy, type MotionAbilities, type PoseGuides, type PublicActionShot } from '@/lib/motion'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { MediaSlot } from '../studio/MediaSlot'
import { useComputer } from '../Computer'

/** Action shot: one character, one move, drawn frame by frame (by Blender, or on the ChatGPT plan) and filmed with camera, effects and sound. */
export function ActionStart({ onOpen }: { onOpen: (id: string) => void }) {
  const { here } = useComputer()
  const { toast, blenderOpen, setBlenderOpen } = useApp()
  const [shots, setShots] = useState<PublicActionShot[] | null>(null)
  const [can, setCan] = useState<MotionAbilities | null>(null)
  const [failed, setFailed] = useState(false)
  const [stale, setStale] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [action, setAction] = useState(ACTIONS[0].id)
  const [character, setCharacter] = useState('')
  const [setting, setSetting] = useState('')
  const [sheet, setSheet] = useState<string[]>([])
  const [background, setBackground] = useState<string[]>([])
  const [guides, setGuides] = useState<PoseGuides | null>(null)
  const [drawer, setDrawer] = useState<DrawnBy | null>(null)
  const [busy, setBusy] = useState(false)

  const hadBlender = useRef<boolean | null>(null)
  // Closing the Blender setup looks again, so a fresh install shows up here at once.
  const setupWasOpen = useRef(false)
  useEffect(() => {
    if (setupWasOpen.current && !blenderOpen) setAttempt(a => a + 1)
    setupWasOpen.current = blenderOpen
  }, [blenderOpen])

  useEffect(() => {
    let alive = true
    motionApi.list()
      .then(r => {
        if (!alive) return
        setShots(r.shots); setCan(r.can); setFailed(false)
        // The defaults are set from the first answer, so a later check that can't start Blender for a moment
        // doesn't switch the form mid-edit. Blender arriving through setup moves the plan-only defaults to it.
        const arrived = hadBlender.current === false && r.can.blender.found
        hadBlender.current = r.can.blender.found
        setDrawer(d => d === null || (arrived && d === 'plan') ? (r.can.blender.found ? 'redraw' : 'plan') : d)
        setGuides(g => g === null || (arrived && g === 'off') ? (r.can.blender.found ? 'blender' : 'off') : g)
      })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [attempt])

  // Shots being made keep their rows current (not while this tab is in the background).
  const working = shots?.some(isWorking)
  useEffect(() => {
    if (!working) return
    let alive = true
    const t = setInterval(() => {
      if (document.hidden) return
      motionApi.list()
        .then(r => { if (alive) { setShots(r.shots); setCan(r.can); setStale(false) } })
        .catch(() => { if (alive) setStale(true) })
    }, 4000)
    return () => { alive = false; clearInterval(t) }
  }, [working])

  const blender = can?.blender.found ?? false
  // With Blender installed, pose guides are on and Blender poses while ChatGPT draws, by default (set once, when the
  // first check is back); the user's choice wins after that. Until then nothing is chosen.
  const poseGuides: PoseGuides = guides ?? 'off'
  const by: DrawnBy | null = drawer
  const cel = by === 'blender'
  const redraw = by === 'redraw'
  const byPlan = by === 'plan'
  /** Blender makes the frames (alone, or for ChatGPT to draw over): no character sheet, the look comes from the words. */
  const fromBlender = !!by && blenderDraws(by)
  const preset = ACTIONS.find(a => a.id === action) ?? ACTIONS[0]
  const drawings = DRAWINGS_PER_SHOT[action] ?? 17
  const who = character.trim().length >= 3 || (byPlan && !!sheet[0])
  const where = setting.trim().length >= 3 || !!background[0]
  // Both need the plan: ChatGPT draws the frames, or reads the character's colours for Blender. An unknown plan
  // state can still try: the server checks again and says why if it can't start.
  const ready = who && where && !!can && !!by && can.plan !== false && (fromBlender ? blender : poseGuides === 'off' || blender)
  // Pictures the user added aren't drawn.
  const madeAssets = [!sheet[0] && 'the character', !background[0] && 'the setting', 'the prop'].filter((x): x is string => !!x)
  const planPictures = drawings * 2 + madeAssets.length
  const redrawTotal = redrawPictures(drawings) + (background[0] ? 0 : 1)

  async function go() {
    if (!ready || busy || !by) return
    setBusy(true)
    try {
      const s = await motionApi.create({ action, character: character.trim(), setting: setting.trim(), sheet: byPlan ? sheet[0] : undefined, background: background[0], poseGuides, drawnBy: by ?? undefined })
      onOpen(s.id)
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'error' })
      setBusy(false)
    }
  }

  return (
    <>
      <section className="long-start" aria-labelledby="action-title">
        <header className="long-head">
          <h1 id="action-title">Action shot</h1>
          <p className="muted">One character, one move, drawn frame by frame and filmed with a moving camera, effects and sound.</p>
        </header>

        <div className="long-brief">
          <div className="long-row">
            <span className="long-k" id="action-k">Move</span>
            <div className="long-choice">
              <div className="chips" role="group" aria-labelledby="action-k">
                {ACTIONS.map(a => <button key={a.id} className="chip" aria-pressed={action === a.id} onClick={() => setAction(a.id)}>{a.label}</button>)}
              </div>
              <p className="long-note">{preset.hint} {preset.seconds.toFixed(1)} seconds, tall.</p>
            </div>
          </div>

          <label className="action-field">
            <span>Who</span>
            <textarea value={character} onChange={e => setCharacter(e.target.value)} rows={3} maxLength={1500}
              placeholder="A 17-year-old fighter, lean, ash-white undercut with a thin braid, sleeveless teal jacket, black hand wraps" />
          </label>
          <label className="action-field">
            <span>Where</span>
            <textarea value={setting} onChange={e => setSetting(e.target.value)} rows={2} maxLength={1500}
              placeholder="An empty city rooftop at dusk, water towers on the skyline" />
          </label>

          <div className="long-row">
            <span className="long-k" id="drawer-k">Drawn by</span>
            <div className="long-choice">
              <div className="segmented action-guides action-drawer" role="group" aria-labelledby="drawer-k">
                <button aria-pressed={redraw} aria-disabled={!blender} aria-describedby="drawer-note" onClick={() => { if (blender) setDrawer('redraw') }}>Blender + ChatGPT</button>
                <button aria-pressed={cel} aria-disabled={!blender} aria-describedby="drawer-note" onClick={() => { if (blender) setDrawer('blender') }}>Blender</button>
                <button aria-pressed={byPlan} aria-describedby="drawer-note" onClick={() => setDrawer('plan')}>ChatGPT</button>
              </div>
              <p className="long-note" id="drawer-note">
                {failed ? `Couldn’t check for Blender on ${here}.`
                  : !can ? `Checking for Blender on ${here}.`
                  : !blender ? <>{can.blender.reason ?? `Blender isn’t on ${here}.`} It’s free, and it makes action shots look far better. <button className="link" onClick={() => setBlenderOpen(true)}>Set up Blender</button></>
                  : redraw ? `Blender poses every frame exactly, then ChatGPT draws over them in a hand-drawn anime style. About ${redrawPictures(drawings)} of your plan’s daily pictures for the drawings, more if a frame misses its pose. About 15 minutes.`
                  : cel ? 'Blender draws every frame as a toon cel, from your words. The poses are exact and no daily pictures are used for the drawings. A few minutes.'
                  : `ChatGPT draws every frame in a hand-drawn style. Uses about ${planPictures} of your plan’s daily pictures, more if drawings are redrawn.`}
              </p>
            </div>
          </div>

          {byPlan && <div className="long-row">
            <span className="long-k" id="guides-k">Pose guides</span>
            <div className="long-choice">
              <div className="segmented action-guides" role="group" aria-labelledby="guides-k">
                <button aria-pressed={poseGuides === 'blender'} aria-disabled={!blender} aria-describedby="guides-note" onClick={() => { if (blender) setGuides('blender') }}>Blender</button>
                <button aria-pressed={poseGuides === 'off'} onClick={() => setGuides('off')}>Off</button>
              </div>
              <p className="long-note" id="guides-note">
                {failed ? `Couldn’t check for Blender on ${here}.`
                  : !can ? `Checking for Blender on ${here}.`
                  : !blender ? <>{can.blender.reason ?? `Blender isn’t on ${here}.`} It’s free, and it makes action shots look far better. <button className="link" onClick={() => setBlenderOpen(true)}>Set up Blender</button></>
                  : poseGuides === 'blender' ? `Every drawing is traced over a 3D pose from Blender${can.blender.version ? ` ${can.blender.version}` : ''} and checked; misses are redrawn. About 40 minutes.`
                  : 'Drawn from words only. A little faster, but poses and feet drift and nothing is checked. About 30 minutes.'}
              </p>
            </div>
          </div>}

          <details className="long-more">
            <summary>Your own pictures <span className="faint">{(byPlan && sheet[0]) || background[0] ? `${[byPlan ? sheet[0] : undefined, background[0]].filter(Boolean).length} added` : 'optional'}</span></summary>
            <p className="muted small">{byPlan ? 'A character sheet (front, side and back views) or a background from your library, used instead of drawing new ones.' : 'A background from your library, used instead of painting a new one.'}</p>
            <div className="action-slots">
              {byPlan && <MediaSlot label="Character sheet" kind="image" urls={sheet} onChange={setSheet} />}
              <MediaSlot label="Background" kind="image" urls={background} onChange={setBackground} />
            </div>
          </details>

          <div className="long-go">
            <p className="long-note" id="action-go-note">
              {failed ? 'Couldn’t check your ChatGPT plan. Try loading your shots again below.'
                : !can ? 'Checking your ChatGPT plan.'
                : can.plan === false ? (cel ? 'Connect your ChatGPT plan in Settings first. It reads the character’s colours from your words.' : 'Connect your ChatGPT plan in Settings first. Action shots are drawn on it.')
                : can.plan === 'unknown' && who && where ? `${can.planError ?? 'Couldn’t check your ChatGPT plan just now.'} You can still try.`
                : !who ? 'Describe who does the move first.'
                : !where ? 'Describe where it happens.'
                : redraw ? (background[0] ? `Uses about ${redrawTotal} of your plan’s daily pictures, for the drawings. More if a frame misses its pose.` : `Uses about ${redrawTotal} of your plan’s daily pictures: ${redrawPictures(drawings)} for the drawings (more if a frame misses its pose) and 1 for the background (none if an earlier shot already painted this place).`)
                : cel ? (background[0] ? 'Uses none of your plan’s daily pictures.' : 'Uses about 1 of your plan’s daily pictures, for the background. None if an earlier shot already painted this place.')
                : `Uses about ${planPictures} of your plan’s daily pictures: ${drawings} drawings, two tries each, plus ${madeAssets.length > 1 ? `${madeAssets.slice(0, -1).join(', ')} and ${madeAssets.at(-1)}` : madeAssets[0]}.`}
            </p>
            <div className="long-go-btn">
              <button className="primary large" onClick={go} disabled={!ready || busy} aria-describedby="action-go-note">
                {busy ? <span className="spinner" /> : null}{busy ? 'Starting' : 'Make the shot'}
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="long-films" aria-labelledby="action-list-title">
        <h2 id="action-list-title">Your action shots</h2>
        {stale && <p className="action-stale" role="status">Couldn’t refresh just now. Trying again.</p>}
        {failed ? (
          <p className="long-empty">Couldn’t load your shots. <button className="quiet" onClick={() => setAttempt(a => a + 1)}>Try again</button></p>
        ) : shots === null ? (
          <p className="long-empty"><span className="spinner" /> Loading</p>
        ) : shots.length === 0 ? (
          <p className="long-empty muted">Your action shots appear here while they’re drawn and when they’re done.</p>
        ) : (
          <ul className="long-list">
            {shots.map(s => <li key={s.id}><ShotRow shot={s} onOpen={() => onOpen(s.id)} /></li>)}
          </ul>
        )}
      </section>
    </>
  )
}

/** How a shot's frames were made, in a few words (with Blender's version on the shot page). */
function drawerText(s: PublicActionShot, version: boolean) {
  const v = version && s.blender ? ` ${s.blender}` : ''
  const by = drawnBy(s.brief)
  return by === 'redraw' ? `Posed by Blender${v}, drawn by ChatGPT` : by === 'blender' ? `Drawn by Blender${v}`
    : s.brief.poseGuides === 'blender' ? `Blender pose guides${v ? ` (${s.blender})` : ''}` : 'No pose guides'
}

function shotState(s: PublicActionShot) {
  if (s.status === 'working') return s.waitingUntil ? 'Waiting for your plan' : stageLabel(s.stage, drawnBy(s.brief))
  return { done: 'Done', failed: 'Stopped by a problem', stopped: 'Stopped', working: '' }[s.status]
}

function ShotRow({ shot: s, onOpen }: { shot: PublicActionShot; onOpen: () => void }) {
  const total = DRAWINGS_PER_SHOT[s.brief.action] ?? 17
  const drawn = s.drawings.filter(d => d.url).length
  const tone = s.status === 'done' ? 'ok' : s.status === 'failed' ? 'bad' : s.waitingUntil || s.status === 'stopped' ? 'wait' : 'live'
  const pct = Math.round(100 * drawn / total)
  return (
    <button className="long-film" onClick={onOpen}>
      <span className="long-film-text">
        <strong>{s.title}</strong>
        <span className="muted small">{drawerText(s, false)}</span>
      </span>
      <span className="long-film-state">
        <span className={`long-dot ${tone}`} aria-hidden="true" />
        <span className="small">{shotState(s)}{s.status === 'working' && (s.stage === 'heroes' || s.stage === 'drawings') ? ` ${drawn} of ${total}` : ''}</span>
      </span>
      {/* Only drawings are counted one by one; Blender draws all its frames in one go. */}
      {s.status === 'working' && (s.stage === 'heroes' || s.stage === 'drawings') && <span className="long-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span>}
      <Icon name="chevron" />
    </button>
  )
}

const time = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
const waitText = (until: number) => until > Date.now() ? `Carries on by itself at about ${time(until)}. You can leave this page.` : 'Carrying on any moment now.'

/** One action shot: live progress stage by stage, its drawings, and the finished video. */
export function ActionShotView({ id, onBack }: { id: string; onBack: () => void }) {
  const { toast } = useApp()
  const [shot, setShot] = useState<PublicActionShot | null>(null)
  /** The shot was deleted (404): nothing to act on any more. */
  const [gone, setGone] = useState(false)
  /** The last refresh failed (the shot on screen may be out of date); polling carries on. */
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const live = !!shot && isWorking(shot)
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    // Fast while drawing, slow while it waits for the plan, and paused while the tab is in the background.
    const next = (s: PublicActionShot | null, ms: number) => { if (!s || isWorking(s)) timer = setTimeout(load, ms) }
    const load = (): void => {
      if (document.hidden) { timer = setTimeout(load, 5000); return }
      motionApi.get(id)
        .then(s => { if (!alive) return; setShot(s); setRefreshError(null); next(s, s.waitingUntil ? 30_000 : 2500) })
        .catch(e => {
          if (!alive) return
          if ((e as { status?: number }).status === 404) { setGone(true); return }
          setRefreshError((e as Error).message)
          next(null, 6000)
        })
    }
    load()
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [id, tick, live])

  async function act(label: string, fn: () => Promise<unknown>) {
    setBusy(label)
    try { await fn(); setTick(t => t + 1) } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) } finally { setBusy(null) }
  }

  if (!shot || gone) {
    return (
      <div className="long-film-page">
        <button className="quiet long-back" onClick={onBack}><Icon name="left" />All action shots</button>
        <p className="long-empty" role="status">
          {gone ? 'This shot was deleted.' : refreshError ? <>Couldn’t load the shot: {refreshError} Trying again.</> : <><span className="spinner" /> Loading the shot</>}
        </p>
      </div>
    )
  }

  const cel = drawnBy(shot.brief) === 'blender'
  const redraw = drawnBy(shot.brief) === 'redraw'
  const guided = shot.brief.poseGuides === 'blender'
  const stages: ActionStage[] = cel ? ['assets', 'guides', 'compositing'] : redraw ? ['assets', 'guides', 'drawings', 'compositing'] : guided ? ['assets', 'guides', 'heroes', 'drawings', 'compositing'] : ['assets', 'heroes', 'drawings', 'compositing']
  const at = stages.indexOf(shot.stage)
  const total = DRAWINGS_PER_SHOT[shot.brief.action] ?? 17
  const drawn = shot.drawings.filter(d => d.url).length
  const filming = /Filming frame (\d+) of (\d+)/.exec(shot.note)
  const meter = shot.stage === 'compositing' && filming
    ? { pct: Math.round(100 * Number(filming[1]) / Number(filming[2])), label: `${filming[1]} of ${filming[2]} frames`, name: 'Frames filmed' }
    : shot.stage === 'heroes' || shot.stage === 'drawings' ? { pct: Math.round(100 * drawn / total), label: `${drawn} of ${total} drawings`, name: 'Drawings done' } : null
  const escalated = shot.drawings.filter(d => d.escalated).length
  /** Redraw shots: frames no redraw came back usable for, so Blender's own frame stayed. */
  const kept = shot.drawings.filter(d => d.blenderFrame).length
  const closest = escalated - kept
  const madeIn = `Made in ${Math.max(1, Math.round(shot.usage.ms / 60000))} min. Also in your library.`
  // Shots made before pictures were counted only know their runs.
  const pictures = shot.usage.pictures ?? (shot.usage.runs === 0 ? 0 : undefined)
  const usageText = pictures === undefined ? `${shot.usage.runs} picture ${shot.usage.runs === 1 ? 'run' : 'runs'} on your plan`
    : pictures === 0 ? 'No pictures from your plan' : pictures === 1 ? '1 picture from your plan' : `${pictures} pictures from your plan`
  const REUSED = { sheet: 'character sheet', background: 'background', prop: 'prop' } as const
  const reused = (shot.reused ?? []).map(k => REUSED[k])
  const reusedText = reused.length ? ` Reused the ${reused.length > 1 ? `${reused.slice(0, -1).join(', ')} and ${reused.at(-1)}` : reused[0]} from an earlier shot.` : ''

  return (
    <div className="long-film-page">
      <button className="quiet long-back" onClick={onBack}><Icon name="left" />All action shots</button>

      <header className="long-film-head">
        <h1>{shot.title}</h1>
        <p className="muted long-meta">
          <span>{ACTIONS.find(a => a.id === shot.brief.action)?.label}</span>
          <span>{drawerText(shot, true)}</span>
          <span>{usageText}</span>
        </p>
      </header>

      {refreshError && <p className="action-stale" role="status">Couldn’t refresh just now. Trying again.</p>}
      <section className={`long-status action-status ${shot.status}`}>
        {shot.status === 'done' && shot.output ? (
          <div className="long-done">
            <video className="long-player action-player" src={shot.output.url} controls playsInline loop preload="metadata" />
            <div className="long-done-bar">
              <div>
                <strong className="long-big num">{shot.output.seconds.toFixed(1)} s</strong>
                <span className="muted small">
                  {cel
                    ? `${total} frames drawn by Blender.${reusedText} ${madeIn}`
                    : redraw
                    ? `${total} frames posed by Blender and ${kept ? `${total - kept} drawn by ChatGPT (${kept} kept Blender’s own drawing)` : 'drawn by ChatGPT'}${closest ? `, ${closest} used the closest try` : ''}.${reusedText} ${madeIn}`
                    : guided
                    ? `${shot.usage.firstTry} of ${total} drawings passed first time${escalated ? `, ${escalated} used the closest try` : ''}.${reusedText} ${madeIn}`
                    : `${total} drawings, drawn without pose checks.${reusedText} ${madeIn}`}
                </span>
              </div>
              <div className="long-actions">
                <a className="button primary" href={shot.output.url} download={`${shot.title}.mp4`}><Icon name="download" />Download</a>
              </div>
            </div>
            {shot.lookNote && <p className="action-look-note">{shot.lookNote} Make the shot again to use your colours.</p>}
          </div>
        ) : (
          <div className="long-progress">
            <div className="long-progress-top">
              <div>
                <span className="long-k">{shot.status === 'working' && !shot.waitingUntil && at >= 0 ? `Step ${at + 1} of ${stages.length}` : shotState(shot)}</span>
                <strong className="long-stage" aria-live="polite">{shot.status === 'failed' ? shot.error ?? 'Something went wrong.' : shot.note}</strong>
                {shot.waitingUntil && shot.status === 'working' && <p className="muted small">{waitText(shot.waitingUntil)}</p>}
              </div>
              <div className="long-actions">
                {live && shot.waitingUntil && <button className="secondary" disabled={!!busy} onClick={() => act('retry', () => motionApi.act(id, 'retry'))}>Try now</button>}
                {live && <button className="secondary" disabled={!!busy} onClick={() => act('stop', () => motionApi.act(id, 'stop'))}><Icon name="stop" />Stop</button>}
                {(shot.status === 'failed' || shot.status === 'stopped') && (
                  <button className="primary" disabled={!!busy} onClick={() => act('retry', () => motionApi.act(id, 'retry'))}>
                    {busy === 'retry' && <span className="spinner" />}{shot.status === 'failed' ? 'Try again' : 'Carry on'}
                  </button>
                )}
              </div>
            </div>
            <ol className="action-steps" aria-label="Steps">
              {stages.map((st, i) => (
                <li key={st} data-state={i < at ? 'done' : i === at && shot.status === 'working' ? 'now' : 'todo'}>
                  {i < at ? <Icon name="check" /> : <span className="action-step-dot" aria-hidden="true" />}
                  <span>{stageLabel(st, drawnBy(shot.brief))}</span>
                  <span className="visually-hidden">{i < at ? ' (done)' : i === at && shot.status === 'working' ? ' (now)' : ''}</span>
                </li>
              ))}
            </ol>
            {meter && (
              <div className="long-meter">
                <span className="long-bar" role="progressbar" aria-valuenow={meter.pct} aria-valuemin={0} aria-valuemax={100} aria-valuetext={meter.label} aria-label={meter.name}><i style={{ width: `${meter.pct}%` }} /></span>
                <span className="num small" aria-hidden="true">{meter.label}</span>
              </div>
            )}
          </div>
        )}
      </section>

      {shot.drawings.some(d => d.url) && (
        <section className="action-cels" aria-labelledby="cels-title">
          <h2 id="cels-title">Drawings</h2>
          <ul>
            {shot.drawings.filter(d => d.url).map(d => (
              <li key={d.frame}>
                <figure>
                  <span className="action-cel"><img src={`${d.url}?w=320`} alt="" loading="lazy" /></span>
                  <figcaption className="small">
                    <span className="num">Frame {d.frame}</span>
                    {d.blenderFrame ? <span className="action-flag">Blender’s drawing</span> : d.escalated ? <span className="action-flag">Closest try</span> : d.tries > 1 ? <span className="muted">Redrawn {d.tries - 1}×</span> : null}
                  </figcaption>
                </figure>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="long-foot">
        <button className="quiet danger" disabled={!!busy} onClick={() => setConfirmDelete(true)}>Delete shot</button>
      </div>
      {confirmDelete && (
        <Dialog title="Delete this shot?" onClose={() => setConfirmDelete(false)}>
          <p className="muted">{cel ? 'Its frames and working files are deleted. The finished video and the background stay in your library.' : redraw ? 'Its frames and working files are deleted. The finished video, the background and ChatGPT’s drawing sheets stay in your library.' : 'Its pose guides and working files are deleted. The finished video and the drawings stay in your library.'}</p>
          <div className="long-actions end">
            <button className="secondary" onClick={() => setConfirmDelete(false)}>Keep it</button>
            <button className="primary long-delete" disabled={!!busy} onClick={() => act('delete', async () => { await motionApi.remove(id); onBack() })}>Delete shot</button>
          </div>
        </Dialog>
      )}
    </div>
  )
}
