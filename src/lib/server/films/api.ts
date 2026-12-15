import 'server-only'
import { LENGTHS, MAX_MINUTES, PAYS, STYLES, type Brief, type Film, type FilmWithShots, type Shot } from '@/lib/films'
import { NARRATORS } from './models'

/** Checks a new film's brief from the browser, the Director or Claude. Throws a plain-words error. */
export function parseBrief(raw: unknown): Brief {
  const b = (raw ?? {}) as Record<string, unknown>
  const err = (m: string) => Object.assign(new Error(m), { status: 400 })
  const idea = typeof b.idea === 'string' ? b.idea.trim() : ''
  if (idea.length < 3) throw err('Say what the film is about.')
  if (idea.length > 6000) throw err('Keep the idea under 6,000 characters.')
  const minutes = Number(b.minutes)
  if (!Number.isFinite(minutes) || minutes < 0.5 || minutes > MAX_MINUTES) throw err(`Pick a length from 30 seconds to ${MAX_MINUTES / 60} hours.`)
  const style = STYLES.some(s => s.id === b.style) ? b.style as Brief['style'] : 'narrated'
  const pay = PAYS.some(p => p.id === b.pay) ? b.pay as Brief['pay'] : 'plan'
  const aspect = b.aspect === '9:16' ? '9:16' : '16:9'
  const voice = b.voice === 'studio' || b.voice === 'none' ? b.voice : style === 'narrated' ? 'mac' : 'none'
  const budget = Number(b.budget ?? 0)
  if (!Number.isFinite(budget) || budget < 0 || budget > 5000) throw err('Set a budget between $0 and $5,000.')
  const media = (v: unknown) => typeof v === 'string' && (v.startsWith('/api/media/') || /^https:\/\//.test(v)) && v.length < 2000
  const references = Array.isArray(b.references) ? b.references.filter(media).slice(0, 6) as string[] : undefined
  return {
    idea, minutes: Math.round(minutes * 10) / 10, style, aspect, pay, budget: Math.round(budget * 100) / 100, voice,
    narrator: typeof b.narrator === 'string' && (NARRATORS as readonly string[]).includes(b.narrator) ? b.narrator : undefined,
    music: media(b.music) ? b.music as string : undefined,
    makeMusic: b.makeMusic === true && !media(b.music),
    references: references?.length ? references : undefined,
    captions: b.captions !== false,
  }
}

/** Shots as the browser sees them: no paths on this Mac, only library links and states. */
export function publicShot(s: Shot) {
  const { voice, segment, sound, ...rest } = s
  return { ...rest, hasVoice: !!voice, rendered: !!segment && !!sound }
}

export const publicFilm = (f: Film | FilmWithShots) => 'shots' in f ? { ...f, shots: f.shots.map(publicShot) } : f

export const LENGTH_OPTIONS = LENGTHS
