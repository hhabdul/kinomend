'use client'
import { useSyncExternalStore } from 'react'
import { PREFS_KEY as KEY } from '../theme-script'

/** Per-device display preferences, kept in localStorage when it is available. */
export type ThemeChoice = 'light' | 'dark' | 'system'
export type Prefs = { theme: ThemeChoice; cursorEffects: boolean; scenes3d: boolean }
const DEFAULTS: Prefs = { theme: 'light', cursorEffects: true, scenes3d: true }
const listeners = new Set<() => void>()

let current: Prefs = DEFAULTS
if (typeof window !== 'undefined') {
  try { current = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { /* private mode */ }
}

export function setPrefs(update: Partial<Prefs>) {
  current = { ...current, ...update }
  try { localStorage.setItem(KEY, JSON.stringify(current)) } catch { /* keep in memory */ }
  if ('theme' in update) applyTheme()
  listeners.forEach(l => l())
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l) } }, () => current, () => DEFAULTS)
}

export function resolvedTheme(choice: ThemeChoice = current.theme): 'light' | 'dark' {
  if (choice !== 'system') return choice
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function applyTheme() {
  const theme = resolvedTheme()
  document.documentElement.dataset.theme = theme
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#000000' : '#ffffff')
}

if (typeof window !== 'undefined') {
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (current.theme === 'system') { applyTheme(); listeners.forEach(l => l()) }
  })
}

/** The theme actually shown, re-rendering when the choice or the OS setting changes. */
export function useTheme(): 'light' | 'dark' {
  return useSyncExternalStore(
    l => {
      listeners.add(l)
      const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
      mq?.addEventListener('change', l)
      return () => { listeners.delete(l); mq?.removeEventListener('change', l) }
    },
    () => resolvedTheme(),
    () => 'light',
  )
}

/** Whether rich motion may play, following the OS setting live. */
export function useMotionAllowed(): boolean {
  return useSyncExternalStore(
    l => { const q = window.matchMedia?.(QUERY); q?.addEventListener('change', l); return () => q?.removeEventListener('change', l) },
    motionAllowed,
    () => false,
  )
}

const QUERY = '(prefers-reduced-motion: reduce)'
export function motionAllowed(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return !window.matchMedia(QUERY).matches
}
