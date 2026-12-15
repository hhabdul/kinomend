/**
 * Long video: a film is planned as scenes and shots, each shot made (picture, motion, voice) and
 * rendered on its own, then joined. Shared by the browser, the server engine and the Director.
 */

export type FilmStyle = 'narrated' | 'cinematic' | 'ambient'
/** How the pictures move: plan only (free stills with camera moves), a mix, or real video for every shot. */
export type FilmPay = 'plan' | 'mix' | 'full'
export type FilmAspect = '16:9' | '9:16'
export type FilmVoice = 'mac' | 'studio' | 'none'

export type Brief = {
  idea: string
  /** Target running time. */
  minutes: number
  style: FilmStyle
  aspect: FilmAspect
  pay: FilmPay
  /** The most this film may spend in dollars, including runs still going. 0 means only free steps. */
  budget: number
  voice: FilmVoice
  /** Music under the whole film (a library or uploaded audio file), if any. */
  music?: string
  /** Make instrumental music for the film (paid) when no music file is given. */
  makeMusic?: boolean
  /** The studio narrator's voice name. */
  narrator?: string
  /** People, products or places the film must keep (library or uploaded images). */
  references?: string[]
  /** Add the narration as subtitles (a track players can turn on, plus a .srt file). */
  captions?: boolean
}

export const SHOT_SIZES = ['wide', 'medium', 'close', 'detail', 'aerial'] as const
export type ShotSize = typeof SHOT_SIZES[number]
export const SHOT_MOVES = ['push_in', 'pull_out', 'pan_left', 'pan_right', 'tilt_up', 'tilt_down', 'drift', 'static'] as const
export type ShotMove = typeof SHOT_MOVES[number]

export type Character = {
  id: string
  name: string
  /** What they look like, word for word the same in every picture of them. */
  look: string
  /** The approved reference picture every shot of them uses. */
  ref?: string
  refJob?: string
  status: 'pending' | 'making' | 'ready' | 'failed'
  error?: string
  /** How they are built in a plan film's 3D shots, the same in every shot (made once, the first time one is needed). */
  figure?: Figure3d
}

/**
 * A cast member as the 3D scene kit builds them (scene3d/kit.py). A person or robot gets clothes and hair; a creature
 * (a four-legged animal) a species and coat colours; an object is modelled from its words in each shot instead.
 */
export type Figure3d = {
  kind: 'person' | 'robot' | 'creature' | 'object'
  height: number
  build: 'slim' | 'average' | 'broad' | 'child'
  skin: string
  hair: { style: string; colour: string }
  top: { style: string; colour: string }
  bottom: { style: string; colour: string }
  shoes: string
  eyes: string
  accessories: string[]
  species?: string
  colour?: string
  colour2?: string
  accent?: string
}

export type Scene = { id: string; title: string; summary: string; seconds: number }

export type ShotStatus = 'pending' | 'working' | 'ready' | 'failed'
export type Shot = {
  id: string
  scene: number
  /** Order in the film, from 0. */
  order: number
  /** What the narrator says over this shot (empty for silent shots). */
  line: string
  /** What the picture shows. */
  picture: string
  /** How it moves, for real video shots. */
  action?: string
  size: ShotSize
  move: ShotMove
  /** A moving shot rather than a still with a camera move: a paid video clip, or in a plan film a 3D scene (see motionBy). */
  video: boolean
  /** Which take of a 3D scene this is: asking for a new one counts up, so the scene is written afresh. */
  take?: number
  /** Planned length; the narration sets the real one. */
  seconds: number
  characters: string[]
  status: ShotStatus
  /** What it's doing now, in a few words. */
  step?: string
  keyframe?: string
  keyframeJob?: string
  clip?: string
  clipJob?: string
  voice?: string
  voiceJob?: string
  voiceSeconds?: number
  /** Its rendered pieces of the film (picture and sound), and their exact length in frames. */
  segment?: string
  sound?: string
  frames?: number
  tries: number
  error?: string
}

export type FilmStatus = 'planning' | 'review' | 'making' | 'assembling' | 'done' | 'failed' | 'stopped'

export type FilmCheck = { name: string; ok: boolean; detail: string }

export type Film = {
  id: string
  title: string
  brief: Brief
  status: FilmStatus
  paused: boolean
  /** What it's doing now, in plain words. */
  stage: string
  error?: string
  /** The look every picture shares: medium, era, palette, light, lens. */
  bible: string
  characters: Character[]
  scenes: Scene[]
  /** Money committed so far (finished and running paid runs). */
  spent: number
  /** What the approved plan is expected to cost. */
  /** Money, and the plan pictures still to draw (one per character sheet and per shot; a missed picture is redrawn once). */
  estimate?: { low: number; high: number; pictures?: number }
  progress: { done: number; total: number }
  /** The music bed made for this film, once made. */
  musicFile?: string
  musicJob?: string
  output?: string
  outputJob?: string
  subtitles?: string
  seconds?: number
  checks?: FilmCheck[]
  /** Things that went differently from the plan (a shot that fell back to a still, say). */
  notes?: string[]
  createdAt: number
  updatedAt: number
}

export type FilmWithShots = Film & { shots: Shot[] }

export const STYLES: { id: FilmStyle; label: string; hint: string }[] = [
  { id: 'narrated', label: 'Narrated', hint: 'A voice tells it over pictures: documentaries, explainers, stories.' },
  { id: 'cinematic', label: 'Cinematic', hint: 'Pictures and sound only, cut like a film.' },
  { id: 'ambient', label: 'Ambient', hint: 'Slow, calm scenes for music, sleep or focus.' },
]
export const PAYS: { id: FilmPay; label: string; hint: string }[] = [
  { id: 'plan', label: 'Included in plan', hint: 'Pictures from your ChatGPT plan, with the key moments as 3D scenes rendered on this computer. Free.' },
  { id: 'mix', label: 'Smart mix', hint: 'Plan pictures, with real video for the key moments.' },
  { id: 'full', label: 'Full video', hint: 'Every shot is real video. Best motion, costs the most.' },
]
export const LENGTHS = [1, 3, 5, 10, 20, 30, 60]

/** Narration speed for planning: documentary delivery, about 130 words a minute with pauses. */
export const WORDS_PER_MINUTE = 145
/** Average shot length by style, in seconds. */
export const SHOT_SECONDS: Record<FilmStyle, number> = { narrated: 6, cinematic: 4.5, ambient: 12 }
/** How often a shot is real video in a Smart mix. */
export const MIX_SHARE = 0.25

export const MAX_MINUTES = 180

export function shotCount(b: Pick<Brief, 'minutes' | 'style'>) {
  return Math.max(3, Math.round(b.minutes * 60 / SHOT_SECONDS[b.style]))
}

/** Whether a film is still being worked on (the engine advances it). */
export const isActive = (f: Pick<Film, 'status'>) => f.status === 'planning' || f.status === 'making' || f.status === 'assembling'

/** A shot as the browser sees it (no file paths on this Mac). */
export type PublicShot = Omit<Shot, 'voice' | 'segment' | 'sound'> & { hasVoice: boolean; rendered: boolean }
export type LedgerLine = { at: number; text: string; cost: number | null }
export type PublicFilm = Film & { shots?: PublicShot[]; ledger?: LedgerLine[] }
/** `macVoice` is the computer's own narrator voice (on any system; the name is kept for saved films). */
/** `scenes3d` is why a plan film's 3D scenes can't be made on this computer (in words), or null when they can. */
export type FilmAbilities = { writer: boolean; plan: boolean; macVoice: string | null; blender: boolean; scenes3d: string | null }

/** What a plan film's 3D shots can stage, said plainly wherever they're chosen. */
export const THREE_D_CAN = '3D scenes show sets, props, vehicles, animals and simple stylised characters, not photo-real people or faces.'

/**
 * How a shot moves. In a plan film every moving shot is a 3D scene made on this computer, never a paid run; in a
 * smart mix or full video film it's a paid video clip. A still shot gets a camera move over its picture.
 */
export function motionBy(b: Pick<Brief, 'pay'>, s: Pick<Shot, 'video'>): '3d' | 'paid' | null {
  if (!s.video) return null
  return b.pay === 'plan' ? '3d' : 'paid'
}

/** Whether the writer's shot should move: every shot in full video, the key moments (hero shots) otherwise. */
export const wantsMotion = (pay: FilmPay, hero: boolean) => pay === 'full' || hero

/** Shots whose motion is still to make and would be charged per run. */
export function chargedMotion<S extends Pick<Shot, 'video' | 'clip' | 'status'>>(b: Pick<Brief, 'pay'>, shots: S[]): S[] {
  return shots.filter(s => s.status !== 'ready' && !s.clip && motionBy(b, s) === 'paid')
}

/** Planning prices (kept on the high side); the server prices every real run before it's sent. */
export const PRICE_GUIDE = { stillPaid: 0.08, motionPerSecond: 0.1, voicePerKchar: 0.1, musicPerMinute: 0.6 }

/** The parts of a brief that are charged per run, in words ("full video", "the studio voice"). Plans only refuses them. */
export function paidSteps(b: Pick<Brief, 'pay' | 'voice' | 'makeMusic'>): string[] {
  const out: string[] = []
  if (b.pay === 'mix') out.push('the smart mix')
  if (b.pay === 'full') out.push('full video')
  if (b.voice === 'studio') out.push('the studio voice')
  if (b.makeMusic) out.push('composed music')
  return out
}

/** "a", "a and b", "a, b and c". */
export const inWords = (list: string[]) => list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`

/** A rough cost for a brief before it's planned, for the budget field. The plan's own estimate replaces it. */
export function roughCost(b: Pick<Brief, 'minutes' | 'style' | 'pay' | 'voice' | 'makeMusic'>, planPictures: boolean) {
  const shots = shotCount(b)
  const stills = planPictures ? 0 : (shots + 3) * PRICE_GUIDE.stillPaid
  const moving = b.pay === 'full' ? shots : b.pay === 'mix' ? Math.round(shots * MIX_SHARE) : 0
  const motion = moving * Math.max(4, Math.ceil(SHOT_SECONDS[b.style])) * PRICE_GUIDE.motionPerSecond
  const voice = b.voice === 'studio' && b.style === 'narrated' ? b.minutes * WORDS_PER_MINUTE * 6 / 1000 * PRICE_GUIDE.voicePerKchar : 0
  const music = b.makeMusic ? Math.ceil(Math.min(10, b.minutes)) * PRICE_GUIDE.musicPerMinute : 0
  const low = stills + motion + voice + music
  return { low, high: low * 1.25 }
}
