'use client'
import { useEffect, useMemo, useRef } from 'react'
import { clipAt, laneLength, projectLength, starts, toFrame, type Project } from '@/lib/editor/model'
import { backdropBlur, contentRect, featherMask, onScreen, pieceSourceTime, poseAt, shadowCss, BACKDROP_DIM, type Piece } from '@/lib/editor/pieces'
import type { Clock } from '@/lib/client/editor'
import { MusicPlayer } from './MusicPlayer'

const BLEND_CSS: Record<Piece['blend'], string> = { normal: 'normal', screen: 'screen', multiply: 'multiply', overlay: 'overlay', add: 'plus-lighter' }

/**
 * Plays the timeline: one <video> per source file on the main lane (so cuts inside the same file never
 * reload), stills as images, and every piece drawn on top at its place, shape and pose. Everything sits
 * on one canvas at the project's real size, scaled to fit, so pieces blend with what's behind them
 * exactly as the export does. The playhead clock drives it; while the main lane plays, its video drives
 * the clock. When paused, every seek lands in the middle of a frame.
 */
export function Preview({ project, clock, muted, wall = false, children }: { project: Project; clock: Clock; muted: boolean; wall?: boolean; children?: React.ReactNode }) {
  const els = useRef(new Map<string, HTMLVideoElement | HTMLImageElement>())
  const pieceEls = useRef(new Map<string, HTMLDivElement>())
  const stage = useRef<HTMLDivElement>(null)
  // Keyed on the files only, so a trim (or a trim being dragged) doesn't reset the players.
  const files = [...new Set(project.clips.map(c => `${c.source.kind}:${c.source.url}`))].join('\n')
  const sources = useMemo(() => files ? files.split('\n').map(f => ({ kind: f.slice(0, f.indexOf(':')) as 'video' | 'image', url: f.slice(f.indexOf(':') + 1) })) : [], [files])
  const projectRef = useRef(project)
  useEffect(() => { projectRef.current = project }, [project])
  const pieces = project.pieces ?? NO_PIECES
  const pieceKey = pieces.map(k => `${k.id}:${k.source.url}`).join('|')

  useEffect(() => {
    const media = els.current
    const pieceMedia = pieceEls.current
    let raf = 0
    let last = performance.now()
    let shown = ''
    const frame = () => 1 / projectRef.current.canvas.fps

    const show = (url: string) => {
      if (shown === url) return
      for (const [u, el] of els.current) {
        el.style.visibility = u === url ? 'visible' : 'hidden'
        if (u !== url && el instanceof HTMLVideoElement && !el.paused) el.pause()
      }
      shown = url
    }

    /** Puts every piece where the clock says: shown or not, its pose, and its video at the right second. */
    const syncPieces = () => {
      const p = projectRef.current
      const t = clock.t
      for (const k of p.pieces ?? []) {
        const el = pieceEls.current.get(k.id)
        if (!el) continue
        const on = onScreen(k, t) || (t >= projectLength(p) - 1e-6 && t >= k.start && t <= k.start + k.length + 1e-6 && !k.hidden)
        el.style.display = on ? '' : 'none'
        const vids = [...el.querySelectorAll('video')]
        if (!on) { for (const v of vids) if (!v.paused) v.pause(); continue }
        const pose = poseAt(k, t - k.start)
        el.style.transform = `translate(${pose.dx}px, ${pose.dy}px) rotate(${pose.rotation}deg) scale(${pose.scale})`
        el.style.opacity = String(pose.opacity)
        if (!vids.length) continue
        const target = pieceSourceTime(k, t)
        for (const v of vids) {
          if (clock.playing) {
            if (v.ended || Math.abs(v.currentTime - target) > 0.2) v.currentTime = target
            if (v.paused) v.play().catch(() => {})
          } else {
            if (!v.paused) v.pause()
            const f = 1 / Math.max(1, k.source.fps)
            const aim = Math.min(k.source.duration - f / 2, Math.floor(target * k.source.fps + 1e-6) / k.source.fps + f / 2)
            if (Math.abs(v.currentTime - aim) > f / 3 && !v.seeking) v.currentTime = aim
          }
        }
      }
    }

    /** Puts the picture (and sound) where the clock says. */
    const sync = () => {
      syncPieces()
      const p = projectRef.current
      const hit = clock.t < laneLength(p) ? clipAt(p, clock.t) : null
      if (!hit) { show(''); return }
      const el = els.current.get(hit.clip.source.url)
      show(hit.clip.source.url)
      if (!(el instanceof HTMLVideoElement)) return
      if (clock.playing) {
        // play() on a finished file would start it over from 0, so put it where the clock is first.
        if (el.ended || Math.abs(el.currentTime - hit.sourceTime) > 0.25) el.currentTime = hit.sourceTime
        if (el.paused) el.play().catch(() => clock.set(clock.t, false))
      } else {
        if (!el.paused) el.pause()
        // The frame Split would cut at, aimed at its middle so the decoder can't land on the one before.
        const f = frame()
        const target = Math.max(hit.clip.in, Math.min(hit.clip.out - f / 2, hit.clip.in + toFrame(hit.sourceTime - hit.clip.in, p.canvas.fps) + f / 2))
        if (Math.abs(el.currentTime - target) > frame() / 3 && !el.seeking) el.currentTime = target
        else if (el.seeking) el.dataset.pending = String(target)
      }
    }

    /** Gets the next clip's file ready at its first frame shortly before the cut. */
    const prepareNext = (index: number) => {
      const p = projectRef.current
      const next = p.clips[index + 1]
      if (!next || next.source.url === p.clips[index].source.url) return
      const el = els.current.get(next.source.url)
      if (el instanceof HTMLVideoElement && el.paused && Math.abs(el.currentTime - next.in) > 0.05) el.currentTime = next.in
    }

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      if (!clock.playing) return
      const p = projectRef.current
      const total = projectLength(p)
      const lane = laneLength(p)
      const hit = clock.t < lane ? clipAt(p, clock.t) : null
      // Past the main lane (or with none): pieces play on against the clock.
      if (!hit) {
        const t = clock.t + dt
        if (t >= total - 1e-4) { clock.set(total, false); sync(); return }
        clock.set(t)
        return
      }
      const el = els.current.get(hit.clip.source.url)
      let t: number
      if (el instanceof HTMLVideoElement && hit.clip.source.kind === 'video') {
        // A file that played to its very end reports "paused" too: that's the cut, not a stall.
        const atEnd = el.ended || (!el.seeking && el.currentTime >= hit.clip.out - 0.002)
        if (!atEnd && (el.seeking || el.paused)) { sync(); return }
        t = atEnd ? hit.start + (hit.clip.out - hit.clip.in) : hit.start + (el.currentTime - hit.clip.in)
      } else {
        t = clock.t + dt
      }
      if (t >= hit.start + (hit.clip.out - hit.clip.in) - 1e-4) {
        // The cut: on to the next clip, past the lane's end, or stop at the end.
        if (hit.index >= p.clips.length - 1) {
          if (lane >= total - 1e-4) { clock.set(total, false); sync(); return }
          clock.set(lane)
          sync()
          return
        }
        clock.set(starts(p)[hit.index + 1])
        sync()
        return
      }
      if (hit.start + (hit.clip.out - hit.clip.in) - t < 1) prepareNext(hit.index)
      clock.set(Math.max(hit.start, t))
    }

    let jumps = clock.jumps
    const onClock = () => {
      if (!clock.playing || !shown || jumps !== clock.jumps) { jumps = clock.jumps; sync() } else syncPieces()
    }
    const off = clock.subscribe(onClock)
    let wasPlaying = clock.playing
    const offPlay = clock.subscribe(() => { if (clock.playing !== wasPlaying) { wasPlaying = clock.playing; sync() } })
    const onSeeked = (e: Event) => {
      const el = e.target as HTMLVideoElement
      const pending = el.dataset.pending
      if (pending) { delete el.dataset.pending; if (!clock.playing) sync() }
    }
    for (const el of els.current.values()) if (el instanceof HTMLVideoElement) el.addEventListener('seeked', onSeeked)
    sync()
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf); off(); offPlay()
      for (const el of media.values()) if (el instanceof HTMLVideoElement) { el.removeEventListener('seeked', onSeeked); el.pause() }
      for (const el of pieceMedia.values()) for (const v of el.querySelectorAll('video')) v.pause()
    }
  }, [clock, sources, pieceKey])

  // Edits move clips and pieces under a still playhead: show the new frame.
  useEffect(() => {
    if (clock.playing) return
    const end = projectLength(project)
    if (clock.t > end) clock.set(end, false)
    else clock.refresh()
  }, [project, clock])
  // The video's own sound plays at the project's level (the music lane has its own).
  const own = project.sound?.clipVolume ?? 1
  useEffect(() => {
    for (const el of els.current.values()) if (el instanceof HTMLVideoElement) { el.muted = muted || own <= 0; el.volume = Math.min(1, own) }
    for (const k of pieces) {
      const v = pieceEls.current.get(k.id)?.querySelector('video:not(.ed-piece-back)') as HTMLVideoElement | null
      if (v) { v.muted = muted || k.volume <= 0 || own <= 0; v.volume = Math.min(1, k.volume * own) }
    }
  }, [muted, sources, pieces, own])

  // The canvas is drawn at its real size and scaled to the stage, so every number is in project pixels.
  const { width, height } = project.canvas
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const ro = new ResizeObserver(() => el.style.setProperty('--k', String(el.clientWidth / width)))
    ro.observe(el)
    el.style.setProperty('--k', String(el.clientWidth / width))
    return () => ro.disconnect()
  }, [width])

  return (
    <div className="ed-stage-wrap" style={{ ['--ratio' as string]: `${width / height}` }}>
    <div className="ed-stage" ref={stage}>
      <div className="ed-canvas" style={{ width, height, background: project.background ?? '#000' }}>
        {sources.map(s => s.kind === 'video'
          ? <video key={s.url} className="ed-lane-media" ref={el => { if (el) els.current.set(s.url, el); else els.current.delete(s.url) }} src={s.url} preload="auto" playsInline muted={muted} disablePictureInPicture aria-hidden="true" />
          : <img key={s.url} className="ed-lane-media" ref={el => { if (el) els.current.set(s.url, el); else els.current.delete(s.url) }} src={s.url} alt="" />)}
        {pieces.map(k => <PieceView key={k.id} piece={k} muted={muted} refFn={el => { if (el) pieceEls.current.set(k.id, el); else pieceEls.current.delete(k.id) }} />)}
        {wall && project.wall && <div className="ed-wall" aria-hidden="true" style={{ backgroundSize: `${width / project.wall.across}px ${height / project.wall.down}px` }} />}
      </div>
      {!project.clips.length && !pieces.length && <div className="ed-stage-empty">Your video plays here</div>}
      <MusicPlayer project={project} clock={clock} muted={muted} />
    </div>
      {children}
    </div>
  )
}

const NO_PIECES: Piece[] = []

/** One piece: its box, the picture placed inside, its shape, soft edges and border. Its pose is set by the clock. */
function PieceView({ piece: k, muted, refFn }: { piece: Piece; muted: boolean; refFn: (el: HTMLDivElement | null) => void }) {
  const c = contentRect(k)
  const mask = featherMask(k.feather, k.box.w, k.box.h)
  const radius = k.shape === 'circle' ? '50%' : `${k.radius}px`
  const back = k.backdrop && k.fit === 'fit'
  const backStyle = back ? { filter: `blur(${backdropBlur(k.box)}px) brightness(${BACKDROP_DIM})` } : undefined
  return (
    <div ref={refFn} className="ed-piece" style={{
      left: k.box.x, top: k.box.y, width: k.box.w, height: k.box.h, borderRadius: radius,
      mixBlendMode: BLEND_CSS[k.blend] as React.CSSProperties['mixBlendMode'], filter: shadowCss(k.shadow),
      ['--bw' as string]: `${k.border.width}px`, ['--bc' as string]: k.border.color,
    }}>
      <div className="ed-piece-in" style={{ maskImage: mask, WebkitMaskImage: mask, maskComposite: mask ? 'intersect' : undefined, WebkitMaskComposite: mask ? 'source-in' : undefined }}>
        {back && (k.source.kind === 'video'
          ? <video className="ed-piece-back" src={k.source.url} preload="auto" playsInline muted loop={false} disablePictureInPicture aria-hidden="true" style={backStyle} />
          : <img className="ed-piece-back" src={k.source.url} alt="" draggable={false} style={backStyle} />)}
        {k.source.kind === 'video'
          ? <video src={k.source.url} preload="auto" playsInline muted={muted || k.volume <= 0} loop={false} disablePictureInPicture aria-hidden="true" style={{ left: c.x, top: c.y, width: c.w, height: c.h }} />
          : <img src={k.source.url} alt="" draggable={false} style={{ left: c.x, top: c.y, width: c.w, height: c.h }} />}
        {k.border.width > 0 && <span className="ed-piece-border" />}
      </div>
    </div>
  )
}
