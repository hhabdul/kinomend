'use client'
import Link from 'next/link'
import { useSyncExternalStore } from 'react'
import { actionFor } from '@/lib/blender-guide'
import { Icon } from '../Icon'

const key = (id: string) => `kinomend.tip.action.${id}`
const listeners = new Set<() => void>()
/** Tips hidden this visit, so a browser that can't store them still keeps them hidden until a reload. */
const dismissedNow = new Set<string>()
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
function hidden(id: string) { try { return localStorage.getItem(key(id)) === '1' } catch { return false } }
function hide(id: string) {
  try { localStorage.setItem(key(id), '1') } catch { /* private mode: hidden for this visit only */ }
  dismissedNow.add(id)
  listeners.forEach(fn => fn())
}

/**
 * A one-line tip under the prompt when it describes a move an Action shot can make (a right cross into a heavy bag):
 * Blender sets every pose and the timing there, which a prompt alone can't promise. Hidden for good once dismissed.
 */
export function ActionNudge({ prompt }: { prompt: string }) {
  const match = actionFor(prompt)
  const id = match?.id ?? ''
  // Hidden on the server and until the browser says otherwise, so a dismissed tip never flashes in.
  const isHidden = useSyncExternalStore(subscribe, () => !id || dismissedNow.has(id) || hidden(id), () => true)
  if (!match || isHidden) return null
  return (
    <div className="action-nudge" role="note">
      <Icon name="target" />
      <p>{match.label} works as an Action shot: Blender sets every pose and the timing before it’s drawn. <Link href="/long?mode=action">Make an Action shot</Link></p>
      <button className="nudge-close" onClick={e => { const box = e.currentTarget.closest('.prompt-box'); hide(id); box?.querySelector('textarea')?.focus() }} aria-label="Hide this tip"><Icon name="close" /></button>
    </div>
  )
}
