import { promises as fs } from 'node:fs'
import { fail } from '@/lib/server/http'
import { filmstrip } from '@/lib/server/projects'

/** GET ?ref=job:<id>#1 : 16 frames side by side (a JPG 72 px tall) for the clip blocks on the timeline. */
export async function GET(request: Request) {
  const ref = new URL(request.url).searchParams.get('ref') ?? ''
  try {
    const file = await filmstrip(ref)
    const type = /\.png$/i.test(file) ? 'image/png' : /\.webp$/i.test(file) ? 'image/webp' : 'image/jpeg'
    return new Response(new Uint8Array(await fs.readFile(file)), { headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=300' } })
  } catch (e) {
    return fail(e)
  }
}
