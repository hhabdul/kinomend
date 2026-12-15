/// <reference lib="webworker" />
import { renderBeat, renderEffect, type BeatSpec, type SoundEffectId } from './synth'

/** Renders sound off the page's thread, so the music maker stays smooth while it plays. */
type Ask = { id: number; beat?: { spec: BeatSpec; bars: number }; effect?: SoundEffectId; sampleRate: number }

self.onmessage = (e: MessageEvent<Ask>) => {
  const { id, beat, effect, sampleRate } = e.data
  try {
    const r = beat ? renderBeat(beat.spec, beat.bars, sampleRate, { loop: true }) : effect ? renderEffect(effect, sampleRate) : null
    if (!r) throw new Error('Nothing to play.')
    self.postMessage({ id, left: r.left, right: r.right, sampleRate: r.sampleRate }, { transfer: [r.left.buffer, r.right.buffer] })
  } catch (err) {
    self.postMessage({ id, error: err instanceof Error ? err.message : 'The sound couldn’t be made.' })
  }
}
