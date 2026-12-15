import { shown } from '@/lib/client/compose'
import type { Field } from '@/lib/types'
import { Icon } from '../Icon'
import { FieldControl, optionLabel } from './FieldControl'
import { useMediaInput } from './MediaSlot'

/** One kind of picture the prompt can carry (start frame, references, end frame, layout guide). */
export type AttachSlot = { id: string; label: string; short: string; hint: string; multiple: boolean; max: number }

type SlotChange = { urls: string[]; update: (fn: (prev: string[]) => string[]) => void; onBusy: (delta: number) => void }

/** A row in the prompt box's Add tray: tap to upload, or pick from the library. */
export function AttachRow({ slot, urls, update, onBusy }: { slot: AttachSlot } & SlotChange) {
  const m = useMediaInput({ label: slot.label, kind: 'image', urls, onChange: next => update(() => next), update, onBusy, multiple: slot.multiple, max: slot.max, showCast: true })
  const full = m.room === 0
  return (
    <div className="attach-row">
      <button className="attach-main" onClick={() => { if (!full) m.openFile() }} aria-disabled={full}>
        <span className="attach-icon" aria-hidden="true">{m.uploading ? <span className="spinner" /> : <Icon name="plus" />}</span>
        <span className="attach-text">
          <strong>{slot.label}</strong>
          <span>{full ? `Full. Remove one to add another.` : !slot.multiple && urls.length ? 'Added. Tap to replace it.' : slot.hint}</span>
        </span>
      </button>
      {m.canLibrary && !full && <button className="quiet attach-lib" onClick={m.openLibrary}>Library</button>}
      {m.ui}
    </div>
  )
}

/** Drops on the prompt box go to its main picture slot. */
export function usePromptDrop(slot: AttachSlot | undefined, { urls, update, onBusy }: SlotChange) {
  return useMediaInput({ label: slot?.label ?? 'Image', kind: 'image', urls, onChange: next => update(() => next), update, onBusy, multiple: slot?.multiple, max: slot?.max ?? 1, showCast: true })
}

/**
 * A shot setting as a small pill: a choice opens the system menu, an on/off is one tap. Anything that
 * needs more room (a slider, a number) falls back to the full control.
 */
export function ShapePill({ field, values, onChange, label }: { field: Field; values: Record<string, unknown>; onChange: (name: string, value: unknown) => void; label: string }) {
  const value = shown(field, values)
  if (field.kind === 'boolean') {
    return (
      <button className="pill" aria-pressed={!!value} onClick={() => onChange(field.name, !value)}>
        <span className="k">{label}</span>{value ? 'On' : 'Off'}
      </button>
    )
  }
  if (field.kind === 'enum' && field.options) {
    return (
      <label className="pill">
        <span className="k">{label}</span>
        <span className="v">{value === undefined || value === null || value === '' ? 'Default' : optionLabel(field, value as string)}</span>
        <Icon name="down" />
        <select aria-label={label} value={value === undefined || value === null ? '' : String(value)} onChange={e => onChange(field.name, e.target.value === '' ? undefined : e.target.value)}>
          {(field.nullable || value === undefined || value === null) && <option value="">Default</option>}
          {field.options.map(o => <option key={String(o)} value={String(o)}>{optionLabel(field, o)}</option>)}
        </select>
      </label>
    )
  }
  if (field.role === 'count' && field.min !== undefined && field.max !== undefined) {
    const v = typeof value === 'number' ? value : Number(value ?? field.min)
    return (
      <span className="pill stepper-pill" role="group" aria-label={label}>
        <button onClick={() => onChange(field.name, Math.max(field.min!, v - 1))} aria-label="Fewer" disabled={v <= field.min}>−</button>
        <span className="v num">{v} {v === 1 ? 'image' : 'images'}</span>
        <button onClick={() => onChange(field.name, Math.min(field.max!, v + 1))} aria-label="More" disabled={v >= field.max}>+</button>
      </span>
    )
  }
  return <div className="pill-wide"><FieldControl field={field} values={values} onChange={onChange} compactLabel={label} /></div>
}
