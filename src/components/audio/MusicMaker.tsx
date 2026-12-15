'use client'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  BPM_MAX, BPM_MIN, CHORD_SOUNDS, cleanSpec, DRUM_PARTS, hasSound, KEYS, PART_NAMES, PROGRESSIONS, STEPS, STYLES, styleSpec,
  type BeatSpec, type DrumPart, type Parts, type StyleId,
} from '@/lib/audio/synth'
import { clockTime } from '@/lib/editor/marks'
import { api } from '@/lib/client/api'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { onRovingKeys, rovingTab } from '../roving'
import { isSuperseded, useSynth } from './useSynth'

const SPEC_KEY = 'kinomend.music.spec'
/** The preview loops one turn of the chords. */
const PREVIEW_BARS = 4
const LENGTHS = [30, 60, 120, 300]
const MAX_SECONDS = 3 * 3600

const ARROWS: Record<string, [number, number]> = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }

const lengthLabel = (s: number) => (s < 60 ? `${s} seconds` : s % 60 === 0 && s < 3600 ? `${s / 60} minute${s === 60 ? '' : 's'}` : clockTime(s))

function loadSpec(): BeatSpec {
  try {
    const raw = localStorage.getItem(SPEC_KEY)
    if (raw) return cleanSpec(JSON.parse(raw))
  } catch { /* nothing saved yet */ }
  return styleSpec('lofi', 1)
}

/**
 * The music maker: pick a style, then change anything (tempo, key, chords, sound, parts and every drum
 * hit), hear it change as it plays, and keep it. Made on this computer, so it's free and instant. The
 * last settings come back next time.
 */
export function MusicMakerDialog({ onClose, onMade, videoLength, doneLabel = 'Add to the video' }: {
  onClose: () => void
  /** Called with the new library sound once it's saved; true once it's on the timeline. */
  onMade: (ref: string, title: string) => Promise<boolean>
  /** The video's length, offered as the music's length. */
  videoLength?: number
  doneLabel?: string
}) {
  const { toast } = useApp()
  const [spec, setSpecRaw] = useState<BeatSpec>(loadSpec)
  const fit = videoLength && videoLength >= 5 ? Math.min(MAX_SECONDS, Math.ceil(videoLength)) : null
  const [seconds, setSeconds] = useState<number>(fit ?? 60)
  const [saving, setSaving] = useState(false)
  /** A sound that's saved in the library but didn't make it onto the timeline yet, with what it was made from. */
  const [made, setMade] = useState<{ ref: string; title: string; spec: BeatSpec; seconds: number } | null>(null)
  const saveCtl = useRef<AbortController | null>(null)
  /** The drum step that Tab lands on; arrow keys move it. */
  const [cell, setCell] = useState({ row: 0, step: 0 })
  const synth = useSynth()
  const grid = useRef<HTMLDivElement>(null)
  const sounding = hasSound(spec)

  const setSpec = (change: Partial<BeatSpec> | ((s: BeatSpec) => BeatSpec)) => {
    setSpecRaw(cur => {
      const next = cleanSpec(typeof change === 'function' ? change(cur) : { ...cur, ...change })
      try { localStorage.setItem(SPEC_KEY, JSON.stringify(next)) } catch { /* private mode */ }
      return next
    })
  }

  // While it plays, every change is heard a moment later, in time.
  const playingBeat = synth.playing === 'beat'
  const { playBeat, stop, position } = synth
  /** The settings the playing loop was made from. */
  const heard = useRef<BeatSpec | null>(null)
  useEffect(() => {
    if (!playingBeat || heard.current === spec) return
    if (!hasSound(spec)) { stop(); return }
    const t = setTimeout(() => {
      heard.current = spec
      playBeat(spec, PREVIEW_BARS).catch(e => {
        if (isSuperseded(e)) return
        console.error('Music preview change failed', e)
        toast({ text: 'That change couldn’t play. The last sound is still playing.', tone: 'error' })
      })
    }, 180)
    return () => clearTimeout(t)
  }, [spec, playingBeat, playBeat, stop, toast])

  // The light moving across the drum grid.
  useEffect(() => {
    const el = grid.current
    if (!playingBeat || !el) return
    let raf = 0
    let last = -1
    const tick = () => {
      const p = position()
      const step = p === null ? -1 : Math.floor(p * PREVIEW_BARS * STEPS) % STEPS
      if (step !== last) {
        el.querySelectorAll('.now').forEach(n => n.classList.remove('now'))
        if (step >= 0) el.querySelectorAll(`[data-step="${step}"]`).forEach(n => n.classList.add('now'))
        last = step
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(raf); el.querySelectorAll('.now').forEach(n => n.classList.remove('now')) }
  }, [playingBeat, position])

  const toggle = () => {
    if (playingBeat || synth.busy) { stop(); return }
    heard.current = spec
    playBeat(spec, PREVIEW_BARS).catch(e => {
      if (isSuperseded(e)) return
      console.error('Music preview failed', e)
      toast({ text: `The preview couldn’t play: ${(e as Error).message}`, tone: 'error' })
    })
  }
  const pickStyle = (id: StyleId) => setSpec(styleSpec(id, spec.seed))
  const hit = (part: DrumPart, i: number) => setSpec(s => ({ ...s, drums: { ...s.drums, [part]: s.drums[part].map((v, j) => (j === i ? !v : v)) } }))
  const surprise = () => {
    const pick = <T,>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)]
    const style = pick(STYLES).id
    const base = styleSpec(style, 1 + Math.floor(Math.random() * 1e6))
    setSpec({ ...base, root: Math.floor(Math.random() * 12), progression: pick(PROGRESSIONS).id, bpm: base.bpm + Math.round((Math.random() - 0.5) * 12) })
  }
  /** The saved sound still matches what's on screen, so trying again places it rather than making a new one. */
  const retry = made && made.spec === spec && made.seconds === seconds ? made : null
  const save = async () => {
    stop()
    if (retry) {
      setSaving(true)
      try { if (await onMade(retry.ref, retry.title)) setMade(null) } finally { setSaving(false) }
      return
    }
    const ctl = new AbortController()
    saveCtl.current = ctl
    setSaving(true)
    const from = { spec, seconds }
    try {
      const r = await api.audio.beat(from.spec, from.seconds, ctl.signal)
      if (ctl.signal.aborted) return
      if (!(await onMade(r.ref, r.job.prompt))) setMade({ ref: r.ref, title: r.job.prompt, ...from })
    } catch (e) {
      if (!ctl.signal.aborted) toast({ text: (e as Error).message, tone: 'error' })
    } finally {
      if (saveCtl.current === ctl) saveCtl.current = null
      if (!ctl.signal.aborted) setSaving(false)
    }
  }
  /** Closing while it's being made stops making it. */
  const close = () => { stop(); saveCtl.current?.abort(); onClose() }
  const moveCell = (e: KeyboardEvent<HTMLDivElement>) => {
    const d = ARROWS[e.key]
    if (!d) return
    e.preventDefault()
    const row = Math.max(0, Math.min(DRUM_PARTS.length - 1, cell.row + d[0]))
    const step = Math.max(0, Math.min(STEPS - 1, cell.step + d[1]))
    setCell({ row, step })
    grid.current?.querySelector<HTMLButtonElement>(`[data-row="${row}"][data-step="${step}"]`)?.focus()
  }
  const lengths = [...new Set([...LENGTHS, ...(fit ? [fit] : []), seconds])].sort((a, b) => a - b)

  return (
    <Dialog title="Make music" onClose={close} className="mm-dialog">
      <div className="mm">
        <div className="mm-styles">
          <div className="mm-style-picks" role="radiogroup" aria-label="Style" onKeyDown={onRovingKeys}>
            {STYLES.map(s => (
              <button key={s.id} role="radio" aria-checked={spec.style === s.id} tabIndex={rovingTab(spec.style === s.id)} className="chip" onClick={() => pickStyle(s.id)}>{s.label}</button>
            ))}
          </div>
          <button className="chip mm-surprise" onClick={surprise} title="A new style, key, chords and tune"><Icon name="dice" />Surprise me</button>
        </div>

        <div className="mm-controls">
          <label className="ed-field mm-tempo">
            <span>Tempo <strong className="num">{spec.bpm}</strong> <span className="faint">BPM</span></span>
            <input type="range" min={BPM_MIN} max={BPM_MAX} value={spec.bpm} onChange={e => setSpec({ bpm: Number(e.target.value) })} aria-valuetext={`${spec.bpm} beats a minute`} />
          </label>
          <div className="ed-field">
            <span>Key</span>
            <div className="mm-key">
              <select value={spec.root} onChange={e => setSpec({ root: Number(e.target.value) })} aria-label="Key note">
                {KEYS.map((k, i) => <option key={k} value={i}>{k}</option>)}
              </select>
              <div className="segmented" role="radiogroup" aria-label="Major or minor" onKeyDown={onRovingKeys}>
                <button role="radio" aria-checked={!spec.minor} tabIndex={rovingTab(!spec.minor)} onClick={() => setSpec({ minor: false })}>Major</button>
                <button role="radio" aria-checked={spec.minor} tabIndex={rovingTab(spec.minor)} onClick={() => setSpec({ minor: true })}>Minor</button>
              </div>
            </div>
          </div>
          <label className="ed-field">
            <span>Chords</span>
            <select value={spec.progression} onChange={e => setSpec({ progression: e.target.value as BeatSpec['progression'] })}>
              {PROGRESSIONS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
          <div className="ed-field">
            <span>Sound</span>
            <div className="segmented" role="radiogroup" aria-label="Chord sound" onKeyDown={onRovingKeys}>
              {CHORD_SOUNDS.map(c => <button key={c.id} role="radio" aria-checked={spec.chordSound === c.id} tabIndex={rovingTab(spec.chordSound === c.id)} onClick={() => setSpec({ chordSound: c.id })}>{c.label}</button>)}
            </div>
          </div>
        </div>

        <div className="mm-parts">
          {(Object.keys(PART_NAMES) as (keyof Parts)[]).map(k => (
            <button key={k} className="chip" aria-pressed={spec.parts[k]} onClick={() => setSpec(s => ({ ...s, parts: { ...s.parts, [k]: !s.parts[k] } }))}>
              {spec.parts[k] && <Icon name="check" />}{PART_NAMES[k]}
            </button>
          ))}
          <span className="mm-gap" />
          <button className="chip" aria-pressed={spec.lofi} onClick={() => setSpec({ lofi: !spec.lofi })} title="Warm, dusty, a little crackle">{spec.lofi && <Icon name="check" />}Tape</button>
          <label className="mm-swing">
            <span className="tiny faint">Swing</span>
            <input type="range" min={0} max={100} value={Math.round(spec.swing * 100)} onChange={e => setSpec({ swing: Number(e.target.value) / 100 })} aria-label="Swing" />
          </label>
        </div>

        <div className={`mm-grid${spec.parts.drums ? '' : ' off'}`} ref={grid} role="group" aria-label="Drums: tap a step to add or remove a hit. Arrow keys move between steps." onKeyDown={moveCell}>
          {DRUM_PARTS.map((d, row) => (
            <div className="mm-row" key={d.id}>
              <span className="mm-row-name">{d.label}</span>
              <div className="mm-steps">
                {spec.drums[d.id].map((on, i) => (
                  <button key={i} data-row={row} data-step={i} className={`mm-step${i % 4 === 0 ? ' beat' : ''}`} aria-pressed={on} aria-label={`${d.label}, step ${i + 1}`}
                    tabIndex={rovingTab(cell.row === row && cell.step === i)} onFocus={() => setCell({ row, step: i })}
                    onClick={() => hit(d.id, i)} disabled={!spec.parts.drums} />
                ))}
              </div>
            </div>
          ))}
          {!spec.parts.drums && <p className="mm-grid-note tiny">Drums are off. Turn them on above to hear the pattern.</p>}
        </div>

        <div className="mm-foot">
          <button className={`mm-play${playingBeat ? ' on' : ''}`} onClick={toggle} disabled={!sounding || saving} aria-label={playingBeat || synth.busy ? 'Stop' : 'Play'} aria-busy={synth.busy}>
            <Icon name={playingBeat ? 'stop' : 'play'} />
          </button>
          <div className="mm-foot-text">
            <strong>{playingBeat ? 'Playing' : 'Listen'}</strong>
            <span className="tiny faint" aria-live="polite">{saving ? (seconds > 600 ? 'Long music takes a minute or two. It’s saved to your library too.' : 'Saving it to your library.')
              : retry ? 'It’s saved in your library, but didn’t go on the timeline. Try again.'
              : synth.silenced ? 'The browser is holding the sound back. Press play again.'
              : sounding ? 'Change anything while it plays.' : 'Turn on a part or add a drum hit.'}</span>
          </div>
          <button className="quiet" onClick={() => setSpec({ seed: spec.seed + 1 })} disabled={!spec.parts.melody} title="Another tune over the same chords"><Icon name="refresh" />New tune</button>
          <label className="ed-field mm-length">
            <span>Length</span>
            <select value={seconds} onChange={e => setSeconds(Number(e.target.value))}>
              {lengths.map(s => <option key={s} value={s}>{s === fit ? `As long as the video (${lengthLabel(s)})` : lengthLabel(s)}</option>)}
            </select>
          </label>
          <button className="primary" onClick={save} disabled={(!sounding && !retry) || saving} aria-busy={saving}>
            {saving ? <><span className="spinner" />Making it</> : retry ? 'Try adding it again' : doneLabel}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
