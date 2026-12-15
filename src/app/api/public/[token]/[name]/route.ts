import { createReadStream, promises as fs } from 'node:fs'
import { Readable } from 'node:stream'
import { contentTypeFor } from '@/lib/server/fal'
import { mediaFile } from '@/lib/server/store'
import { verifyLink } from '@/lib/server/tunnel'

/** One file, through a signed link that expires (see lib/server/tunnel.ts). Anything else is "not found". */
export async function GET(_request: Request, ctx: RouteContext<'/api/public/[token]/[name]'>) {
  const { token } = await ctx.params
  const rel = await verifyLink(token)
  const file = rel ? await mediaFile([rel]) : null
  if (!file) return new Response('Not found', { status: 404 })
  let size: number
  try { const st = await fs.stat(file); if (!st.isFile()) throw 0; size = st.size } catch { return new Response('Not found', { status: 404 }) }
  const type = contentTypeFor(file)
  return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
    headers: {
      'Content-Type': type, 'Content-Length': String(size), 'Cache-Control': 'private, no-store',
      // Served to model providers only: never run anything inside it.
      'Content-Security-Policy': "sandbox; default-src 'none'", 'X-Content-Type-Options': 'nosniff',
    },
  })
}
