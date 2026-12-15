'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { renderBeat, renderEffect, type BeatSpec, type SoundEffectId } from '@/lib/audio/synth'

type Rendered = { left: Float32Array; right: Float32Array; sampleRate: number }
type Ask = { beat?: { spec: BeatSpec; bars: number }; effect?: SoundEffectId }

const RATE = 44_100
/** A render that takes longer than this has gone wrong. */
const RENDER_TIMEOUT = 15_000

/** Thrown when a newer press (or closing) replaced a sound before it played: not a failure. */
export class Superseded extends Error {
  constructor() { super('Replaced by a newer sound.'); this.name = 'Superseded' }
}
export const isSuperseded = (e: unknown) => e instanceof Superseded

/**
 * Plays what the music maker writes, live: sound is rendered off the page's thread (or on it, if the
 * browser has no workers or the worker fails), then looped through Web Audio. Changing the settings
 * swaps the sound in place, so it keeps playing in time. Stop always wins over a render still on its way.
 */
export function useSynth() {
  const worker = useRef<Worker | null>(null)
  const waiting = useRef(new Map<number, (r: Rendered | Error) => void>())
  const nextId = useRef(1)
  const ctx = useRef<AudioContext | null>(null)
  const source = useRef<AudioBufferSourceNode | null>(null)
  /** When the playing loop started, in AudioContext seconds, and how long it is. */
  const loop = useRef<{ at: number; length: number } | null>(null)
  /** Goes up on every play and stop: a render that comes back under an older number is dropped. */
  const gen = useRef(0)
  const [playing, setPlaying] = useState<'beat' | SoundEffectId | null>(null)
  const [busy, setBusy] = useState(false)
  /** Set when the browser keeps sound off until the page is pressed. */
  const [silenced, setSilenced] = useState(false)

  useEffect(() => {
    const pending = waiting.current
    const generation = gen
    const failAll = (e: Error) => {
      for (const done of pending.values()) done(e)
      pending.clear()
    }
    try {
      const w = new Worker(new URL('../../lib/audio/beat.worker.ts', import.meta.url), { type: 'module' })
      w.onmessage = (e: MessageEvent<{ id: number; error?: string } & Partial<Rendered>>) => {
        const done = pending.get(e.data.id)
        pending.delete(e.data.id)
        done?.(e.data.error ? new Error(e.data.error) : (e.data as Rendered))
      }
      // If the worker can't load or breaks, sound is made on the page instead from then on.
      const broken = (e: Event) => {
        console.error('Music preview worker failed', e)
        w.terminate()
        worker.current = null
        failAll(new Error('The preview restarted. Press play again.'))
      }
      w.onerror = broken
      w.onmessageerror = broken
      worker.current = w
    } catch (e) {
      console.error('Music preview worker unavailable', e)
      worker.current = null
    }
    return () => {
      generation.current++
      worker.current?.terminate()
      worker.current = null
      failAll(new Superseded())
      try { source.current?.stop() } catch { /* already stopped */ }
      void ctx.current?.close()
    }
  }, [])

  const render = useCallback((ask: Ask): Promise<Rendered> => {
    const w = worker.current
    if (!w) {
      const r = ask.beat ? renderBeat(ask.beat.spec, ask.beat.bars, RATE, { loop: true }) : ask.effect ? renderEffect(ask.effect, RATE) : null
      return r ? Promise.resolve(r) : Promise.reject(new Error('Nothing to play.'))
    }
    const id = nextId.current++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.current.delete(id)
        reject(new Error('The preview took too long. Press play again.'))
      }, RENDER_TIMEOUT)
      waiting.current.set(id, r => { clearTimeout(timer); if (r instanceof Error) reject(r); else resolve(r) })
      w.postMessage({ id, ...ask, sampleRate: RATE })
    })
  }, [])

  /** The audio output, made and woken inside the press itself, so the browser lets it sound. */
  const context = useCallback(() => {
    if (!ctx.current || ctx.current.state === 'closed') ctx.current = new AudioContext()
    const c = ctx.current
    if (c.state === 'suspended') {
      c.resume().then(() => setSilenced(false)).catch(e => { console.error('Audio could not start', e); setSilenced(true) })
    }
    return c
  }, [])

  const stop = useCallback(() => {
    gen.current++
    try { source.current?.stop() } catch { /* already stopped */ }
    source.current = null
    loop.current = null
    setPlaying(null)
    setBusy(false)
  }, [])

  /** Starts `r` (looping for a beat), picking up where the last loop was so a change stays in time. */
  const start = useCallback((c: AudioContext, r: Rendered, what: 'beat' | SoundEffectId) => {
    const buf = c.createBuffer(2, r.left.length, r.sampleRate)
    buf.copyToChannel(r.left as Float32Array<ArrayBuffer>, 0)
    buf.copyToChannel(r.right as Float32Array<ArrayBuffer>, 1)
    const src = c.createBufferSource()
    src.buffer = buf
    src.loop = what === 'beat'
    src.connect(c.destination)
    const prev = loop.current
    const offset = what === 'beat' && prev ? ((c.currentTime - prev.at) % prev.length) % buf.duration : 0
    try { source.current?.stop() } catch { /* already stopped */ }
    src.start(0, offset)
    src.onended = () => { if (source.current === src) { source.current = null; loop.current = null; setPlaying(null) } }
    source.current = src
    loop.current = { at: c.currentTime - offset, length: buf.duration }
    setPlaying(what)
    setSilenced(c.state === 'suspended')
  }, [])

  const play = useCallback(async (ask: Ask, what: 'beat' | SoundEffectId) => {
    const c = context()
    const mine = ++gen.current
    setBusy(true)
    try {
      const r = await render(ask)
      if (mine !== gen.current) throw new Superseded()
      start(c, r, what)
    } finally {
      if (mine === gen.current) setBusy(false)
    }
  }, [context, render, start])

  /** Plays a beat on a loop; calling it again while it plays swaps in the new sound. */
  const playBeat = useCallback((spec: BeatSpec, bars: number) => play({ beat: { spec, bars } }, 'beat'), [play])
  const playEffect = useCallback((effect: SoundEffectId) => play({ effect }, effect), [play])

  /** Where the loop is, as a fraction of it (0 to 1), or null when nothing loops. */
  const position = useCallback(() => {
    const l = loop.current
    const c = ctx.current
    if (!l || !c) return null
    return (((c.currentTime - l.at) % l.length) + l.length) % l.length / l.length
  }, [])

  return { playing, busy, silenced, playBeat, playEffect, stop, position }
}
