'use client'
import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import type { PiecePatch, Project } from '@/lib/editor/model'
import { bounds, contentRect, hits, onScreen, pieceName, poseAt, setKey, type Box, type Piece, type Pose } from '@/lib/editor/pieces'
import { useClock, type Clock } from '@/lib/client/editor'

type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
/** How close (screen pixels) an edge has to come to a guide to snap to it. */
const SNAP = 7
type Guide = { axis: 'x' | 'y'; at: number }

/**
 * Editing pieces on the preview: tap one to select it (the top one wins), drag to move it anywhere,
 * corners to resize (keeping its shape; Shift frees it), edges to stretch, the round handle to turn it
 * (Shift for 15° steps), double-click to move the picture inside its box. Edges and centres snap to the
 * frame and to other pieces, with guide lines; hold ⌘ to place freely. Two fingers pinch and twist.
 * Arrow keys nudge (Shift for 10 px). A piece with motion gets a key at the playhead instead of moving
 * the whole thing.
 */
const NONE: string[] = []

export type PieceChange = { id: string; set: PiecePatch }

export function PieceLayer({ project, clock, selected, also = NONE, onSelect, onToggle, onDraft, onCommit, reframe, onReframe }: {
  project: Project
  clock: Clock
  selected: string | null
  /** The other pieces selected with it (picked with Shift, or in its group): they move together. */
  also?: string[]
  onSelect: (id: string | null) => void
  /** Shift-click: adds a piece to the selection, or takes it out. */
  onToggle: (id: string) => void
  /** The changes being dragged (or null), for the preview. */
  onDraft: (d: PieceChange[] | null) => void
  /** Saved as one step. */
  onCommit: (changes: PieceChange[], label: string) => void
  reframe: boolean
  onReframe: (on: boolean) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const [k, setK] = useState(0)
  const [guides, setGuides] = useState<Guide[]>([])
  const { t } = useClock(clock)
  const W = project.canvas.width
  const H = project.canvas.height
  const fps = project.canvas.fps
  const pieces = project.pieces ?? []
  const sel = pieces.find(x => x.id === selected) ?? null
  const others = pieces.filter(x => also.includes(x.id) && x.id !== selected)
  const visible = (x: Piece) => onScreen(x, t) || (t >= x.start && t <= x.start + x.length + 1e-6 && !x.hidden)

  useEffect(() => {
    const el = root.current
    if (!el) return
    const ro = new ResizeObserver(() => setK(el.clientWidth / W))
    ro.observe(el)
    setK(el.clientWidth / W)
    return () => ro.disconnect()
  }, [W])

  // Nudges with the keyboard are saved as one step once you stop.
  const nudge = useRef<{ timer: number } | null>(null)
  useEffect(() => () => { if (nudge.current) clearTimeout(nudge.current.timer) }, [])

  const toCanvas = (e: { clientX: number; clientY: number }) => {
    const r = root.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k }
  }

  /** The guides a moving piece can snap to: the frame's edges and middle, and the other pieces on screen. */
  const guideLines = (except: string[]) => {
    const xs = [0, W / 2, W]
    const ys = [0, H / 2, H]
    for (const o of pieces) {
      if (except.includes(o.id) || !visible(o)) continue
      const b = bounds(o.box, poseAt(o, t - o.start))
      xs.push(b.x, b.x + b.w / 2, b.x + b.w)
      ys.push(b.y, b.y + b.h / 2, b.y + b.h)
    }
    return { xs, ys }
  }
  const snapAxis = (edges: number[], lines: number[]) => {
    let best: { d: number; at: number } | null = null
    for (const e of edges) for (const l of lines) { const d = l - e; if (Math.abs(d) * k <= SNAP && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: l } }
    return best
  }

  /** A move of the whole piece: its box, or (with motion) the key at the playhead. */
  const movedBy = (p: Piece, pose: Pose, dx: number, dy: number): PiecePatch => p.keys?.length
    ? { keys: setKey(p, t - p.start, { dx: pose.dx + dx, dy: pose.dy + dy }, fps) }
    : { box: { ...p.box, x: Math.round(p.box.x + dx), y: Math.round(p.box.y + dy) } }

  const pointers = useRef(new Map<number, { x: number; y: number }>())

  const down = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const at = toCanvas(e)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const handle = (e.target as HTMLElement).dataset.handle as Handle | 'rotate' | undefined
    // Two fingers on a selected piece: pinch to size, twist to turn.
    if (pointers.current.size === 2 && sel) { gesture(sel); return }
    // Locked pieces let clicks through to what's under them.
    const target = handle && sel ? sel : [...pieces].reverse().find(x => !x.locked && visible(x) && hits(x.box, poseAt(x, t - x.start), at.x, at.y)) ?? null
    if (!target) { if (!e.shiftKey) { onSelect(null); onReframe(false) } return }
    if (e.shiftKey && !handle) { onToggle(target.id); return }
    const together = target.id === selected || also.includes(target.id)
    if (!together) { onSelect(target.id); onReframe(false) }
    // Everything picked with it moves with it (a group comes along even when it was just picked).
    const crew = together ? [sel, ...others].filter((x): x is Piece => !!x && x.id !== target.id) : pieces.filter(x => x.id !== target.id && !!target.group && x.group === target.group)
    root.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
    e.preventDefault()
    const el = e.currentTarget
    try { el.setPointerCapture(e.pointerId) } catch { /* already gone */ }
    clock.play(false)
    const p = target
    const pose = poseAt(p, t - p.start)
    const x0 = e.clientX
    const y0 = e.clientY
    const lines = guideLines([p.id, ...crew.map(x => x.id)])
    let set: PiecePatch | null = null
    let label = 'Move'
    const cos = Math.cos((pose.rotation * Math.PI) / 180)
    const sin = Math.sin((pose.rotation * Math.PI) / 180)
    const cx = p.box.x + p.box.w / 2 + pose.dx
    const cy = p.box.y + p.box.h / 2 + pose.dy
    const a0 = Math.atan2(at.y - cy, at.x - cx)

    const move = (ev: PointerEvent) => {
      if (pointers.current.has(ev.pointerId)) pointers.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
      if (pointers.current.size > 1) return
      let dx = (ev.clientX - x0) / k
      let dy = (ev.clientY - y0) / k
      if (!set && Math.hypot(dx, dy) * k < 3) return
      const free = ev.metaKey || ev.ctrlKey
      const shown: Guide[] = []
      if (reframe && p.id === selected && !handle) {
        // Move the picture inside its box.
        label = 'Reframe'
        const lx = (dx * cos + dy * sin) / pose.scale
        const ly = (-dx * sin + dy * cos) / pose.scale
        const c = contentRect(p)
        const fx = p.box.w - c.w
        const fy = p.box.h - c.h
        set = { focus: { x: fx ? clamp01((c.x + lx) / fx) : 0.5, y: fy ? clamp01((c.y + ly) / fy) : 0.5 } }
      } else if (handle === 'rotate') {
        label = 'Turn'
        const pt = toCanvas(ev)
        const a1 = Math.atan2(pt.y - cy, pt.x - cx)
        let r = pose.rotation + ((a1 - a0) * 180) / Math.PI
        if (ev.shiftKey) r = Math.round(r / 15) * 15
        r = Math.round(((r + 540) % 360) - 180)
        set = p.keys?.length ? { keys: setKey(p, t - p.start, { rotation: r }, fps) } : { rotation: r }
      } else if (handle) {
        label = 'Resize'
        const lx = (dx * cos + dy * sin) / pose.scale
        const ly = (-dx * sin + dy * cos) / pose.scale
        const sx = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0
        const sy = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0
        let w = p.box.w + sx * lx
        let h = p.box.h + sy * ly
        // A corner keeps the shape unless Shift is held.
        if (sx && sy && !ev.shiftKey) {
          const f = Math.max(w / p.box.w, h / p.box.h)
          w = p.box.w * f
          h = p.box.h * f
        }
        // Upright and unscaled, the moving edges snap too.
        if (!free && Math.abs(pose.rotation) < 0.01 && Math.abs(pose.scale - 1) < 0.001 && !(sx && sy && !ev.shiftKey)) {
          const left = p.box.x + pose.dx
          const top = p.box.y + pose.dy
          if (sx) { const edge = sx > 0 ? left + w : left + p.box.w - w; const s = snapAxis([edge], lines.xs); if (s) { w += sx * s.d; shown.push({ axis: 'x', at: s.at }) } }
          if (sy) { const edge = sy > 0 ? top + h : top + p.box.h - h; const s = snapAxis([edge], lines.ys); if (s) { h += sy * s.d; shown.push({ axis: 'y', at: s.at }) } }
        }
        w = Math.max(16, w)
        h = Math.max(16, h)
        // The opposite side stays put.
        const ox = (sx * (w - p.box.w)) / 2
        const oy = (sy * (h - p.box.h)) / 2
        const ccx = p.box.x + p.box.w / 2 + (ox * cos - oy * sin) * pose.scale
        const ccy = p.box.y + p.box.h / 2 + (ox * sin + oy * cos) * pose.scale
        set = { box: { x: Math.round(ccx - w / 2), y: Math.round(ccy - h / 2), w: Math.round(w), h: Math.round(h) } }
      } else {
        // Move, snapping the edges and middle of what you see.
        if (!free) {
          const b = bounds(p.box, pose)
          const sx = snapAxis([b.x + dx, b.x + b.w / 2 + dx, b.x + b.w + dx], lines.xs)
          const sy = snapAxis([b.y + dy, b.y + b.h / 2 + dy, b.y + b.h + dy], lines.ys)
          if (sx) { dx += sx.d; shown.push({ axis: 'x', at: sx.at }) }
          if (sy) { dy += sy.d; shown.push({ axis: 'y', at: sy.at }) }
        }
        set = movedBy(p, pose, dx, dy)
        moved = crew.map(c => ({ id: c.id, set: movedBy(c, poseAt(c, t - c.start), dx, dy) }))
      }
      setGuides(shown)
      onDraft([{ id: p.id, set }, ...moved])
    }
    let moved: PieceChange[] = []
    const up = () => {
      pointers.current.delete(e.pointerId)
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      setGuides([])
      if (set) onCommit([{ id: p.id, set }, ...moved], moved.length ? `Move ${moved.length + 1} pieces` : label)
      else onDraft(null)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  /** Pinch and twist with two fingers. */
  const gesture = (p: Piece) => {
    const el = root.current!
    const [a, b] = [...pointers.current.values()]
    const d0 = Math.hypot(b.x - a.x, b.y - a.y)
    const r0 = Math.atan2(b.y - a.y, b.x - a.x)
    const pose = poseAt(p, t - p.start)
    let set: PiecePatch | null = null
    const move = (ev: PointerEvent) => {
      if (!pointers.current.has(ev.pointerId)) return
      pointers.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
      if (pointers.current.size !== 2) return
      const [c, d] = [...pointers.current.values()]
      const f = Math.max(0.05, Math.hypot(d.x - c.x, d.y - c.y) / Math.max(1, d0))
      const turn = ((Math.atan2(d.y - c.y, d.x - c.x) - r0) * 180) / Math.PI
      const w = Math.max(16, p.box.w * f)
      const h = Math.max(16, p.box.h * f)
      const box: Box = { x: Math.round(p.box.x + (p.box.w - w) / 2), y: Math.round(p.box.y + (p.box.h - h) / 2), w: Math.round(w), h: Math.round(h) }
      const r = Math.round(pose.rotation + turn)
      set = p.keys?.length ? { box, keys: setKey(p, t - p.start, { rotation: r }, fps) } : { box, rotation: r }
      onDraft([{ id: p.id, set }])
    }
    const up = (ev: PointerEvent) => {
      pointers.current.delete(ev.pointerId)
      if (pointers.current.size) return
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      if (set) onCommit([{ id: p.id, set }], 'Resize')
      else onDraft(null)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  const key = (e: React.KeyboardEvent) => {
    if (!sel) return
    if (e.key === 'Escape') { e.stopPropagation(); if (reframe) onReframe(false); else onSelect(null); return }
    if (e.key === 'Enter' && !reframe) { e.preventDefault(); onReframe(true); return }
    const step = e.shiftKey ? 10 : 1
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key]
    if (!d) return
    e.preventDefault()
    e.stopPropagation()
    // Nudges add up while you keep pressing, then save as one step (everything selected moves). The
    // pieces shown already carry the earlier presses, so each press moves them by just its own step.
    const n = nudge.current
    const changes = [sel, ...others].map(x => ({ id: x.id, set: movedBy(x, poseAt(x, t - x.start), d[0], d[1]) }))
    if (n) clearTimeout(n.timer)
    nudge.current = { timer: window.setTimeout(() => { nudge.current = null; onCommit(changes, 'Nudge') }, 450) }
    onDraft(changes)
  }

  const dbl = (e: React.MouseEvent) => {
    const at = toCanvas(e)
    if (sel && visible(sel) && hits(sel.box, poseAt(sel, t - sel.start), at.x, at.y)) onReframe(!reframe)
  }

  const pose = sel && visible(sel) ? poseAt(sel, t - sel.start) : null
  const label = sel ? `${pieceName(sel)}${reframe ? ', moving the picture inside' : ''}` : 'Nothing selected'
  return (
    <div ref={root} className={`ed-pieces-ui${reframe ? ' reframing' : ''}`} tabIndex={pieces.length ? 0 : -1} role="application" aria-label={`Pieces on the frame. ${label}. Arrow keys move the selected piece, Enter moves the picture inside it, Escape lets go.`}
      onPointerDown={down} onDoubleClick={dbl} onKeyDown={key}
      onPointerUp={e => pointers.current.delete(e.pointerId)} onPointerCancel={e => pointers.current.delete(e.pointerId)}>
      {sel && pose && k > 0 && (() => {
        const cx = (sel.box.x + sel.box.w / 2 + pose.dx) * k
        const cy = (sel.box.y + sel.box.h / 2 + pose.dy) * k
        const w = sel.box.w * pose.scale * k
        const h = sel.box.h * pose.scale * k
        const c = contentRect(sel)
        // The turn handle sits above the box; with no room there (it would cover the page), below it or just inside.
        const room = (space: number) => space >= 34
        const turn = room(cy - h / 2) ? '' : room(H * k - (cy + h / 2)) ? ' turn-below' : ' turn-inside'
        return (
          <div className={`ed-sel${turn}`} style={{ left: cx - w / 2, top: cy - h / 2, width: w, height: h, transform: `rotate(${pose.rotation}deg)` }}>
            {reframe
              ? <span className="ed-sel-content" style={{ left: c.x * pose.scale * k, top: c.y * pose.scale * k, width: c.w * pose.scale * k, height: c.h * pose.scale * k }} />
              : <>
                  {HANDLES.map(h => <span key={h} className={`ed-sel-h ${h}`} data-handle={h} />)}
                  <span className="ed-sel-rot" data-handle="rotate" />
                </>}
          </div>
        )
      })()}
      {others.filter(visible).map(o => {
        const op = poseAt(o, t - o.start)
        const w = o.box.w * op.scale * k
        const h = o.box.h * op.scale * k
        return <div key={o.id} className="ed-sel also" style={{ left: (o.box.x + o.box.w / 2 + op.dx) * k - w / 2, top: (o.box.y + o.box.h / 2 + op.dy) * k - h / 2, width: w, height: h, transform: `rotate(${op.rotation}deg)` }} />
      })}
      {guides.map((g, i) => <span key={i} className={`ed-guide ${g.axis}`} style={g.axis === 'x' ? { left: g.at * k } : { top: g.at * k }} />)}
    </div>
  )
}

const clamp01 = (n: number) => Math.max(0, Math.min(1, n))
