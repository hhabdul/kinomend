import { useEffect, useRef } from 'react'
import { clipAt, type Project } from '@/lib/editor/model'
import { trackGain, trackLength, type Track } from '@/lib/editor/sound'
import type { Clock } from '@/lib/client/editor'

/** How far a track may drift from the playhead before it's put back, seconds. */
const DRIFT = 0.15
/** How much quieter ducking music is while the video's own sound plays (about −15 dB, as in the export). */
const DUCKED = 0.18

/**
 * Plays the music lane with the preview: one hidden <audio> per track, started, stopped and put back in
 * step with the playhead, at its volume and fades. The export mixes the same tracks exactly.
 */
export function MusicPlayer({ project, clock, muted }: { project: Project; clock: Clock; muted: boolean }) {
  const els = useRef(new Map<string, HTMLAudioElement>())
  /** Tracks asked to play that haven't started yet, so a clock tick doesn't ask again. */
  const starting = useRef(new Set<string>())
  const projectRef = useRef(project)
  useEffect(() => { projectRef.current = project }, [project])
  const tracks = project.sound?.tracks ?? NO_TRACKS
  const key = tracks.map(t => `${t.id}:${t.source.url}`).join('|')

  useEffect(() => {
    const players = els.current
    const pending = starting.current
    const sync = () => {
      const p = projectRef.current
      const t = clock.t
      // The preview's ducking: quieter while a clip with its own sound, or a voice track, is playing.
      const hit = clipAt(p, t)
      const talking = (!!hit?.clip.source.hasAudio && (p.sound?.clipVolume ?? 1) > 0)
        || (p.sound?.tracks ?? []).some(v => v.voice && v.volume > 0 && t >= v.start && t < v.start + trackLength(v))
      for (const tr of p.sound?.tracks ?? []) {
        const el = players.get(tr.id)
        if (!el) continue
        const local = t - tr.start
        const on = clock.playing && local >= 0 && local < trackLength(tr)
        if (!on) { if (!el.paused) el.pause(); continue }
        // An element can't play louder than full, so music set above 100% previews at full; the export applies it all.
        el.volume = Math.min(1, trackGain(tr, local) * (tr.duck && talking ? DUCKED : 1))
        const want = tr.in + local
        if (Math.abs(el.currentTime - want) > DRIFT && !el.seeking) el.currentTime = want
        if (el.paused && !pending.has(tr.id)) {
          pending.add(tr.id)
          el.play()
            .catch(() => { /* the browser blocks sound until the page is touched; the picture still plays */ })
            .finally(() => pending.delete(tr.id))
        }
      }
    }
    const off = clock.subscribe(sync)
    sync()
    return () => { off(); for (const el of players.values()) el.pause() }
  }, [clock, key])

  useEffect(() => { for (const el of els.current.values()) el.muted = muted }, [muted, key])

  return <>{tracks.map(tr => <TrackAudio key={tr.id} track={tr} muted={muted} refFn={el => { if (el) els.current.set(tr.id, el); else els.current.delete(tr.id) }} />)}</>
}

function TrackAudio({ track, muted, refFn }: { track: Track; muted: boolean; refFn: (el: HTMLAudioElement | null) => void }) {
  return <audio ref={refFn} src={track.source.url} preload="auto" muted={muted} aria-hidden="true" />
}

const NO_TRACKS: Track[] = []
