import 'server-only'
import { getSettings } from './store'

/**
 * "Use my plans only": nothing that's charged per run starts. Every run goes to a signed-in subscription (the
 * ChatGPT plan through Codex, Claude, Gemini) or to something on this computer (Blender, ffmpeg, the computer's
 * own voice, a model server on this computer added under Your API). Checked where paid work starts, so no page,
 * film, shot or AI connected over MCP can get round it.
 */
export class PlanOnlyError extends Error {
  readonly status = 403
  constructor(what: string) {
    super(`${what} is charged per run, and Take One is set to use your plans only. Pick something in your plan, or turn off “Use my plans only” in Settings.`)
  }
}

export async function planOnly(): Promise<boolean> {
  return !!(await getSettings()).planOnly
}

/** Stops here when plans-only is on; `what` names the paid thing in the message ("fal", "This model"). */
export async function assertPaidAllowed(what: string): Promise<void> {
  if (await planOnly()) throw new PlanOnlyError(what)
}

/** A server on this computer (a local model server added under Your API) costs nothing per run. */
export function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '')
    return host === 'localhost' || host === '::1' || host.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(host)
  } catch {
    return false
  }
}
