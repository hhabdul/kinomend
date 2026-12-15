import 'server-only'
import { read, update } from '../store'

/**
 * Every picture the ChatGPT plan's image tool has made, so the studio can say how many it has used today. The plan
 * has a daily picture limit it doesn't publish; it is only learnt when a picture is refused (see pictureLimit.ts).
 * A picture counts when the tool finishes one, whether or not the run that asked for it keeps it.
 */
export type LedgerEntry = { at: number; n: number; by: PictureUse }
/** Who asked: a studio or film run, or the Director's own image tool. */
export type PictureUse = 'run' | 'director'

const FILE = 'picture-ledger.json'
/** A week and a day: enough for "today" and "the last 24 hours" across any time zone change. */
const KEEP = 8 * 24 * 3600_000

export async function recordPictures(n: number, by: PictureUse, now = Date.now()): Promise<void> {
  if (!(n > 0)) return
  await update<LedgerEntry[]>(FILE, [], list => [...list.filter(e => e.at > now - KEEP), { at: now, n, by }])
}

export type PictureCounts = { today: number; last24h: number; director: number }

/** Pictures made since local midnight, in the last 24 hours, and how many of today's the Director made. */
export function countPictures(list: LedgerEntry[], now = Date.now()): PictureCounts {
  const midnight = new Date(now).setHours(0, 0, 0, 0)
  let today = 0, last24h = 0, director = 0
  for (const e of list) {
    if (e.at > now) continue
    if (e.at >= midnight) { today += e.n; if (e.by === 'director') director += e.n }
    if (e.at > now - 24 * 3600_000) last24h += e.n
  }
  return { today, last24h, director }
}

export async function pictureCounts(now = Date.now()): Promise<PictureCounts> {
  return countPictures(await read<LedgerEntry[]>(FILE, []), now)
}

/**
 * Records the picture one finished image-tool item made. A failed or refused one made none: only an item that saved
 * a file, with no failure, counts. Resolves once written; counting never breaks the run that made the picture.
 */
export function recordImageItem(item: { type: string; status?: unknown; savedPath?: unknown; failure?: unknown }, by: PictureUse): Promise<void> {
  if (item.type !== 'imageGeneration' || item.status === 'failed' || !item.savedPath || item.failure) return Promise.resolve()
  return recordPictures(1, by).catch(e => console.warn('[pictures] couldn’t record a picture:', (e as Error).message))
}
