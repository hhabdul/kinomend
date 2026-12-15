'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { clipAt, clipLength, hasContent, laneLength, projectLength, starts, timecode, toFrame, type Clip, type PiecePatch, type Project, type Stack } from '@/lib/editor/model'
import { nearMarker, parseTime, type Marker, clockTime } from '@/lib/editor/marks'
import { DEFAULT_BRAND, pieceName, type AlignHow, type Box, type Brand, type Layout, type Piece, type Preset, type TextSpec } from '@/lib/editor/pieces'
import { timelineBeats, trackEnd, trackLength, type Track, type TrackPatch } from '@/lib/editor/sound'
import { Clock, editorApi, lastProject, useClock, useProject, type TakeBody, type WireOp } from '@/lib/client/editor'
import { api } from '@/lib/client/api'
import { useApp } from '../AppState'
import { Icon } from '../Icon'
import { AddMediaDialog, type AddWhere } from './AddMediaDialog'
import { AddMenu, Shortcuts, type AddItem } from './AddMenu'
import { AddMusicDialog } from './AddMusicDialog'
import { MusicMakerDialog } from '../audio/MusicMaker'
import { VoiceDialog } from '../audio/VoiceDialog'
import { EffectsDialog } from '../audio/EffectsDialog'
import { AddTextDialog } from './AddTextDialog'
import { LayoutDialog } from './LayoutDialog'
import { MarkerPanel } from './MarkerPanel'
import { MultiPanel } from './MultiPanel'
import { Outline } from './Outline'
import { PieceLayer, type PieceChange } from './PieceLayer'
import { BrandColors, PiecePanel, Slider, Toggle } from './PiecePanel'
import { ProjectSettings } from './ProjectSettings'
import { ExportDialog } from './ExportDialog'
import { Preview } from './Preview'
import { RedoPanel, Takes, type Range } from './RedoPanel'
import { Timeline, type TimelineHandle } from './Timeline'

const SNAP_KEY = 'kinomend.editor.snap'
const SPLIT_KEY = 'kinomend.editor.split'
/** The least room the preview and the timeline each keep when the split between them is dragged. */
const MIN_TOP = 220
const MIN_BOTTOM = 200

export type WorkspaceMode = 'page' | 'dock'

/**
 * The editor itself. On a wide screen it fills the window like a desk: the preview with the panel for what's
 * selected beside it, then the tools, then a full-width timeline (drag the line between them to share the
 * room). On a phone and in the side panel it's one column with the preview pinned on top.
 */
export function Workspace({ projectId, mode, onBack, onFull, onDock, onClose, onOpen }: {
  projectId: string
  mode: WorkspaceMode
  onBack?: () => void
  /** Opens another project (a copy made at another size). */
  onOpen?: (id: string) => void
  onFull?: () => void
  onDock?: () => void
  onClose?: () => void
}) {
  const { toast, jobs, setViewer } = useApp()
  const onError = useCallback((m: string) => toast({ text: m, tone: 'error' }), [toast])
  const { view, missing, busy, failed, edit, step, send } = useProject(projectId, onError)
  const clock = useMemo(() => new Clock(), [])
  const [selected, setSelectedClip] = useState<string | null>(null)
  // A piece on top, selected on the preview or its row; only one thing is selected at a time.
  const [selectedPiece, setSelectedPieceRaw] = useState<string | null>(null)
  const [reframe, setReframe] = useState(false)
  // The other pieces selected with it (Shift-click, or the rest of its group).
  const [also, setAlso] = useState<string[]>([])
  const [pieceDraft, setPieceDraft] = useState<PieceChange[] | null>(null)
  // The pieces to lay out (empty: the dialog picks the ones on screen).
  const [laying, setLaying] = useState<string[] | null>(null)
  const [writing, setWriting] = useState(false)
  const [replacing, setReplacing] = useState<string | null>(null)
  const [cutting, setCutting] = useState(false)
  const [centring, setCentring] = useState(false)
  const [resizing, setResizing] = useState<string | null>(null)
  const [brand, setBrandState] = useState<Brand>(DEFAULT_BRAND)
  // A music track, selected on its row of the timeline.
  const [selectedTrack, setSelectedTrackRaw] = useState<string | null>(null)
  const [addingMusic, setAddingMusic] = useState(false)
  /** A sound being made here, and the playhead when it was asked for (where it goes). */
  const [making, setMaking] = useState<{ what: 'music' | 'voice' | 'effects'; at: number; id: number } | null>(null)
  // A marker, selected on the ruler or the outline.
  const [selectedMarker, setSelectedMarkerRaw] = useState<string | null>(null)
  const [settings, setSettings] = useState(false)
  const [shortcuts, setShortcuts] = useState(false)
  const [goingTo, setGoingTo] = useState(false)
  const timeline = useRef<TimelineHandle>(null)
  // Snapping, remembered between visits.
  const [snap, setSnap] = useState(() => { try { return localStorage.getItem(SNAP_KEY) !== 'off' } catch { return true } })
  const toggleSnap = useCallback(() => setSnap(s => { const next = !s; try { localStorage.setItem(SNAP_KEY, next ? 'on' : 'off') } catch { /* private mode */ } return next }), [])
  // How tall the preview is on a wide screen (the timeline takes the rest), remembered between visits.
  const body = useRef<HTMLDivElement>(null)
  const viewEl = useRef<HTMLElement>(null)
  const [topH, setTopH] = useState<number | null>(() => { try { const v = Number(localStorage.getItem(SPLIT_KEY)); return v > 0 ? v : null } catch { return null } })
  const bodyMax = () => Math.max(MIN_TOP, (body.current?.clientHeight ?? 800) - MIN_BOTTOM)
  const saveTop = useCallback((h: number | null) => {
    setTopH(h)
    try { if (h === null) localStorage.removeItem(SPLIT_KEY); else localStorage.setItem(SPLIT_KEY, String(Math.round(h))) } catch { /* private mode */ }
  }, [])
  const startSplit = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const el = e.currentTarget
    try { el.setPointerCapture(e.pointerId) } catch { /* already released */ }
    const y0 = e.clientY
    const h0 = viewEl.current?.offsetHeight ?? topH ?? 400
    let h = h0
    const move = (ev: PointerEvent) => { h = Math.max(MIN_TOP, Math.min(bodyMax(), h0 + ev.clientY - y0)); setTopH(h) }
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); saveTop(h) }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  const splitKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    e.stopPropagation()
    const h = viewEl.current?.offsetHeight ?? topH ?? 400
    saveTop(Math.max(MIN_TOP, Math.min(bodyMax(), h + (e.key === 'ArrowUp' ? -32 : 32))))
  }
  // The preview on the whole screen, with its controls.
  const [full, setFull] = useState(false)
  const canFull = typeof document !== 'undefined' && !!document.fullscreenEnabled
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement && document.fullscreenElement === viewEl.current)
    document.addEventListener('fullscreenchange', on)
    return () => document.removeEventListener('fullscreenchange', on)
  }, [])
  const toggleFull = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    else viewEl.current?.requestFullscreen().catch(() => toast({ text: 'This browser won’t show the preview full screen.' }))
  }, [toast])
  const setSelected = useCallback((id: string | null) => { setSelectedClip(id); if (id) { setSelectedPieceRaw(null); setSelectedTrackRaw(null); setSelectedMarkerRaw(null); setAlso([]); setReframe(false) } }, [])
  /** Just this piece, on its own (even if it's in a group). */
  const selectPiece = useCallback((id: string | null) => { setSelectedPieceRaw(id); setAlso([]); if (id) { setSelectedClip(null); setSelectedTrackRaw(null); setSelectedMarkerRaw(null) } else setReframe(false) }, [])
  const selectTrack = useCallback((id: string | null) => { setSelectedTrackRaw(id); if (id) { setSelectedClip(null); setSelectedPieceRaw(null); setSelectedMarkerRaw(null); setAlso([]); setReframe(false) } }, [])
  const selectMarker = useCallback((id: string | null) => { setSelectedMarkerRaw(id); if (id) { setSelectedClip(null); setSelectedPieceRaw(null); setSelectedTrackRaw(null); setAlso([]); setReframe(false) } }, [])
  const [adding, setAdding] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [muted, setMuted] = useState(false)
  // A trim being dragged on the timeline, so the preview shows the frame you're dragging to.
  const [trimDraft, setTrimDraft] = useState<TrimDraft | null>(null)
  // Redo these seconds: the clip it's for, the span you picked (new spans only) and what would be replaced.
  const [redoFor, setRedoFor] = useState<string | null>(null)
  const [range, setRange] = useState<Range | null>(null)
  const [win, setWin] = useState<{ from: number; to: number } | null>(null)
  const onWindow = useCallback((w: { from: number; to: number } | null) => setWin(cur => (cur === w || (cur && w && cur.from === w.from && cur.to === w.to) ? cur : w)), [])
  const [comparing, setComparing] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const p = view?.project ?? null

  useEffect(() => { lastProject.set(projectId) }, [projectId])
  useEffect(() => {
    let alive = true
    editorApi.brand().then(b => { if (alive) setBrandState(b) }).catch(() => { /* the defaults do */ })
    return () => { alive = false }
  }, [])
  const saveBrand = useCallback((change: Partial<Brand>) => {
    setBrandState(b => ({ ...b, ...change }))
    editorApi.setBrand(change).then(setBrandState).catch(e => onError((e as Error).message))
  }, [onError])

  // A selected clip that's gone (removed, undone) is no longer selected.
  const clips = p ? p.clips : NO_CLIPS
  const sel = clips.find(c => c.id === selected) ?? null
  const selPiece = p?.pieces?.find(k => k.id === selectedPiece) ?? null
  const selTrack = p?.sound?.tracks.find(t => t.id === selectedTrack) ?? null
  const selMarker = p?.markers?.find(m => m.id === selectedMarker) ?? null
  const allPieces = p?.pieces ?? NO_PIECES
  const alsoLive = useMemo(() => (selPiece ? also.filter(id => id !== selPiece.id && allPieces.some(k => k.id === id)) : NO_IDS), [selPiece, also, allPieces])
  const multi = useMemo(() => (selPiece && alsoLive.length ? [selPiece.id, ...alsoLive] : null), [selPiece, alsoLive])
  /** A piece picked on the preview or a list: its whole group comes with it. */
  const pickPiece = useCallback((id: string | null) => {
    const k = id ? allPieces.find(x => x.id === id) : null
    selectPiece(id)
    if (k?.group) setAlso(allPieces.filter(x => x.group === k.group && x.id !== k.id).map(x => x.id))
  }, [allPieces, selectPiece])
  /** Shift-click: adds a piece (and its group) to the selection, or takes it out. */
  const togglePiece = useCallback((id: string) => {
    const k = allPieces.find(x => x.id === id)
    if (!k) return
    if (!selPiece) { pickPiece(id); return }
    const mates = k.group ? allPieces.filter(x => x.group === k.group).map(x => x.id) : [id]
    const now = [selPiece.id, ...alsoLive]
    if (now.includes(id)) {
      const left = now.filter(x => !mates.includes(x))
      setSelectedPieceRaw(left[0] ?? null)
      setAlso(left.slice(1))
    } else setAlso([...alsoLive, ...mates.filter(m => !now.includes(m))])
    setSelectedClip(null)
  }, [allPieces, selPiece, alsoLive, pickPiece])

  // Claude's edits arrive live: say what changed, with Undo.
  const seen = useRef<number>(0)
  useEffect(() => {
    const top = view?.undo.at(-1)
    if (!top) return
    if (!seen.current) { seen.current = top.at; return }
    if (top.at <= seen.current) return
    seen.current = top.at
    if (top.author === 'claude') toast({ text: `Claude: ${top.label}`, action: { label: 'Undo', run: () => { step('undo', top.at) } } })
  }, [view, toast, step])

  // Takes finish in the background: say so, with Undo for the swap.
  const takeStates = useRef<Map<string, string> | null>(null)
  useEffect(() => {
    if (!view) return
    const next = new Map<string, string>()
    for (const st of Object.values(view.stacks)) for (const t of st.takes) next.set(t.id, t.state)
    const prev = takeStates.current
    takeStates.current = next
    if (!prev) return
    for (const st of Object.values(view.stacks)) for (const t of st.takes) {
      const was = prev.get(t.id)
      if (!was || was === t.state) continue
      if (t.state === 'ready') {
        const top = view.undo.at(-1)
        const swapped = top?.label === `Use take ${t.n}` ? top : null
        toast({ text: `Take ${t.n} is in`, action: swapped ? { label: 'Undo', run: () => { step('undo', swapped.at) } } : undefined })
      } else if (t.state === 'failed' && t.error !== 'Stopped.') toast({ text: `Take ${t.n} didn’t work: ${t.error ?? 'try another way.'}`, tone: 'error' })
    }
  }, [view, toast, step])

  const run = useCallback(async (ops: WireOp[], undoText?: string, label?: string) => {
    const v = await edit(ops, label)
    const at = v?.undo.at(-1)?.at
    if (v && undoText) toast({ text: undoText, action: { label: 'Undo', run: () => { step('undo', at) } } })
    return v
  }, [edit, step, toast])

  const undo = useCallback(async () => {
    const label = await step('undo')
    if (label) toast({ text: `Undid ${lower(label)}` })
  }, [step, toast])
  const redo = useCallback(async () => {
    const label = await step('redo')
    if (label) toast({ text: `Redid ${lower(label)}` })
  }, [step, toast])

  const split = useCallback(() => {
    if (!p) return
    clock.play(false)
    // A selected piece under the playhead is cut; otherwise the main video is.
    if (selPiece && clock.t > selPiece.start && clock.t < selPiece.start + selPiece.length) { run([{ type: 'piece.split', pieceId: selPiece.id, at: clock.t }]); return }
    if (!clips.length || clock.t >= laneLength(p)) { toast({ text: selPiece ? 'Move the playhead onto the piece to split it.' : 'Move the playhead onto a clip to split it.' }); return }
    run([{ type: 'split', at: clock.t }])
  }, [p, clips, clock, run, selPiece, toast])
  const removeTrack = useCallback((t: Track | null) => { if (t) { selectTrack(null); run([{ type: 'music.remove', trackId: t.id }], `Removed ${t.name || t.source.title}`) } }, [run, selectTrack])
  const addMusic = useCallback(async (ref: string, title?: string) => {
    setAddingMusic(false)
    clock.play(false)
    const v = await run([{ type: 'music.add', ref, title }], 'Music added')
    const added = v?.project.sound?.tracks.at(-1)
    if (added) selectTrack(added.id)
    return !!v
  }, [run, clock, selectTrack])
  /** The project as it is now, for sound that finishes long after its dialog opened (a recording). */
  const latest = useRef(p)
  useEffect(() => { latest.current = p }, [p])
  /** Opens one of the sound makers, at the playhead (or the start, when the playhead sits at the end). */
  const make = useCallback((what: 'music' | 'voice' | 'effects') => {
    clock.play(false)
    setAddingMusic(false)
    const end = latest.current ? projectLength(latest.current) : 0
    setMaking({ what, at: clock.t >= end - 0.05 ? 0 : clock.t, id: Date.now() })
  }, [clock])
  /** Closes the sound maker once its sound is on the timeline; if that failed it stays open to try again. */
  const placed = useCallback((id: number, ok: boolean) => {
    // Only the dialog that made it closes, never one opened since.
    if (ok) setMaking(m => (m?.id === id ? null : m))
    return ok
  }, [])
  const addMade = useCallback(async (id: number, ref: string, title: string) => placed(id, await addMusic(ref, title)), [addMusic, placed])
  /**
   * A voiceover goes in as a voice, and the music beds under it (tracks of 8 s or more, so short sound
   * effects are left alone) are set to drop while it speaks. Undo puts them back.
   */
  const addVoice = useCallback(async (id: number, ref: string, title: string, start: number) => {
    clock.play(false)
    const beds = (latest.current?.sound?.tracks ?? []).filter(t => !t.voice && !t.duck && trackLength(t) >= 8)
    const v = await run([{ type: 'music.add', ref, title, start, voice: true }, ...beds.map((t): WireOp => ({ type: 'music.set', trackId: t.id, set: { duck: true } }))],
      beds.length ? `Voiceover added. ${beds.length === 1 ? 'The music drops' : `${beds.length} music tracks drop`} under it.` : 'Voiceover added', 'Add a voiceover')
    const added = v?.project.sound?.tracks.find(t => t.voice && Math.abs(t.start - start) < 0.01 && t.source.ref === ref)
    if (added) selectTrack(added.id)
    return placed(id, !!v)
  }, [run, clock, selectTrack, placed])
  const addEffect = useCallback(async (id: number, ref: string, title: string, start: number) => {
    clock.play(false)
    const v = await run([{ type: 'music.add', ref, title, start, volume: 0.9, fadeOut: 0 }], `${title} added`, `Add ${title.toLowerCase()}`)
    const added = v?.project.sound?.tracks.at(-1)
    if (added) selectTrack(added.id)
    return placed(id, !!v)
  }, [run, clock, selectTrack, placed])
  const removePiece = useCallback((k: Piece | null) => { if (k) { selectPiece(null); run([{ type: 'piece.remove', pieceId: k.id }], `Removed ${pieceName(k)}`) } }, [run, selectPiece])
  const removePieces = useCallback((ids: string[]) => {
    selectPiece(null)
    run(ids.map(id => ({ type: 'piece.remove', pieceId: id })), `Removed ${ids.length} pieces`, `Delete ${ids.length} pieces`)
  }, [run, selectPiece])
  /** Saves what was dragged, as one step. Words resized by a corner get bigger rather than stretched. */
  const commitPieces = useCallback((changes: PieceChange[], label: string) => {
    setPieceDraft(changes)
    const ops = changes.flatMap(c => {
      const k = allPieces.find(x => x.id === c.id)
      return (k && wordsResized(k, c.set)) || [{ type: 'piece.set', pieceId: c.id, set: c.set, label } as WireOp]
    })
    run(ops, undefined, label).finally(() => setPieceDraft(d => (d === changes ? null : d)))
  }, [allPieces, run])
  const centre = useCallback(async (k: Piece) => {
    setCentring(true)
    try { await run([{ type: 'piece.centre', pieceId: k.id }], 'Centred on the dish') } finally { setCentring(false) }
  }, [run])
  /** New words or colour at the playhead, selected so you can change them straight away. */
  const addWords = useCallback(async (op: { text: TextSpec } | { fill: { color: string; color2?: string; angle: number } }) => {
    if (!p) return
    setWriting(false)
    clock.play(false)
    const at = clock.t >= projectLength(p) - 1e-3 ? 0 : toFrame(clock.t, p.canvas.fps)
    const v = await run([{ type: 'piece.add', ...op, start: at }])
    const added = v?.project.pieces?.at(-1)
    if (added) { selectPiece(added.id); clock.seek(added.start) }
  }, [p, clock, run, selectPiece])
  const makeSize = useCallback(async (w: number, h: number) => {
    if (!p) return
    setResizing(`${w}x${h}`)
    try {
      const copy = await editorApi.resize(p.id, w, h)
      toast({ text: `Made a ${w} × ${h} copy`, action: onOpen ? { label: 'Open', run: () => onOpen(copy.id) } : undefined })
    } catch (e) { onError((e as Error).message) } finally { setResizing(null) }
  }, [p, toast, onError, onOpen])
  const duplicatePiece = useCallback(async (k: Piece | null) => {
    if (!k) return
    const v = await run([{ type: 'piece.duplicate', pieceId: k.id }])
    const i = v?.project.pieces?.findIndex(x => x.id === k.id) ?? -1
    const copy = i >= 0 ? v?.project.pieces?.[i + 1] : undefined
    if (copy) selectPiece(copy.id)
  }, [run, selectPiece])
  const setPiece = useCallback((id: string, set: PiecePatch, label: string) => run([{ type: 'piece.set', pieceId: id, set, label }]), [run])
  const cutout = useCallback(async (k: Piece) => {
    setCutting(true)
    try {
      const c = await api.cutout(k.source.url)
      await run([{ type: 'piece.set', pieceId: k.id, set: { ref: c.url, name: `${pieceName(k)}, cut out` }, label: 'Cut out' }], 'Cut out the subject')
    } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) } finally { setCutting(false) }
  }, [run, toast])
  const remove = useCallback((c: Clip | null) => { if (c) { setSelected(null); run([{ type: 'remove', clipId: c.id }], `Removed ${c.source.title}`) } }, [run, setSelected])
  const duplicate = useCallback((c: Clip | null) => { if (c) run([{ type: 'duplicate', clipId: c.id }]) }, [run])
  const moveBy = (c: Clip, by: number) => {
    const i = clips.findIndex(k => k.id === c.id)
    run([{ type: 'move', clipId: c.id, index: Math.max(0, Math.min(clips.length - 1, i + by)) }])
  }
  const stepFrames = useCallback((n: number) => {
    if (!p) return
    clock.play(false)
    const f = 1 / p.canvas.fps
    clock.seek(Math.max(0, Math.min(projectLength(p) - f, toFrame(clock.t, p.canvas.fps) + n * f)))
  }, [p, clock])
  /** Opens Redo seconds for the selected clip (or the one under the playhead), around the playhead. */
  const openRedo = useCallback(() => {
    if (!p) return
    const at = clipAt(p, clock.t)
    const c = sel ?? at?.clip ?? null
    if (!c || (c.source.kind !== 'video' && !c.stack)) { toast({ text: 'Select a video clip to redo some of its seconds.' }); return }
    clock.play(false)
    setSelected(c.id)
    setComparing(false)
    setRedoFor(c.id)
    if (c.stack) { setRange(null); return }
    const i = p.clips.findIndex(k => k.id === c.id)
    const start = starts(p)[i]
    const end = start + clipLength(c)
    // Around the playhead when it's in the clip, else the middle; a bridge needs a moment before it.
    const t = clock.t >= start && clock.t < end ? clock.t : start + (end - start) / 2
    const from = toFrame(Math.max(start + Math.min(0.5, (end - start) / 4), Math.min(end - 1.5, t - 0.75)), p.canvas.fps)
    setRange({ clipId: c.id, from, to: toFrame(Math.min(end, from + 1.5), p.canvas.fps) })
    clock.seek(from)
  }, [p, sel, clock, toast, setSelected, setComparing, setRange])
  const closeRedo = useCallback(() => { setRedoFor(null); setRange(null) }, [setRange])
  // The split handle's aria values, measured (refs can't be read while rendering).
  const [splitSize, setSplitSize] = useState({ max: 800 - MIN_BOTTOM, now: 0 })
  const loaded = !!p
  useEffect(() => {
    const b = body.current, v = viewEl.current
    if (!b || !v) return
    const measure = () => setSplitSize({ max: Math.max(MIN_TOP, b.clientHeight - MIN_BOTTOM), now: v.offsetHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(b); ro.observe(v)
    return () => ro.disconnect()
  }, [loaded])
  const makeTake = useCallback((body: TakeBody) => send(id => editorApi.makeTake(id, body)), [send])

  /** A marker on the playhead's frame (or the one already there, selected). Works while it plays. */
  const addMarker = useCallback(async () => {
    if (!p || !hasContent(p)) return
    const t = Math.min(toFrame(clock.t, p.canvas.fps), Math.max(0, toFrame(projectLength(p) - 1 / p.canvas.fps, p.canvas.fps)))
    const here = p.markers?.find(m => Math.abs(m.t - t) < 1e-6)
    if (here) { selectMarker(here.id); return }
    const v = await run([{ type: 'marker.add', t }], 'Marker added')
    const added = v?.project.markers?.find(m => Math.abs(m.t - t) < 1e-6)
    if (added) selectMarker(added.id)
  }, [p, clock, run, selectMarker])
  const removeMarker = useCallback((m: Marker) => { selectMarker(null); run([{ type: 'marker.remove', markerId: m.id }], `Removed ${m.name}`) }, [run, selectMarker])
  /** To the marker before or after the playhead (playing on if it was). */
  const jumpMarker = useCallback((dir: 1 | -1) => {
    if (!p) return
    const m = nearMarker(p.markers, clock.t, dir, p.canvas.fps)
    if (!m) { toast({ text: !p.markers?.length ? 'No markers yet. Press M to mark a moment.' : dir > 0 ? 'That was the last marker.' : 'That was the first marker.' }); return }
    clock.seek(m.t)
    selectMarker(m.id)
  }, [p, clock, toast, selectMarker])
  /** To the cut before or after the playhead on the main video. */
  const jumpCut = useCallback((dir: 1 | -1) => {
    if (!p) return
    const eps = 0.5 / p.canvas.fps
    const cuts = [...starts(p), laneLength(p)]
    const to = dir > 0 ? cuts.find(c => c > clock.t + eps) : cuts.findLast(c => c < clock.t - eps)
    if (to === undefined) return
    clock.play(false)
    clock.seek(Math.min(to, Math.max(0, projectLength(p) - 1 / p.canvas.fps)))
  }, [p, clock])

  /** Pausing lands on a whole frame, so Split and the frame shown agree. */
  const pause = useCallback(() => {
    if (!clock.playing) return
    clock.play(false)
    if (p) clock.seek(Math.min(projectLength(p) - 1 / p.canvas.fps, toFrame(clock.t, p.canvas.fps)))
  }, [p, clock])
  const toggle = useCallback(() => {
    if (!p || !hasContent(p)) return
    if (clock.playing) { pause(); return }
    if (clock.t >= projectLength(p) - 1 / p.canvas.fps) clock.seek(0)
    clock.play(true)
  }, [p, clock, pause])

  // Keys work on the full page, and in the side panel once you've clicked into it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A control that used the key itself (arrow keys in a row of choices) keeps it.
      if (!p || e.defaultPrevented) return
      const t = e.target instanceof Element ? e.target : document.body
      if (t.closest('input, textarea, select, [contenteditable="true"]') || document.querySelector('.dialog-backdrop')) return
      if (mode === 'dock' && !root.current?.contains(document.activeElement)) return
      const cmd = e.metaKey || e.ctrlKey
      const k = e.key.toLowerCase()
      if (cmd && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return }
      if (cmd && k === 'y') { e.preventDefault(); redo(); return }
      if (cmd && k === 'd') { e.preventDefault(); if (selPiece) duplicatePiece(selPiece); else duplicate(sel); return }
      if (cmd || e.altKey) return
      const del = k === 'delete' || k === 'backspace'
      if (e.key === '?') { e.preventDefault(); setShortcuts(true) }
      else if (k === ' ' && !t.closest('button')) { e.preventDefault(); toggle() }
      else if (k === 'k') pause()
      else if (k === 'l') { if (!clock.playing) toggle() }
      else if (k === 'j') stepFrames(-p.canvas.fps)
      else if (k === 'arrowleft') { e.preventDefault(); stepFrames(e.shiftKey ? -p.canvas.fps : -1) }
      else if (k === 'arrowright') { e.preventDefault(); stepFrames(e.shiftKey ? p.canvas.fps : 1) }
      else if (k === 'arrowup' || k === 'arrowdown') { if (t.closest('[role="separator"], [role="slider"], [role="menu"]')) return; e.preventDefault(); jumpCut(k === 'arrowup' ? -1 : 1) }
      else if (k === 'home') { e.preventDefault(); clock.play(false); clock.seek(0) }
      else if (k === 'end') { e.preventDefault(); clock.play(false); clock.seek(Math.max(0, projectLength(p) - 1 / p.canvas.fps)) }
      else if (k === 's') split()
      else if (k === 'm') addMarker()
      else if (k === '[') jumpMarker(-1)
      else if (k === ']') jumpMarker(1)
      else if (k === '=' || k === '+') timeline.current?.zoomIn()
      else if (k === '-' || k === '_') timeline.current?.zoomOut()
      else if (k === '\\') timeline.current?.fit()
      else if (k === 'n') toggleSnap()
      else if (k === 'f') { if (canFull) toggleFull() }
      else if (k === 'g') { e.preventDefault(); if (hasContent(p)) setGoingTo(true) }
      else if (k === 'r') openRedo()
      else if (del && multi) { e.preventDefault(); removePieces(multi) }
      else if (del && selPiece) { e.preventDefault(); removePiece(selPiece) }
      else if (del && sel) { e.preventDefault(); remove(sel) }
      else if (del && selTrack) { e.preventDefault(); removeTrack(selTrack) }
      else if (del && selMarker) { e.preventDefault(); removeMarker(selMarker) }
      else if (k === 'escape') { if (redoFor) closeRedo(); else if (reframe) setReframe(false); else { setSelected(null); selectPiece(null); selectTrack(null); selectMarker(null) } }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [p, mode, sel, selPiece, selTrack, selMarker, multi, clock, toggle, pause, stepFrames, split, remove, duplicate, removePiece, removePieces, removeTrack, removeMarker, duplicatePiece, undo, redo, openRedo, redoFor, closeRedo, reframe, setSelected, selectPiece, selectTrack, selectMarker, addMarker, jumpMarker, jumpCut, toggleSnap, canFull, toggleFull])

  useEffect(() => () => clock.play(false), [clock])

  const deleteSelected = () => (multi ? removePieces(multi) : selPiece ? removePiece(selPiece) : selTrack ? removeTrack(selTrack) : selMarker ? removeMarker(selMarker) : remove(sel))

  if (missing) {
    return (
      <div className={`ed-root ${mode}`}>
        <div className="ed-missing">
          <h2>This project isn’t here any more</h2>
          <p>It may have been deleted. Your videos are still in the library.</p>
          {onBack ? <button className="primary" onClick={onBack}>See all projects</button> : onClose && <button className="primary" onClick={onClose}>Close</button>}
        </div>
      </div>
    )
  }
  if (!p) return <div className={`ed-root ${mode} loading`} aria-busy="true"><div className="ed-skeleton" /></div>

  const lastUndo = view!.undo.at(-1)
  const lastRedo = view!.redo.at(-1)
  const stackOf = (c: Clip | null): Stack | null => (c?.stack ? view!.stacks[c.stack] ?? null : null)
  const selStack = stackOf(sel)
  const redoClip = redoFor ? p.clips.find(c => c.id === redoFor) ?? null : null
  const redoStart = redoClip ? starts(p)[p.clips.indexOf(redoClip)] : 0
  // Compare: the selected redone clip shows its original seconds for a moment.
  const peek = comparing && sel && selStack && sel.take !== 'original' ? { id: sel.id, stack: selStack } : null
  const shownLane = trimDraft && trimDraft.version === p.version
    ? { ...p, clips: p.clips.map(c => (c.id === trimDraft.clipId ? { ...c, in: trimDraft.in, out: trimDraft.out } : c)) }
    : peek ? { ...p, clips: p.clips.map(c => (c.id === peek.id ? { ...c, source: peek.stack.source, in: peek.stack.from, out: peek.stack.to } : c)) }
    : p
  // A piece being dragged shows where it's going before it's saved.
  const shown: Project = pieceDraft ? { ...shownLane, pieces: shownLane.pieces?.map(k => { const d = pieceDraft.find(x => x.id === k.id); return d ? mergePiece(k, d.set) : k }) } : shownLane
  const jobOf = (ref: string) => { const m = ref.match(/^job:([\w-]+)#(\d+)$/); const j = m && jobs.find(x => x.id === m[1]); return j ? { job: j, index: Number(m![2]) - 1 } : null }
  const seek = (t: number) => { clock.play(false); clock.seek(t) }
  const addItems: AddItem[] = [
    { id: 'media', icon: 'film', label: 'Video or picture', hint: 'From your library or this computer', run: () => setAdding(true) },
    { id: 'words', icon: 'type', label: 'Words or colour', hint: 'A heading, a price tag, a block of colour', run: () => setWriting(true) },
    { id: 'music', icon: 'audio', label: 'Music', hint: hasContent(p) ? 'A song or sound from your library or this computer' : 'Add a clip or a piece first', disabled: !hasContent(p), run: () => setAddingMusic(true) },
    { id: 'make', icon: 'beat', label: 'Make music', hint: hasContent(p) ? 'Your own beat and tune, made here for free' : 'Add a clip or a piece first', disabled: !hasContent(p), run: () => make('music') },
    { id: 'voice', icon: 'mic', label: 'Voiceover', hint: hasContent(p) ? 'Type words to be read, or record your voice' : 'Add a clip or a piece first', disabled: !hasContent(p), run: () => make('voice') },
    { id: 'effects', icon: 'wave', label: 'Sound effect', hint: hasContent(p) ? 'A whoosh, boom or pop at the playhead' : 'Add a clip or a piece first', disabled: !hasContent(p), run: () => make('effects') },
    { id: 'layout', icon: 'layers', label: 'Layout', hint: p.pieces?.length ? 'Side by side, a grid and more' : 'Add pieces on top first', disabled: !p.pieces?.length, run: () => setLaying(multi ?? []) },
  ]

  return (
    <div className={`ed-root ${mode}${topH ? ' sized' : ''}`} ref={root} style={topH ? { ['--top-h' as string]: `${topH}px` } : undefined}>
      <header className="ed-head">
        {onBack && <button className="icon-button" onClick={onBack} aria-label="All projects" title="All projects"><Icon name="left" /></button>}
        <NameField key={`${p.id}:${p.name}`} name={p.name} onSave={name => run([{ type: 'rename', name }])} />
        <span className={`ed-saved tiny ${failed && !busy ? 'ed-unsaved' : 'faint'}`} aria-live="polite">{busy ? 'Saving' : failed ? 'Not saved' : 'Saved'}</span>
        <div className="ed-head-actions">
          <button className="icon-button ed-wide-only" onClick={() => setShortcuts(true)} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)"><Icon name="keyboard" /></button>
          <button className="icon-button" onClick={() => setSettings(true)} aria-label="Project settings" title="Size, frame rate, background and brand"><Icon name="settings" /></button>
          {onDock && <button className="icon-button ed-wide-only" onClick={onDock} aria-label="Keep it on the side" title="Keep it on the side"><Icon name="panel" /></button>}
          {onFull && <button className="icon-button" onClick={onFull} aria-label="Full screen" title="Full screen"><Icon name="expand" /></button>}
          <button className="primary ed-export" onClick={() => { clock.play(false); setExporting(true) }} disabled={!hasContent(p)}>Export</button>
          {onClose && <button className="icon-button" onClick={onClose} aria-label="Close the editor" title="Close"><Icon name="close" /></button>}
        </div>
      </header>

      <div className="ed-body" ref={body}>
        <section className="ed-view" aria-label="Preview" ref={viewEl}>
          <Preview project={shown} clock={clock} muted={muted} wall>
            <PieceLayer project={shown} clock={clock} selected={selPiece?.id ?? null} also={alsoLive} onSelect={pickPiece} onToggle={togglePiece} reframe={reframe} onReframe={setReframe}
              onDraft={setPieceDraft} onCommit={commitPieces} />
          </Preview>
          <Transport project={p} clock={clock} muted={muted} onMute={() => setMuted(m => !m)} onToggle={toggle} onStep={stepFrames}
            goingTo={goingTo} onGoTo={setGoingTo} onMarker={jumpMarker} full={full} onFull={canFull ? toggleFull : undefined} />
        </section>

        <aside className="ed-inspector" aria-label={multi ? 'Selected pieces' : selPiece ? 'Selected piece' : selTrack ? 'Selected music' : selMarker ? 'Selected marker' : sel ? 'Selected clip' : 'Project'}>
          <BrandColors.Provider value={brand.colors}>
          {multi && !redoClip
            ? <MultiPanel project={p} ids={multi}
                onAlign={(how: AlignHow) => run([{ type: 'align', pieceIds: multi, how }])}
                onGroup={() => run([{ type: 'group', pieceIds: multi }], `Grouped ${multi.length} pieces`)}
                onUngroup={() => run([{ type: 'ungroup', pieceIds: multi }], 'Ungrouped')}
                onReveal={async (preset: Preset, gap: number) => {
                  const v = await run([{ type: 'reveal', pieceIds: multi, preset, step: gap }], 'They now come in one after another')
                  const first = v?.project.pieces?.filter(k => multi.includes(k.id)).reduce((a, k) => Math.min(a, k.start), Infinity)
                  if (first !== undefined && Number.isFinite(first)) { clock.seek(first); clock.play(true) }
                }}
                onLayout={() => setLaying(multi)}
                onLock={locked => run(multi.map(id => ({ type: 'piece.set', pieceId: id, set: { locked } })), undefined, locked ? 'Lock' : 'Unlock')}
                onRemove={() => removePieces(multi)}
                onPick={k => selectPiece(k.id)} onDone={() => selectPiece(null)} />
            : selPiece && !redoClip
            ? <PieceView project={p} piece={selPiece} clock={clock} reframe={reframe}
                onSet={(set, label) => setPiece(selPiece.id, set, label)}
                onMotion={preset => run([{ type: 'motion', pieceId: selPiece.id, preset }])}
                onOrder={index => run([{ type: 'piece.order', pieceId: selPiece.id, index }])}
                onDuplicate={() => duplicatePiece(selPiece)} onRemove={() => removePiece(selPiece)}
                onSplit={() => { clock.play(false); run([{ type: 'piece.split', pieceId: selPiece.id, at: clock.t }]) }}
                onReframe={setReframe} onReplace={() => setReplacing(selPiece.id)}
                onCutout={selPiece.source.kind === 'image' && !selPiece.text && !selPiece.fill ? () => cutout(selPiece) : undefined} cutting={cutting}
                onCentre={selPiece.source.kind === 'image' && !selPiece.text && !selPiece.fill ? () => centre(selPiece) : undefined} centring={centring}
                onSeek={seek} onDone={() => selectPiece(null)} />
            : selTrack && !redoClip
            ? <MusicPanel key={selTrack.id} project={p} track={selTrack}
                onSet={(set, label) => run([{ type: 'music.set', trackId: selTrack.id, set, label }])}
                onMix={clipVolume => run([{ type: 'mix', clipVolume }])}
                onBeatCut={every => run([{ type: 'beat.cut', trackId: selTrack.id, every }], every > 1 ? 'Cuts now land on the bar' : 'Cuts now land on the beat')}
                onRemove={() => removeTrack(selTrack)}
                onSeek={seek} onDone={() => selectTrack(null)} />
            : selMarker && !redoClip
            ? <MarkerPanel project={p} marker={selMarker}
                onSet={set => run([{ type: 'marker.set', markerId: selMarker.id, set }])}
                onRemove={() => removeMarker(selMarker)}
                onPick={m => { selectMarker(m.id); seek(m.t) }}
                onSeek={seek} onDone={() => selectMarker(null)} />
            : redoClip
            ? <RedoPanel key={redoClip.id + (redoClip.stack ?? '')} project={p} clip={redoClip} clipStart={redoStart} stack={stackOf(redoClip)} range={range}
                onRange={setRange} onWindow={onWindow} onClose={closeRedo} onMake={makeTake} />
            : sel
            ? <ClipPanel key={sel.id + p.version} project={p} clip={sel} onTrim={(a, b) => run([{ type: 'trim', clipId: sel.id, in: a, out: b }])}
                onMove={by => moveBy(sel, by)} onDuplicate={() => duplicate(sel)} onRemove={() => remove(sel)}
                onOpen={jobOf(sel.source.ref) ? () => setViewer(jobOf(sel.source.ref)) : undefined} onDone={() => setSelected(null)}
                onSeek={seek}
                takes={selStack && <Takes clip={sel} stack={selStack} comparing={comparing} onCompare={setComparing}
                  onUse={take => { setComparing(false); run([{ type: 'take', clipId: sel.id, take }]) }}
                  onAnother={openRedo}
                  onStop={t => send(id => editorApi.takeAction(id, t.id, 'stop'))}
                  onCheck={t => send(id => editorApi.takeAction(id, t.id, 'check'))} />} />
            : <Outline project={p} history={view!.undo} selectedMarker={null}
                onPickClip={(id, t) => { setSelected(id); seek(t) }}
                onPickPiece={k => { pickPiece(k.id); clock.play(false); if (clock.t < k.start || clock.t >= k.start + k.length) clock.seek(k.start) }}
                onPickMarker={m => { selectMarker(m.id); seek(m.t) }}
                onAddMarker={addMarker} onSettings={() => setSettings(true)}
                onCopied={(text, ok) => toast({ text, tone: ok ? undefined : 'error' })} />}
          </BrandColors.Provider>
        </aside>

        <div className="ed-split" role="separator" aria-orientation="horizontal" aria-label="Resize the preview and the timeline" tabIndex={0}
          aria-valuemin={MIN_TOP} aria-valuemax={Math.round(splitSize.max)} aria-valuenow={Math.round(topH ?? splitSize.now)}
          onPointerDown={startSplit} onDoubleClick={() => saveTop(null)} onKeyDown={splitKey} title="Drag to give the timeline more room (double-click to reset)" />

        <div className="ed-tools" role="toolbar" aria-label="Edit">
          <AddMenu items={addItems} />
          <span className="ed-tools-sep" aria-hidden="true" />
          <button className="secondary" onClick={split} disabled={!hasContent(p)} title="Split at the playhead (S)"><Icon name="scissors" />Split</button>
          <button className="secondary" onClick={addMarker} disabled={!hasContent(p)} title="Mark this moment (M)"><Icon name="flag" /><span className="ed-tool-label">Marker</span></button>
          <button className="secondary" onClick={openRedo} disabled={!p.clips.some(c => c.source.kind === 'video' || c.stack)} aria-pressed={!!redoFor} title="Remake a few seconds with AI (R)"><Icon name="sparkle" /><span className="ed-tool-label">Redo seconds</span></button>
          <button className="icon-button ed-tool-dup" onClick={() => (selPiece ? duplicatePiece(selPiece) : duplicate(sel))} disabled={(!sel && !selPiece) || !!multi} aria-label={selPiece ? 'Duplicate the selected piece' : 'Duplicate the selected clip'} title="Duplicate (⌘D)"><Icon name="copy" /></button>
          <button className="icon-button" onClick={deleteSelected} disabled={!sel && !selPiece && !selTrack && !selMarker} aria-label={multi ? `Delete the ${multi.length} selected pieces` : selPiece ? 'Delete the selected piece' : selTrack ? 'Delete the selected music' : selMarker ? 'Delete the selected marker' : 'Delete the selected clip'} title="Delete (⌫)"><Icon name="trash" /></button>
          <span className="ed-tools-gap" />
          {/* Kept in reach: where the tools scroll sideways (a phone), Undo and Redo stay pinned to the right edge. */}
          <span className="ed-tools-history">
          <button className="icon-button" onClick={undo} disabled={!lastUndo} aria-label={lastUndo ? `Undo ${lower(lastUndo.label)}` : 'Nothing to undo'} title={lastUndo ? `Undo ${lower(lastUndo.label)} (⌘Z)` : 'Nothing to undo'}><Icon name="undo" /></button>
          <button className="icon-button" onClick={redo} disabled={!lastRedo} aria-label={lastRedo ? `Redo ${lower(lastRedo.label)}` : 'Nothing to redo'} title={lastRedo ? `Redo ${lower(lastRedo.label)} (⇧⌘Z)` : 'Nothing to redo'}><Icon name="redo" /></button>
          </span>
        </div>

        <Timeline ref={timeline} project={p} clock={clock} selected={sel?.id ?? null} onSelect={id => { setSelected(id); setComparing(false); if (id !== redoFor) closeRedo() }} onEdit={run} onDraft={setTrimDraft}
          selectedPiece={selPiece?.id ?? null} onSelectPiece={id => { pickPiece(id); if (id) closeRedo() }}
          selectedTrack={selTrack?.id ?? null} onSelectTrack={id => { selectTrack(id); if (id) closeRedo() }}
          selectedMarker={selMarker?.id ?? null} onSelectMarker={id => { selectMarker(id); if (id) closeRedo() }}
          snap={snap} onSnap={toggleSnap} onAddMusic={() => setAddingMusic(true)}
          range={redoClip && !redoClip.stack && range ? { from: range.from, to: range.to, min: redoStart, max: redoStart + clipLength(redoClip), window: win } : redoClip?.stack && win ? { from: win.from, to: win.to, min: win.from, max: win.to, window: win, fixed: true } : null}
          onRange={(from, to) => { if (range) setRange({ ...range, from, to }) }} stacks={view!.stacks} />
      </div>

      {adding && <AddMediaDialog where={hasContent(p) ? 'top' : 'lane'} onClose={() => setAdding(false)} onPick={async (ref, where: AddWhere) => {
        setAdding(false)
        clock.play(false)
        if (where === 'top') {
          // On top from the playhead (from the start if the playhead is at the very end).
          const at = clock.t >= projectLength(p) - 1e-3 ? 0 : toFrame(clock.t, p.canvas.fps)
          const v = await run([{ type: 'piece.add', ref, start: at }])
          const added = v?.project.pieces?.at(-1)
          if (added) { selectPiece(added.id); clock.seek(added.start) }
          return
        }
        const v = await run([{ type: 'add', ref }])
        if (v) {
          const added = v.project.clips.at(-1)
          if (added) { setSelected(added.id); clock.seek(starts(v.project).at(-1) ?? 0) }
        }
      }} />}
      {replacing && <AddMediaDialog replacing={pieceName(p.pieces?.find(k => k.id === replacing) ?? { source: { title: 'piece' } } as Piece)} onClose={() => setReplacing(null)} onPick={ref => {
        const id = replacing
        setReplacing(null)
        run([{ type: 'piece.set', pieceId: id, set: { ref }, label: 'Replace' }])
      }} />}
      {laying && <LayoutDialog project={p} t={clock.t} initial={laying} onClose={() => setLaying(null)} onError={onError} onApply={(ids: string[], layout: Layout | 'saved', gap: number, margin: number, boxes?: Box[]) => {
        setLaying(null)
        run([{ type: 'arrange', pieceIds: ids, layout, gap, margin, ...(boxes ? { boxes } : {}) }], `Laid out ${ids.length} ${ids.length === 1 ? 'piece' : 'pieces'}`)
      }} />}
      {addingMusic && <AddMusicDialog onClose={() => setAddingMusic(false)} onPick={addMusic} onMake={() => make('music')} />}
      {making?.what === 'music' && <MusicMakerDialog key={making.id} onClose={() => setMaking(null)} onMade={(ref, title) => addMade(making.id, ref, title)} videoLength={projectLength(p)} />}
      {making?.what === 'voice' && <VoiceDialog key={making.id} onClose={() => setMaking(null)} onMade={(ref, title, start) => addVoice(making.id, ref, title, start)} at={making.at} atText={timecode(making.at, p.canvas.fps)}
        onRecordStart={() => { clock.seek(making.at); clock.play(true) }} onRecordStop={() => clock.play(false)} />}
      {making?.what === 'effects' && <EffectsDialog key={making.id} onClose={() => setMaking(null)} onMade={(ref, title, start) => addEffect(making.id, ref, title, start)} at={making.at} atText={timecode(making.at, p.canvas.fps)} />}
      {writing && <AddTextDialog canvas={p.canvas} brand={brand} onClose={() => setWriting(false)} onText={text => addWords({ text })} onFill={fill => addWords({ fill })} />}
      {exporting && <ExportDialog project={p} onClose={() => setExporting(false)} />}
      {settings && <ProjectSettings project={p} onClose={() => setSettings(false)} onCanvas={(c, label) => run([{ type: 'canvas', ...c }], label)}
        brand={brand} onBrand={saveBrand} onSize={makeSize} resizing={resizing} />}
      {shortcuts && <Shortcuts onClose={() => setShortcuts(false)} />}
    </div>
  )
}

const NO_CLIPS: Clip[] = []
const NO_PIECES: Piece[] = []
const NO_IDS: string[] = []

/**
 * Words resized on the preview: by a corner they get bigger or smaller (re-drawn sharp, not stretched);
 * by a side they wrap at the new width. Null when it's not words, or only a move.
 */
function wordsResized(k: Piece, set: PiecePatch): WireOp[] | null {
  const t = k.text
  if (!t || !set.box) return null
  const b = { ...k.box, ...set.box }
  const sx = b.w / k.box.w
  const sy = b.h / k.box.h
  if (Math.abs(sx - 1) < 1e-3 && Math.abs(sy - 1) < 1e-3) return null
  const r = (n: number) => Math.round(n * 10) / 10
  let text: Partial<TextSpec>
  if (Math.abs(sx - sy) < 0.04 || Math.abs(sx - 1) < 1e-3) {
    const s = Math.abs(sx - 1) < 1e-3 ? sy : (sx + sy) / 2
    text = {
      size: Math.max(6, Math.round(t.size * s)), tracking: r(t.tracking * s), width: t.width ? Math.round(t.width * s) : 0,
      ...(t.bg ? { bg: { ...t.bg, padX: Math.round(t.bg.padX * s), padY: Math.round(t.bg.padY * s), radius: Math.round(t.bg.radius * s) } } : {}),
      ...(t.stroke ? { stroke: { ...t.stroke, width: r(t.stroke.width * s) } } : {}),
    }
  } else {
    const spill = Math.ceil(t.size * 0.08) + (t.stroke?.width ?? 0)
    text = { width: Math.max(t.size, Math.round(b.w - 2 * ((t.bg?.padX ?? 0) + spill))) }
  }
  // The box first, so the new words line up inside where you dragged to.
  return [
    { type: 'piece.set', pieceId: k.id, set: { ...set, box: b }, label: 'Resize' },
    { type: 'piece.set', pieceId: k.id, set: { text: text as TextSpec }, label: 'Resize' },
  ]
}

/** A piece with a change applied, for showing a drag before it's saved. */
function mergePiece(k: Piece, set: PiecePatch): Piece {
  return { ...k, ...set, box: set.box ? { ...k.box, ...set.box } : k.box, focus: set.focus ? { ...k.focus, ...set.focus } : k.focus, source: set.source ?? k.source } as Piece
}

/** The piece panel, following the playhead (for the pose shown and where keys go). */
function PieceView(props: Omit<React.ComponentProps<typeof PiecePanel>, 't'> & { clock: Clock }) {
  const { t } = useClock(props.clock)
  const { clock: _c, ...rest } = props
  void _c
  return <PiecePanel {...rest} t={t} />
}
export type TrimDraft = { clipId: string; in: number; out: number; version: number }
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

function NameField({ name, onSave }: { name: string; onSave: (name: string) => Promise<unknown> }) {
  const [value, setValue] = useState(name)
  // If it didn't save, show the name that's really saved.
  const save = () => { const v = value.trim(); if (v && v !== name) onSave(v).then(r => { if (!r) setValue(name) }); else setValue(name) }
  return (
    <input className="ed-name" value={value} aria-label="Project name" maxLength={80}
      onChange={e => setValue(e.target.value)} onBlur={save}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setValue(name); setTimeout(() => (e.target as HTMLInputElement).blur()) } }} />
  )
}

function Transport({ project, clock, muted, onMute, onToggle, onStep, goingTo, onGoTo, onMarker, full, onFull }: {
  project: Project; clock: Clock; muted: boolean; onMute: () => void; onToggle: () => void; onStep: (n: number) => void
  /** Typing a time to go to. */
  goingTo: boolean; onGoTo: (on: boolean) => void
  onMarker: (dir: 1 | -1) => void
  full: boolean; onFull?: () => void
}) {
  const { t, playing } = useClock(clock)
  const fps = project.canvas.fps
  const total = projectLength(project)
  const hit = t < laneLength(project) ? clipAt(project, t) : null
  const anySound = project.clips.some(c => c.source.hasAudio) || !!project.pieces?.some(k => k.source.hasAudio && k.volume > 0)
  const has = hasContent(project)
  const marks = !!project.markers?.length
  return (
    <div className="ed-transport">
      <span className="ed-time num">
        {goingTo
          ? <GoTo t={t} fps={fps} onGo={v => { clock.play(false); clock.seek(Math.min(v, Math.max(0, total - 1 / fps))); onGoTo(false) }} onCancel={() => onGoTo(false)} />
          : <button className="ed-time-now" onClick={() => onGoTo(true)} disabled={!has} title="Go to a time (G)" aria-label={`At ${timecode(Math.min(t, total), fps)}. Go to a time`}><strong>{timecode(Math.min(t, total), fps)}</strong></button>}
        <span className="faint"> of {timecode(total, fps)}</span>
      </span>
      <div className="ed-transport-mid">
        {marks && <button className="icon-button ed-wide-only" onClick={() => onMarker(-1)} aria-label="Previous marker" title="Previous marker ([)"><Icon name="left" /></button>}
        <button className="icon-button" onClick={() => onStep(-1)} disabled={!has} aria-label="Back one frame" title="Back one frame (←)"><Icon name="back" /></button>
        <button className="ed-play" onClick={onToggle} disabled={!has} aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause (Space)' : 'Play (Space)'}><Icon name={playing ? 'pause' : 'play'} /></button>
        <button className="icon-button" onClick={() => onStep(1)} disabled={!has} aria-label="Forward one frame" title="Forward one frame (→)"><Icon name="forward" /></button>
        {marks && <button className="icon-button ed-wide-only" onClick={() => onMarker(1)} aria-label="Next marker" title="Next marker (])"><Icon name="chevron" /></button>}
      </div>
      <span className="ed-transport-end">
        <span className="tiny faint num ed-frame">{hit ? `Clip ${hit.index + 1}, frame ${Math.round((hit.sourceTime) * (hit.clip.source.kind === 'video' ? hit.clip.source.fps : fps)) + 1}` : ''}</span>
        <button className="icon-button" onClick={onMute} disabled={!anySound} aria-pressed={muted} aria-label={!anySound ? 'No sound in these clips' : muted ? 'Turn sound on' : 'Mute'} title={!anySound ? 'No sound in these clips' : muted ? 'Sound on' : 'Mute'}><Icon name={muted || !anySound ? 'mute' : 'volume'} /></button>
        {onFull && <button className="icon-button" onClick={onFull} aria-pressed={full} aria-label={full ? 'Leave full screen' : 'Full screen preview'} title={full ? 'Leave full screen (F)' : 'Full screen preview (F)'}><Icon name="expand" /></button>}
      </span>
    </div>
  )
}

/** Type a time (1:02:03, 75.5, 1:02.15) and go there. */
function GoTo({ t, fps, onGo, onCancel }: { t: number; fps: number; onGo: (t: number) => void; onCancel: () => void }) {
  const [text, setText] = useState(timecode(t, fps))
  const [bad, setBad] = useState(false)
  const go = () => { const v = parseTime(text, fps); if (v === null) setBad(true); else onGo(v) }
  return (
    <span className="ed-goto">
      <input autoFocus className="num" value={text} aria-label="Go to a time, like 1:02:03 or 75.5" aria-invalid={bad || undefined}
        onFocus={e => e.currentTarget.select()} onChange={e => { setText(e.target.value); setBad(false) }}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); go() } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel() } }}
        onBlur={onCancel} />
      {bad && <span className="tiny ed-bad" role="alert">Try 1:02:03 or 75.5</span>}
    </span>
  )
}

function Seconds({ label, value, min, max, step, onCommit }: { label: string; value: number; min: number; max: number; step: number; onCommit: (v: number) => Promise<unknown> }) {
  const [text, setText] = useState(value.toFixed(2))
  const send = (v: number) => { onCommit(v).then(r => { if (!r) setText(value.toFixed(2)) }) }
  const commit = () => {
    const n = Number(text.replace(',', '.'))
    if (!Number.isFinite(n)) { setText(value.toFixed(2)); return }
    const v = Math.max(min, Math.min(max, n))
    setText(v.toFixed(2))
    if (Math.abs(v - value) > 1e-4) send(v)
  }
  return (
    <label className="ed-num">
      <span>{label}</span>
      <input inputMode="decimal" value={text} onChange={e => setText(e.target.value)} onBlur={commit}
        onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const n = Math.max(min, Math.min(max, (Number(text) || 0) + (e.key === 'ArrowUp' ? step : -step))); setText(n.toFixed(2)); send(n) }
        }} />
      <span className="unit">s</span>
    </label>
  )
}

function MusicPanel({ project, track: t, onSet, onMix, onBeatCut, onRemove, onSeek, onDone }: {
  project: Project; track: Track
  onSet: (set: TrackPatch, label: string) => Promise<unknown>; onMix: (clipVolume: number) => Promise<unknown>
  onBeatCut: (every: number) => Promise<unknown>; onRemove: () => void; onSeek: (t: number) => void; onDone: () => void
}) {
  const len = trackLength(t)
  const total = projectLength(project)
  const beats = timelineBeats(t).length
  const ownSound = project.clips.some(c => c.source.hasAudio) || (project.pieces ?? []).some(k => k.source.kind === 'video' && k.source.hasAudio)
  const f = 1 / project.canvas.fps
  const mins = (n: number) => clockTime(Math.round(n))
  return (
    <div className="ed-panel">
      <div className="ed-panel-head">
        <div className="ed-panel-title">
          <span className="tiny faint">{t.voice ? 'Voice' : 'Music'}</span>
          <h3>{t.name || t.source.title}</h3>
        </div>
        <button className="quiet" onClick={onDone}>Done</button>
      </div>
      <p className="tiny faint num">{mins(t.source.duration)} long{t.bpm && !t.voice ? `, ${Math.round(t.bpm)} beats a minute` : ''}{trackEnd(t) > total + 0.01 ? `. It fades out where the video ends.` : ''}</p>
      <Slider label="Volume" value={Math.round(t.volume * 100)} min={0} max={200} unit="%" onCommit={v => onSet({ volume: v / 100 }, 'Volume of')} />
      <div className="ed-nums">
        <Seconds label="Starts at" value={t.start} min={0} max={Math.max(0, total - 0.1)} step={f} onCommit={v => onSet({ start: v }, 'Move')} />
        <Seconds label="Plays from" value={t.in} min={0} max={t.out - 0.1} step={f} onCommit={v => onSet({ in: v }, 'Trim')} />
        <Seconds label="Until" value={t.out} min={t.in + 0.1} max={t.source.duration} step={f} onCommit={v => onSet({ out: v }, 'Trim')} />
      </div>
      <div className="ed-nums">
        <Seconds label="Fade in" value={t.fadeIn} min={0} max={len / 2} step={0.1} onCommit={v => onSet({ fadeIn: v }, 'Fade')} />
        <Seconds label="Fade out" value={t.fadeOut} min={0} max={len / 2} step={0.1} onCommit={v => onSet({ fadeOut: v }, 'Fade')} />
      </div>
      {t.voice
        ? <p className="tiny faint">A voice. Music set to be quieter under talking drops while it speaks.</p>
        : <Toggle id={`ed-duck-${t.id}`} title="Quieter under talking" hint="Drops while the video’s own sound or a voiceover plays, so voices stay clear."
            on={t.duck} onToggle={() => onSet({ duck: !t.duck }, t.duck ? 'Stop ducking' : 'Duck')} />}
      {ownSound && <Slider label="The video’s own sound" value={Math.round((project.sound?.clipVolume ?? 1) * 100)} min={0} max={200} unit="%" onCommit={v => onMix(v / 100)} />}
      {project.clips.length > 0 && !t.voice && (
        beats
          ? <div className="ed-panel-row">
              <button className="secondary" onClick={() => onBeatCut(1)} title="Each cut in the main video moves to the nearest beat">Cut to the beat</button>
              <button className="secondary" onClick={() => onBeatCut(4)} title="Each cut moves to the nearest bar (every fourth beat)">Cut to the bar</button>
            </div>
          : <p className="tiny faint">No steady beat was found in this music, so cuts can’t follow it.</p>
      )}
      <div className="ed-panel-row">
        <button className="secondary" onClick={() => onSeek(Math.min(t.start, Math.max(0, total - f)))}>Go to start</button>
        <button className="danger" onClick={onRemove}><Icon name="trash" />Delete</button>
      </div>
    </div>
  )
}

function ClipPanel({ project, clip, onTrim, onMove, onDuplicate, onRemove, onOpen, onDone, onSeek, takes }: {
  project: Project; clip: Clip
  onTrim: (a: number, b: number) => Promise<unknown>; onMove: (by: number) => void; onDuplicate: () => void; onRemove: () => void
  onOpen?: () => void; onDone: () => void; onSeek: (t: number) => void
  /** The takes of a redone span, shown first. */
  takes?: React.ReactNode
}) {
  const i = project.clips.findIndex(c => c.id === clip.id)
  const start = starts(project)[i]
  const s = clip.source
  const max = s.kind === 'image' ? 60 : s.duration
  const f = 1 / (s.kind === 'video' ? s.fps : project.canvas.fps)
  return (
    <div className="ed-panel">
      <div className="ed-panel-head">
        <div className="ed-panel-title">
          <span className="tiny faint">Clip {i + 1} of {project.clips.length}</span>
          <h3>{s.title}</h3>
        </div>
        <button className="quiet" onClick={onDone}>Done</button>
      </div>
      <p className="tiny faint num">{s.kind === 'image' ? 'Still image' : `${s.duration.toFixed(2)} s video, ${s.fps} fps${s.hasAudio ? ', with sound' : ''}`}, {s.width} × {s.height}</p>
      {takes}
      {!clip.stack && <div className="ed-nums">
        <Seconds label={s.kind === 'image' ? 'Show for' : 'Starts at'} value={s.kind === 'image' ? clipLength(clip) : clip.in} min={s.kind === 'image' ? 0.1 : 0} max={s.kind === 'image' ? 60 : clip.out - 0.1} step={f}
          onCommit={v => (s.kind === 'image' ? onTrim(clip.in, clip.in + v) : onTrim(v, clip.out))} />
        {s.kind === 'video' && <Seconds label="Ends at" value={clip.out} min={clip.in + 0.1} max={max} step={f} onCommit={v => onTrim(clip.in, v)} />}
      </div>}
      <div className="ed-panel-row">
        <button className="secondary" onClick={() => onSeek(start)}>Go to start</button>
        <button className="secondary" onClick={() => onSeek(start + clipLength(clip) - 1 / project.canvas.fps)}>Go to end</button>
      </div>
      <div className="ed-panel-row">
        <button className="secondary" onClick={() => onMove(-1)} disabled={i === 0}>Move earlier</button>
        <button className="secondary" onClick={() => onMove(1)} disabled={i === project.clips.length - 1}>Move later</button>
      </div>
      <div className="ed-panel-row">
        <button className="secondary" onClick={onDuplicate}><Icon name="copy" />Duplicate</button>
        <button className="danger" onClick={onRemove}><Icon name="trash" />Delete</button>
      </div>
      {onOpen && <button className="quiet ed-open" onClick={onOpen}>Open in library</button>}
    </div>
  )
}
