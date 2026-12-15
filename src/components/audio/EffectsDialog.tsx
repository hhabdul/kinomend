'use client'
import { useRef, useState } from 'react'
import { SOUND_EFFECTS, type SoundEffectId } from '@/lib/audio/synth'
import { api } from '@/lib/client/api'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { isSuperseded, useSynth } from './useSynth'

/** Ready sound effects, made on this computer: hear one, then drop it at the playhead. */
export function EffectsDialog({ onClose, onMade, at, atText }: {
  onClose: () => void
  /** Places the sound; true once it's on the timeline. */
  onMade: (ref: string, title: string, start: number) => Promise<boolean>
  at: number
  atText: string
}) {
  const { toast } = useApp()
  const synth = useSynth()
  const [adding, setAdding] = useState<SoundEffectId | null>(null)
  const ctl = useRef<AbortController | null>(null)
  const hear = (id: SoundEffectId) => {
    if (synth.playing === id) { synth.stop(); return }
    synth.playEffect(id).catch(e => {
      if (isSuperseded(e)) return
      console.error('Sound effect preview failed', e)
      toast({ text: `That sound couldn’t play: ${(e as Error).message}`, tone: 'error' })
    })
  }
  const add = async (id: SoundEffectId, label: string) => {
    synth.stop()
    const mine = new AbortController()
    ctl.current = mine
    setAdding(id)
    try {
      const r = await api.audio.effect(id, mine.signal)
      if (!mine.signal.aborted) await onMade(r.ref, label, at)
    } catch (e) {
      if (!mine.signal.aborted) toast({ text: (e as Error).message, tone: 'error' })
    } finally {
      if (!mine.signal.aborted) setAdding(null)
    }
  }
  /** Closing while one is being made stops it, so nothing turns up on the timeline afterwards. */
  const close = () => { synth.stop(); ctl.current?.abort(); onClose() }
  return (
    <Dialog title="Sound effects" onClose={close} className="fx-dialog">
      <p className="tiny faint fx-where">Each one goes in at <span className="num">{atText}</span>. Move it on the music lane after.</p>
      <ul className="fx-list">
        {SOUND_EFFECTS.map(fx => (
          <li key={fx.id}>
            <button className="icon-button" onClick={() => hear(fx.id)} aria-label={synth.playing === fx.id ? `Stop ${fx.label}` : `Listen to ${fx.label}`}>
              <Icon name={synth.playing === fx.id ? 'stop' : 'play'} />
            </button>
            <span className="fx-name"><strong>{fx.label}</strong><span className="tiny faint">{fx.hint}</span></span>
            <button className="secondary" onClick={() => add(fx.id, fx.label)} disabled={!!adding} aria-busy={adding === fx.id} aria-label={`Add ${fx.label}`}>
              {adding === fx.id ? <span className="spinner" /> : <Icon name="plus" />}Add
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}
