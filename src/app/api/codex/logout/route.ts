import { logout } from '@/lib/server/codex/account'
import { fail } from '@/lib/server/http'

export async function POST() {
  try { await logout(); return Response.json({ ok: true }) } catch (e) { return fail(e) }
}
