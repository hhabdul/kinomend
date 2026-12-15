// Makes the macOS icon set for Kinomend.app from the logo's SVGs.
// Usage: node icon.mjs <icon.svg> <out.iconset> [small.svg]
// With a small version (the bolder art for tiny sizes), pictures of 32 px and below use it.
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

const [svgPath, out, smallPath] = process.argv.slice(2)
if (!svgPath || !out) {
  console.error('Usage: node icon.mjs <icon.svg> <out.iconset> [small.svg]')
  process.exit(2)
}
await mkdir(out, { recursive: true })

// macOS icons sit inside a 1024 canvas: an 824 px tile with a soft shadow beneath it, rounded like the logo's tile.
const CANVAS = 1024, TILE = 824, INSET = (CANVAS - TILE) / 2, RADIUS = TILE * 115 / 512
const shadow = await sharp(Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}"><rect x="${INSET}" y="${INSET + 12}" width="${TILE}" height="${TILE}" rx="${RADIUS}" fill="black" fill-opacity="0.28"/></svg>`,
)).blur(16).png().toBuffer()
async function framed(file) {
  const tile = await sharp(await readFile(file), { density: 1200 }).resize(TILE, TILE).png().toBuffer()
  return sharp(shadow).composite([{ input: tile, left: INSET, top: INSET - 6 }]).png().toBuffer()
}
const big = await framed(svgPath)
const small = smallPath ? await framed(smallPath) : big

const sizes = [16, 32, 128, 256, 512]
await Promise.all(sizes.flatMap(size => [
  sharp(size <= 32 ? small : big).resize(size, size).png().toFile(path.join(out, `icon_${size}x${size}.png`)),
  sharp(size * 2 <= 32 ? small : big).resize(size * 2, size * 2).png().toFile(path.join(out, `icon_${size}x${size}@2x.png`)),
]))
