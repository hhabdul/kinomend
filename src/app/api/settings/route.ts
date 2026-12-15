import { signedIn } from '@/lib/server/codex/account'
import { falKey } from '@/lib/server/fal'
import { hfCheckKey, hfKey } from '@/lib/server/higgsfield'
import { bad } from '@/lib/server/http'
import { isOrKeyShape, orCheckKey, orKey } from '@/lib/server/openrouter'
import { getSettings, saveSettings } from '@/lib/server/store'
import { ensureTunnel, stopTunnel, tunnelUrl } from '@/lib/server/tunnel'
import type { PublicSettings, Settings } from '@/lib/types'

/** Settings as the browser may see them: keys are never sent back, only whether they're set. */
async function publicSettings(): Promise<PublicSettings> {
  const s = await getSettings()
  const { falKey: _f, higgsfieldKey: _h, openrouterKey: _o, ...rest } = s
  void _f; void _h; void _o
  const [fal, hf, or, chatgpt] = await Promise.all([falKey(), hfKey({ evenIfOff: true }), orKey(), signedIn()])
  const hfOn = !!hf.key && !s.higgsfieldOff
  return {
    ...rest,
    hasKey: !!fal.key, keySource: fal.source, keyHint: fal.key ? `…${fal.key.slice(-4)}` : null,
    hasHiggsfield: hfOn, higgsfieldSource: hf.source, higgsfieldHint: hf.key ? `…${hf.key.slice(-4)}` : null,
    hasOpenRouter: !!or.key, openrouterSource: or.source, openrouterHint: or.key ? `…${or.key.slice(-4)}` : null,
    hasCodex: chatgpt,
    canCreate: chatgpt || (!s.planOnly && (!!fal.key || hfOn || !!or.key)),
    tunnelUrl: tunnelUrl(),
  }
}

export async function GET() {
  return Response.json(await publicSettings())
}

/** Keys are checked with their provider before they're saved, so a typo is caught right away. */
export async function PUT(request: Request) {
  const body = (await request.json().catch(() => null)) as (Partial<Settings> & { clearKey?: boolean; clearHiggsfield?: boolean; clearOpenRouter?: boolean }) | null
  if (!body) return bad('The request was not valid JSON.')
  const patch: Partial<Settings> = {}
  if (typeof body.falKey === 'string' && body.falKey.trim()) {
    const key = body.falKey.trim()
    const res = await fetch('https://api.fal.ai/v1/models/pricing?endpoint_id=fal-ai/flux/dev', { headers: { Authorization: `Key ${key}` }, cache: 'no-store' }).catch(() => null)
    if (res && (res.status === 401 || res.status === 403)) return bad('fal didn’t accept that key. Copy it again from fal.ai/dashboard/keys.', 400)
    patch.falKey = key
  }
  if (typeof body.higgsfieldKey === 'string' && body.higgsfieldKey.trim()) {
    const key = body.higgsfieldKey.trim().replace(/^Key\s+/i, '')
    if (!/^[^:\s]+:[^:\s]+$/.test(key)) return bad('A Higgsfield key looks like KEY_ID:KEY_SECRET (two parts joined by a colon). Copy both parts from open.higgsfield.ai.', 400)
    if (!(await hfCheckKey(key))) return bad('Higgsfield didn’t accept that key. Copy it again from open.higgsfield.ai.', 400)
    patch.higgsfieldKey = key
  }
  if (typeof body.openrouterKey === 'string' && body.openrouterKey.trim()) {
    const key = body.openrouterKey.trim().replace(/^Bearer\s+/i, '')
    if (!isOrKeyShape(key)) return bad('That doesn’t look like an OpenRouter key: it should be one line starting with sk-or-. Copy it again from openrouter.ai/settings/keys.', 400)
    if (!(await orCheckKey(key))) return bad('OpenRouter didn’t accept that key. Copy it again from openrouter.ai/settings/keys.', 400)
    patch.openrouterKey = key
  }
  if (body.clearKey) patch.falKey = undefined
  if (body.clearHiggsfield) patch.higgsfieldKey = undefined
  if (body.clearOpenRouter) patch.openrouterKey = undefined
  if (body.dailyBudget !== undefined) {
    const n = Number(body.dailyBudget)
    if (!Number.isFinite(n) || n < 0) return bad('The daily limit must be a positive number, or 0 for no limit.')
    patch.dailyBudget = n
  }
  if (typeof body.enhancerModel === 'string' && body.enhancerModel.trim()) patch.enhancerModel = body.enhancerModel.trim()
  if (body.pinned && typeof body.pinned === 'object') patch.pinned = body.pinned
  if (typeof body.higgsfieldOff === 'boolean') patch.higgsfieldOff = body.higgsfieldOff
  if (typeof body.planOnly === 'boolean') patch.planOnly = body.planOnly
  if (typeof body.codexAutoUpdate === 'boolean') patch.codexAutoUpdate = body.codexAutoUpdate
  if (['chatgpt', 'claude', 'gemini', 'copilot', 'grok'].includes(body.directorAssistant as string)) patch.directorAssistant = body.directorAssistant
  if (body.publicLinks === 'tunnel' || body.publicLinks === 'provider') {
    patch.publicLinks = body.publicLinks
    // Open the tunnel now, so a problem shows here rather than in the middle of a run.
    if (body.publicLinks === 'tunnel') { try { await ensureTunnel() } catch (e) { return bad((e as Error).message, 502) } }
    else stopTunnel()
  }
  await saveSettings(patch)
  return Response.json(await publicSettings())
}
