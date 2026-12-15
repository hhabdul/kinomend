'use client'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { PiecePatch, Project } from '@/lib/editor/model'
import { BLENDS, DEFAULT_SHADOW, EASES, FONTS, PRESETS, WEIGHTS, pieceName, poseAt, setKey, type Ease, type Edges, type FillSpec, type Piece, type Preset, type TextSpec } from '@/lib/editor/pieces'
import { Icon } from '../Icon'

type Tab = 'words' | 'colour' | 'place' | 'look' | 'motion' | 'time'
const TAB_LABEL: Record<Tab, string> = { words: 'Text', colour: 'Colour', place: 'Place', look: 'Look', motion: 'Motion', time: 'Time' }

/** The brand's colours, offered beside every colour picker. */
export const BrandColors = createContext<string[]>([])

/** Everything about one piece, in four tabs: where it is, how it looks, how it moves, and when. */
export function PiecePanel({ project, piece: k, t, reframe, onSet, onMotion, onOrder, onDuplicate, onRemove, onSplit, onReframe, onReplace, onCutout, cutting, onCentre, centring, onSeek, onDone }: {
  project: Project
  piece: Piece
  /** The playhead (timeline seconds). */
  t: number
  reframe: boolean
  onSet: (set: PiecePatch, label: string) => Promise<unknown>
  onMotion: (preset: Preset) => void
  onOrder: (index: number) => void
  onDuplicate: () => void
  onRemove: () => void
  onSplit: () => void
  onReframe: (on: boolean) => void
  onReplace: () => void
  onCutout?: () => void
  cutting?: boolean
  /** Moves the picture inside its box so the dish sits in the middle. */
  onCentre?: () => void
  centring?: boolean
  onSeek: (t: number) => void
  onDone: () => void
}) {
  const own: Tab | null = k.text ? 'words' : k.fill ? 'colour' : null
  const [picked, setTab] = useState<Tab>(own ?? 'place')
  const tabs: Tab[] = [...(own ? [own] : []), 'place', 'look', 'motion', 'time']
  const tab = tabs.includes(picked) ? picked : 'place'
  const media = !k.text && !k.fill
  const pieces = project.pieces ?? []
  const i = pieces.findIndex(x => x.id === k.id)
  const fps = project.canvas.fps
  const local = t - k.start
  const inside = local >= 0 && local <= k.length
  const pose = poseAt(k, Math.max(0, Math.min(k.length, local)))
  const keyed = !!k.keys?.length
  const video = k.source.kind === 'video'
  /** Turn and fade: with motion, they're set at the playhead; without, for the whole piece. */
  const posed = (change: { rotation?: number; opacity?: number }, label: string) =>
    onSet(keyed ? { keys: setKey(k, Math.max(0, Math.min(k.length, local)), change, fps) } : change, label)

  return (
    <div className="ed-panel ed-ppanel">
      <div className="ed-panel-head">
        <div className="ed-panel-title">
          <span className="tiny faint">Piece {pieces.length - i} of {pieces.length}, {i === pieces.length - 1 ? 'in front' : i === 0 ? 'at the back' : 'in the middle'}</span>
          <h3>{pieceName(k)}</h3>
        </div>
        <button className="quiet" onClick={onDone}>Done</button>
      </div>
      <div className="segmented ed-tabs" role="tablist" aria-label="Piece settings">
        {tabs.map(x => (
          <button key={x} role="tab" aria-selected={tab === x} onClick={() => setTab(x)}>{TAB_LABEL[x]}</button>
        ))}
      </div>

      {tab === 'words' && k.text && <Words key={k.id} spec={k.text} onSet={onSet} />}
      {tab === 'colour' && k.fill && <Colour spec={k.fill} onSet={onSet} />}

      {tab === 'place' && <>
        <div className="ed-grid4">
          <Num label="X" value={k.box.x} unit="px" onCommit={v => onSet({ box: { ...k.box, x: v } }, 'Move')} />
          <Num label="Y" value={k.box.y} unit="px" onCommit={v => onSet({ box: { ...k.box, y: v } }, 'Move')} />
          <Num label="Width" value={k.box.w} unit="px" min={8} onCommit={v => onSet({ box: { ...k.box, w: v } }, 'Resize')} />
          <Num label="Height" value={k.box.h} unit="px" min={8} onCommit={v => onSet({ box: { ...k.box, h: v } }, 'Resize')} />
        </div>
        <div className="ed-grid4">
          <Num label="Turn" value={Math.round(pose.rotation)} unit="°" onCommit={v => posed({ rotation: v }, 'Turn')} />
          <Slider label="Opacity" value={Math.round(pose.opacity * 100)} min={0} max={100} unit="%" onCommit={v => posed({ opacity: v / 100 }, 'Fade')} />
        </div>
        {keyed && <p className="tiny faint">It moves, so turning, fading and dragging it on the preview set the pose at the playhead. X and Y move its whole path.</p>}
        <div className="ed-panel-row">
          <button className="secondary" onClick={() => onSet({ box: { x: 0, y: 0, w: project.canvas.width, h: project.canvas.height }, rotation: 0 }, 'Fill the frame with')}>Fill the frame</button>
          <button className="secondary" onClick={() => onSet({ box: { ...k.box, x: Math.round((project.canvas.width - k.box.w) / 2), y: Math.round((project.canvas.height - k.box.h) / 2) } }, 'Centre')}>Centre it</button>
        </div>
        <div className="ed-order" role="group" aria-label="Front and back">
          <button className="secondary" onClick={() => onOrder(0)} disabled={i === 0}>To the back</button>
          <button className="secondary" onClick={() => onOrder(i - 1)} disabled={i === 0} aria-label="Back one">Back</button>
          <button className="secondary" onClick={() => onOrder(i + 1)} disabled={i === pieces.length - 1} aria-label="Forward one">Forward</button>
          <button className="secondary" onClick={() => onOrder(pieces.length - 1)} disabled={i === pieces.length - 1}>To the front</button>
        </div>
        <Toggle id={`lock-${k.id}`} title="Lock" hint="It stays put: clicks on the preview go through it. You can still change it here." on={!!k.locked} onToggle={() => onSet({ locked: !k.locked }, k.locked ? 'Unlock' : 'Lock')} />
      </>}

      {tab === 'look' && <>
        {media && <>
          <div className="ed-row2">
            <span className="ed-sub">Picture</span>
            <div className="segmented" role="group" aria-label="Picture in the box">
              <button aria-pressed={k.fit === 'fill'} onClick={() => onSet({ fit: 'fill' }, 'Fill')}>Fill the box</button>
              <button aria-pressed={k.fit === 'fit'} onClick={() => onSet({ fit: 'fit' }, 'Fit')}>Show it all</button>
            </div>
          </div>
          {k.fit === 'fit' && <Toggle id={`back-${k.id}`} title="Blurred fill" hint="Fills the empty space with a soft, darker copy of the picture instead of a gap." on={!!k.backdrop} onToggle={() => onSet({ backdrop: !k.backdrop }, k.backdrop ? 'Remove the blurred fill from' : 'Blurred fill behind')} />}
          <Slider label="Zoom" value={Math.round(k.zoom * 100)} min={100} max={400} unit="%" onCommit={v => onSet({ zoom: v / 100 }, 'Zoom')} />
          <button className="secondary" aria-pressed={reframe} onClick={() => onReframe(!reframe)}><Icon name="expand" />{reframe ? 'Done moving the picture' : 'Move the picture inside'}</button>
          <div className="ed-panel-row">
            <button className="secondary" onClick={onReplace}><Icon name="refresh" />Replace</button>
            {onCutout && <button className="secondary" onClick={onCutout} disabled={cutting}>{cutting ? <><span className="spinner" aria-hidden="true" />Cutting out</> : <><Icon name="scissors" />Cut out</>}</button>}
            {onCentre && <button className="secondary" onClick={onCentre} disabled={centring}>{centring ? <><span className="spinner" aria-hidden="true" />Finding the dish</> : <><Icon name="target" />Centre on the dish</>}</button>}
          </div>
        </>}

        <div className="ed-row2">
          <span className="ed-sub">Shape</span>
          <div className="segmented" role="group" aria-label="Shape">
            <button aria-pressed={k.shape === 'rect'} onClick={() => onSet({ shape: 'rect' }, 'Shape')}>Box</button>
            <button aria-pressed={k.shape === 'circle'} onClick={() => onSet({ shape: 'circle' }, 'Shape')}>Round</button>
          </div>
        </div>
        {k.shape === 'rect' && <Slider label="Corners" value={k.radius} min={0} max={Math.floor(Math.min(k.box.w, k.box.h) / 2)} unit="px" onCommit={v => onSet({ radius: v }, 'Round the corners of')} />}
        <Feather piece={k} onSet={onSet} />
        <div className="ed-row2">
          <Slider label="Border" value={k.border.width} min={0} max={40} unit="px" onCommit={v => onSet({ border: { ...k.border, width: v } }, 'Border')} />
          <label className="ed-color">
            <span className="tiny faint">Colour</span>
            <ColorInput value={k.border.color} label="Border colour" onCommit={c => onSet({ border: { ...k.border, color: c } }, 'Border colour')} />
          </label>
        </div>

        <Shadow piece={k} onSet={onSet} />

        <fieldset className="ed-blends">
          <legend className="ed-sub">Mix with what’s behind</legend>
          {BLENDS.map(b => (
            <label key={b.id} className={`ed-blend${k.blend === b.id ? ' on' : ''}`}>
              <input type="radio" name={`blend-${k.id}`} checked={k.blend === b.id} onChange={() => onSet({ blend: b.id }, b.label)} />
              <span><strong>{b.label}</strong><span className="tiny faint">{b.hint}</span></span>
            </label>
          ))}
        </fieldset>
      </>}

      {tab === 'motion' && <>
        <div className="ed-presets">
          {PRESETS.filter(p => p.id !== 'still').map(p => (
            <button key={p.id} className="ed-preset" onClick={() => onMotion(p.id)} title={p.hint}>
              <strong>{p.label}</strong><span className="tiny faint">{p.hint}</span>
            </button>
          ))}
        </div>
        {keyed ? (
          <div className="ed-keys">
            <div className="ed-takes-head">
              <h3>Keys</h3>
              <button className="quiet" onClick={() => onMotion('still')}>No motion</button>
            </div>
            <ol>
              {k.keys!.map((x, n) => (
                <li key={`${x.t}-${n}`}>
                  <button className="ed-key-go" onClick={() => onSeek(k.start + x.t)} aria-label={`Go to the key at ${(k.start + x.t).toFixed(2)} s`}>
                    <span className="ed-key-dot" aria-hidden="true" /><span className="num">{(k.start + x.t).toFixed(2)} s</span>
                  </button>
                  {n < k.keys!.length - 1 ? (
                    <select value={x.ease} aria-label="How it moves to the next key" onChange={e => onSet({ keys: k.keys!.map((y, m) => (m === n ? { ...y, ease: e.target.value as Ease } : y)) }, 'Ease')}>
                      {EASES.map(e => <option key={e.id} value={e.id}>{e.label}</option>)}
                    </select>
                  ) : <span className="tiny faint">End</span>}
                  <button className="icon-button" onClick={() => onSet({ keys: k.keys!.filter((_, m) => m !== n) }, 'Remove a key from')} aria-label={`Remove the key at ${(k.start + x.t).toFixed(2)} s`}><Icon name="close" /></button>
                </li>
              ))}
            </ol>
            <button className="secondary" disabled={!inside} onClick={() => onSet({ keys: setKey(k, local, {}, fps) }, 'Add a key to')}><Icon name="plus" />Add a key at the playhead</button>
            <p className="tiny faint">Move the playhead, then drag, turn or fade the piece: that sets a key there. It moves smoothly between keys.</p>
          </div>
        ) : (
          <div className="ed-keys">
            <button className="secondary" disabled={!inside} onClick={() => onSet({ keys: setKey(k, local, {}, fps) }, 'Animate')}><Icon name="sparkle" />Animate by hand</button>
            <p className="tiny faint">{inside ? 'Starts a key at the playhead. Then move the playhead and drag the piece to where it should be.' : 'Move the playhead onto this piece first.'}</p>
          </div>
        )}
      </>}

      {tab === 'time' && <>
        <div className="ed-grid4">
          <Num label="Starts at" value={k.start} unit="s" step={1 / fps} decimals={2} min={0} onCommit={v => onSet({ start: v }, 'Move in time')} />
          <Num label="Shows for" value={k.length} unit="s" step={1 / fps} decimals={2} min={0.1} onCommit={v => onSet({ length: v }, 'Trim')} />
          {video && <Num label="From the video’s" value={k.in} unit="s" step={1 / k.source.fps} decimals={2} min={0} max={k.out - 0.1} onCommit={v => onSet({ in: v }, 'Trim')} />}
          {video && <Num label="To" value={k.out} unit="s" step={1 / k.source.fps} decimals={2} min={k.in + 0.1} max={k.source.duration} onCommit={v => onSet({ out: v }, 'Trim')} />}
        </div>
        {video && (
          <div className="ed-switch">
            <span id={`loop-${k.id}`}><strong>Loop</strong><span className="tiny faint">Plays again and again for as long as it shows, so it can stay all day on a board.</span></span>
            <button className="switch" role="switch" aria-checked={k.loop} aria-labelledby={`loop-${k.id}`} onClick={() => onSet({ loop: !k.loop }, k.loop ? 'Stop looping' : 'Loop')} />
          </div>
        )}
        {video && k.source.hasAudio && <Slider label="Volume" value={Math.round(k.volume * 100)} min={0} max={200} unit="%" onCommit={v => onSet({ volume: v / 100 }, 'Volume')} />}
        <div className="ed-panel-row">
          <button className="secondary" onClick={() => onSeek(k.start)}>Go to start</button>
          <button className="secondary" onClick={onSplit} disabled={!(local > 0.1 && local < k.length - 0.1)} title="Split at the playhead (S)"><Icon name="scissors" />Split here</button>
        </div>
      </>}

      <div className="ed-panel-row">
        <button className="secondary" onClick={onDuplicate}><Icon name="copy" />Duplicate</button>
        <button className="danger" onClick={onRemove}><Icon name="trash" />Delete</button>
      </div>
    </div>
  )
}

/** A labelled on/off switch with a one-line explanation. */
export function Toggle({ id, title, hint, on, onToggle }: { id: string; title: string; hint?: string; on: boolean; onToggle: () => void }) {
  return (
    <div className="ed-switch">
      <span id={id}><strong>{title}</strong>{hint && <span className="tiny faint">{hint}</span>}</span>
      <button className="switch" role="switch" aria-checked={on} aria-labelledby={id} onClick={onToggle} />
    </div>
  )
}

function Shadow({ piece: k, onSet }: { piece: Piece; onSet: (set: PiecePatch, label: string) => Promise<unknown> }) {
  const s = k.shadow
  const put = (change: Partial<NonNullable<Piece['shadow']>>) => onSet({ shadow: { ...(s ?? DEFAULT_SHADOW), ...change } }, 'Shadow')
  return (
    <div className="ed-group">
      <Toggle id={`shadow-${k.id}`} title="Shadow" hint="A soft shadow under its shape, so it lifts off what's behind." on={!!s} onToggle={() => onSet({ shadow: s ? undefined : DEFAULT_SHADOW }, s ? 'Remove the shadow from' : 'Shadow')} />
      {s && <>
        <div className="ed-grid4">
          <Num label="Across" value={s.x} unit="px" min={-400} max={400} onCommit={v => put({ x: v })} />
          <Num label="Down" value={s.y} unit="px" min={-400} max={400} onCommit={v => put({ y: v })} />
          <Num label="Blur" value={s.blur} unit="px" min={0} max={300} onCommit={v => put({ blur: v })} />
          <label className="ed-color"><span className="tiny faint">Colour</span><ColorInput value={s.color} label="Shadow colour" onCommit={c => put({ color: c })} /></label>
        </div>
        <Slider label="Strength" value={Math.round(s.opacity * 100)} min={0} max={100} unit="%" onCommit={v => put({ opacity: v / 100 })} />
      </>}
    </div>
  )
}

/** The words: what they say, their type, colour, spacing, and an optional tag behind them or outline round them. */
function Words({ spec: s, onSet }: { spec: TextSpec; onSet: (set: PiecePatch, label: string) => Promise<unknown> }) {
  const [text, setText] = useState(s.text)
  const [shown, setShown] = useState(s.text)
  if (shown !== s.text) { setShown(s.text); setText(s.text) }
  const put = (change: Partial<TextSpec>, label = 'Restyle') => onSet({ text: { ...s, ...change } }, label)
  const commitText = () => { if (text !== s.text && text.trim()) put({ text }, 'Edit the words of') }
  return (
    <div className="ed-words">
      <label className="ed-field">
        <span className="tiny faint">Words</span>
        <textarea value={text} rows={Math.min(6, Math.max(2, text.split('\n').length))} onChange={e => setText(e.target.value)} onBlur={commitText}
          onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commitText() } }} aria-describedby="words-hint" />
        <span id="words-hint" className="tiny faint">Saved when you click away (or ⌘Return).</span>
      </label>
      <div className="ed-grid4">
        <label className="ed-field"><span className="tiny faint">Type</span>
          <select value={s.font} onChange={e => put({ font: e.target.value })}>{FONTS.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}</select>
        </label>
        <label className="ed-field"><span className="tiny faint">Weight</span>
          <select value={s.weight} onChange={e => put({ weight: Number(e.target.value) })}>{WEIGHTS.map(w => <option key={w.id} value={w.id}>{w.label}</option>)}</select>
        </label>
        <Num label="Size" value={s.size} unit="px" min={6} max={2000} onCommit={v => put({ size: v }, 'Resize')} />
        <label className="ed-color"><span className="tiny faint">Colour</span><ColorInput value={s.color} label="Text colour" onCommit={c => put({ color: c })} /></label>
      </div>
      <div className="ed-row2">
        <span className="ed-sub">Line up</span>
        <div className="segmented" role="group" aria-label="Line up the lines">
          {(['left', 'center', 'right'] as const).map(a => <button key={a} aria-pressed={s.align === a} onClick={() => put({ align: a })}>{{ left: 'Left', center: 'Centre', right: 'Right' }[a]}</button>)}
        </div>
      </div>
      <div className="ed-grid4">
        <Num label="Line height" value={Math.round(s.line * 100)} unit="%" min={70} max={300} onCommit={v => put({ line: v / 100 })} />
        <Num label="Letter spacing" value={s.tracking} unit="px" min={-50} max={400} decimals={1} step={0.5} onCommit={v => put({ tracking: v })} />
        <Num label="Wrap at" value={s.width} unit="px" min={0} max={16000} onCommit={v => put({ width: v })} />
      </div>
      <p className="tiny faint">Wrap at 0 keeps each line as you typed it.</p>
      <Toggle id="words-caps" title="Capitals" on={s.caps} onToggle={() => put({ caps: !s.caps })} />
      <Toggle id="words-bg" title="Tag behind it" hint="A rounded block of colour behind the words, like a price tag." on={!!s.bg}
        onToggle={() => put({ bg: s.bg ? undefined : { color: '#e8c27a', padX: Math.round(s.size * 0.4), padY: Math.round(s.size * 0.18), radius: Math.round(s.size) } })} />
      {s.bg && (
        <div className="ed-grid4">
          <label className="ed-color"><span className="tiny faint">Colour</span><ColorInput value={s.bg.color} label="Tag colour" onCommit={c => put({ bg: { ...s.bg!, color: c } })} /></label>
          <Num label="Space across" value={s.bg.padX} unit="px" min={0} max={1000} onCommit={v => put({ bg: { ...s.bg!, padX: v } })} />
          <Num label="Space down" value={s.bg.padY} unit="px" min={0} max={1000} onCommit={v => put({ bg: { ...s.bg!, padY: v } })} />
          <Num label="Corners" value={s.bg.radius} unit="px" min={0} max={2000} onCommit={v => put({ bg: { ...s.bg!, radius: v } })} />
        </div>
      )}
      <Toggle id="words-stroke" title="Outline" hint="A line round each letter, so it reads over busy pictures." on={!!s.stroke}
        onToggle={() => put({ stroke: s.stroke ? undefined : { width: Math.max(1, Math.round(s.size / 24)), color: '#000000' } })} />
      {s.stroke && (
        <div className="ed-grid4">
          <Num label="Width" value={s.stroke.width} unit="px" min={0.5} max={200} decimals={1} step={0.5} onCommit={v => put({ stroke: { ...s.stroke!, width: v } })} />
          <label className="ed-color"><span className="tiny faint">Colour</span><ColorInput value={s.stroke.color} label="Outline colour" onCommit={c => put({ stroke: { ...s.stroke!, color: c } })} /></label>
        </div>
      )}
    </div>
  )
}

function Colour({ spec: f, onSet }: { spec: FillSpec; onSet: (set: PiecePatch, label: string) => Promise<unknown> }) {
  const put = (change: Partial<FillSpec>) => onSet({ fill: { ...f, ...change } }, 'Recolour')
  return (
    <div className="ed-words">
      <div className="ed-grid4">
        <label className="ed-color"><span className="tiny faint">Colour</span><ColorInput value={f.color} label="Colour" onCommit={c => put({ color: c })} /></label>
        {f.color2 && <label className="ed-color"><span className="tiny faint">Fades to</span><ColorInput value={f.color2} label="Second colour" onCommit={c => put({ color2: c })} /></label>}
        {f.color2 && <Num label="Direction" value={f.angle} unit="°" min={-360} max={360} onCommit={v => put({ angle: v })} />}
      </div>
      <Toggle id="fill-grad" title="Gradient" hint="Fades from one colour to another." on={!!f.color2} onToggle={() => put({ color2: f.color2 ? undefined : '#14110f' })} />
    </div>
  )
}

function Feather({ piece: k, onSet }: { piece: Piece; onSet: (set: PiecePatch, label: string) => Promise<unknown> }) {
  const f = k.feather
  const max = Math.floor(Math.min(k.box.w, k.box.h) / 2)
  const all = f.l === f.r && f.r === f.t && f.t === f.b ? f.l : null
  const side = (s: keyof Edges, v: number) => onSet({ feather: { ...f, [s]: v } }, 'Soften the edges of')
  return (
    <div className="ed-feather">
      <Slider label="Soft edges" value={all ?? Math.max(f.l, f.r, f.t, f.b)} min={0} max={max} unit="px" note={all === null ? 'Each side differs' : undefined}
        onCommit={v => onSet({ feather: { l: v, r: v, t: v, b: v } }, 'Soften the edges of')} />
      <details>
        <summary className="tiny">Each side</summary>
        <div className="ed-grid4">
          <Num label="Left" value={f.l} unit="px" min={0} max={max} onCommit={v => side('l', v)} />
          <Num label="Right" value={f.r} unit="px" min={0} max={max} onCommit={v => side('r', v)} />
          <Num label="Top" value={f.t} unit="px" min={0} max={max} onCommit={v => side('t', v)} />
          <Num label="Bottom" value={f.b} unit="px" min={0} max={max} onCommit={v => side('b', v)} />
        </div>
      </details>
    </div>
  )
}

/** A number you can type, or step with the arrow keys (Shift for ten). */
export function Num({ label, value, unit, min = -1e6, max = 1e6, step = 1, decimals = 0, onCommit }: { label: string; value: number; unit?: string; min?: number; max?: number; step?: number; decimals?: number; onCommit: (v: number) => Promise<unknown> | void }) {
  const fmt = (n: number) => n.toFixed(decimals)
  const [text, setText] = useState(fmt(value))
  const [shown, setShown] = useState(value)
  if (shown !== value) { setShown(value); setText(fmt(value)) }
  const send = (v: number) => { const r = onCommit(v); if (r) r.then(ok => { if (!ok) setText(fmt(value)) }) }
  const commit = () => {
    const n = Number(text.replace(',', '.'))
    if (!Number.isFinite(n)) { setText(fmt(value)); return }
    const v = Math.max(min, Math.min(max, n))
    setText(fmt(v))
    if (Math.abs(v - value) > 1e-6) send(v)
  }
  return (
    <label className="ed-num">
      <span>{label}</span>
      <input inputMode="decimal" value={text} onChange={e => setText(e.target.value)} onBlur={commit}
        onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const d = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)
            const n = Math.max(min, Math.min(max, (Number(text) || 0) + d))
            setText(fmt(n)); send(n)
          }
        }} />
      {unit && <span className="unit">{unit}</span>}
    </label>
  )
}

/** A slider that saves when you let go (one undo step), with the value shown beside it. */
export function Slider({ label, value, min, max, unit, note, onCommit }: { label: string; value: number; min: number; max: number; unit: string; note?: string; onCommit: (v: number) => void }) {
  const [v, setV] = useState(value)
  const [shown, setShown] = useState(value)
  // Letting go and then leaving the slider would save twice before the saved value comes back.
  const sent = useRef({ v: value, at: 0 })
  if (shown !== value) { setShown(value); setV(value) }
  const done = () => {
    if (v === value || (sent.current.v === v && performance.now() - sent.current.at < 2000)) return
    sent.current = { v, at: performance.now() }
    onCommit(v)
  }
  return (
    <label className="ed-slider">
      <span className="ed-slider-top"><span>{label}</span><span className="num faint">{note ?? `${v}${unit === '%' ? '%' : ` ${unit}`}`}</span></span>
      <input type="range" min={min} max={Math.max(min + 1, max)} value={Math.min(Math.max(v, min), Math.max(min + 1, max))} onChange={e => setV(Number(e.target.value))}
        onPointerUp={done} onKeyUp={done} onBlur={done} />
    </label>
  )
}

/** A colour picker that saves once, when the picker closes (not on every move inside it). */
export function ColorInput({ value, label, onCommit }: { value: string; label: string; onCommit: (c: string) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const commit = useRef(onCommit)
  useEffect(() => { commit.current = onCommit }, [onCommit])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const done = () => { if (el.value.toLowerCase() !== value.toLowerCase()) commit.current(el.value) }
    el.addEventListener('change', done)
    return () => el.removeEventListener('change', done)
  }, [value])
  const brand = useContext(BrandColors)
  const swatches = brand.filter(c => c.toLowerCase() !== value.toLowerCase()).slice(0, 6)
  return (
    <span className="ed-colorpick">
      <input ref={ref} key={value} type="color" defaultValue={value} aria-label={label} />
      {swatches.map(c => <button key={c} type="button" className="ed-swatch" style={{ background: c }} aria-label={`${label}: brand colour ${c}`} onClick={() => commit.current(c)} />)}
    </span>
  )
}
