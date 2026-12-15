'use client'
import { useEffect, useRef, useState } from 'react'
import type { Project } from '@/lib/editor/model'
import { layoutBoxes, LAYOUTS, onScreen, pieceName, savedBoxes, type Box, type Layout, type Piece, type SavedLayout } from '@/lib/editor/pieces'
import { editorApi } from '@/lib/client/editor'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { Num } from './PiecePanel'

/** Reading order: top to bottom, then left to right along a row. */
const reading = (a: Piece, b: Piece) => {
  const ay = a.box.y + a.box.h / 2
  const by = b.box.y + b.box.h / 2
  return Math.abs(ay - by) > Math.min(a.box.h, b.box.h) / 2 ? ay - by : a.box.x - b.box.x
}

/**
 * Lay pieces out in one go: split screens, a wide middle with sides, grids, picture in picture, or a
 * layout of your own. The pieces keep the order they have now, and stay free to move afterwards.
 */
export function LayoutDialog({ project, t, initial, onClose, onApply, onError }: {
  project: Project
  t: number
  /** The pieces to start with (the ones selected), else the ones on screen. */
  initial?: string[]
  onClose: () => void
  onApply: (ids: string[], layout: Layout | 'saved', gap: number, margin: number, boxes?: Box[]) => void
  onError: (m: string) => void
}) {
  const pieces = project.pieces ?? []
  const here = pieces.filter(k => onScreen(k, t)).map(k => k.id)
  const [ids, setIds] = useState<string[]>(initial?.length ? initial : here.length ? here : pieces.map(k => k.id))
  const [gap, setGap] = useState(24)
  const [margin, setMargin] = useState(0)
  const [saved, setSaved] = useState<SavedLayout[] | null>(null)
  const [naming, setNaming] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  // Set once a rename is saved or cancelled, so the blur that follows doesn't save it (again).
  const settled = useRef(false)
  const { width: W, height: H } = project.canvas
  const n = Math.max(1, ids.length)
  const chosen = pieces.filter(k => ids.includes(k.id)).sort(reading)

  useEffect(() => {
    let alive = true
    editorApi.layouts().then(l => { if (alive) setSaved(l) }).catch(() => { if (alive) setSaved([]) })
    return () => { alive = false }
  }, [])

  const save = async (name: string) => {
    setNaming(null)
    try {
      // As fractions of the frame, so it fits any size.
      const boxes = chosen.map(k => ({ x: k.box.x / W, y: k.box.y / H, w: k.box.w / W, h: k.box.h / H }))
      const l = await editorApi.saveLayout(name, boxes)
      setSaved(cur => [...(cur ?? []), l])
    } catch (e) { onError((e as Error).message) }
  }
  const rename = async (l: SavedLayout, name: string) => {
    if (settled.current) return
    settled.current = true
    setRenaming(null)
    if (!name || name === l.name) return
    try { const r = await editorApi.renameLayout(l.id, name); setSaved(cur => cur?.map(x => (x.id === l.id ? r : x)) ?? null) } catch (e) { onError((e as Error).message) }
  }
  const remove = async (l: SavedLayout) => {
    setSaved(cur => cur?.filter(x => x.id !== l.id) ?? null)
    try { await editorApi.removeLayout(l.id) } catch (e) { onError((e as Error).message); setSaved(cur => [...(cur ?? []), l]) }
  }

  const art = (boxes: Box[]) => (
    <span className="ed-layout-art" style={{ aspectRatio: `${W} / ${H}` }} aria-hidden="true">
      {boxes.map((b, i) => <span key={i} style={{ left: `${(b.x / W) * 100}%`, top: `${(b.y / H) * 100}%`, width: `${(b.w / W) * 100}%`, height: `${(b.h / H) * 100}%` }} />)}
    </span>
  )

  return (
    <Dialog title="Lay out pieces" onClose={onClose} className="wide">
      <div className="ed-layouts">
        {LAYOUTS.map(l => (
          <button key={l.id} className="ed-layout" disabled={!ids.length} onClick={() => onApply(ids, l.id, gap, margin)} aria-label={`${l.label}, for ${ids.length} ${ids.length === 1 ? 'piece' : 'pieces'}`}>
            {art(layoutBoxes(l.id, n, project.canvas, gap, margin))}
            <span className="ed-layout-name">{l.label}</span>
          </button>
        ))}
      </div>
      <div className="ed-grid4" style={{ marginTop: '1rem' }}>
        <Num label="Gap" value={gap} unit="px" min={0} max={400} onCommit={v => setGap(v)} />
        <Num label="Margin" value={margin} unit="px" min={0} max={400} onCommit={v => setMargin(v)} />
      </div>

      <h4 className="ed-sub">Yours</h4>
      {saved === null ? <div className="ed-layouts" aria-busy="true"><div className="ed-layout skeleton" /></div>
        : saved.length ? (
          <div className="ed-layouts">
            {saved.map(l => (
              <div key={l.id} className="ed-layout ed-layout-own">
                <button className="ed-layout-use" disabled={!ids.length} onClick={() => onApply(chosen.map(k => k.id), 'saved', gap, margin, l.boxes)} aria-label={`Use ${l.name}, ${l.boxes.length} places`}>
                  {art(savedBoxes(l.boxes, project.canvas))}
                  {renaming?.id !== l.id && <span className="ed-layout-name">{l.name} <span className="faint num">{l.boxes.length}</span></span>}
                </button>
                {renaming?.id === l.id && (
                  <form className="ed-save-layout" onSubmit={e => { e.preventDefault(); rename(l, renaming.name.trim()) }}>
                    <input autoFocus onFocus={e => e.currentTarget.select()} value={renaming.name} maxLength={60} aria-label="Layout name" onChange={e => setRenaming({ id: l.id, name: e.target.value })}
                      onBlur={() => rename(l, renaming.name.trim())} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); settled.current = true; setRenaming(null) } }} />
                  </form>
                )}
                <span className="ed-layout-tools">
                  <button className="icon-button" onClick={() => { settled.current = false; setRenaming({ id: l.id, name: l.name }) }} aria-label={`Rename ${l.name}`} title="Rename"><Icon name="edit" /></button>
                  <button className="icon-button" onClick={() => remove(l)} aria-label={`Delete ${l.name}`} title="Delete"><Icon name="trash" /></button>
                </span>
              </div>
            ))}
          </div>
        ) : <p className="tiny faint">Put pieces where you like, then save their places here to use again on any project, at any size.</p>}
      {naming !== null ? (
        <form className="ed-save-layout" onSubmit={e => { e.preventDefault(); if (naming.trim()) save(naming.trim()) }}>
          <input autoFocus value={naming} maxLength={60} onChange={e => setNaming(e.target.value)} aria-label="Layout name" placeholder="Menu with two sides" />
          <button className="primary" type="submit" disabled={!naming.trim()}>Save</button>
          <button className="quiet" type="button" onClick={() => setNaming(null)}>Cancel</button>
        </form>
      ) : (
        <button className="secondary ed-wide-button" disabled={!chosen.length} onClick={() => setNaming('')}><Icon name="plus" />Save these places as a layout</button>
      )}

      <fieldset className="ed-pick-pieces">
        <legend className="ed-sub">Pieces to lay out</legend>
        {pieces.length ? [...pieces].reverse().map(k => (
          <label key={k.id} className="ed-check">
            <input type="checkbox" checked={ids.includes(k.id)} onChange={e => setIds(cur => e.target.checked ? [...cur, k.id] : cur.filter(x => x !== k.id))} />
            <span>{pieceName(k)}</span>
            <span className="tiny faint num">{k.start.toFixed(1)} to {(k.start + k.length).toFixed(1)} s</span>
          </label>
        )) : <p className="tiny faint">Add a video or picture on top first.</p>}
      </fieldset>
      <p className="tiny faint">They keep their order. You can still move each one afterwards, and Undo puts them back.</p>
    </Dialog>
  )
}
