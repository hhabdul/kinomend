import 'server-only'
import { ACTIONS, type ActionBrief, type ActionShot, type PublicActionShot } from '@/lib/motion'
import type { Job } from '@/lib/types'
import { listJobs, mediaFile } from '../store'

/**
 * A drawing kept in the shot's own media folder rather than the library: "cel:0021.png" (Blender's) or
 * "drawn:<job>-<cell>.png" (the plan's redraw, cut from a grid). Names only: no slashes or dots before ".png".
 */
export const LOCAL_REF = /^(cel|drawn):([A-Za-z0-9_-]+\.png)$/

const err = (m: string) => Object.assign(new Error(m), { status: 400 })

/** Still pictures an action shot can be built on (never a video or a sound from the library). */
const PICTURE = /\.(png|jpe?g|webp|avif)$/i

/** A library picture link with no way out of the media folder, decoded or not (so "%2e%2e" counts as ".."). */
function libraryPicture(v: unknown): v is string {
  if (typeof v !== 'string' || !v.startsWith('/api/media/') || v.length >= 2000 || !PICTURE.test(v.split(/[?#]/)[0])) return false
  try { return !decodeURIComponent(v).split('/').some(p => p === '..' || p === '.') && !v.includes('..') } catch { return false }
}

/** Checks a new action shot's brief from the browser, the Director or Claude. Throws a plain-words error. */
export function parseActionBrief(raw: unknown): ActionBrief {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw err('Send the shot as an object: action, character, setting.')
  const b = raw as Record<string, unknown>
  if (b.action !== undefined && !(typeof b.action === 'string' && ACTIONS.some(a => a.id === b.action))) throw err(`Pick a move: ${ACTIONS.map(a => a.id).join(', ')}.`)
  const action = (b.action as string | undefined) ?? ACTIONS[0].id
  if (b.poseGuides !== undefined && b.poseGuides !== 'blender' && b.poseGuides !== 'off') throw err('Pose guides are "blender" or "off".')
  if (b.drawnBy !== undefined && b.drawnBy !== 'blender' && b.drawnBy !== 'redraw' && b.drawnBy !== 'plan') throw err('Drawn by is "redraw", "blender" or "plan".')
  for (const k of ['sheet', 'background'] as const) {
    if (b[k] !== undefined && b[k] !== null && b[k] !== '' && !libraryPicture(b[k])) throw err(`The ${k === 'sheet' ? 'character sheet' : 'background'} must be a picture from your library.`)
  }
  const text = (v: unknown) => typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : ''
  const character = text(b.character), setting = text(b.setting)
  const sheet = libraryPicture(b.sheet) ? b.sheet : undefined
  const background = libraryPicture(b.background) ? b.background : undefined
  if (!sheet && character.length < 3) throw err('Describe who does the move, or pick a character sheet from your library.')
  if (!background && setting.length < 3) throw err('Describe where it happens, or pick a background from your library.')
  if (character.length > 1500 || setting.length > 1500) throw err('Keep each description under 1,500 characters.')
  const celDrawn = b.drawnBy === 'blender' || b.drawnBy === 'redraw'
  if (celDrawn && character.length < 3) throw err('Describe who does the move: Blender builds the character from your words.')
  // Blender-drawn frames come out of the same 3D scene as the guides, so they are always placed on them (and so are
  // the plan's redraws of them).
  if (celDrawn) return { action, character, setting, background, poseGuides: 'blender', drawnBy: b.drawnBy as 'blender' | 'redraw' }
  return { action, character, setting, sheet, background, poseGuides: b.poseGuides === 'off' ? 'off' : 'blender', ...(b.drawnBy === 'plan' ? { drawnBy: 'plan' as const } : {}) }
}

/** The pictures a brief names must be in the library now. Throws a plain-words error when one isn't. */
export async function checkBriefMedia(b: ActionBrief) {
  for (const [k, url] of [['character sheet', b.sheet], ['background', b.background]] as const) {
    if (!url) continue
    const file = await mediaFile(url.slice('/api/media/'.length).split('/').map(decodeURIComponent))
    if (!file) throw err(`The ${k} you picked isn’t in your library any more. Pick another one.`)
  }
}

export function titleFor(b: ActionBrief) {
  const who = b.character ? b.character.split(/[,.;]/)[0].trim().slice(0, 48) : 'Your character'
  const what = ACTIONS.find(a => a.id === b.action)?.label ?? 'Action shot'
  return `${who}: ${what.charAt(0).toLowerCase()}${what.slice(1)}`
}

/** The library by job id, read once per request (a list of shots shares it). */
export const jobIndex = async () => new Map((await listJobs()).map(j => [j.id, j]))

/** A shot as the browser sees it: library links for its pictures and a short record of every drawing. */
export async function publicShot(s: ActionShot, jobs?: Map<string, Job>): Promise<PublicActionShot> {
  const index = jobs ?? await jobIndex()
  const urlOf = (ref?: string) => {
    const local = ref ? LOCAL_REF.exec(ref) : null
    if (local) return `/api/media/motion-${s.id}/${local[1]}/${local[2]}`
    const m = ref ? /^job:([^#]+)#(\d+)$/.exec(ref) : null
    const j = m ? index.get(m[1]) : undefined
    return j && !j.trashedAt ? j.outputs[Number(m![2]) - 1]?.url : undefined
  }
  const drawings = Object.values(s.drawings).sort((a, b) => a.frame - b.frame).map(r => ({
    frame: r.frame, url: urlOf(r.chosen), escalated: !!r.escalated, blenderFrame: !!r.escalated && !!r.chosen?.startsWith('cel:'), tries: r.jobs.length,
    score: r.candidates.find(c => c.ref === r.chosen)?.iou,
  }))
  const { assetJobs: _jobs, drawings: _records, ...rest } = s
  void _jobs; void _records
  return { ...rest, drawings }
}
