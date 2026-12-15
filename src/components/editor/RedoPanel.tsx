'use client'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { formatUsd } from '@/lib/pricing'
import { editorApi, type EngineQuote, type ProjectView, type Quote, type TakeBody } from '@/lib/client/editor'
import { type Clip, type Project, type Stack, type Take } from '@/lib/editor/model'
import { Icon } from '../Icon'

/** The span being redone, in timeline seconds. */
export type Range = { clipId: string; from: number; to: number }

/** Seconds as the inspector's fields show them. */
const secs = (t: number) => t.toFixed(2)

const RES_LABEL: Record<string, string> = { '480p': 'Draft', '720p': '720p', '1080p': '1080p', source: 'Same as the clip' }

/**
 * "Redo these seconds": pick how, say what should change, see the price, make a take. Nothing is
 * spent until the button with the price is pressed.
 */
export function RedoPanel({ project, clip, clipStart, stack, range, onRange, onWindow, onClose, onMake }: {
  project: Project
  clip: Clip
  clipStart: number
  /** Set when the clip already has takes: the span is fixed, this makes another take. */
  stack: Stack | null
  range: Range | null
  onRange: (r: Range) => void
  /** What the chosen engine would replace (timeline seconds), for the timeline to show. */
  onWindow: (w: { from: number; to: number } | null) => void
  onClose: () => void
  onMake: (body: TakeBody) => Promise<ProjectView | null>
}) {
  const [q, setQ] = useState<{ key: string; quote: Quote | null; error: string | null } | null>(null)
  const [engine, setEngine] = useState<string | null>(null)
  const [res, setRes] = useState<Record<string, string>>({})
  const [change, setChange] = useState('')
  const [sending, setSending] = useState(false)
  const changeId = useId()
  const fps = project.canvas.fps
  // Pressing "Redo seconds" opens this form; where the inspector sits below the timeline it would open out of sight.
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [])
  const toTimeline = (t: number) => clipStart + (t - clip.in)

  // The price and span for each engine, fetched again a moment after the span stops moving.
  const key = stack ? `${clip.id}:${stack.id}:${stack.takes.length}` : range ? `${clip.id}:${range.from.toFixed(3)}:${range.to.toFixed(3)}` : ''
  useEffect(() => {
    if (!key) return
    let alive = true
    const timer = setTimeout(() => {
      editorApi.quote(project.id, stack ? { clipId: clip.id } : { clipId: clip.id, from: range!.from, to: range!.to })
        .then(quote => { if (alive) setQ({ key, quote, error: null }) })
        .catch(e => { if (alive) setQ({ key, quote: null, error: (e as Error).message }) })
    }, stack ? 0 : 250)
    return () => { alive = false; clearTimeout(timer) }
    // The key holds everything the request depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, project.id])

  const quote = q?.quote ?? null
  const loading = !q || q.key !== key
  const engines = quote?.engines ?? []
  const picked = engines.find(e => e.id === engine && e.available) ?? engines.find(e => e.available) ?? null
  const resolution = picked ? (res[picked.id] && picked.resolutions.includes(res[picked.id]) ? res[picked.id] : picked.resolution) : null
  const cost = picked && resolution ? picked.costs[resolution] : null

  useEffect(() => { onWindow(picked ? { from: toTimeline(picked.from), to: toTimeline(picked.to) } : null) })
  useEffect(() => () => onWindow(null), [onWindow])

  const make = async () => {
    if (!picked || !resolution || cost == null || sending) return
    setSending(true)
    const v = await onMake({ clipId: clip.id, ...(stack ? {} : { from: range!.from, to: range!.to }), engine: picked.id, endpoint: picked.endpoint, resolution, change, maxCost: cost })
    setSending(false)
    if (v) onClose()
  }

  const span = range ?? { from: toTimeline(stack!.from), to: toTimeline(stack!.to) }
  return (
    <div ref={panel} className="ed-panel ed-redo">
      <div className="ed-panel-head">
        <div className="ed-panel-title">
          <span className="tiny faint">{stack ? `Another take, ${stack.takes.length} so far` : 'Redo seconds'}</span>
          <h3 className="num">{secs(span.from)} to {secs(span.to)} s</h3>
        </div>
        <button className="quiet" onClick={onClose}>Cancel</button>
      </div>

      {!stack && range && (
        <div className="ed-nums">
          <SpanField label="From" value={range.from} min={clipStart} max={range.to - 1 / fps} fps={fps} onCommit={v => onRange({ ...range, from: v })} />
          <SpanField label="To" value={range.to} min={range.from + 1 / fps} max={clipStart + (clip.out - clip.in)} fps={fps} onCommit={v => onRange({ ...range, to: v })} />
        </div>
      )}

      <label className="ed-field" htmlFor={changeId}>
        <span>What should be different?</span>
        <textarea id={changeId} rows={2} maxLength={1000} value={change} onChange={e => setChange(e.target.value)}
          placeholder="The fork stays still and steam rises. Leave it empty to just make it again." />
      </label>
      {quote?.basePrompt && <details className="ed-base"><summary>Keeps the original prompt</summary><p>{quote.basePrompt}</p></details>}

      <div className="ed-engines" role="radiogroup" aria-label="How to redo it" aria-busy={loading}>
        {loading && !engines.length && [0, 1, 2].map(i => <div key={i} className="ed-engine skeleton" aria-hidden="true" />)}
        {q?.error && q.key === key && <p className="inline-error">{q.error}</p>}
        {engines.map(e => (
          <EngineRow key={e.id} e={e} checked={picked?.id === e.id} res={e.id === picked?.id ? resolution! : e.resolution} onPick={() => setEngine(e.id)} />
        ))}
      </div>

      {picked && picked.resolutions.length > 1 && (
        <div className="ed-quality">
          <span className="tiny faint">Quality</span>
          <div className="segmented" role="group" aria-label="Quality">
            {picked.resolutions.map(r => (
              <button key={r} aria-pressed={r === resolution} onClick={() => setRes(m => ({ ...m, [picked.id]: r }))}>
                {RES_LABEL[r] ?? r}<span className="faint num"> {formatUsd(picked.costs[r])}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {picked && (
        <p className="tiny faint">
          Remakes {secs(toTimeline(picked.from))} to {secs(toTimeline(picked.to))} s, a little either side so the joins blend. The sound stays as it is.
        </p>
      )}
      {/* A take is capped at the price shown, so one that can't be priced isn't started. */}
      {picked && !loading && cost == null && <p className="tiny warn" role="status">This take can’t be priced right now, so it can’t be started. Try again in a moment.</p>}
      <button className="primary ed-make" onClick={make} disabled={!picked || cost == null || sending || loading}>
        {sending ? <><span className="spinner" aria-hidden="true" />Sending</> : picked && cost != null ? `Make take, ${formatUsd(cost)}` : 'Make take'}
      </button>
    </div>
  )
}

function EngineRow({ e, checked, res, onPick }: { e: EngineQuote; checked: boolean; res: string; onPick: () => void }) {
  return (
    <button className="ed-engine" role="radio" aria-checked={checked} disabled={!e.available} onClick={onPick}>
      <span className="ed-engine-top">
        <strong>{e.title}</strong>
        <span className="num">{e.available ? formatUsd(e.costs[res]) : ''}</span>
      </span>
      <span className="ed-engine-blurb">{e.available ? e.blurb : e.reason}</span>
      <span className="ed-engine-model tiny faint">{e.modelTitle}, {e.seconds} s</span>
    </button>
  )
}

function SpanField({ label, value, min, max, fps, onCommit }: { label: string; value: number; min: number; max: number; fps: number; onCommit: (v: number) => void }) {
  const [text, setText] = useState(value.toFixed(2))
  const [seen, setSeen] = useState(value)
  if (seen !== value) { setSeen(value); setText(value.toFixed(2)) }
  const commit = (n: number) => {
    if (!Number.isFinite(n)) { setText(value.toFixed(2)); return }
    const v = Math.round(Math.max(min, Math.min(max, n)) * fps) / fps
    setText(v.toFixed(2))
    if (Math.abs(v - value) > 1e-6) onCommit(v)
  }
  return (
    <label className="ed-num">
      <span>{label}</span>
      <input inputMode="decimal" value={text} onChange={e => setText(e.target.value)} onBlur={() => commit(Number(text.replace(',', '.')))}
        onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); commit(value + (e.key === 'ArrowUp' ? 1 : -1) / fps) }
        }} />
      <span className="unit">s</span>
    </label>
  )
}

// ---------- Takes of a redone span ----------
const now = () => Date.now()
const subscribeSecond = (fn: () => void) => { const t = setInterval(fn, 1000); return () => clearInterval(t) }
/** The time, ticking once a second (for "Making, 0:42"). */
function useNow() { return useSyncExternalStore(subscribeSecond, () => Math.floor(now() / 1000), () => 0) }

const elapsed = (from: number, nowS: number) => { const s = Math.max(0, nowS - Math.floor(from / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }

export function Takes({ clip, stack, comparing, onUse, onAnother, onStop, onCheck, onCompare }: {
  clip: Clip
  stack: Stack
  comparing: boolean
  onUse: (take: string) => void
  onAnother: () => void
  onStop: (t: Take) => void
  onCheck: (t: Take) => void
  onCompare: (on: boolean) => void
}) {
  const nowS = useNow()
  const showing = clip.take ?? 'original'
  return (
    <section className="ed-takes" aria-label="Takes">
      <div className="ed-takes-head">
        <h3>Takes</h3>
        <button className="secondary" onClick={onAnother}><Icon name="sparkle" />Another take</button>
      </div>
      <ol>
        <li>
          <button className="ed-take" aria-pressed={showing === 'original'} onClick={() => onUse('original')}>
            <span className="ed-take-dot" aria-hidden="true" />
            <span className="ed-take-name">Original</span>
          </button>
        </li>
        {stack.takes.map(t => (
          <li key={t.id}>
            <button className="ed-take" aria-pressed={showing === t.id} disabled={t.state !== 'ready'} onClick={() => onUse(t.id)}>
              <span className="ed-take-dot" aria-hidden="true" />
              <span className="ed-take-name">Take {t.n}</span>
              <span className="ed-take-state tiny">
                {t.state === 'making' && <><span className="spinner" aria-hidden="true" />Making, {elapsed(t.createdAt, nowS)}</>}
                {t.state === 'finishing' && <><span className="spinner" aria-hidden="true" />Blending in</>}
                {t.state === 'failed' && <span className="ed-take-bad">{t.error === 'Stopped.' ? 'Stopped' : 'Didn’t work'}</span>}
                {t.state === 'ready' && <Verdict t={t} />}
              </span>
              <span className="ed-take-cost tiny faint num">{t.cost != null ? formatUsd(t.cost) : ''}</span>
            </button>
            {(t.change || t.state === 'failed' || t.check?.advice || t.state === 'making') && (
              <div className="ed-take-more">
                {t.change && <p className="tiny faint">“{t.change}”</p>}
                {t.state === 'failed' && t.error && t.error !== 'Stopped.' && <p className="tiny ed-take-bad">{t.error}</p>}
                {t.check?.advice && <p className="tiny">{t.check.advice}</p>}
                <div className="ed-take-actions">
                  {t.state === 'making' && <button className="quiet" onClick={() => onStop(t)}>Stop</button>}
                  {t.state === 'ready' && t.check?.state !== 'looking' && <button className="quiet" onClick={() => onCheck(t)}>Check again</button>}
                </div>
              </div>
            )}
          </li>
        ))}
      </ol>
      {showing !== 'original' && (
        <button className="secondary ed-compare" aria-pressed={comparing} onClick={() => onCompare(!comparing)}>
          <Icon name="compare" />{comparing ? 'Showing the original' : 'Compare with the original'}
        </button>
      )}
      {stack.takes.some(t => t.state === 'making' || t.state === 'finishing') && <p className="tiny faint">You can keep editing. A finished take replaces the one shown, and Undo brings it back.</p>}
    </section>
  )
}

function Verdict({ t }: { t: Take }) {
  const c = t.check
  if (!c || c.state === 'looking') return <span className="faint"><span className="spinner" aria-hidden="true" />Checking seams</span>
  if (c.state === 'failed' || !c.verdict) {
    const m = c.match ? Math.min(c.match.start, c.match.end) : null
    return <span className="faint">{m == null ? 'Ready' : m > 0.7 ? 'Ready, smooth joins' : 'Ready, check the joins'}</span>
  }
  return <span className={`ed-verdict ${c.verdict}`}>{c.verdict === 'good' ? 'Looks right' : c.verdict === 'small' ? 'Small flaw' : 'Try again'}</span>
}
