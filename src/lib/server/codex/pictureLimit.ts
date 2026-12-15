import 'server-only'
import { clock } from '@/lib/time'

export { clock }

/**
 * The ChatGPT plan's picture limit, as the image tool last reported it. It is separate from Codex's own 5-hour and
 * weekly allowance (which `account/rateLimits` reports), so the studio learns it only when a picture is refused:
 * the image tool's failure says `{ type: 'usageLimitExceeded', limitId: 'imagegen_premium', resetsAt: <seconds> }`.
 */
export type PictureLimit = { until: number; known: boolean }

const g = globalThis as unknown as { __pictureLimit?: PictureLimit }
const state = (g.__pictureLimit ??= { until: 0, known: false })

/** When the studio may send pictures again, or null when the limit isn't known to be reached. */
export const picturePause = (): PictureLimit | null => state.until > Date.now() ? { ...state } : null

export function notePictureLimit(limit: PictureLimit) { state.until = limit.until; state.known = limit.known }
/** A picture was made, or the user asked to try now: the studio may send again. */
export function clearPictureLimit() { state.until = 0; state.known = false }

/** Longer than any plan window (the weekly one), so a bad time can't park every shot for months. */
const MAX_AHEAD = 8 * 24 * 3600_000
/** Check back in 20 minutes when the plan gave no usable time. */
const GUESS = 20 * 60_000

/**
 * The reset time when an image-tool failure is the plan's picture limit, else null. `known` is false when the plan
 * gave no usable time and this is only when to check back.
 */
export function pictureLimitFrom(failure: unknown, now = Date.now()): PictureLimit | null {
  if (!failure || typeof failure !== 'object') return null
  const f = failure as { type?: unknown; resetsAt?: unknown }
  if (f.type !== 'usageLimitExceeded') return null
  const at = typeof f.resetsAt === 'number' && Number.isFinite(f.resetsAt) ? f.resetsAt * 1000 : NaN
  return at > now && at <= now + MAX_AHEAD ? { until: at, known: true } : { until: now + GUESS, known: false }
}

/** The user's words for a limit: the reset time when the plan said it, else when the studio checks again. */
export const limitWords = (l: PictureLimit) => l.known
  ? `Your ChatGPT plan’s picture limit is used up until ${clock(l.until)}. It resets by itself.`
  : 'Your ChatGPT plan’s picture limit is used up for now. The studio checks again in about 20 minutes.'
