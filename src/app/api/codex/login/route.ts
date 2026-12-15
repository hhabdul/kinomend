import { cancelLogin, startLogin } from '@/lib/server/codex/account'
import { fail } from '@/lib/server/http'

/** Starts ChatGPT sign-in: "browser" gives a link to open, "device" gives a code to type at OpenAI. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { method?: string }
  try { return Response.json(await startLogin(body.method === 'device' ? 'device' : 'browser')) } catch (e) { return fail(e) }
}

export async function DELETE() {
  try { await cancelLogin(); return Response.json({ ok: true }) } catch (e) { return fail(e) }
}
