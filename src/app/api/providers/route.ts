import { fail } from '@/lib/server/http'
import { PROVIDER_PRESETS, publicProviders, saveProvider } from '@/lib/server/custom'

/** The user's own providers (keys shown only as their last four characters) and the ready-made presets. */
export async function GET() {
  try { return Response.json({ providers: await publicProviders(), presets: PROVIDER_PRESETS }) } catch (e) { return fail(e) }
}

/** POST { name, kind, baseUrl, key, models } adds a provider after checking the key with it. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return Response.json({ error: 'Send the provider’s name, address and key.' }, { status: 400 })
  try { return Response.json(await saveProvider({ name: body.name, kind: body.kind, baseUrl: body.baseUrl, key: body.key, models: body.models })) } catch (e) { return fail(e) }
}
