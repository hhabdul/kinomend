import { promises as fs } from 'node:fs'
import { fail } from '@/lib/server/http'
import { waveform } from '@/lib/server/projects'

/** GET ?ref=job:<id>#1 : the sound's waveform (a clear PNG 64 px tall) for the music lane on the timeline. */
export async function GET(request: Request) {
  const ref = new URL(request.url).searchParams.get('ref') ?? ''
  try {
    const file = await waveform(ref)
    return new Response(new Uint8Array(await fs.readFile(file)), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=300' } })
  } catch (e) {
    return fail(e)
  }
}
