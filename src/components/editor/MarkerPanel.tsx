'use client'
import { useState } from 'react'
import { projectLength, timecode, type Project } from '@/lib/editor/model'
import { MARKER_COLORS, MARKER_NAME_MAX, nearMarker, parseTime, type Marker, type MarkerColor } from '@/lib/editor/marks'
import { Icon } from '../Icon'
import { onRovingKeys, rovingTab } from '../roving'

const COLOR_NAMES: Record<MarkerColor, string> = { yellow: 'Yellow', red: 'Red', green: 'Green', blue: 'Blue', purple: 'Purple' }

/** A selected marker: its name, colour and time, and the way to the ones either side. */
export function MarkerPanel({ project, marker: m, onSet, onRemove, onPick, onSeek, onDone }: {
  project: Project
  marker: Marker
  onSet: (set: { t?: number; name?: string; color?: MarkerColor }) => Promise<unknown>
  onRemove: () => void
  onPick: (m: Marker) => void
  onSeek: (t: number) => void
  onDone: () => void
}) {
  const fps = project.canvas.fps
  const prev = nearMarker(project.markers, m.t, -1, fps)
  const next = nearMarker(project.markers, m.t, 1, fps)
  const index = (project.markers ?? []).findIndex(x => x.id === m.id)
  return (
    <div className="ed-panel">
      <div className="ed-panel-head">
        <div className="ed-panel-title">
          <span className="tiny faint">Marker {index + 1} of {project.markers?.length ?? 1}</span>
          <h3>{m.name}</h3>
        </div>
        <button className="quiet" onClick={onDone}>Done</button>
      </div>
      <NameInput key={`${m.id}:${m.name}`} name={m.name} onSave={name => onSet({ name })} />
      <fieldset className="ed-mark-colors">
        <legend className="ed-sub">Colour</legend>
        <div role="radiogroup" aria-label="Colour" onKeyDown={onRovingKeys}>
          {MARKER_COLORS.map(c => (
            <button key={c} role="radio" aria-checked={m.color === c} tabIndex={rovingTab(m.color === c)} className={`ed-dot-pick ${c}`} onClick={() => { if (c !== m.color) onSet({ color: c }) }} aria-label={COLOR_NAMES[c]} title={COLOR_NAMES[c]} />
          ))}
        </div>
      </fieldset>
      <TimeInput key={`${m.id}:${m.t}`} t={m.t} fps={fps} max={projectLength(project)} onSave={t => onSet({ t })} />
      <div className="ed-panel-row">
        <button className="secondary" onClick={() => prev && onPick(prev)} disabled={!prev} title="Previous marker ([)"><Icon name="left" />Previous</button>
        <button className="secondary" onClick={() => next && onPick(next)} disabled={!next} title="Next marker (])">Next<Icon name="chevron" /></button>
      </div>
      <div className="ed-panel-row">
        <button className="secondary" onClick={() => onSeek(m.t)}>Go to it</button>
        <button className="danger" onClick={onRemove}><Icon name="trash" />Delete</button>
      </div>
    </div>
  )
}

function NameInput({ name, onSave }: { name: string; onSave: (name: string) => Promise<unknown> }) {
  const [value, setValue] = useState(name)
  const save = () => {
    const v = value.replace(/\s+/g, ' ').trim()
    if (v && v !== name) onSave(v).then(r => { if (!r) setValue(name) })
    else setValue(name)
  }
  return (
    <label className="ed-field">
      <span>Name</span>
      <input value={value} maxLength={MARKER_NAME_MAX} onChange={e => setValue(e.target.value)} onBlur={save}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setValue(name); setTimeout(() => (e.target as HTMLInputElement).blur()) } }} />
    </label>
  )
}

/** A time you can type in any common form (1:02:03, 62.5, 1:02.15). */
export function TimeInput({ t, fps, max, onSave, label = 'At' }: { t: number; fps: number; max: number; onSave: (t: number) => Promise<unknown>; label?: string }) {
  const [text, setText] = useState(timecode(t, fps))
  const [bad, setBad] = useState(false)
  const commit = () => {
    const v = parseTime(text, fps)
    if (v === null) { setBad(true); return }
    const clamped = Math.max(0, Math.min(max, v))
    setBad(false)
    setText(timecode(clamped, fps))
    if (Math.abs(clamped - t) > 1e-6) onSave(clamped).then(r => { if (!r) setText(timecode(t, fps)) })
  }
  return (
    <label className="ed-field">
      <span>{label}</span>
      <input className="num" inputMode="decimal" value={text} aria-invalid={bad || undefined} aria-describedby={bad ? 'ed-time-bad' : undefined}
        onChange={e => { setText(e.target.value); setBad(false) }} onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setText(timecode(t, fps)); setBad(false) } }} />
      {bad && <span id="ed-time-bad" className="tiny ed-bad">Type a time like 1:02:03 or 75.5</span>}
    </label>
  )
}
