/**
 * The Editor's project: one main video lane of clips played back to back (cut, trim, reorder, split),
 * pieces placed anywhere on top, and a music lane under it all. Every change is an Op, applied by the same pure function on
 * the server, in the browser and for Claude, so they can never disagree.
 */

import { alignBoxes, contentRect, layoutBoxes, pieceEnd, poseAt, presetKeys, savedBoxes, FONTS, NO_EDGES, type AlignHow, type Box, type FillSpec, type Key, type Layout, type Piece, type Preset, type TextSpec } from './pieces'
import { beatCuts, cleanTrack, copySound, emptySound, newTrackId, timelineBeats, MAX_TRACKS, type AudioSource, type Sound, type TrackPatch } from './sound'
import { isMarkerColor, newMarkerId, sortMarkers, MARKER_NAME_MAX, MAX_MARKERS, type Marker, type MarkerColor } from './marks'

/** The library "model" for videos exported from the editor. */
export const EDITOR_ENDPOINT = 'take-one/editor'

export type SourceKind = 'video' | 'image'

export type Source = {
  /** "job:<id>#<n>" for a library creation (1-based), else the media URL. */
  ref: string
  url: string
  kind: SourceKind
  /** Seconds; for a still, how long it may be shown at most. */
  duration: number
  width: number
  height: number
  fps: number
  hasAudio: boolean
  title: string
}

export type Clip = {
  id: string
  source: Source
  /** Seconds into the source where the clip starts and ends. */
  in: number
  out: number
  /** Redone seconds: the stack of takes this clip shows one of ("original" or a take id). */
  stack?: string
  take?: string
}

/** One attempt at redoing a span. Takes are only ever added, never replaced. */
export type Take = {
  id: string
  /** 1, 2, 3… in the order they were asked for. */
  n: number
  engine: string
  model: string
  modelTitle: string
  /** This take's own change, and the full prompt that was sent (frozen). */
  change: string
  prompt: string
  resolution?: string
  state: 'making' | 'finishing' | 'ready' | 'failed'
  jobId?: string
  /** The finished take, cut to the span, colour-matched and blended in (a /api/media URL). */
  url?: string
  cost: number | null
  error?: string
  author: Author
  createdAt: number
  finishedAt?: number
  /** The free seam check, once it has looked. */
  check?: SeamCheck
  /** What the clip showed when this take was asked for: it takes that one's place when it's ready. */
  over?: string
}

export type SeamCheck = {
  state: 'looking' | 'done' | 'failed'
  /** How alike the frames on each side of the two seams are, 0–1 (measured, free). */
  match?: { start: number; end: number }
  verdict?: 'good' | 'small' | 'redo'
  advice?: string
  error?: string
}

/** The seconds being redone in one clip, and every take of them. */
export type Stack = {
  id: string
  /** The original file and the span of it (seconds into it) that the takes replace. */
  source: Source
  from: number
  to: number
  /** The original prompt the clip was made with, when it came from the library. */
  basePrompt: string
  takes: Take[]
  createdAt: number
}

export type Canvas = { width: number; height: number; fps: number }

export type Project = {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  /** Goes up by one with every change; edits name the version they were made against. */
  version: number
  canvas: Canvas
  clips: Clip[]
  /** Videos and pictures placed anywhere on the frame, over the main lane. The first is at the back. */
  pieces?: Piece[]
  /** What shows where nothing else does (a hex colour). */
  background?: string
  /** An LED wall's cabinets, drawn faintly over the preview so nothing important sits on a seam. */
  wall?: Wall
  /** Music under the video, and how loud the video's own sound is. */
  sound?: Sound
  /** Named moments on the timeline, in time order. */
  markers?: Marker[]
}

/** Everything about a piece you can change in one edit. */
/** How many LED cabinets across and down the screen is built from. */
export type Wall = { across: number; down: number }

export type PiecePatch = Partial<Omit<Piece, 'id' | 'source'>> & { source?: Source }

export type Author = 'you' | 'claude'

/** One step in the history: what it was, who did it, and the project before it (for Undo). */
export type Step = { label: string; author: Author; at: number; before: Project }

/** Stacks live beside the history, not in it: an Undo never loses a take you paid for. */
export type ProjectFile = { project: Project; undo: Step[]; redo: Step[]; trashedAt?: number; stacks?: Record<string, Stack> }

export type Op =
  | { type: 'add'; source: Source; index?: number; in?: number; out?: number }
  | { type: 'split'; at: number }
  | { type: 'trim'; clipId: string; in?: number; out?: number }
  | { type: 'move'; clipId: string; index: number }
  | { type: 'remove'; clipId: string }
  | { type: 'duplicate'; clipId: string }
  | { type: 'rename'; name: string }
  | { type: 'canvas'; width?: number; height?: number; fps?: number; background?: string; wall?: Wall | null }
  /** Puts a video or picture on the frame as a piece (at the front). */
  | { type: 'piece.add'; source: Source; id?: string; start?: number; length?: number; in?: number; out?: number; box?: Box; loop?: boolean; text?: TextSpec; fill?: FillSpec }
  /** Changes a piece: where it is, its size, shape, timing, motion, how it mixes. `label` names the step. */
  | { type: 'piece.set'; pieceId: string; set: PiecePatch; label?: string }
  | { type: 'piece.remove'; pieceId: string }
  | { type: 'piece.duplicate'; pieceId: string; id?: string }
  /** Moves a piece forward or back: 0 is the very back. */
  | { type: 'piece.order'; pieceId: string; index: number }
  /** Cuts a piece in two at a timeline time. */
  | { type: 'piece.split'; pieceId: string; at: number; id?: string }
  /** Lays pieces out (left to right as they are now) in one of the layouts. */
  | { type: 'arrange'; pieceIds: string[]; layout: Layout | 'saved'; gap?: number; margin?: number; boxes?: Box[] }
  /** Turns the picture inside a piece's box so this point of it (fractions across and down) sits in the middle. */
  | { type: 'piece.centre'; pieceId: string; x: number; y: number }
  /** Pieces that move and are picked together (a dish and its price), or apart again. */
  | { type: 'group'; pieceIds: string[]; id?: string }
  | { type: 'ungroup'; pieceIds: string[] }
  /** Lines pieces up, or spaces them evenly (one piece lines up with the frame). */
  | { type: 'align'; pieceIds: string[]; how: AlignHow }
  /** Gives pieces the same motion one after another, `step` seconds apart, in the order you can see. */
  | { type: 'reveal'; pieceIds: string[]; preset: Preset; step?: number }
  /** Gives a piece one of the ready-made motions (or none). */
  | { type: 'motion'; pieceId: string; preset: Preset; delay?: number }
  /** Cuts seconds `from`–`to` (into the clip's file) out as their own clip, ready for takes. */
  | { type: 'span'; clipId: string; from: number; to: number; stack: string }
  /** Shows another take (or the original) in a redone clip. */
  | { type: 'take'; clipId: string; take: string; source: Source; in: number; out: number; label: string }
  /** Puts a sound file on the music lane. `beats` (seconds into the file) come from listening to it. */
  | { type: 'music.add'; source: AudioSource; id?: string; start?: number; in?: number; out?: number; volume?: number; fadeIn?: number; fadeOut?: number; duck?: boolean; voice?: boolean; bpm?: number; beats?: number[] }
  /** Changes a music track: when it starts, which seconds play, how loud, its fades, ducking. */
  | { type: 'music.set'; trackId: string; set: TrackPatch; label?: string }
  | { type: 'music.remove'; trackId: string }
  /** How loud the video's own sound is: 0 is silent, 1 as recorded, 2 twice as loud. */
  | { type: 'mix'; clipVolume: number }
  /** Re-times the main lane so every cut lands on a beat of a track (`every` 4 = on the bar). */
  | { type: 'beat.cut'; trackId: string; every?: number }
  /** A named moment at t (a chapter, a beat, a note). */
  | { type: 'marker.add'; t: number; name?: string; color?: MarkerColor; id?: string }
  | { type: 'marker.set'; markerId: string; set: { t?: number; name?: string; color?: MarkerColor } }
  | { type: 'marker.remove'; markerId: string }

/** Shortest clip, seconds. */
export const MIN_CLIP = 0.1
/** How long a still is shown when it's added. */
export const STILL_SECONDS = 3
/** Longest a still can be stretched to. */
export const STILL_MAX = 60
export const HISTORY = 200

export const clipLength = (c: Clip) => Math.max(0, c.out - c.in)
/** How long the main lane plays. */
export const laneLength = (p: Pick<Project, 'clips'>) => p.clips.reduce((n, c) => n + clipLength(c), 0)
/** How long the whole video is: the main lane, or the last piece to leave if that's later. */
export const projectLength = (p: Pick<Project, 'clips' | 'pieces'>) => Math.max(laneLength(p), ...(p.pieces ?? []).map(pieceEnd), 0)
/** Whether there's anything to play or export. */
export const hasContent = (p: Pick<Project, 'clips' | 'pieces'>) => p.clips.length > 0 || (p.pieces?.length ?? 0) > 0

/** Where each clip starts on the timeline. */
export function starts(p: Pick<Project, 'clips'>): number[] {
  const out: number[] = []
  let t = 0
  for (const c of p.clips) { out.push(t); t += clipLength(c) }
  return out
}

/** The clip playing at timeline time t, and the source time it shows. The very end maps to the last frame. */
export function clipAt(p: Pick<Project, 'clips'>, t: number): { index: number; clip: Clip; start: number; sourceTime: number } | null {
  if (!p.clips.length) return null
  const s = starts(p)
  let i = s.findIndex((st, k) => t >= st && t < st + clipLength(p.clips[k]))
  if (i < 0) i = t < 0 ? 0 : p.clips.length - 1
  const clip = p.clips[i]
  const local = Math.min(Math.max(0, t - s[i]), clipLength(clip))
  return { index: i, clip, start: s[i], sourceTime: clip.in + local }
}

/** Snap a time to the start of its frame at fps. */
export const toFrame = (t: number, fps: number) => Math.round(t * fps) / fps

/** Microseconds: enough to keep frame-exact times (1/30 s) exact through every edit. */
const round = (n: number) => Math.round(n * 1e6) / 1e6

export const newClipId = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
export const newPieceId = () => 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

const fail = (message: string) => Object.assign(new Error(message), { status: 400 })

/** A short label for the history ("Split at 0:04.12"). */
export function describe(op: Op, p: Project): string {
  const name = (id: string) => p.clips.find(c => c.id === id)?.source.title ?? 'clip'
  const piece = (id: string) => { const k = p.pieces?.find(x => x.id === id); return k ? k.name || k.source.title : 'piece' }
  const track = (id: string) => { const t = p.sound?.tracks.find(x => x.id === id); return t ? t.name || t.source.title : 'music' }
  switch (op.type) {
    case 'add': return `Add ${op.source.title}`
    case 'split': return `Split at ${timecode(op.at, p.canvas.fps)}`
    case 'trim': return `Trim ${name(op.clipId)}`
    case 'move': return `Move ${name(op.clipId)}`
    case 'remove': return `Remove ${name(op.clipId)}`
    case 'duplicate': return `Duplicate ${name(op.clipId)}`
    case 'rename': return 'Rename project'
    case 'canvas': if (op.wall !== undefined && op.width === undefined && op.height === undefined && !op.background) return op.wall ? 'Change the wall cabinets' : 'Hide the wall view'
      return op.background && op.width === undefined && op.height === undefined && op.fps === undefined ? 'Change the background' : 'Change size'
    case 'piece.add': return `Add ${op.source.title} on top`
    case 'piece.set': return `${op.label ?? 'Change'} ${piece(op.pieceId)}`
    case 'piece.remove': return `Remove ${piece(op.pieceId)}`
    case 'piece.duplicate': return `Duplicate ${piece(op.pieceId)}`
    case 'piece.order': return `Move ${piece(op.pieceId)} ${op.index > (p.pieces?.findIndex(x => x.id === op.pieceId) ?? 0) ? 'forward' : 'back'}`
    case 'piece.split': return `Split ${piece(op.pieceId)}`
    case 'arrange': return `Lay out ${op.pieceIds.length} pieces`
    case 'piece.centre': return `Centre ${piece(op.pieceId)} on the dish`
    case 'group': return `Group ${op.pieceIds.length} pieces`
    case 'ungroup': return 'Ungroup'
    case 'align': return op.how === 'across' || op.how === 'down' ? 'Space evenly' : `Line up ${op.pieceIds.length === 1 ? piece(op.pieceIds[0]) : `${op.pieceIds.length} pieces`}`
    case 'reveal': return `Reveal ${op.pieceIds.length} pieces in order`
    case 'motion': return op.preset === 'still' ? `Stop ${piece(op.pieceId)} moving` : `Animate ${piece(op.pieceId)}`
    case 'span': return `Redo ${timecode(op.from, p.canvas.fps)} to ${timecode(op.to, p.canvas.fps)} of ${name(op.clipId)}`
    case 'take': return `Use ${op.label}`
    case 'music.add': return `Add ${op.source.title} as music`
    case 'music.set': return `${op.label ?? 'Change'} ${track(op.trackId)}`
    case 'music.remove': return `Remove ${track(op.trackId)}`
    case 'mix': return op.clipVolume <= 0 ? 'Mute the video’s own sound' : 'Change the video’s own sound level'
    case 'beat.cut': return `Cut to the beat of ${track(op.trackId)}`
    case 'marker.add': return `Add marker${op.name?.trim() ? ` ${op.name.trim()}` : ''} at ${timecode(op.t, p.canvas.fps)}`
    case 'marker.set': {
      const m = p.markers?.find(x => x.id === op.markerId)
      const what = m?.name || 'marker'
      return op.set.t !== undefined && op.set.name === undefined && op.set.color === undefined ? `Move ${what}` : op.set.name !== undefined && op.set.t === undefined ? `Rename ${what}` : `Change ${what}`
    }
    case 'marker.remove': return `Remove ${p.markers?.find(x => x.id === op.markerId)?.name || 'marker'}`
  }
}

/**
 * Applies one change and returns the new project (the input is never modified). Throws a plain,
 * user-facing error for anything that can't be done.
 */
export function apply(p: Project, op: Op): Project {
  const next: Project = { ...p, clips: p.clips.map(c => ({ ...c })), canvas: { ...p.canvas }, pieces: (p.pieces ?? []).map(k => ({ ...k })) }
  if (p.sound) next.sound = copySound(p.sound)
  if (p.markers) next.markers = p.markers.map(m => ({ ...m }))
  const findMarker = (id: string) => {
    const i = next.markers?.findIndex(m => m.id === id) ?? -1
    if (i < 0) throw fail('That marker isn’t in the project any more.')
    return i
  }
  const markerTime = (t: number) => {
    if (!Number.isFinite(t)) throw fail('Give the marker a time in seconds.')
    return round(toFrame(Math.max(0, t), next.canvas.fps))
  }
  const markerName = (name: string | undefined, fallback: string) => (name ?? fallback).replace(/\s+/g, ' ').trim().slice(0, MARKER_NAME_MAX) || fallback
  const sound = () => (next.sound ??= emptySound())
  const findTrack = (id: string) => {
    const i = next.sound?.tracks.findIndex(t => t.id === id) ?? -1
    if (i < 0) throw fail('That music isn’t in the project any more.')
    return i
  }
  const pieces = next.pieces!
  const findPiece = (id: string) => {
    const i = pieces.findIndex(k => k.id === id)
    if (i < 0) throw fail('That piece isn’t in the project any more.')
    return i
  }
  const find = (id: string) => {
    const i = next.clips.findIndex(c => c.id === id)
    if (i < 0) throw fail('That clip isn’t in the project any more.')
    return i
  }
  const max = (c: Clip) => c.source.kind === 'image' ? STILL_MAX : c.source.duration
  switch (op.type) {
    case 'add': {
      const s = op.source
      const limit = s.kind === 'image' ? STILL_MAX : s.duration
      const a = round(Math.max(0, Math.min(op.in ?? 0, limit - MIN_CLIP)))
      const b = round(Math.max(a + MIN_CLIP, Math.min(op.out ?? (s.kind === 'image' ? STILL_SECONDS : s.duration), limit)))
      const index = Math.max(0, Math.min(op.index ?? next.clips.length, next.clips.length))
      next.clips.splice(index, 0, { id: newClipId(), source: s, in: a, out: b })
      // The first clip sets the project's size and frame rate.
      if (p.clips.length === 0) {
        const k = Math.min(1, 7680 / s.width, 4320 / s.height)
        next.canvas = { width: even(s.width * k), height: even(s.height * k), fps: s.kind === 'video' ? Math.min(120, s.fps) : p.canvas.fps }
      }
      break
    }
    case 'split': {
      const hit = clipAt(next, op.at)
      if (!hit) throw fail('Add a clip first.')
      const cut = round(toFrame(hit.sourceTime - hit.clip.in, next.canvas.fps) + hit.clip.in)
      if (cut - hit.clip.in < MIN_CLIP || hit.clip.out - cut < MIN_CLIP) throw fail('Move the playhead away from the edge of the clip to split it.')
      // Halves of a redone clip are plain clips: a take always fills the whole span.
      const { stack: _s, take: _t, ...plain } = hit.clip
      void _s; void _t
      const right: Clip = { ...plain, id: newClipId(), in: cut }
      next.clips[hit.index] = { ...plain, out: cut }
      next.clips.splice(hit.index + 1, 0, right)
      break
    }
    case 'trim': {
      const i = find(op.clipId)
      const c = next.clips[i]
      let a = op.in ?? c.in
      let b = op.out ?? c.out
      a = round(Math.max(0, Math.min(a, max(c) - MIN_CLIP)))
      b = round(Math.min(max(c), Math.max(b, a + MIN_CLIP)))
      next.clips[i] = { ...c, in: a, out: b }
      break
    }
    case 'move': {
      const i = find(op.clipId)
      const [c] = next.clips.splice(i, 1)
      next.clips.splice(Math.max(0, Math.min(op.index, next.clips.length)), 0, c)
      break
    }
    case 'remove': {
      next.clips.splice(find(op.clipId), 1)
      break
    }
    case 'duplicate': {
      const i = find(op.clipId)
      next.clips.splice(i + 1, 0, { ...next.clips[i], id: newClipId() })
      break
    }
    case 'rename': {
      const name = op.name.trim().slice(0, 80)
      if (!name) throw fail('Give the project a name.')
      next.name = name
      break
    }
    case 'canvas': {
      const w = op.width ?? p.canvas.width
      const h = op.height ?? p.canvas.height
      const fps = op.fps ?? p.canvas.fps
      if (!(w >= 64 && w <= 7680 && h >= 64 && h <= 4320)) throw fail('Choose a size between 64 and 7680 pixels.')
      if (!(fps >= 1 && fps <= 120)) throw fail('Choose a frame rate between 1 and 120.')
      next.canvas = { width: even(w), height: even(h), fps }
      if (op.background !== undefined) {
        if (!HEX.test(op.background)) throw fail('Choose a colour like #1a1a1a.')
        next.background = op.background.toLowerCase()
      }
      if (op.wall === null) delete next.wall
      else if (op.wall) next.wall = { across: Math.max(1, Math.min(64, Math.round(op.wall.across))), down: Math.max(1, Math.min(64, Math.round(op.wall.down))) }
      break
    }
    case 'piece.add': {
      const s = op.source
      const C = next.canvas
      const total = projectLength(p)
      const start = round(Math.max(0, op.start ?? 0))
      // A picture stays for the rest of the video (or 5 s); a video plays once.
      const a = s.kind === 'video' ? Math.max(0, Math.min(op.in ?? 0, s.duration - MIN_CLIP)) : 0
      const b = s.kind === 'video' ? Math.max(a + MIN_CLIP, Math.min(op.out ?? s.duration, s.duration)) : s.duration
      const length = op.length ?? (s.kind === 'video' ? b - a : total - start >= 1 ? total - start : 5)
      // Half the frame's size, its own shape, in the middle (or where it was dropped).
      const k = Math.min((C.width * 0.5) / s.width, (C.height * 0.5) / s.height)
      const w = Math.round(s.width * k)
      const h = Math.round(s.height * k)
      // Words land at their real size; a colour fills a third of the frame.
      const natural = op.text ? { w: s.width, h: s.height } : op.fill ? { w: Math.round(C.width / 3), h: Math.round(C.height / 3) } : { w, h }
      // Words always take their own size; a box only says where they go.
      const box = op.text && op.box ? { x: op.box.x, y: op.box.y, ...natural } : op.box ?? { x: Math.round((C.width - natural.w) / 2), y: Math.round((C.height - natural.h) / 2), ...natural }
      // Asked to show a video for longer than it lasts: it loops, rather than being cut short.
      const loop = s.kind === 'video' && (op.loop ?? (op.length !== undefined && op.length > b - a + 1e-3))
      pieces.push(cleanPiece({
        ...(op.text ? { text: op.text } : {}), ...(op.fill ? { fill: op.fill } : {}),
        id: op.id ?? newPieceId(), source: s, in: a, out: b, start, length, loop,
        box, rotation: 0, opacity: 1, fit: 'fill', focus: { x: 0.5, y: 0.5 }, zoom: 1,
        shape: 'rect', radius: 0, feather: { ...NO_EDGES }, border: { width: 0, color: '#ffffff' }, blend: 'normal', volume: 1,
      }, C))
      break
    }
    case 'piece.set': {
      const i = findPiece(op.pieceId)
      const cur = pieces[i]
      const set = op.set
      const merged: Piece = {
        ...cur, ...set,
        box: set.box ? { ...cur.box, ...set.box } : cur.box,
        focus: set.focus ? { ...cur.focus, ...set.focus } : cur.focus,
        feather: set.feather ? { ...cur.feather, ...set.feather } : cur.feather,
        border: set.border ? { ...cur.border, ...set.border } : cur.border,
        id: cur.id,
      }
      // A new file in the same place: it plays from its start, for as long as the piece was on screen.
      if (set.source && set.source.url !== cur.source.url) {
        merged.in = set.in ?? 0
        merged.out = set.out ?? set.source.duration
        if (set.source.kind === 'video' && !merged.loop && set.length === undefined) merged.length = Math.min(cur.length, merged.out - merged.in)
      }
      if ('keys' in set && !set.keys?.length) delete merged.keys
      // New words: the box takes their new size at 1:1, anchored where they line up (in the box sent, if any).
      if (merged.text && set.source) {
        const { width: w, height: h } = set.source
        const b = merged.box
        const x = merged.text.align === 'left' ? b.x : merged.text.align === 'right' ? b.x + b.w - w : b.x + (b.w - w) / 2
        merged.box = { x: Math.round(x), y: Math.round(b.y + (b.h - h) / 2), w, h }
      }
      for (const f of ['shadow', 'group', 'text', 'fill'] as const) if (f in set && set[f] === undefined) delete merged[f]
      pieces[i] = cleanPiece(merged, next.canvas)
      break
    }
    case 'piece.remove': {
      pieces.splice(findPiece(op.pieceId), 1)
      break
    }
    case 'piece.duplicate': {
      const i = findPiece(op.pieceId)
      const k = pieces[i]
      const { group: _g, ...copy } = k
      void _g
      pieces.splice(i + 1, 0, { ...copy, id: op.id ?? newPieceId(), box: { ...k.box, x: k.box.x + 40, y: k.box.y + 40 }, keys: k.keys?.map(x => ({ ...x })) })
      break
    }
    case 'piece.order': {
      const i = findPiece(op.pieceId)
      const [k] = pieces.splice(i, 1)
      pieces.splice(Math.max(0, Math.min(op.index, pieces.length)), 0, k)
      break
    }
    case 'piece.split': {
      const i = findPiece(op.pieceId)
      const k = pieces[i]
      const local = round(toFrame(op.at - k.start, next.canvas.fps))
      if (local < MIN_CLIP || k.length - local < MIN_CLIP) throw fail('Move the playhead inside the piece, away from its ends, to split it.')
      const pose = poseAt(k, local)
      const at: Key = { t: local, ...pose, ease: k.keys?.findLast(x => x.t <= local)?.ease ?? 'smooth' }
      const left: Piece = { ...k, length: local, keys: k.keys ? [...k.keys.filter(x => x.t < local), at] : undefined }
      const span = Math.max(0.001, k.out - k.in)
      const into = k.source.kind === 'video' ? (k.loop ? k.in + (local % span) : k.in + Math.min(local, span - MIN_CLIP)) : k.in
      const right: Piece = {
        ...k, id: op.id ?? newPieceId(), start: round(k.start + local), length: round(k.length - local), in: round(into),
        keys: k.keys ? [{ ...at, t: 0 }, ...k.keys.filter(x => x.t > local).map(x => ({ ...x, t: round(x.t - local) }))] : undefined,
      }
      // A looping piece's second half starts its loop again from the beginning.
      if (k.loop && k.source.kind === 'video') right.in = k.in
      pieces.splice(i, 1, cleanPiece(left, next.canvas), cleanPiece(right, next.canvas))
      break
    }
    case 'arrange': {
      const chosen = op.pieceIds.map(id => pieces[findPiece(id)])
      if (!chosen.length) throw fail('Choose the pieces to lay out.')
      const gap = Math.max(0, Math.min(400, op.gap ?? 24))
      const margin = Math.max(0, Math.min(400, op.margin ?? 0))
      if (op.layout === 'saved' && !op.boxes?.length) throw fail('That layout has no places in it.')
      const boxes = op.layout === 'saved' ? savedBoxes(op.boxes!.slice(0, 40), next.canvas) : layoutBoxes(op.layout, chosen.length, next.canvas, gap, margin)
      // Keep the order you can see: left to right (top to bottom for a stack); the biggest takes the big slot.
      const cx = (k: Piece) => k.box.x + k.box.w / 2
      const cy = (k: Piece) => k.box.y + k.box.h / 2
      const area = (k: Piece) => k.box.w * k.box.h
      const order = [...chosen].sort(op.layout === 'stack' ? (a, b) => cy(a) - cy(b)
        : op.layout === 'grid' ? (a, b) => (Math.abs(cy(a) - cy(b)) > 40 ? cy(a) - cy(b) : cx(a) - cx(b))
        : op.layout === 'hero' || op.layout === 'corner' ? (a, b) => area(b) - area(a) || cx(a) - cx(b)
        : op.layout === 'saved' ? () => 0
        : (a, b) => cx(a) - cx(b))
      order.forEach((k, n) => {
        const box = boxes[Math.min(n, boxes.length - 1)]
        pieces[pieces.indexOf(k)] = cleanPiece({ ...k, box, rotation: 0, keys: k.keys?.map(x => ({ ...x, rotation: 0 })) }, next.canvas)
      })
      break
    }
    case 'motion': {
      const i = findPiece(op.pieceId)
      const k = pieces[i]
      const keys = presetKeys(op.preset, k, next.canvas, op.delay ?? 0)
      const { keys: _old, ...rest } = k
      void _old
      pieces[i] = cleanPiece(keys ? { ...rest, keys } : rest, next.canvas)
      break
    }
    case 'piece.centre': {
      const i = findPiece(op.pieceId)
      const k = pieces[i]
      const c = contentRect({ ...k, focus: { x: 0.5, y: 0.5 } })
      const f = (box: number, size: number, at: number) => (Math.abs(box - size) < 0.5 ? 0.5 : Math.max(0, Math.min(1, (box / 2 - at * size) / (box - size))))
      pieces[i] = cleanPiece({ ...k, focus: { x: f(k.box.w, c.w, op.x), y: f(k.box.h, c.h, op.y) } }, next.canvas)
      break
    }
    case 'group': {
      const idx = [...new Set(op.pieceIds)].map(findPiece)
      if (idx.length < 2) throw fail('Choose at least two pieces to group.')
      const id = op.id && /^g[a-z0-9]{3,30}$/.test(op.id) ? op.id : `g${Math.random().toString(36).slice(2, 10)}`
      for (const i of idx) pieces[i] = { ...pieces[i], group: id }
      break
    }
    case 'ungroup': {
      for (const i of op.pieceIds.map(findPiece)) { const { group: _g, ...rest } = pieces[i]; void _g; pieces[i] = rest }
      break
    }
    case 'align': {
      const idx = [...new Set(op.pieceIds)].map(findPiece)
      if (!idx.length) throw fail('Choose the pieces to line up.')
      const boxes = alignBoxes(idx.map(i => pieces[i].box), op.how, next.canvas)
      idx.forEach((i, n) => { pieces[i] = cleanPiece({ ...pieces[i], box: boxes[n] }, next.canvas) })
      break
    }
    case 'reveal': {
      const idx = [...new Set(op.pieceIds)].map(findPiece)
      if (!idx.length) throw fail('Choose the pieces to reveal.')
      const step = Math.max(0, Math.min(10, op.step ?? 0.35))
      // The order you read them in: top row first, then left to right.
      const order = [...idx].sort((a, b) => {
        const A = pieces[a].box, B = pieces[b].box
        return Math.abs(A.y - B.y) > Math.min(A.h, B.h) / 2 ? A.y - B.y : A.x - B.x
      })
      const first = Math.min(...idx.map(i => pieces[i].start))
      order.forEach((i, n) => {
        const k = pieces[i]
        const delay = Math.max(0, first + n * step - k.start)
        const keys = presetKeys(op.preset, k, next.canvas, delay)
        const { keys: _old, ...rest } = k
        void _old
        pieces[i] = cleanPiece(keys ? { ...rest, keys } : rest, next.canvas)
      })
      break
    }
    case 'span': {
      const i = find(op.clipId)
      const c = next.clips[i]
      if (c.source.kind !== 'video') throw fail('Only video seconds can be redone.')
      if (c.stack) throw fail('These seconds are already being redone. Make another take instead.')
      const a = round(Math.max(c.in, op.from))
      const b = round(Math.min(c.out, op.to))
      if (b - a < MIN_CLIP) throw fail('Choose at least a few frames to redo.')
      const pieces: Clip[] = []
      if (a - c.in >= MIN_CLIP) pieces.push({ ...c, id: newClipId(), out: a })
      pieces.push({ ...c, id: c.id, in: a, out: b, stack: op.stack, take: 'original' })
      if (c.out - b >= MIN_CLIP) pieces.push({ ...c, id: newClipId(), in: b })
      // A sliver shorter than a clip can be stays with the span instead.
      if (a - c.in < MIN_CLIP) pieces[pieces.findIndex(x => x.id === c.id)].in = c.in
      if (c.out - b < MIN_CLIP) pieces[pieces.findIndex(x => x.id === c.id)].out = c.out
      next.clips.splice(i, 1, ...pieces)
      break
    }
    case 'take': {
      const i = find(op.clipId)
      const c = next.clips[i]
      if (!c.stack) throw fail('That clip has no takes.')
      next.clips[i] = { ...c, source: op.source, in: round(op.in), out: round(op.out), take: op.take }
      break
    }
    case 'music.add': {
      const s = sound()
      if (s.tracks.length >= MAX_TRACKS) throw fail(`A project holds up to ${MAX_TRACKS} music tracks. Remove one first.`)
      const id = op.id && !s.tracks.some(t => t.id === op.id) ? op.id : newTrackId()
      s.tracks.push(cleanTrack({
        id, source: op.source, start: op.start ?? 0, in: op.in ?? 0, out: op.out ?? op.source.duration,
        volume: op.volume ?? (op.voice ? 1 : 0.8), fadeIn: op.fadeIn ?? 0, fadeOut: op.fadeOut ?? (op.voice ? 0.1 : 1), duck: op.duck ?? false, voice: op.voice, bpm: op.voice ? undefined : op.bpm, beats: op.voice ? undefined : op.beats,
      }))
      break
    }
    case 'music.set': {
      const s = sound()
      const i = findTrack(op.trackId)
      const t = s.tracks[i]
      const { name, start, in: a, out: b, volume, fadeIn, fadeOut, duck } = op.set
      s.tracks[i] = cleanTrack({
        ...t,
        ...(name !== undefined ? { name } : {}),
        ...(start !== undefined ? { start } : {}),
        ...(a !== undefined ? { in: a } : {}),
        ...(b !== undefined ? { out: b } : {}),
        ...(volume !== undefined ? { volume } : {}),
        ...(fadeIn !== undefined ? { fadeIn } : {}),
        ...(fadeOut !== undefined ? { fadeOut } : {}),
        ...(duck !== undefined ? { duck } : {}),
      })
      break
    }
    case 'music.remove': {
      sound().tracks.splice(findTrack(op.trackId), 1)
      break
    }
    case 'mix': {
      sound().clipVolume = round(Math.min(2, Math.max(0, Number.isFinite(op.clipVolume) ? op.clipVolume : 1)))
      break
    }
    case 'beat.cut': {
      const t = sound().tracks[findTrack(op.trackId)]
      const beats = timelineBeats(t, op.every ?? 1)
      if (!beats.length) throw fail('No beat was found in that music, so there’s nothing to cut to.')
      if (!next.clips.length) throw fail('Add clips to the main video first.')
      const outs = beatCuts(next.clips.map(c => ({ id: c.id, in: c.in, out: c.out, max: max(c), fixed: !!c.stack })), beats)
      if (!outs.size) throw fail('None of the cuts could move onto a beat without running past the end of its clip.')
      next.clips = next.clips.map(c => outs.has(c.id) ? { ...c, out: outs.get(c.id)! } : c)
      break
    }
    case 'marker.add': {
      const list = (next.markers ??= [])
      if (list.length >= MAX_MARKERS) throw fail(`A project holds up to ${MAX_MARKERS} markers. Remove some first.`)
      const t = markerTime(op.t)
      if (list.some(m => Math.abs(m.t - t) < 1e-6)) throw fail('There’s already a marker on this frame.')
      const id = op.id && !list.some(m => m.id === op.id) ? op.id : newMarkerId()
      list.push({ id, t, name: markerName(op.name, `Marker ${list.length + 1}`), color: isMarkerColor(op.color) ? op.color : 'yellow' })
      next.markers = sortMarkers(list)
      break
    }
    case 'marker.set': {
      const list = next.markers!
      const i = findMarker(op.markerId)
      const m = list[i]
      const t = op.set.t === undefined ? m.t : markerTime(op.set.t)
      if (t !== m.t && list.some(x => x.id !== m.id && Math.abs(x.t - t) < 1e-6)) throw fail('There’s already a marker on that frame.')
      list[i] = { ...m, t, name: op.set.name === undefined ? m.name : markerName(op.set.name, m.name), color: isMarkerColor(op.set.color) ? op.set.color : m.color }
      next.markers = sortMarkers(list)
      break
    }
    case 'marker.remove': {
      next.markers!.splice(findMarker(op.markerId), 1)
      if (!next.markers!.length) delete next.markers
      break
    }
    default: throw fail('That edit isn’t known.')
  }
  next.version = p.version + 1
  next.updatedAt = Date.now()
  return next
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)
const HEX = /^#[0-9a-fA-F]{6}$/
const hex = (c: unknown, d: string) => (typeof c === 'string' && HEX.test(c) ? c.toLowerCase() : d)

/** Words with every value in range (the type engine draws exactly this). */
export function cleanText(t: TextSpec): TextSpec {
  const out: TextSpec = {
    text: String(t.text ?? '').replace(/\r/g, '').slice(0, 2000) || ' ',
    font: FONTS.some(f => f.id === t.font) ? t.font : 'SF Pro',
    weight: Math.round(clamp(t.weight, 100, 900, 400) / 100) * 100,
    size: Math.round(clamp(t.size, 6, 2000, 64)),
    color: hex(t.color, '#ffffff'),
    align: t.align === 'center' || t.align === 'right' ? t.align : 'left',
    line: Math.round(clamp(t.line, 0.7, 3, 1.2) * 100) / 100,
    tracking: Math.round(clamp(t.tracking, -50, 400, 0) * 10) / 10,
    width: Math.round(clamp(t.width, 0, 16000, 0)),
    caps: !!t.caps,
  }
  if (t.bg) out.bg = { color: hex(t.bg.color, '#000000'), padX: Math.round(clamp(t.bg.padX, 0, 1000, 0)), padY: Math.round(clamp(t.bg.padY, 0, 1000, 0)), radius: Math.round(clamp(t.bg.radius, 0, 2000, 0)) }
  if (t.stroke && t.stroke.width > 0) out.stroke = { width: Math.round(clamp(t.stroke.width, 0, 200, 0) * 10) / 10, color: hex(t.stroke.color, '#000000') }
  return out
}
const clamp = (n: unknown, lo: number, hi: number, fallback: number) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback)
const BLEND_IDS = ['normal', 'screen', 'multiply', 'overlay', 'add']
const EASE_IDS = ['linear', 'smooth', 'in', 'out']

/** Keeps every value of a piece in range, so nothing sent (by you or Claude) can break the preview or the export. */
export function cleanPiece(k: Piece, canvas: Canvas): Piece {
  const W = canvas.width
  const H = canvas.height
  const s = k.source
  const w = Math.round(clamp(k.box.w, 8, W * 4, W / 2))
  const h = Math.round(clamp(k.box.h, 8, H * 4, H / 2))
  const a = s.kind === 'video' ? round(clamp(k.in, 0, Math.max(0, s.duration - MIN_CLIP), 0)) : 0
  const b = s.kind === 'video' ? round(clamp(k.out, a + MIN_CLIP, s.duration, s.duration)) : s.duration
  const loop = s.kind === 'video' && !!k.loop
  const maxLen = s.kind === 'video' && !loop ? b - a : 3600
  const length = round(clamp(k.length, MIN_CLIP, maxLen, Math.min(maxLen, 5)))
  const half = Math.min(w, h) / 2
  const edge = (n: unknown) => Math.round(clamp(n, 0, half, 0))
  const out: Piece = {
    id: k.id, source: s, in: a, out: b, start: round(clamp(k.start, 0, 3600, 0)), length, loop,
    box: { x: Math.round(clamp(k.box.x, -W * 3, W * 4, 0)), y: Math.round(clamp(k.box.y, -H * 3, H * 4, 0)), w, h },
    rotation: normDeg(clamp(k.rotation, -3600, 3600, 0)),
    opacity: clamp(k.opacity, 0, 1, 1),
    fit: k.fit === 'fit' ? 'fit' : 'fill',
    focus: { x: clamp(k.focus?.x, 0, 1, 0.5), y: clamp(k.focus?.y, 0, 1, 0.5) },
    zoom: clamp(k.zoom, 1, 8, 1),
    shape: k.shape === 'circle' ? 'circle' : 'rect',
    radius: edge(k.radius),
    feather: { l: edge(k.feather?.l), r: edge(k.feather?.r), t: edge(k.feather?.t), b: edge(k.feather?.b) },
    border: { width: Math.round(clamp(k.border?.width, 0, Math.min(100, half), 0)), color: HEX.test(k.border?.color ?? '') ? k.border.color.toLowerCase() : '#ffffff' },
    blend: BLEND_IDS.includes(k.blend) ? k.blend : 'normal',
    volume: clamp(k.volume, 0, 2, 1),
  }
  const name = typeof k.name === 'string' ? k.name.trim().slice(0, 60) : ''
  if (name) out.name = name
  if (k.hidden) out.hidden = true
  if (k.locked) out.locked = true
  if (typeof k.group === 'string' && /^g[a-z0-9]{3,30}$/.test(k.group)) out.group = k.group
  if (k.shadow) out.shadow = { x: Math.round(clamp(k.shadow.x, -400, 400, 0)), y: Math.round(clamp(k.shadow.y, -400, 400, 0)), blur: Math.round(clamp(k.shadow.blur, 0, 300, 0)), color: hex(k.shadow.color, '#000000'), opacity: clamp(k.shadow.opacity, 0, 1, 0.5) }
  if (k.backdrop && out.fit === 'fit') out.backdrop = true
  if (k.text) out.text = cleanText(k.text)
  if (k.fill) out.fill = { color: hex(k.fill.color, '#e8c27a'), ...(k.fill.color2 && HEX.test(k.fill.color2) ? { color2: k.fill.color2.toLowerCase() } : {}), angle: Math.round(clamp(k.fill.angle, -360, 360, 90)) }
  if (k.keys?.length) {
    const keys = k.keys.slice(0, 60).map((x): Key => ({
      t: round(clamp(x.t, 0, length, 0)),
      dx: Math.round(clamp(x.dx, -W * 4, W * 4, 0)), dy: Math.round(clamp(x.dy, -H * 4, H * 4, 0)),
      scale: clamp(x.scale, 0.05, 10, 1), rotation: clamp(x.rotation, -3600, 3600, 0), opacity: clamp(x.opacity, 0, 1, 1),
      ease: EASE_IDS.includes(x.ease) ? x.ease : 'smooth',
    })).sort((p, q) => p.t - q.t)
    // Two keys at the same moment: the later one wins.
    out.keys = keys.filter((x, i) => i === keys.length - 1 || keys[i + 1].t - x.t > 1e-4)
  }
  return out
}
const normDeg = (d: number) => { const r = ((d + 180) % 360 + 360) % 360 - 180; return Math.round(r * 100) / 100 }

/** 0:04.12 (minutes, seconds, frame); from an hour on, 1:02:04.12. */
export function timecode(t: number, fps: number): string {
  const rate = Math.max(1, Math.round(fps))
  const total = Math.max(0, Math.round(t * rate))
  const f = total % rate
  const secs = Math.floor(total / rate)
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const ss = `${String(secs % 60).padStart(2, '0')}.${String(f).padStart(2, '0')}`
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

export function emptyProject(id: string, name: string): Project {
  const now = Date.now()
  return { id, name, createdAt: now, updatedAt: now, version: 0, canvas: { width: 1920, height: 1080, fps: 30 }, clips: [] }
}

/**
 * The same design on another canvas (vertical, square, an LED size). Each piece keeps its place relative
 * to the frame and is sized by how much the frame shrank or grew; motion, corners, soft edges, borders,
 * shadows and words scale with it. Words are drawn again at their new size by the server.
 */
export function resized(p: Project, width: number, height: number): Project {
  const W2 = even(Math.max(64, Math.min(7680, width)))
  const H2 = even(Math.max(64, Math.min(4320, height)))
  const sx = W2 / p.canvas.width
  const sy = H2 / p.canvas.height
  const s = Math.min(sx, sy)
  const canvas = { ...p.canvas, width: W2, height: H2 }
  const pieces = (p.pieces ?? []).map(k => {
    const t = k.text
    // A background that filled the frame (a picture, video or colour, not words) fills the new one.
    const { width: W, height: H } = p.canvas
    const full = !t && k.box.x <= W * 0.02 && k.box.y <= H * 0.02 && k.box.x + k.box.w >= W * 0.98 && k.box.y + k.box.h >= H * 0.98
    const cx = full ? W2 / 2 : (k.box.x + k.box.w / 2) * sx
    const cy = full ? H2 / 2 : (k.box.y + k.box.h / 2) * sy
    const w = full ? W2 * (k.box.w / W) : k.box.w * s
    const h = full ? H2 * (k.box.h / H) : k.box.h * s
    return cleanPiece({
      ...k,
      box: { x: cx - w / 2, y: cy - h / 2, w, h },
      radius: k.radius * s,
      feather: { l: k.feather.l * s, r: k.feather.r * s, t: k.feather.t * s, b: k.feather.b * s },
      border: { ...k.border, width: k.border.width ? Math.max(1, k.border.width * s) : 0 },
      ...(k.shadow ? { shadow: { ...k.shadow, x: k.shadow.x * s, y: k.shadow.y * s, blur: k.shadow.blur * s } } : {}),
      ...(t ? { text: { ...t, size: t.size * s, tracking: t.tracking * s, width: t.width * s, ...(t.bg ? { bg: { ...t.bg, padX: t.bg.padX * s, padY: t.bg.padY * s, radius: t.bg.radius * s } } : {}), ...(t.stroke ? { stroke: { ...t.stroke, width: t.stroke.width * s } } : {}) } } : {}),
      keys: k.keys?.map(x => ({ ...x, dx: x.dx * sx, dy: x.dy * sy })),
    }, canvas)
  })
  const { wall: _w, ...rest } = p
  void _w
  return { ...rest, canvas, pieces }
}
