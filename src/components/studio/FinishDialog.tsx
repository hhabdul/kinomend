'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/lib/client/api'
import { END_FIELDS, LIST_FIELDS, START_FIELDS } from '@/lib/client/compose'
import { cleanSettings, DEFAULT_LOCK, DEFAULT_TEXT, drawText, opacityAt, placeCutout, type FinishLock, type FinishSettings, type FinishText, type LockWhen } from '@/lib/finish'
import type { Job } from '@/lib/types'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { MediaSlot } from './MediaSlot'
import { useComputer } from '../Computer'

/** Finish a video: the real dish back on top, and the name and price drawn by code. */
export function FinishDialog() {
  const { finishing, setFinishing } = useApp()
  const close = useCallback(() => setFinishing(null), [setFinishing])
  if (!finishing) return null
  return <FinishBody key={`${finishing.job.id}:${finishing.index}`} job={finishing.job} index={finishing.index} saved={finishing.settings} onClose={close} />
}

type Photo = { url: string; label: string }

/** Photos this video was made from (library files only): start frame first, then end frame, then references. */
function photosOf(job: Job): Photo[] {
  const local = (v: unknown): v is string => typeof v === 'string' && v.startsWith('/api/media/')
  const out: Photo[] = []
  const add = (url: string, label: string) => { if (!out.some(p => p.url === url)) out.push({ url, label }) }
  const start = START_FIELDS.map(f => job.input[f]).find(local)
  const end = END_FIELDS.map(f => job.input[f]).find(local)
  if (start) add(start, 'Start frame')
  if (end) add(end, 'End frame')
  for (const f of LIST_FIELDS) {
    const list = job.input[f]
    if (Array.isArray(list)) list.filter(local).forEach((u, i) => add(u, `Reference ${i + 1}`))
  }
  return out
}

const draftKey = (job: Job, index: number) => `kinomend.finish.${job.id}.${index}`

function loadDraft(job: Job, index: number): FinishSettings | null {
  try {
    const raw = localStorage.getItem(draftKey(job, index))
    return raw ? cleanSettings(JSON.parse(raw)) : null
  } catch { return null }
}

const WHEN_LABEL: Record<LockWhen, string> = { all: 'Whole video', start: 'At the start', end: 'At the end' }

function FinishBody({ job, index, saved, onClose }: { job: Job; index: number; saved?: FinishSettings; onClose: () => void }) {
  const { here } = useComputer()
  const { toast, upsertJob, setViewer } = useApp()
  const output = job.outputs[index]
  const photos = useMemo(() => photosOf(job), [job])
  const pickFor = useCallback((when: LockWhen) => (when === 'end' ? photos.find(p => p.label === 'End frame') : undefined)?.url ?? photos[0]?.url ?? '', [photos])

  // ---------- Settings (from a finished video being re-opened, else this video's draft, else defaults) ----------
  const [initial] = useState(() => saved ?? loadDraft(job, index))
  // On by default only when the video was made from a frame; references alone don't line up with any frame.
  const [lockOn, setLockOn] = useState(initial ? !!initial.lock : photos.some(p => !p.label.startsWith('Reference')))
  const [lock, setLock] = useState<FinishLock>(() => initial?.lock ?? { ...DEFAULT_LOCK, photo: pickFor(DEFAULT_LOCK.when) })
  const [text, setText] = useState<FinishText>(() => initial?.text ?? DEFAULT_TEXT)
  const photoChosen = useRef(!!initial?.lock)
  const textOn = !!(text.name.trim() || text.price.trim() || text.line.trim())
  const settings: FinishSettings = useMemo(() => ({ lock: lockOn && lock.photo ? lock : null, text: textOn ? text : null }), [lockOn, lock, textOn, text])

  useEffect(() => {
    try { localStorage.setItem(draftKey(job, index), JSON.stringify({ lock: lockOn ? lock : null, text })) } catch { /* private window */ }
  }, [job, index, lockOn, lock, text])

  // ---------- The video ----------
  const video = useRef<HTMLVideoElement>(null)
  const [meta, setMeta] = useState<{ W: number; H: number; D: number } | null>(null)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const tick = () => { if (video.current) setTime(video.current.currentTime); raf = requestAnimationFrame(tick) }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing])
  const seek = useCallback((t: number) => {
    const v = video.current
    if (!v) return
    v.currentTime = Math.max(0, Math.min(t, (meta?.D ?? v.duration) - 0.04))
    setTime(v.currentTime)
  }, [meta])
  /** The frame the dish photo should line up with. */
  const alignFrame = useCallback((when: LockWhen) => { video.current?.pause(); seek(when === 'end' ? Infinity : 0) }, [seek])

  // ---------- Cutout ----------
  const [cut, setCut] = useState<{ photo: string; url: string; width: number; height: number } | null>(null)
  const [cutError, setCutError] = useState<string | null>(null)
  const [cutTry, setCutTry] = useState(0)
  const cutReady = !!cut && cut.photo === lock.photo
  useEffect(() => {
    if (!lockOn || !lock.photo || cut?.photo === lock.photo) return
    let alive = true
    api.cutout(lock.photo)
      .then(r => { if (alive) { setCut({ photo: lock.photo, ...r }); setCutError(null) } })
      .catch(e => { if (alive) setCutError((e as Error).message) })
    return () => { alive = false }
  }, [lockOn, lock.photo, cut?.photo, cutTry])
  const cutBusy = lockOn && !!lock.photo && !cutReady && !cutError

  // ---------- Text layer (drawn at the video's exact size: the export sends these pixels) ----------
  const canvas = useRef<HTMLCanvasElement>(null)
  const [fontsReady, setFontsReady] = useState(false)
  useEffect(() => {
    let alive = true
    ;(document.fonts?.ready ?? Promise.resolve()).then(() => { if (alive) setFontsReady(true) })
    return () => { alive = false }
  }, [])
  useEffect(() => {
    if (!meta || !canvas.current || !fontsReady) return
    drawText(canvas.current, meta.W, meta.H, text, getComputedStyle(document.body).fontFamily)
  }, [meta, text, fontsReady])

  // ---------- Make it ----------
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  useEffect(() => { busyRef.current = busy }, [busy])
  // Stable, so the dialog doesn't re-run its focus handling on every render; ignored mid-export.
  const guardedClose = useCallback(() => { if (!busyRef.current) onClose() }, [onClose])
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!busy) return
    const start = Date.now()
    const id = setInterval(() => setElapsed(Math.round((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(id)
  }, [busy])
  const blocked = !settings.lock && !settings.text ? 'Turn on the real dish, or type a name or price.'
    : settings.lock && cutError ? 'The dish photo couldn’t be cut out.'
      : settings.lock && !cutReady ? 'Cutting out the dish…'
        : !meta ? 'Loading the video…' : null

  const make = async () => {
    if (blocked || !output) return
    busyRef.current = true
    setBusy(true)
    setElapsed(0)
    try {
      const png = settings.text && canvas.current ? canvas.current.toDataURL('image/png') : null
      const made = await api.finish(job.id, index, settings, png)
      upsertJob(made)
      onClose()
      setViewer({ job: made, index: 0 })
      toast({ text: 'Saved as a new video in your library.' })
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const setWhen = (when: LockWhen) => {
    setLock(l => ({ ...l, when, photo: photoChosen.current ? l.photo : pickFor(when) || l.photo }))
    alignFrame(when)
  }

  if (!output || output.kind !== 'video') return null
  const place = meta && cutReady && cut ? placeCutout(meta.W, meta.H, cut.width, cut.height, lock) : null
  const D = meta?.D ?? 0
  const pct = (n: number, of: number) => `${(n / of) * 100}%`

  return (
    <Dialog title="Finish video" onClose={guardedClose} className="wide finish">
      <div className="finish-layout">
        <div className="finish-preview">
          <div className="finish-stage" style={{ aspectRatio: meta ? `${meta.W} / ${meta.H}` : '16 / 9' }}>
            <video ref={video} src={output.url} playsInline loop preload="auto"
              onLoadedMetadata={e => { const v = e.currentTarget; setMeta({ W: v.videoWidth, H: v.videoHeight, D: v.duration }) }}
              onPlay={() => setPlaying(true)} onPause={() => { setPlaying(false); setTime(video.current?.currentTime ?? 0) }}
              onSeeked={() => setTime(video.current?.currentTime ?? 0)} />
            {lockOn && place && meta && cut && (
              <img className="finish-cut" src={cut.url} alt="" style={{ left: pct(place.x, meta.W), top: pct(place.y, meta.H), width: pct(place.w, meta.W), height: pct(place.h, meta.H), opacity: opacityAt(time, lock.when, lock.hold, D) }} />
            )}
            <canvas ref={canvas} className="finish-text" hidden={!textOn} style={{ opacity: opacityAt(time, text.when, text.hold, D) }} />
            {cutBusy && <span className="finish-status"><span className="spinner" />Cutting out the dish</span>}
          </div>
          <div className="finish-transport">
            <button className="icon-button" aria-label={playing ? 'Pause' : 'Play'} onClick={() => { const v = video.current; if (v) { if (v.paused) void v.play(); else v.pause() } }}>
              <Icon name={playing ? 'pause' : 'play'} />
            </button>
            <input type="range" aria-label="Position in the video" min={0} max={D || 1} step={0.01} value={Math.min(time, D || 1)} onChange={e => { video.current?.pause(); seek(Number(e.target.value)) }} />
            <span className="num small muted">{time.toFixed(1)} / {D.toFixed(1)} s</span>
          </div>
        </div>

        <div className="finish-controls">
          <section className="finish-section">
            <div className="setting-line">
              <span className="text"><strong>Keep the real dish</strong><span className="help">Your photo goes back on top, so the food never changes shape.</span></span>
              <button className="switch" role="switch" aria-checked={lockOn} aria-label="Keep the real dish" onClick={() => setLockOn(v => !v)} />
            </div>
            {lockOn && (
              <>
                {photos.length > 1 && (
                  <div className="segmented" role="group" aria-label="Dish photo">
                    {photos.map(p => <button key={p.url} aria-pressed={lock.photo === p.url} onClick={() => { photoChosen.current = true; setLock(l => ({ ...l, photo: p.url })) }}>{p.label}</button>)}
                  </div>
                )}
                <MediaSlot label="Dish photo" kind="image" urls={lock.photo ? [lock.photo] : []} required
                  hint="The photo this video started or ended on lines up best. A PNG with no background works too."
                  onChange={urls => { photoChosen.current = true; setLock(l => ({ ...l, photo: urls[0] ?? '' })) }} />
                {cutError && (
                  <p className="finish-error" role="alert">{cutError} <button className="link" onClick={() => { setCutError(null); setCutTry(n => n + 1) }}>Try again</button></p>
                )}
                <div className="control wide">
                  <span className="group-title">When</span>
                  <div className="segmented" role="group" aria-label="When the real dish shows">
                    {(['all', 'start', 'end'] as const).map(w => <button key={w} aria-pressed={lock.when === w} onClick={() => setWhen(w)}>{WHEN_LABEL[w]}</button>)}
                  </div>
                  <p className="help">{lock.when === 'all' ? 'For clips where the dish stays put and only the scene moves.' : lock.when === 'start' ? 'Starts on your dish, then lets the video take over.' : 'Lands on your dish for the last seconds.'}</p>
                </div>
                {lock.when !== 'all' && (
                  <Slider id="lock-hold" label="Seconds of real dish" min={0.5} max={Math.max(1, Math.min(30, Math.floor(D * 2) / 2 || 10))} step={0.5} value={lock.hold} show={v => `${v}s`}
                    onChange={hold => setLock(l => ({ ...l, hold }))} />
                )}
                <details className="finish-align" onToggle={e => { if ((e.currentTarget as HTMLDetailsElement).open) alignFrame(lock.when) }}>
                  <summary>Line up</summary>
                  <p className="help">Shows the {lock.when === 'end' ? 'last' : 'first'} frame. Match the edges of the plate.</p>
                  <Slider id="lock-size" label="Size" min={0.8} max={1.2} step={0.005} value={lock.scale} show={v => `${Math.round(v * 100)}%`} onChange={scale => setLock(l => ({ ...l, scale }))} />
                  <Slider id="lock-x" label="Left and right" min={-0.15} max={0.15} step={0.002} value={lock.dx} show={v => `${(v * 100).toFixed(1)}%`} onChange={dx => setLock(l => ({ ...l, dx }))} />
                  <Slider id="lock-y" label="Up and down" min={-0.15} max={0.15} step={0.002} value={lock.dy} show={v => `${(v * 100).toFixed(1)}%`} onChange={dy => setLock(l => ({ ...l, dy }))} />
                  <button className="quiet" disabled={lock.scale === 1 && !lock.dx && !lock.dy} onClick={() => setLock(l => ({ ...l, scale: 1, dx: 0, dy: 0 }))}><Icon name="refresh" />Reset</button>
                </details>
              </>
            )}
          </section>

          <section className="finish-section">
            <div className="setting-line">
              <span className="text"><strong>Name and price</strong><span className="help">Drawn by the studio, so every letter and digit is exact.</span></span>
            </div>
            <div className="finish-fields">
              <label className="field-label" htmlFor="finish-name">Name</label>
              <input id="finish-name" value={text.name} maxLength={80} placeholder="Chicken shawarma plate" onChange={e => setText(t => ({ ...t, name: e.target.value }))} />
              <label className="field-label" htmlFor="finish-price">Price</label>
              <input id="finish-price" value={text.price} maxLength={24} placeholder="$12.99" onChange={e => setText(t => ({ ...t, price: e.target.value }))} />
              <label className="field-label" htmlFor="finish-line">Extra line <span className="faint">Optional</span></label>
              <input id="finish-line" value={text.line} maxLength={120} placeholder="With garlic sauce and fresh salad" onChange={e => setText(t => ({ ...t, line: e.target.value }))} />
            </div>
            <div className="finish-row">
              <Choice label="Place" value={text.v} options={[['top', 'Top'], ['bottom', 'Bottom']]} onChange={v => setText(t => ({ ...t, v }))} />
              <Choice label="Align" value={text.h} options={[['left', 'Left'], ['center', 'Centre'], ['right', 'Right']]} onChange={h => setText(t => ({ ...t, h }))} />
              <Choice label="Size" value={text.size} options={[['s', 'S'], ['m', 'M'], ['l', 'L']]} onChange={size => setText(t => ({ ...t, size }))} />
              <Choice label="Colour" value={text.tone} options={[['light', 'White'], ['dark', 'Black']]} onChange={tone => setText(t => ({ ...t, tone }))} />
              <Choice label="Show" value={text.when} options={[['all', 'Whole video'], ['end', 'At the end']]} onChange={when => { setText(t => ({ ...t, when })); if (when === 'end') { video.current?.pause(); seek(Infinity) } }} />
            </div>
            {text.when === 'end' && (
              <Slider id="text-hold" label="Seconds of text" min={1} max={Math.max(1, Math.min(30, Math.floor(D) || 10))} step={0.5} value={text.hold} show={v => `${v}s`} onChange={hold => setText(t => ({ ...t, hold }))} />
            )}
          </section>
        </div>
      </div>

      <div className="finish-footer">
        <p className="small muted">{busy ? `Making it on ${here}, ${elapsed} s` : blocked ?? `Free, made on ${here}. Saved as a new video; this one stays as it is.`}</p>
        <button className="primary" onClick={make} disabled={busy || !!blocked}>
          {busy ? <span className="spinner" /> : <Icon name="layers" />}Make finished video
        </button>
      </div>
    </Dialog>
  )
}

function Slider({ id, label, min, max, step, value, show, onChange }: { id: string; label: string; min: number; max: number; step: number; value: number; show: (v: number) => string; onChange: (v: number) => void }) {
  return (
    <div className="control wide">
      <label className="field-label" htmlFor={id}>{label}</label>
      <div className="range">
        <input id={id} type="range" min={min} max={max} step={step} value={Math.min(max, Math.max(min, value))} onChange={e => onChange(Number(e.target.value))} />
        <output htmlFor={id}>{show(value)}</output>
      </div>
    </div>
  )
}

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="finish-choice">
      <span className="group-title">{label}</span>
      <div className="segmented" role="group" aria-label={label}>
        {options.map(([v, l]) => <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}>{l}</button>)}
      </div>
    </div>
  )
}
