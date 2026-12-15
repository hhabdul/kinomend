import { createReadStream, promises as fs } from 'node:fs'
import { Readable } from 'node:stream'
import { contentTypeFor } from '@/lib/server/fal'
import { mediaFile } from '@/lib/server/store'
import { THUMB_WIDTHS, thumbnail } from '@/lib/server/thumbs'

/** Serves saved media, with Range support so videos seek instantly. `?w=480` on a picture serves a small JPEG copy for grids. */
export async function GET(request: Request, ctx: RouteContext<'/api/media/[...path]'>) {
  const { path: parts } = await ctx.params
  let file = await mediaFile(parts.map(decodeURIComponent))
  if (!file) return new Response('Not found', { status: 404 })
  const w = Number(new URL(request.url).searchParams.get('w'))
  if ((THUMB_WIDTHS as readonly number[]).includes(w) && /\.(png|jpe?g|webp)$/i.test(file)) file = (await thumbnail(file, w)) ?? file
  let size: number
  try { const st = await fs.stat(file); if (!st.isFile()) throw 0; size = st.size } catch { return new Response('Not found', { status: 404 }) }

  const type = contentTypeFor(file)
  const download = new URL(request.url).searchParams.get('download')
  const headers: Record<string, string> = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=31536000, immutable',
  }
  // An SVG opened on its own would otherwise run any script inside it as the studio.
  if (type === 'image/svg+xml') headers['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"
  if (download) headers['Content-Disposition'] = `attachment; filename="${download.replace(/[^\w.-]+/g, '-')}"`

  const range = request.headers.get('range')?.match(/bytes=(\d*)-(\d*)/)
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
    const stream = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream
    return new Response(stream, { status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) } })
  }
  const stream = Readable.toWeb(createReadStream(file)) as ReadableStream
  return new Response(stream, { headers: { ...headers, 'Content-Length': String(size) } })
}
