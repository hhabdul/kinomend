import { bad, fail } from '@/lib/server/http'
import { makeVoice, MAX_VOICE_CHARS, speakPreview } from '@/lib/server/audio'
import { listVoices, toSpeed } from '@/lib/server/films/voice'

/** The voices on this computer that can read a voiceover; ?fresh=1 looks again (after installing one). */
export async function GET(request: Request) {
  try {
    const fresh = new URL(request.url).searchParams.get('fresh') === '1'
    return Response.json({ voices: await listVoices(fresh), maxChars: MAX_VOICE_CHARS })
  } catch (error) {
    return fail(error)
  }
}

/**
 * Reads words aloud: { text, voice?, speed?, preview? }. A preview answers with the sound itself and
 * keeps nothing; otherwise the voiceover is saved to the library → { job, ref }.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { text?: unknown; voice?: unknown; speed?: unknown; preview?: unknown } | null
  if (!body) return bad('Send the words to read as "text".')
  const voice = typeof body.voice === 'string' && body.voice ? body.voice : undefined
  const speed = toSpeed(body.speed)
  if (body.speed !== undefined && !speed) return bad('Speed must be slow, normal or fast.')
  try {
    if (body.preview === true) {
      const wav = await speakPreview(body.text, voice, speed, request.signal)
      return new Response(new Uint8Array(wav), { headers: { 'content-type': 'audio/wav', 'cache-control': 'no-store' } })
    }
    const job = await makeVoice(body.text, voice, speed, request.signal)
    return Response.json({ job, ref: `job:${job.id}#1` })
  } catch (error) {
    return fail(error)
  }
}
