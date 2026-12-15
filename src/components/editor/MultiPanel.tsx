'use client'
import { useState } from 'react'
import type { Project } from '@/lib/editor/model'
import { ALIGNS, pieceName, PRESETS, type AlignHow, type Piece, type Preset } from '@/lib/editor/pieces'
import { Icon } from '../Icon'
import { Num } from './PiecePanel'

/** The presets that read well one after another. */
const REVEALS: Preset[] = ['pop', 'price-pop', 'wipe', 'slide-up', 'fade', 'slide-left']

/**
 * Several pieces at once: line them up, space them evenly, group them so they move together, bring
 * them in one after another, lay them out or delete them.
 */
export function MultiPanel({ project, ids, onAlign, onGroup, onUngroup, onReveal, onLayout, onLock, onRemove, onPick, onDone }: {
  project: Project
  ids: string[]
  onAlign: (how: AlignHow) => void
  onGroup: () => void
  onUngroup: () => void
  onReveal: (preset: Preset, step: number) => void
  onLayout: () => void
  onLock: (locked: boolean) => void
  onRemove: () => void
  /** Edit just this one. */
  onPick: (k: Piece) => void
  onDone: () => void
}) {
  const all = project.pieces ?? []
  const picked = all.filter(k => ids.includes(k.id))
  const group = picked[0]?.group
  const grouped = !!group && picked.every(k => k.group === group) && all.filter(k => k.group === group).length === picked.length
  const locked = picked.every(k => k.locked)
  const [preset, setPreset] = useState<Preset>('pop')
  const [step, setStep] = useState(0.3)
  return (
    <div className="ed-panel">
      <div className="ed-panel-head">
        <div className="ed-panel-title">
          <span className="tiny faint">{grouped ? 'Group' : 'Selected together'}</span>
          <h3>{picked.length} pieces</h3>
        </div>
        <button className="quiet" onClick={onDone}>Done</button>
      </div>
      <p className="tiny faint">Drag any of them on the preview and they all move. Shift-click a piece to add it or take it out.</p>

      <h4 className="ed-sub">Line up</h4>
      <div className="ed-aligns" role="group" aria-label="Line up">
        {ALIGNS.map(a => (
          <button key={a.id} className="icon-button" onClick={() => onAlign(a.id)} disabled={(a.id === 'across' || a.id === 'down') && picked.length < 3}
            aria-label={a.label} title={(a.id === 'across' || a.id === 'down') && picked.length < 3 ? 'Pick three or more to space them evenly' : a.label}>
            <Icon name={a.icon} />
          </button>
        ))}
      </div>

      <div className="ed-panel-row">
        {grouped
          ? <button className="secondary" onClick={onUngroup}><Icon name="group" />Ungroup</button>
          : <button className="secondary" onClick={onGroup}><Icon name="group" />Group</button>}
        <button className="secondary" onClick={onLayout}><Icon name="layers" />Lay out</button>
      </div>

      <h4 className="ed-sub">Bring them in one after another</h4>
      <div className="ed-reveal">
        <label className="ed-field">
          <span>Motion</span>
          <select value={preset} onChange={e => setPreset(e.target.value as Preset)}>
            {REVEALS.map(id => <option key={id} value={id}>{PRESETS.find(x => x.id === id)!.label}</option>)}
          </select>
        </label>
        <Num label="Gap" value={step} unit="s" min={0.05} max={3} step={0.05} decimals={2} onCommit={v => setStep(v)} />
      </div>
      <button className="secondary ed-wide-button" onClick={() => onReveal(preset, step)}><Icon name="sparkle" />Reveal in order</button>
      <p className="tiny faint">In reading order: the top row first, left to right.</p>

      <h4 className="ed-sub">Pieces</h4>
      <ul className="ed-multi-list">
        {[...picked].reverse().map(k => (
          <li key={k.id}>
            <button onClick={() => onPick(k)} aria-label={`Edit just ${pieceName(k)}`}>
              <span className="name">{pieceName(k)}</span>
              {k.locked && <Icon name="lock" />}
              <span className="tiny faint">Edit</span>
            </button>
          </li>
        ))}
      </ul>

      <div className="ed-panel-row">
        <button className="secondary" onClick={() => onLock(!locked)} aria-pressed={locked}><Icon name="lock" />{locked ? 'Unlock all' : 'Lock all'}</button>
        <button className="danger" onClick={onRemove}><Icon name="trash" />Delete {picked.length}</button>
      </div>
    </div>
  )
}
