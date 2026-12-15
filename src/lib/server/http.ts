import 'server-only'

/** JSON error responses that say what happened and how to fix it. */
export function fail(error: unknown, fallbackStatus = 500) {
  const e = error as Error & { status?: number }
  const status = typeof e?.status === 'number' && e.status >= 400 && e.status < 600 ? e.status : fallbackStatus
  return Response.json({ error: e?.message || 'Something went wrong.' }, { status })
}

export function bad(message: string, status = 400) {
  return Response.json({ error: message }, { status })
}

/** A model id like "fal-ai/flux/dev" (optionally "higgsfield:", "openrouter:" or "codex:" first): word segments only, no "." or ".." segments. */
export function isEndpointId(id: unknown): id is string {
  if (typeof id !== 'string' || id.length > 220) return false
  // User-added providers: "custom:<provider>/<image|edit|video>/<model id>", where Replicate ids may pin a version after ":".
  if (id.startsWith('custom:')) return /^custom:v\w+\/(image|edit|video)\/[\w.:@-]+(\/[\w.:@-]+)*$/.test(id) && !id.split('/').some(s => /^\.+$/.test(s))
  const bare = id.replace(/^(higgsfield|openrouter|codex):/, '')
  return /^[\w-][\w.-]*(\/[\w-][\w.-]*)*$/.test(bare) && (bare.includes('/') || id !== bare) && !bare.split('/').some(s => /^\.+$/.test(s))
}
