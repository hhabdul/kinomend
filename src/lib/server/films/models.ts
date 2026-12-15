import 'server-only'
import { PRICE_GUIDE, type FilmAspect } from '@/lib/films'
import { estimateFor } from '../estimate'

/**
 * Which model does each job in a film, and exactly what it's sent.
 *
 * - Pictures: GPT Image on the ChatGPT plan (free, looks at each image and redraws a miss). Without
 *   the plan, Nano Banana 3: top-5 for editing, strong character consistency, a few cents an image.
 * - Motion: MAGI-2 image-to-video, #2 on the image-to-video arena and statistically tied with the
 *   leaders, native 1080p, starts on our approved keyframe, $0.10 a second.
 * - Studio voice: ElevenLabs v4, tied for first on the speech arena; a fixed voice and seed keep
 *   every line sounding like one session.
 * - Music: ElevenLabs Music v2.5, up to 10 minutes per take, instrumental, licensed for online use.
 */

export const PICKS = {
  stillPlan: 'codex:gpt-image',
  stillPaid: 'google/nano-banana-3',
  stillPaidEdit: 'google/nano-banana-3/edit',
  motion: 'sand-ai/magi-2/image-to-video',
  voice: 'elevenlabs/tts/eleven-v4',
  music: 'elevenlabs/music/v2.5',
} as const

/** Narrator voices the studio voice offers (ElevenLabs' stock voices that suit long narration). */
export const NARRATORS = ['Brian', 'George', 'Daniel', 'Alice', 'Charlotte', 'Lily', 'Eric', 'Will', 'Sarah', 'Bill'] as const
export const DEFAULT_NARRATOR = 'Brian'

/** Prices to plan with when a model's price depends on tokens (charged after the run). Kept on the high side. */
const FALLBACK = PRICE_GUIDE

export function stillInput(o: { prompt: string; refs: string[]; aspect: FilmAspect; plan: boolean }) {
  if (o.plan) {
    return { endpoint: PICKS.stillPlan, input: { prompt: o.prompt, input_references: o.refs.length ? o.refs.slice(0, 10) : undefined, aspect_ratio: o.aspect, num_images: 1, quality_check: true, thinking: 'low' } }
  }
  return o.refs.length
    ? { endpoint: PICKS.stillPaidEdit, input: { prompt: o.prompt, image_urls: o.refs.slice(0, 10), aspect_ratio: o.aspect, resolution: '2K', output_format: 'png', num_images: 1 } }
    : { endpoint: PICKS.stillPaid, input: { prompt: o.prompt, aspect_ratio: o.aspect, resolution: '2K', output_format: 'png', num_images: 1 } }
}

/** MAGI-2 makes whole seconds from 4 to 30; we ask for the shot's length rounded up. */
export const clipSeconds = (s: number) => Math.max(4, Math.min(30, Math.ceil(s)))

export function motionInput(o: { prompt: string; image: string; seconds: number; aspect: FilmAspect }) {
  return { endpoint: PICKS.motion, input: { prompt: o.prompt, image_url: o.image, duration: clipSeconds(o.seconds), aspect_ratio: o.aspect, generate_audio: false } }
}

export function voiceInput(text: string, voice: string) {
  return { endpoint: PICKS.voice, input: { text, voice, stability: 0.55, similarity_boost: 0.8, seed: 7, output_format: 'mp3_44100_192', apply_text_normalization: 'auto' } }
}

/** One take of music, up to 10 minutes; longer films loop it with crossfades. */
export const musicSeconds = (film: number) => Math.max(30, Math.min(600, Math.ceil(film)))

export function musicInput(prompt: string, seconds: number) {
  return { endpoint: PICKS.music, input: { prompt, music_length_ms: Math.round(musicSeconds(seconds) * 1000), force_instrumental: true, output_format: 'mp3_48000_192' } }
}

/** What a run should cost, from the catalog when it can price it, else the planning price above. */
export async function priceOf(endpoint: string, input: Record<string, unknown>): Promise<number> {
  if (endpoint.startsWith('codex:')) return 0
  const est = await estimateFor(endpoint, input).catch(() => null)
  if (est != null && est > 0) return est
  if (endpoint === PICKS.voice) return FALLBACK.voicePerKchar * String(input.text ?? '').length / 1000
  if (endpoint === PICKS.music) return FALLBACK.musicPerMinute * Math.ceil(Number(input.music_length_ms ?? 60_000) / 60_000)
  if (endpoint === PICKS.motion) return FALLBACK.motionPerSecond * Number(input.duration ?? 5)
  return FALLBACK.stillPaid
}

/** Planning prices, for the estimate shown before anything paid starts. */
export const PLAN_PRICES = PRICE_GUIDE
