import 'server-only'
import sharp, { type OverlayOptions } from 'sharp'
import type { FillSpec, TextSpec } from '../editor/pieces'

/**
 * Words and colour fills drawn with sharp's own type engine (Pango, which ships with sharp), for Windows and Linux.
 * The Mac uses its native type engine instead (native/card.swift). Both take the same spec and give the same layout:
 * the words in a box, padded for their background and outline, so the editor and the export match.
 */

/** Bumped whenever the drawing changes, so cards drawn by an older version aren't reused. */
export const PORTABLE_CARD_VERSION = 'pango-1'

/** The Mac font families the editor offers, as the nearest families found on Windows and Linux. */
const FAMILIES: Record<string, string> = {
  'SF Pro': 'Segoe UI,Inter,Noto Sans,DejaVu Sans,sans-serif',
  'SF Pro Rounded': 'Nunito,Varela Round,Segoe UI,Noto Sans,sans-serif',
  'New York': 'Georgia,Noto Serif,DejaVu Serif,serif',
  'Avenir Next': 'Avenir Next,Segoe UI,Noto Sans,sans-serif',
  'Avenir Next Condensed': 'Avenir Next Condensed,Arial Narrow,Noto Sans Condensed,DejaVu Sans Condensed,sans-serif',
  Futura: 'Futura,Century Gothic,URW Gothic,sans-serif',
  'Helvetica Neue': 'Helvetica Neue,Arial,Liberation Sans,sans-serif',
  'Gill Sans': 'Gill Sans,Gill Sans MT,Noto Sans,sans-serif',
  Didot: 'Didot,Bodoni MT,Noto Serif Display,serif',
  Georgia: 'Georgia,Noto Serif,DejaVu Serif,serif',
  Rockwell: 'Rockwell,Roboto Slab,Noto Serif,serif',
  'Snell Roundhand': 'Snell Roundhand,Segoe Script,URW Chancery L,cursive',
  'Marker Felt': 'Marker Felt,Segoe Print,Comic Neue,cursive',
  'Geeza Pro': 'Geeza Pro,Noto Naskh Arabic,Segoe UI,sans-serif',
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const hex = (c: string) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#000000')

/** The words alone, in one colour, as a tight PNG (sharp sizes it to the text). */
async function words(s: TextSpec, color: string): Promise<{ png: Buffer; width: number; height: number }> {
  const text = s.caps ? s.text.toUpperCase() : s.text
  const markup = `<span foreground="${hex(color)}" font_weight="${Math.round(s.weight)}" letter_spacing="${Math.round(s.tracking * 1024)}">${esc(text)}</span>`
  // Pango's line spacing is the room added between lines; the natural line is about 1.2 × the size.
  const extra = Math.max(0, Math.round(s.size * s.line - s.size * 1.2))
  const { data, info } = await sharp({
    text: {
      text: markup, font: `${FAMILIES[s.font] ?? `${s.font},sans-serif`} ${Math.round(s.size)}`, dpi: 72, rgba: true,
      align: s.align === 'center' ? 'centre' : s.align, spacing: extra, wrap: 'word',
      ...(s.width > 0 ? { width: Math.round(s.width) } : {}),
    },
  }).png().toBuffer({ resolveWithObject: true })
  return { png: data, width: info.width, height: info.height }
}

/** A piece's words as a PNG: background, outline and letters, with room for letters that reach past their box. */
export async function drawTextPortable(s: TextSpec): Promise<{ png: Buffer; width: number; height: number }> {
  const main = await words(s, s.color)
  const sw = s.stroke?.width ?? 0
  const spill = Math.ceil(s.size * 0.08) + Math.ceil(sw)
  const padX = (s.bg?.padX ?? 0) + spill, padY = (s.bg?.padY ?? 0) + spill
  const tw = s.width > 0 ? Math.max(s.width, main.width) : main.width
  const th = Math.max(main.height, Math.ceil(s.size * s.line))
  const W = Math.ceil(tw + 2 * padX), H = Math.ceil(th + 2 * padY)
  const x = Math.round(padX + (s.align === 'center' ? (tw - main.width) / 2 : s.align === 'right' ? tw - main.width : 0))
  const y = Math.round(padY + (th - main.height) / 2)

  const layers: OverlayOptions[] = []
  if (s.bg) {
    const rect = { x: spill, y: spill, w: W - 2 * spill, h: H - 2 * spill }
    const r = Math.min(s.bg.radius, rect.h / 2, rect.w / 2)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect x="${rect.x}" y="${rect.y}" width="${rect.w}" height="${rect.h}" rx="${r}" ry="${r}" fill="${hex(s.bg.color)}"/></svg>`
    layers.push({ input: Buffer.from(svg), left: 0, top: 0 })
  }
  if (s.stroke && sw > 0) {
    // An outline: the letters in the outline colour, laid around a circle of the outline's width.
    const outline = await words(s, s.stroke.color)
    const steps = Math.max(12, Math.ceil(sw * 4))
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2
      layers.push({ input: outline.png, left: Math.round(x + Math.cos(a) * sw), top: Math.round(y + Math.sin(a) * sw) })
    }
  }
  layers.push({ input: main.png, left: x, top: y })
  const png = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(layers).png().toBuffer()
  return { png, width: W, height: H }
}

/** A colour, or a gradient at a CSS angle (90 = left to right, 180 = top to bottom), as a PNG. */
export async function drawFillPortable(f: FillSpec): Promise<{ png: Buffer; width: number; height: number }> {
  const n = f.color2 ? 512 : 8
  const a = (f.angle * Math.PI) / 180
  const dx = Math.sin(a) / 2, dy = -Math.cos(a) / 2
  const paint = f.color2
    ? `<defs><linearGradient id="g" x1="${0.5 - dx}" y1="${0.5 - dy}" x2="${0.5 + dx}" y2="${0.5 + dy}"><stop offset="0" stop-color="${hex(f.color)}"/><stop offset="1" stop-color="${hex(f.color2)}"/></linearGradient></defs><rect width="${n}" height="${n}" fill="url(#g)"/>`
    : `<rect width="${n}" height="${n}" fill="${hex(f.color)}"/>`
  const png = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}">${paint}</svg>`)).png().toBuffer()
  return { png, width: n, height: n }
}
