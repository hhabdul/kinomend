import 'server-only'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { OS_NAME, USE_APPLE } from '../platform'
import { ff, probe, sh } from './ff'
import { measure, VOICE_LUFS } from './render'

/**
 * The narrator. Each shot's words become one WAV (48 kHz stereo PCM) whose real length sets the
 * shot's length, so pictures always change on the words that describe them.
 *
 * The computer's own voice is free and offline. On a Mac, a Premium or Enhanced voice is used when one
 * is installed (System Settings > Accessibility > Spoken Content > Manage Voices), else Samantha. Windows
 * uses its built-in speech voices; Linux uses espeak-ng.
 */

const g = globalThis as unknown as { __macVoice?: Promise<string | null>; __localVoice?: Promise<string | null>; __voices?: Promise<LocalVoice[]> }

/** A voice installed on this computer that can read words aloud. */
export type LocalVoice = { id: string; name: string; lang: string; quality: 'premium' | 'enhanced' | 'standard' }
/** How fast to read: words a minute on a Mac, and the matching setting elsewhere. */
export const SPEEDS = { slow: { mac: 150, windows: -2, espeak: 140 }, normal: { mac: 172, windows: 0, espeak: 165 }, fast: { mac: 200, windows: 2, espeak: 195 } } as const
export type Speed = keyof typeof SPEEDS
/** A speed name from outside, or undefined when it isn't one (prototype names like "toString" included). */
export const toSpeed = (v: unknown): Speed | undefined => (typeof v === 'string' && Object.hasOwn(SPEEDS, v) ? (v as Speed) : undefined)
/** `elsewhere` finishes the "no voice" message with what else the person can do where they are. */
export type SpeakOptions = { voice?: string; speed?: Speed; elsewhere?: string }

/** Voices nobody would narrate with. */
const NOVELTY = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Wobble|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Zarvox|Junior|Ralph|Fred|Kathy|Grandma|Grandpa|Rocko|Eddy|Flo|Reed|Sandy|Shelley)\b/

/** The best English voice installed on this Mac, or null when `say` isn't available. */
export function macVoice(): Promise<string | null> {
  return (g.__macVoice ??= (async () => {
    try {
      const { stdout } = await sh('say', ['-v', '?'], undefined, 15_000)
      const voices = stdout.split('\n').map(l => l.match(/^(.+?)\s{2,}(en_[A-Z]{2})\s/)).filter((m): m is RegExpMatchArray => !!m).map(m => ({ name: m[1].trim(), lang: m[2] }))
      const score = (v: { name: string; lang: string }) =>
        (/\(Premium\)/.test(v.name) ? 100 : /\(Enhanced\)/.test(v.name) ? 60 : 0) +
        (v.lang === 'en_US' ? 6 : v.lang === 'en_GB' ? 5 : 2) +
        (/^(Ava|Zoe|Evan|Nathan|Samantha|Allison|Susan|Tom|Daniel|Serena|Jamie)\b/.test(v.name) ? 20 : 0) -
        // Novelty voices are never a narrator.
        (NOVELTY.test(v.name) ? 200 : 0)
      const best = voices.sort((a, b) => score(b) - score(a))[0]
      return best && score(best) > 0 ? best.name : null
    } catch (e) {
      // Not remembered, so the next call asks again (the Mac may just have been busy).
      console.error('Listing Mac voices failed', e)
      g.__macVoice = undefined
      return null
    }
  })())
}

/** Windows' speech voices (the ones System.Speech can use), as "Name|culture" lines. */
const WINDOWS_VOICES = "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo.Name + '|' + $_.VoiceInfo.Culture.Name }"
/** Reads the words from a file into a WAV; the paths come in through the environment, never through the script text. */
const WINDOWS_SPEAK = "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; try { $s.SelectVoice($env:KINOMEND_VOICE); $s.Rate = [int]$env:KINOMEND_RATE; $s.SetOutputToWaveFile($env:KINOMEND_OUT); $s.Speak([IO.File]::ReadAllText($env:KINOMEND_TEXT)) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 } finally { $s.Dispose() }"

/** The best English voice on this computer, or null when it has none Kinomend can use. */
export function localVoice(): Promise<string | null> {
  if (USE_APPLE) return macVoice()
  return (g.__localVoice ??= (async () => {
    try {
      if (OS_NAME === 'windows') {
        const { stdout } = await sh('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_VOICES], undefined, 30_000)
        const voices = stdout.split(/\r?\n/).map(l => l.trim().split('|')).filter(([name, lang]) => name && /^en-/i.test(lang ?? ''))
        const score = ([name, lang]: string[]) => (/^en-US/i.test(lang) ? 5 : 2) + (/Aria|Jenny|Zira|Guy|Mark/.test(name) ? 10 : 0)
        return voices.sort((a, b) => score(b) - score(a))[0]?.[0] ?? null
      }
      await sh('espeak-ng', ['--version'], undefined, 15_000)
      return 'espeak-ng'
    } catch (e) {
      console.error('Finding a local voice failed', e)
      g.__localVoice = undefined
      return null
    }
  })())
}

/**
 * Every voice on this computer that reads words well, best first: on a Mac the Premium and Enhanced
 * voices lead. English first, then other languages, so a voiceover can be in the language it's written in.
 */
export function listVoices(fresh = false): Promise<LocalVoice[]> {
  if (fresh) g.__voices = undefined
  return (g.__voices ??= (async (): Promise<LocalVoice[]> => {
    try {
      if (USE_APPLE) {
        const { stdout } = await sh('say', ['-v', '?'], undefined, 15_000)
        const all = stdout.split('\n').map(l => l.match(/^(.+?)\s{2,}([a-z]{2,3}_[A-Z0-9]{2,3})\s/)).filter((m): m is RegExpMatchArray => !!m)
          .map(m => ({ id: m[1].trim(), lang: m[2] }))
          .filter(v => !NOVELTY.test(v.id))
          .map((v): LocalVoice => ({ id: v.id, name: v.id.replace(/\s*\((Premium|Enhanced)\)/, ''), lang: v.lang.replace('_', '-'), quality: /\(Premium\)/.test(v.id) ? 'premium' : /\(Enhanced\)/.test(v.id) ? 'enhanced' : 'standard' }))
        return sortVoices(all)
      }
      if (OS_NAME === 'windows') {
        const { stdout } = await sh('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_VOICES], undefined, 30_000)
        return sortVoices(stdout.split(/\r?\n/).map(l => l.trim().split('|')).filter(([name, lang]) => name && lang)
          .map(([name, lang]): LocalVoice => ({ id: name, name: name.replace(/^Microsoft\s+/, '').replace(/\s+Desktop$/, ''), lang, quality: 'standard' })))
      }
      await sh('espeak-ng', ['--version'], undefined, 15_000)
      return [
        { id: 'en-us', name: 'American English', lang: 'en-US', quality: 'standard' },
        { id: 'en-gb', name: 'British English', lang: 'en-GB', quality: 'standard' },
        { id: 'en-us+f3', name: 'American English, higher', lang: 'en-US', quality: 'standard' },
        { id: 'en-gb+m3', name: 'British English, lower', lang: 'en-GB', quality: 'standard' },
      ]
    } catch (e) {
      // Nothing installed (espeak-ng missing) is an empty list; anything else is an error worth showing.
      // Either way it isn't remembered, so installing a voice or a slow start is picked up next time.
      g.__voices = undefined
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      console.error('Listing voices failed', e)
      throw Object.assign(new Error('The voices on this computer couldn’t be listed. Try again in a moment.'), { status: 503 })
    }
  })())
}

function sortVoices(list: LocalVoice[]): LocalVoice[] {
  const q = { premium: 0, enhanced: 1, standard: 2 }
  const lang = (l: string) => (/^en-US/i.test(l) ? 0 : /^en-/i.test(l) ? 1 : 2)
  return list.sort((a, b) => lang(a.lang) - lang(b.lang) || q[a.quality] - q[b.quality] || a.name.localeCompare(b.name))
}

/** Why there's no local voice, and what to do about it. */
function noVoice(elsewhere = 'or pick the studio voice'): Error {
  const why = OS_NAME === 'mac' ? `This Mac has no English voice for narration. Add one in System Settings > Accessibility > Spoken Content, ${elsewhere}.`
    : OS_NAME === 'windows' ? `This PC has no English speech voice. Add one in Settings > Time & language > Speech, ${elsewhere}.`
    : `This computer has no voice for narration. Install espeak-ng (sudo apt install espeak-ng, or sudo dnf install espeak-ng), ${elsewhere}.`
  return Object.assign(new Error(why), { status: 422 })
}

/** A speech tool that failed: the details go to the log, and the person gets words they can act on. */
function speechFailed(e: unknown, voice: string, signal?: AbortSignal): Error {
  if (signal?.aborted) return new Error('Canceled.')
  console.error(`Speaking with "${voice}" failed`, e)
  return Object.assign(new Error(`The voice “${voice}” couldn’t read that. Try another voice, or shorter words.`), { status: 422 })
}

/** Checks a speech tool really wrote sound before it's used. */
async function wrote(file: string, voice: string) {
  const size = await fs.stat(file).then(s => s.size, () => 0)
  if (size < 64) throw Object.assign(new Error(`The voice “${voice}” didn’t say anything. Check that it can read this language.`), { status: 422 })
}

/**
 * Says `text` with the computer's own voice into `out` (a .wav). Returns its length in seconds. A chosen
 * voice must be one listVoices() returned; it's never passed through unchecked.
 */
export async function speakLocal(text: string, out: string, signal?: AbortSignal, opts: SpeakOptions = {}): Promise<number> {
  let voice = await localVoice()
  if (opts.voice) {
    const found = (await listVoices()).find(v => v.id === opts.voice)
    if (!found) throw Object.assign(new Error('That voice isn’t on this computer any more. Choose another.'), { status: 400 })
    voice = found.id
  }
  if (!voice) throw noVoice(opts.elsewhere)
  const speed = SPEEDS[toSpeed(opts.speed) ?? 'normal']
  if (USE_APPLE) return speakMac(voice, text, out, signal, speed.mac)
  const base = out.replace(/\.wav$/, '')
  await fs.mkdir(path.dirname(out), { recursive: true })
  await fs.writeFile(`${base}.txt`, text)
  try {
    try {
      if (OS_NAME === 'windows') {
        await sh('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SPEAK], signal, 5 * 60_000, { KINOMEND_VOICE: voice, KINOMEND_OUT: `${base}.speech.wav`, KINOMEND_TEXT: `${base}.txt`, KINOMEND_RATE: String(speed.windows) })
      } else {
        await sh('espeak-ng', ['-v', voice === 'espeak-ng' ? 'en-us' : voice, '-s', String(speed.espeak), '-f', `${base}.txt`, '-w', `${base}.speech.wav`], signal)
      }
    } catch (e) { throw speechFailed(e, voice, signal) }
    await wrote(`${base}.speech.wav`, voice)
    await toWav(`${base}.speech.wav`, out, signal)
  } finally {
    await Promise.all([fs.rm(`${base}.txt`, { force: true }), fs.rm(`${base}.speech.wav`, { force: true })])
  }
  return (await probe(out)).seconds
}

/** Says `text` with a Mac voice into `out` (a .wav). Returns its length in seconds. */
async function speakMac(voice: string, text: string, out: string, signal?: AbortSignal, rate = 172): Promise<number> {
  const dir = path.dirname(out)
  await fs.mkdir(dir, { recursive: true })
  const base = out.replace(/\.wav$/, '')
  // The words go through a file, so nothing in them is ever read as a command option.
  await fs.writeFile(`${base}.txt`, text)
  try {
    // 175 words a minute is the Mac voices' natural documentary pace (their default is ~185).
    try { await sh('say', ['-v', voice, '-r', String(rate), '-f', `${base}.txt`, '-o', `${base}.aiff`], signal) } catch (e) { throw speechFailed(e, voice, signal) }
    await wrote(`${base}.aiff`, voice)
    await toWav(`${base}.aiff`, out, signal)
  } finally {
    // The person's words never stay behind, even when speaking fails.
    await Promise.all([fs.rm(`${base}.txt`, { force: true }), fs.rm(`${base}.aiff`, { force: true })])
  }
  return (await probe(out)).seconds
}

/**
 * Any audio file as the engine's working format: 48 kHz stereo 16-bit PCM, with silence trimmed from
 * the start and end (TTS services pad unevenly, which would make pauses between lines uneven), and
 * levelled to the narration loudness so every line sits at the same volume (services vary per call).
 */
export async function toWav(input: string, out: string, signal?: AbortSignal) {
  const trim = 'silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.02,areverse,silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.05,areverse,highpass=f=70'
  const raw = `${out}.raw.wav`
  try {
    await ff(['-loglevel', 'error', '-i', input, '-vn', '-af', trim, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_f32le', raw], { signal, timeoutMs: 5 * 60_000 })
    const m = await measure(raw, signal)
    // Very short lines can't be measured reliably; they keep their level.
    const gain = Number.isFinite(m.I) && m.I > -60 ? Math.max(-20, Math.min(20, VOICE_LUFS - m.I)) : 0
    const peak = Number.isFinite(m.TP) ? m.TP + gain : 0
    const af = peak > -1 ? `volume=${gain.toFixed(2)}dB,alimiter=limit=-1dB:level=0:attack=2:release=50` : `volume=${gain.toFixed(2)}dB`
    await ff(['-loglevel', 'error', '-i', raw, '-af', af, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', out], { signal, timeoutMs: 5 * 60_000 })
  } finally {
    await fs.rm(raw, { force: true })
  }
}
