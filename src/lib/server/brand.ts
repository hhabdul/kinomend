import 'server-only'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { DEFAULT_BRAND, FONTS, type Box, type Brand, type SavedLayout } from '../editor/pieces'
import { DATA_DIR, newId } from './store'

const BRAND = path.join(DATA_DIR, 'brand.json')
const LAYOUTS = path.join(DATA_DIR, 'layouts.json')
const HEX = /^#[0-9a-fA-F]{6}$/
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status })

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as T } catch { return fallback }
}
async function writeJson(file: string, v: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(`${file}.part`, JSON.stringify(v, null, 2))
  await fs.rename(`${file}.part`, file)
}

/** The brand kit: colours (first is the accent) and the fonts for headings and other words. */
export const getBrand = () => readJson<Brand>(BRAND, DEFAULT_BRAND).then(cleanBrand)

export async function setBrand(change: Partial<Brand>): Promise<Brand> {
  const next = cleanBrand({ ...(await getBrand()), ...change })
  await writeJson(BRAND, next)
  return next
}

function cleanBrand(b: Partial<Brand>): Brand {
  const colors = [...new Set((Array.isArray(b.colors) ? b.colors : DEFAULT_BRAND.colors).filter(c => typeof c === 'string' && HEX.test(c)).map(c => c.toLowerCase()))].slice(0, 12)
  const font = (f: unknown, d: string) => (typeof f === 'string' && FONTS.some(x => x.id === f) ? f : d)
  return { colors, heading: font(b.heading, DEFAULT_BRAND.heading), body: font(b.body, DEFAULT_BRAND.body), ...(typeof b.logo === 'string' && b.logo ? { logo: b.logo.slice(0, 300) } : {}) }
}

/** Your own layouts: places as fractions of the frame, so one layout fits every size. */
export const listLayouts = () => readJson<SavedLayout[]>(LAYOUTS, [])

const fractionBoxes = (boxes: unknown): Box[] => (Array.isArray(boxes) ? boxes : []).slice(0, 40).flatMap(b => {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN)
  const o = b as Record<string, unknown>
  const box = { x: n(o?.x), y: n(o?.y), w: n(o?.w), h: n(o?.h) }
  return Object.values(box).every(Number.isFinite) && box.w > 0 && box.h > 0 ? [{ x: Math.round(box.x * 1e4) / 1e4, y: Math.round(box.y * 1e4) / 1e4, w: Math.round(box.w * 1e4) / 1e4, h: Math.round(box.h * 1e4) / 1e4 }] : []
})

export async function saveLayout(name: string, boxes: unknown): Promise<SavedLayout> {
  const clean = fractionBoxes(boxes)
  if (!clean.length) throw fail('Choose at least one piece to save as a layout.')
  const list = await listLayouts()
  const item: SavedLayout = { id: newId('l'), name: name.trim().slice(0, 60) || `My layout ${list.length + 1}`, boxes: clean }
  await writeJson(LAYOUTS, [item, ...list].slice(0, 100))
  return item
}

export async function changeLayout(id: string, change: { name?: string }): Promise<SavedLayout> {
  const list = await listLayouts()
  const item = list.find(l => l.id === id)
  if (!item) throw fail('That layout isn’t there any more.', 404)
  if (typeof change.name === 'string' && change.name.trim()) item.name = change.name.trim().slice(0, 60)
  await writeJson(LAYOUTS, list)
  return item
}

export async function removeLayout(id: string): Promise<void> {
  await writeJson(LAYOUTS, (await listLayouts()).filter(l => l.id !== id))
}
