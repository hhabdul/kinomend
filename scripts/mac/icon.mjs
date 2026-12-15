// Makes the macOS icon set for Take One.app from the studio's SVG icon.
// Usage: node icon.mjs <icon.svg> <out.iconset>
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

const [svgPath, out] = process.argv.slice(2)
if (!svgPath || !out) {
  console.error('Usage: node icon.mjs <icon.svg> <out.iconset>')
  process.exit(2)
}
const svg = await readFile(svgPath)
await mkdir(out, { recursive: true })

// macOS icons sit inside a 1024 canvas: an 824 px tile with a soft shadow beneath it.
const CANVAS = 1024, TILE = 824, INSET = (CANVAS - TILE) / 2
const tile = await sharp(svg, { density: 1200 }).resize(TILE, TILE).png().toBuffer()
const shadow = await sharp(Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}"><rect x="${INSET}" y="${INSET + 12}" width="${TILE}" height="${TILE}" rx="${TILE * 15 / 64}" fill="black" fill-opacity="0.28"/></svg>`,
)).blur(16).png().toBuffer()
const master = await sharp(shadow).composite([{ input: tile, left: INSET, top: INSET - 6 }]).png().toBuffer()

const sizes = [16, 32, 128, 256, 512]
await Promise.all(sizes.flatMap(size => [
  sharp(master).resize(size, size).png().toFile(path.join(out, `icon_${size}x${size}.png`)),
  sharp(master).resize(size * 2, size * 2).png().toFile(path.join(out, `icon_${size}x${size}@2x.png`)),
]))
