'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { formatUsd } from '@/lib/pricing'
import { clock } from '@/lib/time'
import { setPrefs, useTheme } from '@/lib/client/prefs'
import { useApp } from './AppState'
import { planAllowance, planName } from './codex/PlanUsage'
import { BrandMark, Icon, type IconName } from './Icon'
import { UpdateChip } from './setup/AppUpdate'

const SECTIONS: { href: string; label: string; icon: IconName }[] = [
  { href: '/image', label: 'Image', icon: 'image' },
  { href: '/video', label: 'Video', icon: 'video' },
  { href: '/edit', label: 'Edit', icon: 'edit' },
  { href: '/audio', label: 'Audio', icon: 'audio' },
  { href: '/editor', label: 'Editor', icon: 'film' },
  { href: '/library', label: 'Library', icon: 'library' },
  { href: '/models', label: 'Models', icon: 'models' },
]

export function GlobalNav() {
  const pathname = usePathname()
  const { setPaletteOpen, settingsOpen, directorOpen, setDirectorOpen } = useApp()
  const dark = useTheme() === 'dark'
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  const studio = ['/image', '/video', '/edit', '/audio'].includes(pathname)

  return (
    <header className={`globalnav${scrolled ? ' scrolled' : ''}${studio ? ' framed' : ''}`}>
      <Link href="/" className="brand" aria-label="Kinomend home">
        <BrandMark />
        <span className="brand-word">Kinomend</span>
      </Link>
      <nav className="sections" aria-label="Sections">
        {SECTIONS.map(s => (
          <Link key={s.href} href={s.href} className="nav-link" aria-current={pathname === s.href || pathname.startsWith(`${s.href}/`) ? 'page' : undefined}>
            <Icon name={s.icon} />
            {s.label}
          </Link>
        ))}
      </nav>
      <div className="nav-actions">
        <button className="nav-director" onClick={() => setDirectorOpen(o => !o)} aria-pressed={directorOpen} aria-label="Director" title="Director (⌘J)">
          <Icon name="sparkle" />
          <span className="label">Director</span>
          <kbd>⌘J</kbd>
        </button>
        <button className="nav-search" onClick={() => setPaletteOpen(true)} aria-label="Search models and actions" title="Search (⌘K)">
          <Icon name="search" />
          <span className="label">Search</span>
          <kbd>⌘K</kbd>
        </button>
        <button className="icon-button" onClick={() => setPrefs({ theme: dark ? 'light' : 'dark' })} aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}>
          <Icon name={dark ? 'sun' : 'moon'} />
        </button>
        <Link href="/settings" className="button icon-button"aria-label="Settings" aria-current={settingsOpen ? 'page' : undefined} title="Settings (⌘,)">
          <Icon name="settings" />
        </Link>
      </div>
    </header>
  )
}

export function StatusBar() {
  const { jobs, spend, settings, openSettings, codex, setConnectOpen } = useApp()
  const active = jobs.filter(j => j.status === 'queued' || j.status === 'running')
  const rendering = active.filter(j => j.status === 'running').length
  const allowance = planAllowance(codex?.limits)
  const queued = active.length - rendering
  return (
    <footer className="statusbar" aria-live="polite">
      {settings && !settings.canCreate ? (
        <span className="item"><span className="dot off" />Nothing connected yet<button className="quiet" onClick={() => openSettings('plans')}>Connect a plan</button></span>
      ) : active.length ? (
        <span className="item"><span className="dot live" />{rendering ? `${rendering} rendering` : ''}{rendering && queued ? ', ' : ''}{queued ? `${queued} in queue` : ''}</span>
      ) : (
        <span className="item"><span className="dot" />Ready</span>
      )}
      <span className="right num">
        <UpdateChip />
        {codex && (codex.signedIn ? (
          <button className="plan-chip" onClick={() => setConnectOpen(true)}>
            {/* The picture limit is separate from the plan's % left (Codex's allowance), so it gets its own words. */}
            <span className={`dot${codex.picturesPausedUntil || allowance?.atLimit ? ' wait' : ''}`} />ChatGPT {planName(codex.plan)}{allowance?.atLimit
              ? `, at its limit${allowance.resetsAt ? ` until ${clock(allowance.resetsAt)}` : ''}`
              : codex.picturesPausedUntil
                ? codex.picturesPauseGuessed ? ', pictures paused for now' : `, pictures back at ${clock(codex.picturesPausedUntil)}`
                : allowance ? `, ${allowance.left}% left` : ''}
          </button>
        ) : (
          <button className="plan-chip" onClick={() => setConnectOpen(true)}><span className="dot off" />Connect ChatGPT</button>
        ))}
        {spend && <>Today {formatUsd(spend.today)}<span className="faint">&nbsp;&nbsp;This month {formatUsd(spend.month)}</span></>}
        {settings?.dailyBudget ? <span className="faint">&nbsp;&nbsp;Limit {formatUsd(settings.dailyBudget)}/day</span> : null}
      </span>
    </footer>
  )
}

export function Toasts() {
  const { toasts, dismiss } = useApp()
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map(t => (
        <div key={t.id} className={`toast${t.tone === 'error' ? ' error' : ''}`}>
          <span>{t.text}</span>
          {t.action && <button onClick={() => { t.action!.run(); dismiss(t.id) }}>{t.action.label}</button>}
        </div>
      ))}
    </div>
  )
}

/** Dialogs open now, newest last: only the top one answers Escape, and the page scrolls again when the last closes. */
const openDialogs: symbol[] = []
let pageOverflow = ''

/** A glass dialog: Escape and the backdrop close it; focus moves inside and returns after. */
export function Dialog({ title, onClose, children, className = '', hideHead = false, label }: { title?: string; onClose: () => void; children: ReactNode; className?: string; hideHead?: boolean; label?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  // The newest onClose, without re-running the focus setup (which would bounce focus mid-dialog).
  const close = useEffectEvent(() => onClose())
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const first = ref.current?.querySelector<HTMLElement>('[autofocus], input, textarea, select, button:not(.close)')
    first?.focus()
    const me = Symbol('dialog')
    if (!openDialogs.length) { pageOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden' }
    openDialogs.push(me)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || openDialogs[openDialogs.length - 1] !== me) return
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      openDialogs.splice(openDialogs.indexOf(me), 1)
      if (!openDialogs.length) document.body.style.overflow = pageOverflow
      if (previous?.isConnected) previous.focus()
    }
  }, [])
  return (
    <div className="dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={ref} className={`dialog ${className}`} role="dialog" aria-modal="true" aria-label={label ?? title}>
        {!hideHead && (
          <div className="dialog-head">
            <h2>{title}</h2>
            <button className="icon-button close" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
          </div>
        )}
        {children}
      </div>
    </div>
  )
}
