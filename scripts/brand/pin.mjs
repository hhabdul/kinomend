// Kinomend's logo, "the Pin": a steel needle whose eye is a play button, threaded with gold, on an ink tile.
// One source for every icon. Run it after changing the art:
//
//   node scripts/brand/pin.mjs
//
// It writes assets/brand/kinomend-icon.svg (the full art, for 48 px and up), assets/brand/kinomend-icon-small.svg
// (a bolder version that still reads at 16 and 32 px), src/app/icon.svg (the browser tab icon, the small version)
// and src/app/apple-icon.png (the home-screen icon: full bleed, since the system rounds the corners itself).
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** The needle, upright and centred on the origin; each version poses it. */
export const NEEDLE =
  'M0 212 C4 140 18 20 20 -96 C22 -128 30 -140 30 -166 C30 -196 16 -214 0 -214 C-16 -214 -30 -196 -30 -166 C-30 -140 -22 -128 -20 -96 C-18 20 -4 140 0 212 Z'

const defs = p => `<defs>
<radialGradient id="${p}ink" cx=".3" cy=".22" r="1"><stop offset="0" stop-color="#2e2a26"/><stop offset=".6" stop-color="#171513"/><stop offset="1" stop-color="#0c0b0a"/></radialGradient>
<linearGradient id="${p}gold" gradientUnits="userSpaceOnUse" x1="300" y1="70" x2="470" y2="440"><stop offset="0" stop-color="#ffe2a3"/><stop offset=".3" stop-color="#ffab42"/><stop offset=".68" stop-color="#ff6a00"/><stop offset="1" stop-color="#c04c00"/></linearGradient>
<linearGradient id="${p}steel" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#a69e92"/><stop offset=".3" stop-color="#f4efe6"/><stop offset=".45" stop-color="#ffffff"/><stop offset=".62" stop-color="#e2dbcf"/><stop offset="1" stop-color="#8e867b"/></linearGradient>
</defs>`

const tile = (p, rounded) => `<rect width="512" height="512"${rounded ? ' rx="115"' : ''} fill="url(#${p}ink)"/>`

/**
 * The full art: the thread loops behind the needle, through the eye and down the right side. Animated, its parts carry
 * the classes the startup animation moves (k-needle slides in, k-thread and k-back draw, k-through lights the eye).
 */
export function master(p = 'k', { rounded = true, animated = false } = {}) {
  const eye = '336,79 336,131 381,105'
  const a = name => (animated ? ` class="${name}"` : '')
  const len = animated ? ' pathLength="100"' : ''
  const front = 'M380 103 C430 92 456 150 420 214 C388 270 392 344 444 374 C468 388 470 414 448 420 C432 424 424 410 434 402'
  const back = 'M332 108 C304 106 288 120 296 138 C302 150 318 148 316 136'
  return `${defs(p)}<clipPath id="${p}eye"><polygon points="${eye}"/></clipPath>
${tile(p, rounded)}
<g${a('k-needle')}>
<path d="${NEEDLE}" transform="translate(252 282) rotate(35) scale(1.45 1.2)" fill="#000" fill-opacity=".38"/>
<path${a('k-back')} d="${back}"${len} fill="none" stroke="url(#${p}gold)" stroke-width="13" stroke-linecap="round"/>
<path${a('k-thread')} d="${front}"${len} fill="none" stroke="url(#${p}gold)" stroke-width="13" stroke-linecap="round"/>
<path${a('k-thread')} d="${front}"${len} fill="none" stroke="#fff4dc" stroke-opacity=".55" stroke-width="2.4" stroke-linecap="round" transform="translate(-2 -2)"/>
<g transform="translate(240 268) rotate(35) scale(1.45 1.2)"><path d="${NEEDLE}" fill="url(#${p}steel)" stroke="#0c0b0a" stroke-opacity=".55" stroke-width="2"/>
<path d="M-2 120 C-8 20 -13 -90 -15 -150" fill="none" stroke="#fff" stroke-opacity=".8" stroke-width="2.5" stroke-linecap="round"/></g>
<polygon points="${eye}" fill="#100f0e" stroke="#100f0e" stroke-width="6" stroke-linejoin="round"/>
<path${a('k-through')} d="M318 128 L392 106" clip-path="url(#${p}eye)" stroke="url(#${p}gold)" stroke-width="13"/>
</g>`
}

/** The small version: a thicker needle, a bigger eye and one bold thread, so it reads at 16 and 32 px. */
export function small(p = 's', { rounded = true } = {}) {
  const eye = '333,72 333,138 383,105'
  return `${defs(p)}<clipPath id="${p}eye"><polygon points="${eye}"/></clipPath>
${tile(p, rounded)}
<path d="M386 102 C448 96 462 176 426 236 C394 290 404 362 452 396" fill="none" stroke="url(#${p}gold)" stroke-width="30" stroke-linecap="round"/>
<g transform="translate(236 272) rotate(35) scale(1.95 1.2)"><path d="${NEEDLE}" fill="url(#${p}steel)"/></g>
<polygon points="${eye}" fill="#100f0e" stroke="#100f0e" stroke-width="10" stroke-linejoin="round"/>
<path d="M318 128 L392 106" clip-path="url(#${p}eye)" stroke="url(#${p}gold)" stroke-width="22"/>`
}

export const svg = (body, label = 'Kinomend') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="${label}">${body}</svg>\n`

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = (rel, data) => { mkdirSync(path.dirname(path.join(ROOT, rel)), { recursive: true }); writeFileSync(path.join(ROOT, rel), data) }
  out('assets/brand/kinomend-icon.svg', svg(master()))
  out('assets/brand/kinomend-icon-small.svg', svg(small()))
  out('src/app/icon.svg', svg(small()))
  const { default: sharp } = await import('sharp')
  out('src/app/apple-icon.png', await sharp(Buffer.from(svg(master('k', { rounded: false }))), { density: 144 }).resize(180, 180).png().toBuffer())
  // The Mac window shows this while the studio starts (native/app.swift keeps a copy: it's compiled from one file).
  out('assets/brand/kinomend-startup.svg', svg(master('k', { animated: true }), 'Starting'))
  console.log('wrote assets/brand/kinomend-startup.svg, assets/brand/kinomend-icon.svg, assets/brand/kinomend-icon-small.svg, src/app/icon.svg, src/app/apple-icon.png')
}
