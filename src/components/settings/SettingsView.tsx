'use client'
import { useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { api } from '@/lib/client/api'
import type { AssistantStatus } from '@/lib/types'
import { useApp, type SettingsSection } from '../AppState'
import { Icon, type IconName } from '../Icon'
import { ApiKeys } from './ApiKeys'
import { Appearance, DirectorSettings, Spending } from './OtherSections'
import { Subscriptions } from './Subscriptions'
import { ThisMac } from './ThisMac'
import { useComputer } from '../Computer'

const SECTIONS: { id: SettingsSection; label: string; icon: IconName }[] = [
  { id: 'plans', label: 'Subscriptions', icon: 'sparkle' },
  { id: 'keys', label: 'API keys', icon: 'lock' },
  { id: 'director', label: 'Director', icon: 'user' },
  { id: 'spending', label: 'Spending and files', icon: 'target' },
  { id: 'look', label: 'Appearance', icon: 'palette' },
  { id: 'mac', label: 'This computer', icon: 'models' },
]

/**
 * Settings, one short section at a time: a list of sections beside the open one on wide screens,
 * tabs across the top on a phone. Subscriptions come first, because that's how most people pay.
 * The open section is in the address (?s=keys), so links and Back land on it.
 */
export function SettingsView() {
  const { Here } = useComputer()
  const params = useSearchParams()
  const router = useRouter()
  const { settings, codex } = useApp()
  const current = SECTIONS.find(s => s.id === params.get('s'))?.id ?? 'plans'
  const go = useCallback((id: SettingsSection) => router.replace(id === 'plans' ? '/settings' : `/settings?s=${id}`, { scroll: false }), [router])
  const tabs = useRef<(HTMLButtonElement | null)[]>([])

  // The other subscriptions are read here, so the section list can say how many are ready.
  const [assistants, setAssistants] = useState<AssistantStatus[] | null>(null)
  const [assistantsError, setAssistantsError] = useState<string | null>(null)
  const reloadAssistants = useCallback(async (fresh = false) => {
    try { const r = await api.assistants.list(fresh); setAssistants(r.assistants); setAssistantsError(null); return r.assistants } catch (e) { setAssistantsError((e as Error).message); return null }
  }, [])
  useEffect(() => {
    let alive = true
    api.assistants.list(true).then(r => { if (alive) setAssistants(r.assistants) }, e => { if (alive) setAssistantsError((e as Error).message) })
    return () => { alive = false }
  }, [])

  const plansReady = (codex?.signedIn ? 1 : 0) + (assistants?.filter(a => a.installed && a.signedIn).length ?? 0)
  const keys = [settings?.hasKey && 'fal', settings?.hasHiggsfield && 'Higgsfield', settings?.hasOpenRouter && 'OpenRouter'].filter(Boolean).length
  const hint: Record<SettingsSection, string> = {
    // Only once both answers are in: ChatGPT alone would read "1 connected" for a moment when three are.
    plans: (assistants || assistantsError) && codex ? (plansReady ? `${plansReady} connected` : 'None connected') : '',
    keys: settings ? (keys ? `${keys} added` : 'Optional') : '',
    director: '',
    spending: settings?.planOnly ? 'Plans only' : settings?.dailyBudget ? `$${settings.dailyBudget} a day` : 'No limit',
    look: '',
    mac: '',
  }

  const onKey = (e: KeyboardEvent, i: number) => {
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
    if (!step && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? SECTIONS.length - 1 : (i + step + SECTIONS.length) % SECTIONS.length
    tabs.current[next]?.focus()
    go(SECTIONS[next].id)
  }

  return (
    <div className="settings-page">
      <h1 className="settings-title">Settings</h1>
      <div className="settings-layout">
        <div className="settings-nav" role="tablist" aria-label="Settings sections" aria-orientation="vertical">
          {SECTIONS.map((s, i) => (
            <button
              key={s.id} ref={el => { tabs.current[i] = el }} role="tab" id={`tab-${s.id}`} aria-selected={current === s.id} aria-controls="settings-panel"
              tabIndex={current === s.id ? 0 : -1} onClick={() => go(s.id)} onKeyDown={e => onKey(e, i)}
            >
              <Icon name={s.icon} />
              <span className="label">{s.id === 'mac' ? Here : s.label}</span>
              {hint[s.id] && <span className="hint">{hint[s.id]}</span>}
            </button>
          ))}
        </div>
        <section className="settings-panel" role="tabpanel" id="settings-panel" aria-labelledby={`tab-${current}`} key={current}>
          {current === 'plans' && <Subscriptions assistants={assistants} error={assistantsError} reload={reloadAssistants} />}
          {current === 'keys' && <ApiKeys />}
          {current === 'director' && <DirectorSettings assistants={assistants} />}
          {current === 'spending' && <Spending />}
          {current === 'look' && <Appearance />}
          {current === 'mac' && <ThisMac assistants={assistants} />}
        </section>
      </div>
    </div>
  )
}
