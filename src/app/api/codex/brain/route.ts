import { addNote, notes, removeNote, scoreboard } from '@/lib/server/codex/brain'
import { bad, fail } from '@/lib/server/http'
import { listJobs } from '@/lib/server/store'

/** What the studio has learned: saved preferences and what gets kept, by model. */
export async function GET() {
  try { return Response.json({ notes: await notes(), board: scoreboard(await listJobs()) }) } catch (e) { return fail(e) }
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { text?: unknown; by?: unknown } | null
  if (typeof body?.text !== 'string') return bad('Write what to remember.')
  try { return Response.json(await addNote(body.text, body.by === 'director' ? 'director' : 'you')) } catch (e) { return fail(e) }
}

export async function DELETE(request: Request) {
  const id = new URL(request.url).searchParams.get('id')
  if (!id) return bad('Which note?')
  try { await removeNote(id); return Response.json({ ok: true }) } catch (e) { return fail(e) }
}
