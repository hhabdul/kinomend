'use client'
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { clipLength, hasContent, laneLength, MIN_CLIP, projectLength, starts, STILL_MAX, timecode, toFrame, type Clip, type Project, type Stack } from '@/lib/editor/model'
import { clockTime, MAX_LANE_PX, rulerStep, zoomRange, type Marker } from '@/lib/editor/marks'
import { pieceName, type Piece } from '@/lib/editor/pieces'
import { timelineBeats, trackEnd, trackLength, MIN_TRACK, type Track } from '@/lib/editor/sound'
import { stripUrl, useClock, waveUrl, type Clock, type WireOp } from '@/lib/client/editor'
import { Icon } from '../Icon'

const LANE = 56
/** The gap before 0 s on the timeline, in pixels. */
const OFF = 16
const STRIP = 16
/** Within this many pixels, a drag snaps to a mark. */
const SNAP_PX = 8
/** Keeps a drag going outside the element; harmless if the pointer is already gone. */
const capture = (el: Element, id: number) => { try { el.setPointerCapture(id) } catch { /* pointer already released */ } }

type Draft = { clipId: string; in: number; out: number; edge: 'in' | 'out'; version: number }
type Drag = { clipId: string; x0: number; dx: number; moved: boolean; target: number }

/** The seconds being redone (timeline seconds), the room their edges may move in, and what would be replaced. */
export type TimelineRange = { from: number; to: number; min: number; max: number; window: { from: number; to: number } | null; fixed?: boolean }

/** What the editor's keys can ask of the timeline. */
export type TimelineHandle = { zoomIn: () => void; zoomOut: () => void; fit: () => void }

/**
 * The timeline: an overview of the whole video to jump around in, a ruler with markers, pieces on top, the main
 * video lane with picture strips and trim handles, and the music lane. It draws only what's near the view, so an
 * hours-long edit with hundreds of clips stays quick; zoom goes from the whole video down to single frames.
 */
export function Timeline({ ref, project, clock, selected, onSelect, selectedPiece, onSelectPiece, selectedTrack, onSelectTrack, selectedMarker, onSelectMarker, snap, onSnap, onAddMusic, onEdit, onDraft, range, onRange, stacks }: {
  ref?: React.Ref<TimelineHandle>
  project: Project
  clock: Clock
  selected: string | null
  onSelect: (id: string | null) => void
  selectedPiece: string | null
  onSelectPiece: (id: string | null) => void
  selectedTrack: string | null
  onSelectTrack: (id: string | null) => void
  selectedMarker: string | null
  onSelectMarker: (id: string | null) => void
  /** Whether drags stick to the playhead, markers and other edges. */
  snap: boolean
  onSnap: () => void
  onAddMusic: () => void
  onEdit: (ops: WireOp[]) => Promise<unknown>
  /** The trim being dragged (or null when it's dropped), for the preview. */
  onDraft?: (d: { clipId: string; in: number; out: number; version: number } | null) => void
  range?: TimelineRange | null
  onRange?: (from: number, to: number) => void
  stacks?: Record<string, Stack>
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [scrollX, setScrollX] = useState(0)
  const [zoom, setZoom] = useState(1)
  // Where to scroll once the new zoom is drawn (keeps the spot you zoomed on still).
  const pending = useRef<number | null>(null)
  /** The zoom as of the last change, so key presses faster than a render still add up. */
  const lastZoom = useRef(1)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  // A piece being moved or trimmed in time, shown until the saved project arrives.
  const [pdraft, setPdraft] = useState<{ id: string; start: number; length: number; in: number; version: number } | null>(null)
  // A marker being dragged along the ruler.
  const [kdraft, setKdraft] = useState<{ id: string; t: number; version: number } | null>(null)
  const fps = project.canvas.fps

  // A trim being dragged; it's dropped as soon as the saved project arrives.
  const live = draft && draft.version === project.version ? draft : null
  const clips: Clip[] = project.clips.map(c => live?.clipId === c.id ? { ...c, in: live.in, out: live.out } : c)
  const plive = pdraft && pdraft.version === project.version ? pdraft : null
  const pieces: Piece[] = (project.pieces ?? []).map(k => plive?.id === k.id ? { ...k, start: plive.start, length: plive.length, in: plive.in } : k)
  // Music being moved or trimmed, shown until the saved project arrives.
  const [mdraft, setMdraft] = useState<{ id: string; start: number; in: number; out: number; version: number } | null>(null)
  const mlive = mdraft && mdraft.version === project.version ? mdraft : null
  const tracks: Track[] = (project.sound?.tracks ?? []).map(t => mlive?.id === t.id ? { ...t, start: mlive.start, in: mlive.in, out: mlive.out } : t)
  const klive = kdraft && kdraft.version === project.version ? kdraft : null
  const markers: Marker[] = (project.markers ?? []).map(m => (klive?.id === m.id ? { ...m, t: klive.t } : m))
  const total = projectLength({ clips, pieces })
  // Music may run past the end of the video (it fades out there in the export), so the lane is as long as both.
  const span = Math.max(projectLength(project), ...(project.sound?.tracks ?? []).map(trackEnd), 0.5)
  const { fit, max } = zoomRange(width, span, fps)
  const maxZoom = Math.max(1, max / fit)
  const z = Math.min(zoom, maxZoom)
  const pps = fit * z

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    let raf = 0
    const onScroll = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setScrollX(el.scrollLeft)) }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => { ro.disconnect(); el.removeEventListener('scroll', onScroll); cancelAnimationFrame(raf) }
  }, [])

  // After a zoom: put the spot that was under the pointer (or the playhead) back where it was.
  useLayoutEffect(() => {
    lastZoom.current = z
    const el = scroller.current
    if (!el || pending.current === null) return
    el.scrollLeft = pending.current
    pending.current = null
    setScrollX(el.scrollLeft)
  })

  const timeAt = useCallback((clientX: number) => {
    const el = scroller.current!
    const x = clientX - el.getBoundingClientRect().left + el.scrollLeft - OFF
    return Math.max(0, Math.min(projectLength(project), toFrame(x / pps, fps)))
  }, [pps, project, fps])

  /** Zooms to `next`, keeping time `at` at `screenX` pixels from the left of the view. */
  const zoomAround = useCallback((next: number, at: number, screenX: number) => {
    const nz = Math.max(1, Math.min(maxZoom, next))
    lastZoom.current = nz
    pending.current = Math.max(0, OFF + at * fit * nz - screenX)
    setZoom(nz)
  }, [maxZoom, fit])
  /** Zooms on the playhead when it's in view, else on the middle of the view. */
  const zoomTo = useCallback((next: number) => {
    const el = scroller.current
    if (!el) { setZoom(Math.max(1, Math.min(maxZoom, next))); return }
    const px = OFF + clock.t * pps - el.scrollLeft
    const onScreen = px >= 0 && px <= el.clientWidth
    const screenX = onScreen ? px : el.clientWidth / 2
    zoomAround(next, onScreen ? clock.t : (el.scrollLeft + screenX - OFF) / pps, screenX)
  }, [clock, pps, maxZoom, zoomAround])

  useImperativeHandle(ref, () => ({
    zoomIn: () => zoomTo(lastZoom.current * 1.6),
    zoomOut: () => zoomTo(lastZoom.current / 1.6),
    fit: () => zoomTo(1),
  }), [zoomTo])

  // Pinch or ⌘/Ctrl + scroll zooms on the pointer; a plain mouse wheel moves along the timeline.
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        const screenX = e.clientX - el.getBoundingClientRect().left
        zoomAround(z * Math.exp(-e.deltaY * 0.01), (el.scrollLeft + screenX - OFF) / pps, screenX)
        return
      }
      const canDown = el.scrollHeight > el.clientHeight + 1
      if (!canDown && Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
        e.preventDefault()
        el.scrollLeft += e.deltaY
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [z, pps, zoomAround])

  /** Puts time t in the middle of the view. */
  const centreOn = useCallback((t: number) => {
    const el = scroller.current
    if (!el) return
    el.scrollLeft = Math.max(0, OFF + t * pps - el.clientWidth / 2)
  }, [pps])

  // What's near the view (a screen either side), so only that is drawn.
  const viewFrom = Math.max(0, (scrollX - OFF) / pps)
  const viewTo = Math.max(viewFrom, (scrollX + Math.max(width, 1) - OFF) / pps)
  const pad = Math.max(1, viewTo - viewFrom)
  const winFrom = viewFrom - pad
  const winTo = viewTo + pad
  const near = (a: number, b: number) => b >= winFrom && a <= winTo

  /** Where a drag would stick: the playhead, the start and end, markers, cuts and pieces (when snapping is on). */
  const snapper = (extra: number[]) => {
    const marks = snap ? [0, clock.t, laneLength(project), ...markers.map(m => m.t), ...extra] : []
    return (t: number) => {
      let best: number | null = null
      for (const m of marks) if (Math.abs(m - t) * pps < SNAP_PX && (best === null || Math.abs(m - t) < Math.abs(best - t))) best = m
      return best ?? toFrame(t, fps)
    }
  }

  // Scrubbing on the ruler or the empty lane.
  const scrub = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const el = e.currentTarget
    capture(el, e.pointerId)
    clock.play(false)
    clock.seek(timeAt(e.clientX))
    const move = (ev: PointerEvent) => clock.seek(timeAt(ev.clientX))
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up) }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  // Trim: drag an edge of the selected clip. The preview shows the frame at that edge; the end sticks to marks.
  const trim = (e: RPointerEvent, c: Clip, edge: 'in' | 'out', start: number) => {
    e.stopPropagation()
    e.preventDefault()
    const el = e.currentTarget as HTMLElement
    capture(el, e.pointerId)
    clock.play(false)
    const x0 = e.clientX
    const max = c.source.kind === 'image' ? STILL_MAX : c.source.duration
    const sfps = c.source.kind === 'video' ? c.source.fps : fps
    const stick = snapper((project.pieces ?? []).flatMap(k => [k.start, k.start + k.length]))
    let d: Draft = { clipId: c.id, in: c.in, out: c.out, edge, version: project.version }
    const move = (ev: PointerEvent) => {
      const dt = (ev.clientX - x0) / pps
      if (edge === 'in') d = { ...d, in: Math.max(0, Math.min(c.out - MIN_CLIP, toFrame(c.in + dt, sfps))) }
      else {
        const end = stick(start + (c.out - c.in) + dt)
        d = { ...d, out: Math.min(max, Math.max(c.in + MIN_CLIP, toFrame(c.in + (end - start), sfps))) }
      }
      setDraft(d)
      onDraft?.(d)
      clock.seek(edge === 'in' ? start : start + (d.out - d.in) - 1 / fps)
    }
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      const done = () => { setDraft(cur => (cur === d ? null : cur)); onDraft?.(null) }
      if (d.in !== c.in || d.out !== c.out) onEdit([{ type: 'trim', clipId: c.id, in: d.in, out: d.out }]).finally(done)
      else done()
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  // The edges of the seconds being redone: drag them, or use the arrow keys (a frame; Shift for a second).
  const rangeEdge = (e: RPointerEvent, edge: 'from' | 'to') => {
    if (!range || !onRange) return
    e.stopPropagation()
    e.preventDefault()
    const el = e.currentTarget as HTMLElement
    capture(el, e.pointerId)
    clock.play(false)
    const x0 = e.clientX
    const r0 = range
    const move = (ev: PointerEvent) => {
      const t = toFrame((edge === 'from' ? r0.from : r0.to) + (ev.clientX - x0) / pps, fps)
      const f = 1 / fps
      if (edge === 'from') { const v = Math.max(r0.min, Math.min(r0.to - f, t)); onRange(v, r0.to); clock.seek(v) }
      else { const v = Math.min(r0.max, Math.max(r0.from + f, t)); onRange(r0.from, v); clock.seek(Math.max(r0.from, v - f)) }
    }
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up) }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  const rangeKey = (e: React.KeyboardEvent, edge: 'from' | 'to') => {
    if (!range || !onRange || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
    e.preventDefault()
    e.stopPropagation()
    const f = 1 / fps
    const d = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : f)
    if (edge === 'from') onRange(Math.max(range.min, Math.min(range.to - f, toFrame(range.from + d, fps))), range.to)
    else onRange(range.from, Math.min(range.max, Math.max(range.from + f, toFrame(range.to + d, fps))))
  }

  // Select on tap; drag to reorder with a mouse.
  const press = (e: RPointerEvent, c: Clip, start: number) => {
    if (e.button !== 0) return
    const el = e.currentTarget as HTMLElement
    const mouse = e.pointerType === 'mouse'
    if (mouse) capture(el, e.pointerId)
    const x0 = e.clientX
    let dg: Drag = { clipId: c.id, x0, dx: 0, moved: false, target: project.clips.findIndex(k => k.id === c.id) }
    const mids = (() => { let t = 0; return project.clips.map(k => { const m = t + clipLength(k) / 2; t += clipLength(k); return { id: k.id, m } }) })()
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0
      if (!dg.moved && Math.abs(dx) < 6) return
      const x = start + clipLength(c) / 2 + dx / pps
      dg = { ...dg, dx, moved: true, target: mids.filter(k => k.id !== c.id && k.m < x).length }
      setDrag(dg)
    }
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      setDrag(null)
      if (dg.moved) {
        const from = project.clips.findIndex(k => k.id === c.id)
        if (dg.target !== from) onEdit([{ type: 'move', clipId: c.id, index: dg.target }])
        return
      }
      if (ev.type === 'pointercancel') return
      onSelect(c.id)
      clock.play(false)
      clock.seek(timeAt(ev.clientX))
    }
    if (mouse) el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  // Pieces in time: drag a bar to move when it appears, its edges to trim.
  const pieceDrag = (e: RPointerEvent, k: Piece, part: 'move' | 'in' | 'out') => {
    if (e.button !== 0) return
    e.stopPropagation()
    onSelectPiece(k.id)
    // On a touch screen a tap selects and the lane scrolls; the edges, and Starts at in the panel, move it.
    if (part === 'move' && e.pointerType !== 'mouse') return
    const el = e.currentTarget as HTMLElement
    capture(el, e.pointerId)
    clock.play(false)
    const x0 = e.clientX
    const snapTo = snapper([...starts(project), ...(project.pieces ?? []).filter(o => o.id !== k.id).flatMap(o => [o.start, o.start + o.length])])
    const video = k.source.kind === 'video'
    const span = k.out - k.in
    let d = { id: k.id, start: k.start, length: k.length, in: k.in, version: project.version }
    let moved = false
    const move = (ev: PointerEvent) => {
      const dt = (ev.clientX - x0) / pps
      if (!moved && Math.abs(ev.clientX - x0) < 4) return
      moved = true
      if (part === 'move') {
        const a = snapTo(Math.max(0, k.start + dt))
        const b = snapTo(k.start + k.length + dt)
        // Whichever end is nearer a mark wins.
        const start = Math.max(0, Math.abs(b - (k.start + k.length + dt)) < Math.abs(a - (k.start + dt)) ? b - k.length : a)
        d = { ...d, start }
      } else if (part === 'in') {
        const end = k.start + k.length
        let start = Math.min(end - MIN_CLIP, Math.max(0, snapTo(k.start + dt)))
        // A video can't start before its first second.
        if (video && !k.loop) start = Math.max(start, k.start - k.in)
        const shift = start - k.start
        d = { ...d, start, length: end - start, in: video && !k.loop ? k.in + shift : k.in }
      } else {
        let end = Math.max(k.start + MIN_CLIP, snapTo(k.start + k.length + dt))
        if (video && !k.loop) end = Math.min(end, k.start + span)
        d = { ...d, length: end - k.start }
      }
      setPdraft(d)
      clock.seek(part === 'out' ? d.start + d.length - 1 / fps : d.start)
    }
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      if (!moved) { setPdraft(null); return }
      const label = part === 'move' ? 'Move in time' : 'Trim'
      onEdit([{ type: 'piece.set', pieceId: k.id, set: { start: d.start, length: d.length, in: d.in }, label }]).finally(() => setPdraft(cur => (cur === d ? null : cur)))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  /** Move a track in time, or trim it from either end (dragging the start in moves where it starts too). */
  const musicDrag = (e: RPointerEvent, t: Track, part: 'move' | 'in' | 'out') => {
    if (e.button !== 0) return
    e.stopPropagation()
    onSelectTrack(t.id)
    if (part === 'move' && e.pointerType !== 'mouse') return
    const el = e.currentTarget as HTMLElement
    capture(el, e.pointerId)
    clock.play(false)
    const x0 = e.clientX
    const snapTo = snapper([...starts(project), ...(project.pieces ?? []).map(k => k.start)])
    let d = { id: t.id, start: t.start, in: t.in, out: t.out, version: project.version }
    let moved = false
    const move = (ev: PointerEvent) => {
      const dt = (ev.clientX - x0) / pps
      if (!moved && Math.abs(ev.clientX - x0) < 4) return
      moved = true
      if (part === 'move') d = { ...d, start: Math.max(0, snapTo(t.start + dt)) }
      else if (part === 'in') {
        // Not before the file's first second, and never shorter than a tenth of a second.
        const start = Math.min(t.start + trackLength(t) - MIN_TRACK, Math.max(t.start - t.in, 0, snapTo(t.start + dt)))
        d = { ...d, start, in: t.in + (start - t.start) }
      } else {
        const end = Math.max(t.start + MIN_TRACK, Math.min(t.start + t.source.duration - t.in, snapTo(trackEnd(t) + dt)))
        d = { ...d, out: t.in + (end - t.start) }
      }
      setMdraft(d)
      clock.seek(Math.min(projectLength(project), part === 'out' ? d.start + d.out - d.in : d.start))
    }
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      if (!moved) { setMdraft(null); return }
      onEdit([{ type: 'music.set', trackId: t.id, set: { start: d.start, in: d.in, out: d.out }, label: part === 'move' ? 'Move' : 'Trim' }]).finally(() => setMdraft(cur => (cur === d ? null : cur)))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  /** A marker: tap to select it and go there, drag it along the ruler to move it. */
  const markerDrag = (e: RPointerEvent, m: Marker) => {
    if (e.button !== 0) return
    e.stopPropagation()
    const el = e.currentTarget as HTMLElement
    capture(el, e.pointerId)
    clock.play(false)
    const x0 = e.clientX
    const snapTo = snapper(starts(project))
    let t = m.t
    let moved = false
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < 4) return
      moved = true
      t = Math.max(0, Math.min(projectLength(project), snapTo(m.t + (ev.clientX - x0) / pps)))
      setKdraft({ id: m.id, t, version: project.version })
      clock.seek(t)
    }
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      if (!moved) { setKdraft(null); if (ev.type !== 'pointercancel') { onSelectMarker(m.id); clock.seek(m.t) } return }
      onSelectMarker(m.id)
      if (Math.abs(t - m.t) < 1e-6) { setKdraft(null); return }
      const mine = { id: m.id, t, version: project.version }
      setKdraft(mine)
      onEdit([{ type: 'marker.set', markerId: m.id, set: { t } }]).finally(() => setKdraft(cur => (cur && cur.id === mine.id && cur.t === mine.t ? null : cur)))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  const inner = span * pps + OFF * 2
  const { major, minor } = rulerStep(pps, fps)
  const labels: number[] = []
  for (let i = Math.max(0, Math.floor(winFrom / major)); i * major <= Math.min(span, winTo) + 1e-6 && labels.length < 400; i++) labels.push(Math.round(i * major * 1e6) / 1e6)
  const long = span >= 3600
  // A long video's ruler always shows hours (0:05:00), so the labels read the same along its length.
  const label = (t: number) => (major < 1 ? timecode(t, fps) : long && t < 3600 ? `0:${clockTime(t).padStart(5, '0')}` : clockTime(t))
  const placed = clips.reduce<{ c: Clip; start: number; i: number }[]>((out, c, i) => {
    const prev = out.at(-1)
    out.push({ c, start: prev ? prev.start + clipLength(prev.c) : 0, i })
    return out
  }, [])

  // Where a dragged clip would land.
  const marker = drag?.moved ? placed.filter(p => p.c.id !== drag.clipId).slice(0, drag.target).reduce((n, p) => n + clipLength(p.c), 0) : null
  const selMarker = markers.find(m => m.id === selectedMarker) ?? null
  const shownMarkers = markers.filter(m => near(m.t, m.t) || m.id === selectedMarker)

  return (
    <div className="ed-timeline">
      <div className="ed-tl-head">
        <Overview placed={placed} span={span} markers={markers} clock={clock} selected={selected} viewFrom={viewFrom} viewTo={viewTo}
          onCentre={centreOn} onScroll={x => { const el = scroller.current; if (el) el.scrollLeft = x * pps }} />
        <div className="ed-zoom" role="group" aria-label="Zoom">
          <button className="icon-button" onClick={() => zoomTo(z / 1.6)} disabled={z <= 1.01} aria-label="Zoom out" title="Zoom out (−)"><Icon name="minus" /></button>
          <input className="ed-zoom-slider" type="range" min={0} max={1000} step={1} aria-label="Zoom" aria-valuetext={z <= 1.01 ? 'Whole video' : `${Math.round(pps)} pixels a second`}
            value={maxZoom <= 1.001 ? 0 : Math.round((Math.log(z) / Math.log(maxZoom)) * 1000)} disabled={maxZoom <= 1.001}
            onChange={e => zoomTo(Math.exp((Number(e.target.value) / 1000) * Math.log(maxZoom)))} />
          <button className="icon-button" onClick={() => zoomTo(z * 1.6)} disabled={z >= maxZoom - 0.01} aria-label="Zoom in" title="Zoom in (=)"><Icon name="plus" /></button>
          <button className="icon-button" onClick={() => zoomTo(1)} disabled={z <= 1.01} aria-label="Show the whole video" title="Whole video (\)"><Icon name="fit" /></button>
          <button className="icon-button ed-snap" onClick={onSnap} aria-pressed={snap} aria-label="Snapping" title={snap ? 'Snapping is on: edges stick to the playhead, markers and cuts (N)' : 'Snapping is off (N)'}><Icon name="magnet" /></button>
        </div>
      </div>
      <div className="ed-tl-scroll" ref={scroller}>
        <div className="ed-tl-inner" style={{ width: Math.max(inner, width) }}>
          <div className="ed-ruler" onPointerDown={scrub} style={{ ['--minor' as string]: `${minor * pps}px` }}>
            {labels.map(t => <span key={t} className="ed-tick" style={{ left: OFF + t * pps }}>{label(t)}</span>)}
            {shownMarkers.map((m, i) => {
              const next = shownMarkers[i + 1]
              const room = next ? (next.t - m.t) * pps : Infinity
              return (
                <button key={m.id} className={`ed-mark ${m.color}${m.id === selectedMarker ? ' selected' : ''}`} style={{ left: OFF + m.t * pps, ['--room' as string]: `${Math.min(220, room - 6)}px` }}
                  aria-pressed={m.id === selectedMarker} aria-label={`Marker ${m.name} at ${timecode(m.t, fps)}`} title={`${m.name}, ${timecode(m.t, fps)}`}
                  onPointerDown={e => markerDrag(e, m)}
                  onClick={e => { if (e.detail === 0) { onSelectMarker(m.id); clock.play(false); clock.seek(m.t) } }}>
                  {room > 44 && <span className="ed-mark-name">{m.name}</span>}
                </button>
              )
            })}
          </div>
          {pieces.length > 0 && (
            <div className="ed-plane" role="group" aria-label="Pieces on top, front first">
              {[...pieces].reverse().map(k => {
                const isSel = k.id === selectedPiece
                const show = isSel || near(k.start, k.start + k.length)
                return (
                  <div key={k.id} className="ed-prow" onPointerDown={e => { if (e.target === e.currentTarget) { onSelectPiece(null); scrub(e as RPointerEvent<HTMLDivElement>) } }}>
                    {show && <div className={`ed-pbar${isSel ? ' selected' : ''}${k.hidden ? ' hidden' : ''}`} style={{ left: OFF + k.start * pps, width: Math.max(4, k.length * pps) }}
                      onPointerDown={e => pieceDrag(e, k, 'move')}>
                      <span className="ed-pbar-art" style={{ backgroundImage: `url("${k.source.kind === 'image' ? k.source.url : stripUrl(k.source.ref)}")` }} />
                      <button className="ed-clip-hit" aria-pressed={isSel} aria-label={`Piece ${pieceName(k)}, from ${k.start.toFixed(2)} s for ${k.length.toFixed(2)} s`}
                        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onSelectPiece(k.id) } }}
                        onClick={e => { if (e.detail === 0) onSelectPiece(k.id) }} />
                      {k.length * pps > 60 && <span className="ed-pbar-label">{k.loop && <Icon name="refresh" />}{pieceName(k)}</span>}
                      {isSel && k.keys?.map(x => <span key={x.t} className="ed-key" style={{ left: x.t * pps }} aria-hidden="true" />)}
                      {isSel && <>
                        <span className="ed-handle in" role="presentation" onPointerDown={e => pieceDrag(e, k, 'in')} />
                        <span className="ed-handle out" role="presentation" onPointerDown={e => pieceDrag(e, k, 'out')} />
                      </>}
                    </div>}
                  </div>
                )
              })}
            </div>
          )}
          <div className="ed-lane" role="group" aria-label="Main video" onPointerDown={e => { if (e.target === e.currentTarget) { onSelect(null); scrub(e) } }}>
            {placed.map(({ c, start, i }) => {
              const len = clipLength(c)
              const isSel = c.id === selected
              const dragging = !!drag?.moved && drag.clipId === c.id
              if (!isSel && !dragging && !near(start, start + len)) return null
              const w = len * pps
              return (
                <div
                  key={c.id}
                  className={`ed-clip${isSel ? ' selected' : ''}${dragging ? ' dragging' : ''}${c.source.kind === 'image' ? ' still' : ''}${w < 6 ? ' thin' : ''}`}
                  style={{ left: OFF + start * pps, width: Math.max(2, w), transform: dragging ? `translateX(${drag!.dx}px)` : undefined }}
                  onPointerDown={e => press(e, c, start)}
                >
                  {w >= 6 && <Strip clip={c} pps={pps} width={w} from={(winFrom - start) * pps} to={(winTo - start) * pps} />}
                  <button
                    className="ed-clip-hit"
                    aria-pressed={isSel}
                    aria-label={`Clip ${i + 1}: ${c.source.title}, ${len.toFixed(2)} seconds`}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onSelect(c.id) } }}
                    onClick={e => { if (e.detail === 0) onSelect(c.id) }}
                  />
                  {w > 70 && <span className="ed-clip-label" style={{ left: Math.max(isSel ? 17 : 7, Math.min(w - 120, (scrollX - OFF) - start * pps + 7)) }}>{c.source.title}</span>}
                  {c.stack && stacks?.[c.stack] && <TakeChip clip={c} stack={stacks[c.stack]} wide={w > 56} />}
                  {isSel && <>
                    <span className="ed-handle in" role="presentation" onPointerDown={e => trim(e, c, 'in', start)} />
                    <span className="ed-handle out" role="presentation" onPointerDown={e => trim(e, c, 'out', start)} />
                  </>}
                </div>
              )
            })}
            {marker !== null && <span className="ed-insert" style={{ left: OFF + marker * pps }} />}
            {range?.window && <span className="ed-range-win" style={{ left: OFF + range.window.from * pps, width: Math.max(2, (range.window.to - range.window.from) * pps) }} aria-hidden="true" />}
            {range && !range.fixed && (
              <div className="ed-range" style={{ left: OFF + range.from * pps, width: Math.max(2, (range.to - range.from) * pps) }}>
                <span className="ed-range-h in" role="slider" tabIndex={0} aria-label="Start of the seconds to redo" aria-valuemin={range.min} aria-valuemax={range.to} aria-valuenow={range.from} aria-valuetext={timecode(range.from, fps)}
                  onPointerDown={e => rangeEdge(e, 'from')} onKeyDown={e => rangeKey(e, 'from')} />
                <span className="ed-range-h out" role="slider" tabIndex={0} aria-label="End of the seconds to redo" aria-valuemin={range.from} aria-valuemax={range.max} aria-valuenow={range.to} aria-valuetext={timecode(range.to, fps)}
                  onPointerDown={e => rangeEdge(e, 'to')} onKeyDown={e => rangeKey(e, 'to')} />
              </div>
            )}
            {!clips.length && <span className="ed-lane-empty">{pieces.length ? 'Main video (optional): it plays behind the pieces' : 'Add a video or image to start'}</span>}
          </div>
          <div className="ed-music" role="group" aria-label="Music">
            {tracks.map(t => {
              const isSel = t.id === selectedTrack
              const len = trackLength(t)
              const past = Math.max(0, trackEnd(t) - total)
              const beats = isSel ? timelineBeats(t) : []
              const showBeats = beats.length > 1 && (beats[1] - beats[0]) * pps >= 6
              // The waveform is drawn for the part near the view only (a whole film's worth would be huge).
              const wa = Math.max(0, winFrom - t.start)
              const wb = Math.min(len, winTo - t.start)
              return (
                <div key={t.id} className="ed-mrow" onPointerDown={e => { if (e.target === e.currentTarget) { onSelectTrack(null); scrub(e as RPointerEvent<HTMLDivElement>) } }}>
                  <div className={`ed-mbar${isSel ? ' selected' : ''}`} style={{ left: OFF + t.start * pps, width: Math.max(4, len * pps) }} onPointerDown={e => musicDrag(e, t, 'move')}>
                    {/* The waveform is drawn as one mask the width of the whole file; past what a browser can draw it's left out. */}
                    {wb > wa && t.source.duration * pps <= MAX_LANE_PX && <span className="ed-mbar-wave" style={{
                      left: wa * pps, width: (wb - wa) * pps,
                      maskImage: `url("${waveUrl(t.source.ref)}")`, WebkitMaskImage: `url("${waveUrl(t.source.ref)}")`,
                      maskSize: `${t.source.duration * pps}px 100%`, WebkitMaskSize: `${t.source.duration * pps}px 100%`,
                      maskPosition: `${-(t.in + wa) * pps}px 0`, WebkitMaskPosition: `${-(t.in + wa) * pps}px 0`,
                    }} />}
                    {past > 0 && <span className="ed-mbar-past" style={{ width: Math.min(len, past) * pps }} title="After the video ends: it fades out there" />}
                    <button className="ed-clip-hit" aria-pressed={isSel} aria-label={`Music ${t.name || t.source.title}, from ${t.start.toFixed(2)} s for ${len.toFixed(2)} s`}
                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onSelectTrack(t.id) } }}
                      onClick={e => { if (e.detail === 0) onSelectTrack(t.id) }} />
                    {len * pps > 60 && <span className="ed-pbar-label" style={{ left: Math.max(isSel ? 16 : 6, Math.min(len * pps - 120, scrollX - OFF - t.start * pps + 6)) }}><Icon name={t.voice ? 'mic' : 'audio'} />{t.name || t.source.title}</span>}
                    {showBeats && beats.filter(b => near(b, b)).map(b => <span key={b} className="ed-beat" style={{ left: (b - t.start) * pps }} aria-hidden="true" />)}
                    {isSel && <>
                      <span className="ed-handle in" role="presentation" onPointerDown={e => musicDrag(e, t, 'in')} />
                      <span className="ed-handle out" role="presentation" onPointerDown={e => musicDrag(e, t, 'out')} />
                    </>}
                  </div>
                </div>
              )
            })}
            {!tracks.length && hasContent(project) && (
              <button className="ed-music-add" onClick={onAddMusic}><Icon name="audio" />Add music</button>
            )}
          </div>
          {selMarker && <span className={`ed-mark-line ${selMarker.color}`} style={{ left: OFF + selMarker.t * pps }} aria-hidden="true" />}
          <Playhead clock={clock} pps={pps} scroller={scroller} />
        </div>
      </div>
    </div>
  )
}

function Playhead({ clock, pps, scroller }: { clock: Clock; pps: number; scroller: React.RefObject<HTMLDivElement | null> }) {
  const { t, playing } = useClock(clock)
  const x = OFF + t * pps
  // Keep the playhead in view while playing or after a jump; a zoom alone leaves the view where you put it.
  const lastT = useRef(t)
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const moved = lastT.current !== t
    lastT.current = t
    if (!moved) return
    const left = el.scrollLeft
    const right = left + el.clientWidth
    if (x < left + 8 || x > right - 24) el.scrollTo({ left: playing ? x - 24 : x - el.clientWidth / 2 })
  }, [x, t, playing, scroller])
  return <div className="ed-playhead" style={{ transform: `translateX(${x}px)` }} aria-hidden="true" />
}

/**
 * The whole video in one line: its clips, markers and the playhead, with the part the timeline shows framed.
 * Tap anywhere to go there; drag the frame to move along a long video.
 */
function Overview({ placed, span, markers, clock, selected, viewFrom, viewTo, onCentre, onScroll }: {
  placed: { c: Clip; start: number }[]; span: number; markers: Marker[]; clock: Clock; selected: string | null
  viewFrom: number; viewTo: number; onCentre: (t: number) => void; onScroll: (t: number) => void
}) {
  const bar = useRef<HTMLDivElement>(null)
  const pct = (t: number) => `${(Math.max(0, Math.min(span, t)) / span) * 100}%`
  const tAt = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect()
    return Math.max(0, Math.min(span, ((clientX - r.left) / Math.max(1, r.width)) * span))
  }
  const whole = viewFrom <= 0.001 && viewTo >= span - 0.001
  const down = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const el = e.currentTarget
    capture(el, e.pointerId)
    const onFrame = !whole && (e.target as Element).closest('.ed-ov-win')
    const t0 = tAt(e.clientX)
    const from0 = viewFrom
    if (!onFrame) { clock.play(false); clock.seek(t0); onCentre(t0) }
    const move = (ev: PointerEvent) => {
      if (onFrame) onScroll(Math.max(0, from0 + (tAt(ev.clientX) - t0)))
      else { const t = tAt(ev.clientX); clock.seek(t); onCentre(t) }
    }
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up) }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  return (
    <div className="ed-overview" ref={bar} onPointerDown={down} role="presentation" title="The whole video: tap to go there, drag the frame to move along">
      <svg viewBox="0 0 1000 10" preserveAspectRatio="none" aria-hidden="true">
        {placed.map(({ c, start }, i) => (
          <rect key={c.id} className={c.id === selected ? 'sel' : i % 2 ? 'b' : 'a'} x={(start / span) * 1000} y={0} width={Math.max(0.6, (clipLength(c) / span) * 1000 - 0.4)} height={10} />
        ))}
      </svg>
      {markers.map(m => <span key={m.id} className={`ed-ov-mark ${m.color}`} style={{ left: pct(m.t) }} />)}
      {!whole && <span className="ed-ov-win" style={{ left: pct(viewFrom), width: `max(6px, ${((Math.min(span, viewTo) - viewFrom) / span) * 100}%)` }} />}
      <OverviewHead clock={clock} span={span} />
    </div>
  )
}

function OverviewHead({ clock, span }: { clock: Clock; span: number }) {
  const { t } = useClock(clock)
  return <span className="ed-ov-head" style={{ left: `${(Math.min(span, t) / span) * 100}%` }} />
}

/**
 * The pictures inside a clip: frames from its filmstrip, each the right shape, for the part of the file it uses.
 * Only the tiles between `from` and `to` (pixels into the clip) are drawn.
 */
function Strip({ clip, pps, width, from, to }: { clip: Clip; pps: number; width: number; from: number; to: number }) {
  const s = clip.source
  if (s.kind === 'image') return <span className="ed-strip" style={{ backgroundImage: `url("${s.url}")`, backgroundSize: `auto ${LANE}px` }} />
  const tw = Math.max(24, (LANE * s.width) / s.height)
  const n = Math.ceil(width / tw)
  const i0 = Math.max(0, Math.floor(from / tw))
  const i1 = Math.min(n, Math.ceil(to / tw), i0 + 300)
  const tiles = []
  for (let i = i0; i < i1; i++) {
    const t = clip.in + ((i + 0.5) * tw) / pps
    const k = Math.max(0, Math.min(STRIP - 1, Math.floor((t / Math.max(0.01, s.duration)) * STRIP)))
    tiles.push(<span key={i} style={{ left: i * tw, width: tw, backgroundPosition: `${-k * tw}px 0`, backgroundSize: `${STRIP * tw}px ${LANE}px` }} />)
  }
  return <span className="ed-strip tiles" style={{ ['--strip' as string]: `url("${stripUrl(s.ref)}")` }}>{tiles}</span>
}

/** On a redone clip: which take it shows, and whether one is still being made. */
function TakeChip({ clip, stack, wide }: { clip: Clip; stack: Stack; wide: boolean }) {
  const t = stack.takes.find(x => x.id === clip.take)
  const busy = stack.takes.some(x => x.state === 'making' || x.state === 'finishing')
  const label = t ? `Take ${t.n}` : 'Original'
  if (!busy && !wide) return null
  return (
    <span className={`ed-take-chip${busy ? ' busy' : ''}`} aria-hidden="true">
      {busy && <span className="spinner" />}
      {wide && <span>{label}</span>}
    </span>
  )
}
