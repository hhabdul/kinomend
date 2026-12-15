import 'server-only'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { ACTIONS } from '@/lib/motion'
import type { Exposure, ShotTiming } from './composite'
import type { ActionSpec, Layout } from './guides'

/**
 * A preset action: the Blender keys (rig.py), the drawing plan (which frames are drawn, which are the key drawings,
 * the exposure sheet and the beats), and the layout saved from its guides so a shot without Blender can still be
 * placed and filmed. Presets live in presets/<id>.action.json, <id>.sheet.json and <id>.layout.json.
 */
export type DrawingPlan = { frame: number; hero: number; pose: string; smear?: boolean }

export type PresetSheet = {
  contact: number
  /** Key drawings, drawn first; every other drawing copies the look of one of them. */
  heroes: number[]
  shot: ShotTiming
  exposure: Exposure
  drawings: DrawingPlan[]
  /** What the feet do, by frame range of the action: [from, to, words]. */
  feet: [number, number, string][]
  prop: { prompt: string }
}

export type Preset = { id: string; action: ActionSpec; sheet: PresetSheet; layout: Layout; hipsZ0: number }

const DIR = path.join(process.cwd(), 'src/lib/server/motion/presets')

export async function loadPreset(id: string): Promise<Preset> {
  if (!ACTIONS.some(a => a.id === id)) throw new Error('That action isn’t available.')
  const read = async <T>(kind: string) => JSON.parse(await fs.readFile(path.join(DIR, `${id}.${kind}.json`), 'utf8')) as T
  const [action, sheet, layout] = await Promise.all([read<ActionSpec>('action'), read<PresetSheet>('sheet'), read<Layout>('layout')])
  const hipsZ0 = action.keys[0]?.hips?.[1]
  if (typeof hipsZ0 !== 'number') throw new Error(`The ${id} action has no starting hip height.`)
  for (const d of sheet.drawings) if (!sheet.heroes.includes(d.hero)) throw new Error(`Drawing ${d.frame} copies ${d.hero}, which isn’t a key drawing.`)
  for (const h of sheet.heroes) if (!sheet.drawings.some(d => d.frame === h)) throw new Error(`Key drawing ${h} has no entry in the drawing plan.`)
  if (!sheet.drawings.some(d => d.frame === sheet.contact)) throw new Error('The contact frame has no drawing.')
  return { id, action, sheet, layout, hipsZ0 }
}

/** The feet words for a frame of the action. */
export const feetFor = (sheet: PresetSheet, frame: number) => sheet.feet.find(([a, b]) => frame >= a && frame <= b)?.[2] ?? ''
