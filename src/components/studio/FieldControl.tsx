'use client'
import { shown } from '@/lib/client/compose'
import type { Field } from '@/lib/types'

const LABELS: Record<string, string> = {
  square_hd: 'Square HD', square: 'Square', portrait_4_3: 'Portrait 3:4', portrait_16_9: 'Portrait 9:16',
  landscape_4_3: 'Landscape 4:3', landscape_16_9: 'Landscape 16:9', auto: 'Auto', adaptive: 'Auto',
  // File formats are written in capitals ("Png" read as a typo).
  png: 'PNG', jpeg: 'JPEG', jpg: 'JPG', webp: 'WebP', gif: 'GIF', mp4: 'MP4', mov: 'MOV', webm: 'WebM', mp3: 'MP3', wav: 'WAV', flac: 'FLAC', aac: 'AAC', opus: 'Opus', pcm: 'PCM',
}

export function optionLabel(field: Field, o: string | number): string {
  const s = String(o)
  if (LABELS[s]) return LABELS[s]
  if (field.role === 'duration' && /^\d+(\.\d+)?s?$/.test(s)) return `${parseFloat(s)}s`
  if (/^\d+P$/.test(s)) return s.toLowerCase()
  return s.length > 1 && /^[a-z]/.test(s) && !/^\d/.test(s) && !s.includes(':') && !/^\d+k$/i.test(s) ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : s
}

/** One schema field, drawn with the simplest control that fits it. */
export function FieldControl({ field, values, onChange, compactLabel }: { field: Field; values: Record<string, unknown>; onChange: (name: string, value: unknown) => void; compactLabel?: string }) {
  const value = shown(field, values)
  const label = compactLabel ?? field.label
  const id = `f-${field.name}`
  const desc = field.role === 'advanced' && field.description ? <span className="desc">{field.description}</span> : null

  if (field.kind === 'boolean') {
    return (
      <div className="control toggle wide">
        <span className="group-title" style={{ display: 'grid', gap: '.1rem' }}>{label}{desc}</span>
        <button className="switch" role="switch" aria-checked={!!value} aria-label={label} onClick={() => onChange(field.name, !value)} />
      </div>
    )
  }

  if (field.kind === 'enum' && field.options) {
    const opts = field.options
    const short = opts.length <= 5 && opts.every(o => optionLabel(field, o).length <= 9)
    return (
      <div className={`control${short && opts.length > 3 ? ' wide' : ''}`}>
        <label className="field-label" htmlFor={id}>{label}</label>
        {short ? (
          <div className="segmented" role="group" aria-label={label} id={id}>
            {opts.map(o => <button key={String(o)} aria-pressed={String(value) === String(o)} onClick={() => onChange(field.name, o)}>{optionLabel(field, o)}</button>)}
          </div>
        ) : (
          <select id={id} value={value === undefined || value === null ? '' : String(value)} onChange={e => onChange(field.name, e.target.value === '' ? undefined : e.target.value)}>
            {(field.nullable || value === undefined || value === null) && <option value="">Default</option>}
            {opts.map(o => <option key={String(o)} value={String(o)}>{optionLabel(field, o)}</option>)}
          </select>
        )}
        {desc}
      </div>
    )
  }

  if ((field.kind === 'integer' || field.kind === 'number') && field.min !== undefined && field.max !== undefined && field.max - field.min <= 200) {
    const step = field.kind === 'integer' ? 1 : (field.max - field.min) / 100
    const v = typeof value === 'number' ? value : Number(value ?? field.min)
    if (field.role === 'count') {
      return (
        <div className="control">
          <span className="field-label">{label}</span>
          <div className="stepper" role="group" aria-label={label}>
            <button onClick={() => onChange(field.name, Math.max(field.min!, v - 1))} aria-label="Fewer">−</button>
            <output>{v}</output>
            <button onClick={() => onChange(field.name, Math.min(field.max!, v + 1))} aria-label="More">+</button>
          </div>
        </div>
      )
    }
    return (
      <div className="control wide">
        <label className="field-label" htmlFor={id}>{label}</label>
        <div className="range">
          <input id={id} type="range" min={field.min} max={field.max} step={step} value={v} onChange={e => onChange(field.name, Number(e.target.value))} />
          <output>{field.role === 'duration' ? `${v}s` : Number.isInteger(v) ? v : v.toFixed(2)}</output>
        </div>
        {desc}
      </div>
    )
  }

  if (field.kind === 'integer' || field.kind === 'number') {
    return (
      <div className="control">
        <label className="field-label" htmlFor={id}>{label}</label>
        <input id={id} type="number" inputMode="decimal" min={field.min} max={field.max} placeholder={field.default !== undefined && field.default !== null ? String(field.default) : field.role === 'seed' ? 'Random' : ''} value={values[field.name] === undefined ? '' : String(values[field.name])} onChange={e => onChange(field.name, e.target.value === '' ? undefined : e.target.value)} />
        {desc}
      </div>
    )
  }

  if (field.kind === 'json') {
    const text = typeof values[field.name] === 'string' ? values[field.name] as string : values[field.name] !== undefined ? JSON.stringify(values[field.name]) : ''
    return (
      <div className="control wide">
        <label className="field-label" htmlFor={id}>{label}<span className="faint">JSON</span></label>
        <textarea id={id} className="json-input" placeholder={field.default !== undefined ? JSON.stringify(field.default) : ''} value={text} onChange={e => onChange(field.name, e.target.value || undefined)} />
        {desc}
      </div>
    )
  }

  return (
    <div className="control wide">
      <label className="field-label" htmlFor={id}>{label}</label>
      {field.kind === 'textarea'
        ? <textarea id={id} rows={2} placeholder={typeof field.default === 'string' ? field.default : ''} value={String(values[field.name] ?? '')} onChange={e => onChange(field.name, e.target.value || undefined)} />
        : <input id={id} placeholder={typeof field.default === 'string' ? field.default : ''} value={String(values[field.name] ?? '')} onChange={e => onChange(field.name, e.target.value || undefined)} />}
      {desc}
    </div>
  )
}
