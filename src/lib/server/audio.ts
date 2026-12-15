import 'server-only'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { barSeconds, beatTitle, cleanSpec, hasSound, renderBeat, renderEffect, SOUND_EFFECTS, wavBytes, type SoundEffectId } from '@/lib/audio/synth'
import type { Job } from '@/lib/types'
import { ff, freeBytes, probe } from './films/ff'
import { measure } from './films/render'
import { speakLocal, type Speed } from './films/voice'
import { MEDIA_DIR, mediaFile, newId, saveJob } from './store'

/** The longest music the maker writes in one go: a long video's soundtrack. */
export const MAX_MUSIC_SECONDS = 3 * 3600
export const MAX_VOICE_CHARS = 5000
/** Bars rendered and then repeated: two turns of the four-chord progression, so the repeat is musical. */
const LOOP_BARS = 8
const RATE = 48_000

const fail = (message: string, status = 400) => Object.assign(new Error(message), { status })
/** What the voice dialog offers when the computer has no voice of its own. */
const ELSEWHERE = 'or record your own voice on the Record tab'
/** About how much room a second of saved music takes (192 kbit/s AAC, with headroom). */
const BYTES_PER_SECOND = 32_000

/** Saves sound with ffmpeg; a failure is logged in full and told plainly (never a tool's raw output). */
async function encode(args: string[], signal: AbortSignal | undefined, timeoutMs: number, what: string) {
  try {
    await ff(args, { signal, timeoutMs })
  } catch (e) {
    if (signal?.aborted) throw e
    console.error(`Saving ${what} failed`, e)
    throw fail(`The ${what} couldn’t be saved. Try again.`, 500)
  }
}

/** Long music is made one piece at a time, so two saves never share the processor and the disk. */
let queue: Promise<unknown> = Promise.resolve()
function oneAtATime<T>(make: () => Promise<T>): Promise<T> {
  const next = queue.then(make, make)
  queue = next.catch(() => undefined)
  return next
}

/** Saves a finished sound as a library creation. */
async function saveSound(id: string, file: string, info: { endpoint: string; modelTitle: string; prompt: string; input: Record<string, unknown>; started: number }): Promise<Job> {
  return saveJob({
    id,
    endpoint: info.endpoint,
    modelTitle: info.modelTitle,
    mode: 'audio',
    prompt: info.prompt,
    input: info.input,
    status: 'done',
    source: 'studio',
    createdAt: info.started,
    finishedAt: Date.now(),
    estCost: 0,
    outputs: [{ kind: 'audio', url: `/api/media/${id}/${path.basename(file)}`, contentType: 'audio/mp4', fileName: path.basename(file) }],
  })
}

/** Runs `make` in a fresh media folder, which is removed again if anything goes wrong. */
async function inFolder<T>(prefix: string, make: (dir: string, id: string) => Promise<T>): Promise<T> {
  const id = newId(prefix)
  const dir = path.join(MEDIA_DIR, id)
  await fs.mkdir(dir, { recursive: true })
  try {
    return await make(dir, id)
  } catch (e) {
    // A folder that can't be removed (Windows may hold a file open) is logged, never hides the real error.
    await fs.rm(dir, { recursive: true, force: true }).catch(err => console.error('Removing a failed sound folder failed', dir, err))
    throw e
  }
}

/**
 * A beat from the music maker, `seconds` long: eight bars are written, then repeated without a seam to
 * fill the time, and the end fades out.
 */
export async function makeBeat(rawSpec: unknown, seconds: number, signal?: AbortSignal): Promise<Job> {
  const spec = cleanSpec(rawSpec)
  if (!hasSound(spec)) throw fail('Turn on at least one part, or add a hit to the drums.')
  if (!Number.isFinite(seconds) || seconds < 2) throw fail('Choose how long the music should be.')
  const length = Math.min(MAX_MUSIC_SECONDS, seconds)
  const free = await freeBytes(MEDIA_DIR)
  if (free !== null && free < length * BYTES_PER_SECOND + 200e6) throw fail('There isn’t enough free space on this computer for music that long. Free some space, or make it shorter.', 507)
  const started = Date.now()
  return oneAtATime(() => inFolder('a', async (dir, id) => {
    signal?.throwIfAborted()
    const loopBars = Math.min(LOOP_BARS, Math.max(2, Math.ceil(length / barSeconds(spec.bpm))))
    // Only music that repeats needs its echoes carried round to the start.
    const loop = renderBeat(spec, loopBars, RATE, { loop: length > loopBars * barSeconds(spec.bpm) })
    const wav = path.join(dir, 'loop.wav')
    await fs.writeFile(wav, wavBytes(loop))
    const out = path.join(dir, '01.m4a')
    const fade = Math.min(4, length / 4)
    await encode(['-loglevel', 'error', '-stream_loop', '-1', '-i', wav, '-t', length.toFixed(3), '-af', `afade=t=out:st=${(length - fade).toFixed(3)}:d=${fade.toFixed(3)}`, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out], signal, 20 * 60_000, 'music')
    await fs.rm(wav, { force: true })
    return saveSound(id, out, { endpoint: 'kinomend/beat', modelTitle: 'Music maker', prompt: beatTitle(spec), input: { spec, seconds: length }, started })
  }))
}

/** One of the ready sound effects. */
export async function makeEffect(effect: SoundEffectId, signal?: AbortSignal): Promise<Job> {
  const fx = SOUND_EFFECTS.find(x => x.id === effect)
  if (!fx) throw fail(`Choose a sound effect: ${SOUND_EFFECTS.map(x => x.id).join(', ')}.`)
  const started = Date.now()
  return inFolder('a', async (dir, id) => {
    const wav = path.join(dir, 'fx.wav')
    await fs.writeFile(wav, wavBytes(renderEffect(fx.id, RATE)))
    const out = path.join(dir, '01.m4a')
    await encode(['-loglevel', 'error', '-i', wav, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out], signal, 60_000, 'sound effect')
    await fs.rm(wav, { force: true })
    return saveSound(id, out, { endpoint: 'kinomend/effect', modelTitle: 'Sound effect', prompt: fx.label, input: { effect: fx.id }, started })
  })
}

/** The words to read, tidied, or a message saying what's wrong with them. */
function cleanText(text: unknown): string {
  if (typeof text !== 'string' || !text.trim()) throw fail('Type what the voice should say.')
  // Checked before tidying, so a huge request is turned away without working through it.
  if (text.length > MAX_VOICE_CHARS * 4) throw fail(`That’s over ${MAX_VOICE_CHARS} characters. Split it into a few voiceovers.`)
  const words = text.replace(/\s+/g, ' ').trim()
  if (words.length > MAX_VOICE_CHARS) throw fail(`That’s over ${MAX_VOICE_CHARS} characters. Split it into a few voiceovers.`)
  return words
}

/** Speech shorter than this is nothing anyone would hear as words. */
const MIN_SPEECH = 0.2
const tooShort = () => fail('That didn’t make any speech. Check the words are in the voice’s language.', 422)

/**
 * Words read aloud by a voice on this computer, as a WAV (for listening before it's kept). Everything
 * is made in its own folder, which is removed afterwards, so nothing the person typed stays behind.
 */
export async function speakPreview(text: unknown, voice: string | undefined, speed: Speed | undefined, signal?: AbortSignal): Promise<Buffer> {
  const words = cleanText(text)
  const dir = path.join(MEDIA_DIR, 'tmp', newId('v'))
  await fs.mkdir(dir, { recursive: true })
  try {
    const out = path.join(dir, 'preview.wav')
    if ((await speakLocal(words, out, signal, { voice, speed, elsewhere: ELSEWHERE })) < MIN_SPEECH) throw tooShort()
    return await fs.readFile(out)
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(err => console.error('Removing a voice preview failed', dir, err))
  }
}

/** A voiceover kept in the library. */
export async function makeVoice(text: unknown, voice: string | undefined, speed: Speed | undefined, signal?: AbortSignal): Promise<Job> {
  const words = cleanText(text)
  const started = Date.now()
  return inFolder('a', async (dir, id) => {
    const wav = path.join(dir, 'voice.wav')
    if ((await speakLocal(words, wav, signal, { voice, speed, elsewhere: ELSEWHERE })) < MIN_SPEECH) throw tooShort()
    const out = path.join(dir, '01.m4a')
    await encode(['-loglevel', 'error', '-i', wav, '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out], signal, 5 * 60_000, 'voiceover')
    await fs.rm(wav, { force: true })
    return saveSound(id, out, { endpoint: 'kinomend/voice', modelTitle: 'Voiceover', prompt: words.slice(0, 400), input: { text: words, voice: voice ?? null, speed: speed ?? 'normal' }, started })
  })
}

/**
 * A voice recorded in the browser, made ready for a video: low rumble and steady hiss taken out, evened
 * and levelled for speech. Nothing is trimmed, so it stays in time with where it was recorded.
 */
export async function cleanRecording(url: unknown, signal?: AbortSignal): Promise<Job> {
  // Only what a browser recorder makes: never a playlist or anything that points at other files.
  const m = typeof url === 'string' ? url.match(/^\/api\/media\/uploads\/([a-z0-9]+\.(?:webm|weba|ogg|oga|m4a|mp4|wav))$/) : null
  if (!m) throw fail('That recording wasn’t saved. Record it again.')
  const file = await mediaFile(['uploads', m[1]])
  if (!file) throw fail('That recording wasn’t saved. Record it again.', 404)
  let info: Awaited<ReturnType<typeof probe>>
  try {
    info = await probe(file)
  } catch (e) {
    console.error('Reading a recording failed', file, e)
    throw fail('The recording couldn’t be read. It’s kept: press Try again.', 500)
  }
  if (!info.audio) throw fail('No sound was recorded. Check that the microphone is allowed and not muted, then try again.', 422)
  // A silent take (a muted or wrong microphone) would only come out as loud hiss.
  const level = await measure(file, signal).catch(e => { console.error('Measuring a recording failed', e); return null })
  if (level && Number.isFinite(level.I) && level.I < -60) throw fail('The recording is silent. Check the microphone input in the computer’s sound settings, then record again.', 422)
  const started = Date.now()
  return inFolder('a', async (dir, id) => {
    const out = path.join(dir, '01.m4a')
    const clean = async (denoise: boolean) => {
      const af = `highpass=f=80,${denoise ? 'afftdn=nf=-28,' : ''}acompressor=threshold=-22dB:ratio=3:attack=8:release=160:makeup=2,loudnorm=I=-16:TP=-1.5:LRA=9`
      await ff(['-loglevel', 'error', '-y', '-i', file, '-vn', '-af', af, '-ar', '48000', '-ac', '2', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out], { signal, timeoutMs: 10 * 60_000 })
    }
    try {
      await clean(true)
    } catch (e) {
      if (signal?.aborted) throw e
      // Older ffmpeg builds have no hiss filter: clean up without it rather than fail.
      console.error('Cleaning a recording failed, trying without hiss removal', e)
      try { await clean(false) } catch (e2) {
        console.error('Cleaning a recording failed', e2)
        throw fail('The recording couldn’t be cleaned up. It’s kept: press Try again.', 500)
      }
    }
    return saveSound(id, out, { endpoint: 'kinomend/recording', modelTitle: 'Recorded voice', prompt: `Voice recorded ${new Date(started).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, input: { seconds: Math.round(info.seconds * 10) / 10 }, started })
  })
}
