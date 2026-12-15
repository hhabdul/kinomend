import type { KeyboardEvent } from 'react'

/**
 * Arrow keys for a row of radio buttons or tabs (role="radio" or role="tab"): Left/Up and Right/Down
 * move to the previous or next one and choose it, Home and End jump to the ends. Put it on the group's
 * onKeyDown, and give only the chosen button tabIndex 0 so Tab enters and leaves the group in one step.
 */
export function onRovingKeys(e: KeyboardEvent<HTMLElement>) {
  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
  if (!step && e.key !== 'Home' && e.key !== 'End') return
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled), [role="tab"]:not(:disabled)')]
  if (!items.length) return
  const at = items.indexOf(document.activeElement as HTMLButtonElement)
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (Math.max(0, at) + step + items.length) % items.length
  e.preventDefault()
  items[next].focus()
  items[next].click()
}

/** tabIndex for one button of a roving group: only the chosen one is in the Tab order. */
export const rovingTab = (chosen: boolean) => (chosen ? 0 : -1)
