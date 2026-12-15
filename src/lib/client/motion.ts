'use client'
import type { ActionBrief, MotionAbilities, PublicActionShot } from '../motion'
import { ApiError } from './api'

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } })
  } catch {
    throw new ApiError('The studio server isn’t responding. Is it still running?', 0)
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError((body as { error?: string }).error ?? `Request failed (${res.status}).`, res.status)
  return body as T
}

const at = (id: string) => `/api/motion/${encodeURIComponent(id)}`

/** Action shots: one character, one preset move, drawn on the ChatGPT plan and filmed by the studio. */
export const motionApi = {
  list: () => call<{ shots: PublicActionShot[]; can: MotionAbilities }>('/api/motion'),
  create: (brief: ActionBrief) => call<PublicActionShot>('/api/motion', { method: 'POST', body: JSON.stringify(brief) }),
  get: (id: string) => call<PublicActionShot>(at(id)),
  act: (id: string, action: 'stop' | 'retry') => call<PublicActionShot>(at(id), { method: 'PATCH', body: JSON.stringify({ action }) }),
  remove: (id: string) => call<{ ok: true }>(at(id), { method: 'DELETE' }),
}
