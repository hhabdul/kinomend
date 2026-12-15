'use client'
import { useEffect, useRef } from 'react'
import type { Project } from '@/lib/editor/model'
import { FONTS, type Brand } from '@/lib/editor/pieces'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { ColorInput, Num, Toggle } from './PiecePanel'

export const SIZES: { label: string; w: number; h: number }[] = [
  { label: 'Landscape 1920 × 1080', w: 1920, h: 1080 },
  { label: 'Vertical 1080 × 1920', w: 1080, h: 1920 },
  { label: 'Square 1080 × 1080', w: 1080, h: 1080 },
  { label: 'LED wall 3840 × 1160', w: 3840, h: 1160 },
  { label: 'LED wall 2080 × 624', w: 2080, h: 624 },
]
const RATES = [24, 25, 30, 60]

export type CanvasChange = { width?: number; height?: number; fps?: number; background?: string; wall?: { across: number; down: number } | null }

/**
 * The project's frame and look, set once and rarely touched: size, frame rate, background, LED wall lines,
 * a copy at another size, and the brand. Kept out of the way of editing, one press from the header.
 */
export function ProjectSettings({ project, onClose, onCanvas, brand, onBrand, onSize, resizing }: {
  project: Project
  onClose: () => void
  onCanvas: (c: CanvasChange, label: string) => void
  brand: Brand
  onBrand: (change: Partial<Brand>) => void
  /** Makes a copy at another size. */
  onSize: (w: number, h: number) => void
  resizing: string | null
}) {
  const { width, height, fps } = project.canvas
  const first = project.clips[0]?.source
  const sizes = [...SIZES]
  if (first && !sizes.some(s => s.w === first.width - (first.width % 2) && s.h === first.height - (first.height % 2))) sizes.unshift({ label: `Like the first clip ${first.width - (first.width % 2)} × ${first.height - (first.height % 2)}`, w: first.width - (first.width % 2), h: first.height - (first.height % 2) })
  const current = sizes.find(s => s.w === width && s.h === height)
  const rates = RATES.includes(fps) ? RATES : [...RATES, fps].sort((a, b) => a - b)
  return (
    <Dialog title="Project settings" onClose={onClose} className="ed-settings">
      <div className="ed-settings-grid">
        <section className="ed-panel" aria-label="Frame">
          <div className="ed-grid4 ed-frame-row">
            <label className="ed-field"><span>Size</span>
              <select value={current ? `${current.w}x${current.h}` : 'custom'} onChange={e => {
                const s = sizes.find(x => `${x.w}x${x.h}` === e.target.value)
                if (s) onCanvas({ width: s.w, height: s.h }, `Size set to ${s.w} × ${s.h}`)
              }}>
                {!current && <option value="custom">{width} × {height}</option>}
                {sizes.map(s => <option key={`${s.w}x${s.h}`} value={`${s.w}x${s.h}`}>{s.label}</option>)}
              </select>
            </label>
            <label className="ed-field"><span>Frame rate</span>
              <select value={String(fps)} onChange={e => onCanvas({ fps: Number(e.target.value) }, `Frame rate set to ${e.target.value}`)}>
                {rates.map(r => <option key={r} value={r}>{r} fps</option>)}
              </select>
            </label>
          </div>
          <div className="ed-switch">
            <span><strong>Background</strong><span className="tiny faint">Shows where nothing else does, and as bars beside clips of another shape.</span></span>
            <span className="ed-color"><ColorInput value={project.background ?? '#000000'} label="Background colour" onCommit={c => onCanvas({ background: c }, 'Background changed')} /></span>
          </div>
          <div className="ed-wallset">
            <Toggle id="ed-wall" title="LED wall panels" hint="Shows where the screens meet, so nothing important sits on a seam. It isn’t in the export."
              on={!!project.wall} onToggle={() => onCanvas({ wall: project.wall ? null : guessWall(width, height) }, project.wall ? 'Panel lines hidden' : 'Panel lines shown')} />
            {project.wall && (
              <div className="ed-grid4">
                <Num label="Across" value={project.wall.across} min={1} max={24} onCommit={v => onCanvas({ wall: { ...project.wall!, across: v } }, 'Panels changed')} />
                <Num label="Down" value={project.wall.down} min={1} max={24} onCommit={v => onCanvas({ wall: { ...project.wall!, down: v } }, 'Panels changed')} />
              </div>
            )}
          </div>
          <div className="ed-sizes">
            <h3>Make another size</h3>
            <p className="tiny faint">A copy with everything moved to fit. This one stays as it is.</p>
            <div className="ed-chips">
              {SIZES.filter(s => s.w !== width || s.h !== height).map(s => (
                <button key={`${s.w}x${s.h}`} className="secondary" onClick={() => onSize(s.w, s.h)} disabled={!!resizing} aria-busy={resizing === `${s.w}x${s.h}`}>
                  {resizing === `${s.w}x${s.h}` ? <span className="spinner" /> : <Icon name="resize" />}<span className="num">{s.w} × {s.h}</span>
                </button>
              ))}
            </div>
          </div>
        </section>
        <section className="ed-brand" aria-label="Brand">
          <h3>Brand</h3>
          <p className="tiny faint">Offered beside every colour, and used for new words. Kept for all your projects.</p>
          <div className="ed-brand-colors">
            {brand.colors.map(c => (
              <span key={c} className="ed-brand-color">
                <span className="ed-swatch" style={{ background: c }} aria-hidden="true" />
                <span className="num tiny">{c}</span>
                <button className="icon-button" onClick={() => onBrand({ colors: brand.colors.filter(x => x !== c) })} aria-label={`Remove ${c} from the brand`} title="Remove"><Icon name="close" /></button>
              </span>
            ))}
            {brand.colors.length < 12 && <BrandAdd onAdd={c => { if (!brand.colors.includes(c)) onBrand({ colors: [...brand.colors, c] }) }} />}
          </div>
          <div className="ed-grid4">
            <label className="ed-field"><span>Headings</span>
              <select value={brand.heading} onChange={e => onBrand({ heading: e.target.value })}>{FONTS.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}</select>
            </label>
            <label className="ed-field"><span>Text</span>
              <select value={brand.body} onChange={e => onBrand({ body: e.target.value })}>{FONTS.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}</select>
            </label>
          </div>
        </section>
      </div>
      <div className="dialog-actions">
        <button className="primary" onClick={onClose}>Done</button>
      </div>
    </Dialog>
  )
}

/** A guess at the panel grid: roughly square panels. */
function guessWall(w: number, h: number) {
  const down = Math.max(1, Math.round(h / 500))
  return { across: Math.max(1, Math.round(w / (h / down))), down }
}

/** Adds a brand colour: pick it, and it's in. */
function BrandAdd({ onAdd }: { onAdd: (c: string) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const add = useRef(onAdd)
  useEffect(() => { add.current = onAdd }, [onAdd])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const done = () => add.current(el.value)
    el.addEventListener('change', done)
    return () => el.removeEventListener('change', done)
  }, [])
  return (
    <label className="ed-brand-add">
      <input ref={ref} type="color" defaultValue="#ffffff" aria-label="Add a brand colour" />
      <Icon name="plus" /><span>Add colour</span>
    </label>
  )
}
