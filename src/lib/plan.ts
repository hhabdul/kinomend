import type { CodexLimits, CodexWindow } from './types'

/** Percent of an allowance window left, 0 to 100, from the share used. */
export const leftPercent = (w: CodexWindow) => Math.min(100, Math.max(0, Math.round(100 - w.usedPercent)))

export type PlanAllowance = { left: number; span: string; resetsAt: number | null; atLimit: boolean }

/**
 * The allowance that decides what the plan can do right now: the tighter of the 5-hour and weekly windows (a plan at
 * 0% for the week can't run, however much of its 5 hours is left). One calculation for every place that shows it.
 * At the limit, `resetsAt` is when the plan is back: the latest reset among the used-up windows, or none when it is
 * stopped for another reason (credits, a workspace limit) that no window's reset ends.
 */
export function planAllowance(limits: CodexLimits | null | undefined): PlanAllowance | null {
  if (!limits) return null
  const windows: { w: CodexWindow; span: string }[] = []
  if (limits.fiveHour) windows.push({ w: limits.fiveHour, span: 'for 5 hours' })
  if (limits.week) windows.push({ w: limits.week, span: 'this week' })
  const stopped = !!limits.reached || limits.allowed === false
  if (!windows.length) return stopped ? { left: 0, span: '', resetsAt: null, atLimit: true } : null
  const { w, span } = windows.reduce((a, b) => leftPercent(b.w) < leftPercent(a.w) ? b : a)
  const left = leftPercent(w)
  const atLimit = left <= 0 || stopped
  if (!atLimit) return { left, span, resetsAt: w.resetsAt, atLimit }
  const spent = windows.flatMap(x => leftPercent(x.w) <= 0 && x.w.resetsAt ? [x.w.resetsAt] : [])
  return { left, span, resetsAt: spent.length ? Math.max(...spent) : null, atLimit }
}

/**
 * Codex pushes usage as rolling updates in which a missing value means "not known in this update", not "cleared"
 * (its app-server schema says so): keep what the last full read saw for anything the update leaves out.
 */
export function mergeLimits(prev: CodexLimits | null, next: CodexLimits): CodexLimits {
  if (!prev) return next
  return {
    fiveHour: next.fiveHour ?? prev.fiveHour, week: next.week ?? prev.week,
    credits: next.credits ?? prev.credits, reached: next.reached ?? prev.reached, allowed: next.allowed ?? prev.allowed,
  }
}
