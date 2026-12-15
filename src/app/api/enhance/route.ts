import { bad, fail } from '@/lib/server/http'
import { write } from '@/lib/server/writer'

const SYSTEM: Record<string, string> = {
  image: 'You rewrite prompts for AI image models. Keep the person’s idea and subject exactly. Add concrete detail: subject, setting, composition, lens, lighting, colour, mood. One paragraph, under 90 words. Reply with the prompt only.',
  video: 'You rewrite prompts for AI video models. Keep the person’s idea exactly. Describe one continuous shot: subject and action, setting, camera movement, lighting, pacing, and sound if relevant. Under 90 words. Reply with the prompt only.',
  edit: 'You rewrite instructions for AI image and video editing models. Make the requested change explicit and say what must stay unchanged. Under 60 words. Reply with the instruction only.',
  audio: 'You rewrite prompts for AI audio models (voice, music, sound effects). Keep the idea; add genre, instruments, tempo, mood or delivery as fits. Under 60 words. Reply with the prompt only.',
}

/**
 * Polishes the prompt. The ChatGPT plan writes it when connected (nothing charged per run); otherwise a small
 * paid model does (a fraction of a cent), unless Take One is set to use plans only.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { prompt?: string; mode?: string } | null
  const prompt = body?.prompt?.trim()
  if (!prompt) return bad('Write a few words first, then enhance them.')
  try {
    const system = SYSTEM[body?.mode ?? 'image'] ?? SYSTEM.image
    const raw = await write({ system, prompt, maxTokens: 300, temperature: 0.7, effort: 'low', timeoutMs: 2 * 60_000, signal: request.signal })
    const text = raw.trim().replace(/^["“]|["”]$/g, '')
    if (!text) return bad('The prompt helper returned nothing. Try again, or choose another helper model in Settings.', 502)
    return Response.json({ prompt: text })
  } catch (error) {
    return fail(error)
  }
}
