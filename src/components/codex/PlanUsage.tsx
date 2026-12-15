'use client'
import type { CodexLimits, CodexWindow } from '@/lib/types'

const PLANS: Record<string, string> = { free: 'Free', go: 'Go', plus: 'Plus', pro: 'Pro', prolite: 'Pro Lite', promax: 'Pro Max', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu' }
export const planName = (p: string | null | undefined) => (p && (PLANS[p] ?? p.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()))) || ''

/** Percent of an allowance window left, 0 to 100, from the share used. */
export const leftPercent = (w: CodexWindow) => Math.min(100, Math.max(0, Math.round(100 - w.usedPercent)))

/** "in 2 hr", "Tue 9:40 AM": when an allowance window starts over, in the person's own locale. */
export function resets(at: number | null): string {
  if (!at) return ''
  const mins = Math.round((at - Date.now()) / 60_000)
  if (mins <= 1) return 'any moment'
  if (mins < 60) return `in ${mins} min`
  if (mins < 24 * 60) return `in ${Math.round(mins / 60)} hr`
  return new Date(at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}

/** How much of the plan's Codex allowance is left, the number first. */
export function PlanUsage({ limits, pictures, compact = false }: { limits: CodexLimits | null; pictures?: number; compact?: boolean }) {
  if (!limits) return null
  const rows: [string, CodexWindow | null][] = [['Next 5 hours', limits.fiveHour], ['This week', limits.week]]
  return (
    <div className={`plan-usage${compact ? ' compact' : ''}`}>
      {rows.filter(([, w]) => w).map(([label, w]) => {
        const left = leftPercent(w!)
        const tone = left <= 10 ? 'low' : left <= 25 ? 'warn' : ''
        return (
          <div key={label} className={`usage-row ${tone}`}>
            <span className="usage-num num"><strong>{left}%</strong> left</span>
            <span className="usage-label">{label}{w!.resetsAt ? <span className="faint">, resets {resets(w!.resetsAt)}</span> : null}</span>
            <span className="usage-bar" role="meter" aria-label={`${label}: ${left}% left`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={left}><i style={{ width: `${left}%` }} /></span>
          </div>
        )
      })}
      {/* The plan doesn't publish its daily picture limit, so this is a count, not a meter. */}
      {pictures !== undefined && (
        <div className="usage-row">
          <span className="usage-num num"><strong>{pictures}</strong> {pictures === 1 ? 'picture' : 'pictures'}</span>
          <span className="usage-label">Made today</span>
        </div>
      )}
      {limits.reached && <p className="help warn">You’ve reached this plan’s limit for now. Runs on paid models still work.</p>}
    </div>
  )
}
