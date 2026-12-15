'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { api } from '@/lib/client/api'
import { useReveal } from '@/lib/client/useReveal'
import type { AssistantStatus, MacSetup } from '@/lib/types'
import { useApp } from '../AppState'
import { useComputer } from '../Computer'
import { Icon, type IconName } from '../Icon'
import { planName } from '../codex/PlanUsage'
import { Reel3D, useReelStill } from './Reel3D'
import type { ReelItem } from './reelScene'
import { StudioCanvas } from './StudioCanvas'
import { STUDIO_HREF, STUDIO_IDS, type StudioId } from './studioArt'

type Target = { id: StudioId; label: string; icon: IconName; href: string; placeholder: string; blurb: string }
const TARGETS: Target[] = [
  { id: 'image', label: 'Image', icon: 'image', href: '/image', placeholder: 'A glass perfume bottle on wet black stone, soft rim light', blurb: 'Photos, posters and products. References keep faces and products the same.' },
  { id: 'video', label: 'Video', icon: 'video', href: '/video', placeholder: 'A slow dolly through a neon ramen bar at night, rain outside', blurb: 'Shots with sound and real camera moves, from words or a picture.' },
  { id: 'long', label: 'Long video', icon: 'film', href: '/long', placeholder: 'A 10-minute documentary about deep-sea creatures, calm narration', blurb: 'Minutes to hours, planned in scenes and assembled for you.' },
  { id: 'edit', label: 'Edit', icon: 'edit', href: '/edit', placeholder: 'Make it golden hour and remove the people in the back', blurb: 'Change anything with words. Upscale, expand, cut out.' },
  { id: 'audio', label: 'Audio', icon: 'audio', href: '/audio', placeholder: 'A warm lo-fi beat at 85 BPM with vinyl crackle', blurb: 'Beats, songs, voiceovers and sound effects.' },
  { id: 'editor', label: 'Editor', icon: 'layers', href: '/editor', placeholder: '', blurb: 'Cut, layer, add music and subtitles, then export.' },
]

const REEL: ReelItem[] = STUDIO_IDS.map(studio => ({ kind: 'studio', studio }))

/**
 * Home is a screening room, top to bottom: the six studios turning on a reel, each a live picture of
 * what it makes, one box to ask for anything, then the two ways to work (your AI runs the studio, or you
 * do with the Director), the studios and the plans it runs on.
 * It never shows your own creations (those live in the Library). Dark on purpose, in either theme.
 */
export function HomeView() {
  const root = useRef<HTMLDivElement>(null)
  const router = useRouter()
  const { settings, codex, setHandoff, setDirectorOpen, openSettings } = useApp()
  useReveal(root)
  const connected = !!codex?.signedIn || !!settings?.canCreate
  const still = useReelStill()

  return (
    <div className="home page" ref={root}>
      <section className="stage-hero">
        <div className="stage-scene"><Reel3D items={REEL} onOpen={i => router.push(STUDIO_HREF[STUDIO_IDS[i]])} /></div>
        <div className="stage-copy">
          <h1 data-reveal style={{ '--i': 0 } as CSSProperties}>Say it.<br />See it.</h1>
          <p className="lede" data-reveal style={{ '--i': 1 } as CSSProperties}>
            Images, video, music and edits from every top model, on the AI plans you already pay for.
          </p>
          <div data-reveal style={{ '--i': 2 } as CSSProperties}>
            <Launcher onDirector={text => { window.dispatchEvent(new CustomEvent('takeone:ask', { detail: text })); setDirectorOpen(true) }} onGo={(t, text) => { if (text && t.id !== 'editor' && t.id !== 'long') setHandoff({ id: Date.now(), mode: t.id, prompt: text }) }} />
          </div>
          <p className="hero-plan" data-reveal style={{ '--i': 3 } as CSSProperties}>
            {codex?.signedIn
              ? <><span className="dot on" /><span>ChatGPT {planName(codex.plan)} connected. Images and motion are included.</span></>
              : connected ? <><span className="dot on" /><span>Ready to create.</span></>
                : <><span className="dot" /><span>Nothing connected yet. <button className="link-button" onClick={() => openSettings('plans')}>Connect a plan</button></span></>}
          </p>
        </div>
        <p className="stage-hint">{still ? 'Click a screen to open that studio.' : 'Drag the reel. Click a screen to open that studio.'}</p>
      </section>

      <div className="home-inner">
        <TwoWays onDirector={() => setDirectorOpen(true)} onConnect={() => openSettings('mac')} />

        <section className="home-section">
          <div className="home-head" data-reveal><h2>Six studios. One box to ask.</h2></div>
          <div className="studio-tiles">
            {TARGETS.map((t, i) => (
              <Link key={t.id} href={t.href} className={`studio-tile t-${t.id}`} data-tilt data-reveal style={{ '--i': i } as CSSProperties}>
                <span className="tile-art" aria-hidden="true"><StudioCanvas id={t.id} /></span>
                <span className="tile-text">
                  <strong>{t.label}</strong>
                  <span>{t.blurb}</span>
                </span>
                <span className="tile-go" aria-hidden="true"><Icon name="chevron" /></span>
              </Link>
            ))}
          </div>
        </section>

        <Plans connectedChatGPT={!!codex?.signedIn} plan={codex?.signedIn ? planName(codex.plan) : null} keys={!!(settings?.hasKey || settings?.hasOpenRouter || settings?.hasHiggsfield)} onOpen={() => openSettings('plans')} onKeys={() => openSettings('keys')} />

      </div>
    </div>
  )
}

const EXAMPLE = 'Use Take One to make a 30-second vertical ad for my bakery: three shots, warm morning light, upbeat music and a voiceover, cut together in the Editor.'
const AI_APPS = [['claude', 'Claude Code'], ['codex', 'Codex']] as const

/**
 * The two ways to use Take One. The recommended one: your AI (Claude Code, Codex or any MCP app) runs the
 * studio while you watch. The other: you work in the studios yourself, with the Director to hand.
 */
function TwoWays({ onDirector, onConnect }: { onDirector: () => void; onConnect: () => void }) {
  const { os } = useComputer()
  const [ai, setAi] = useState<MacSetup['ai'] | null>(null)
  const [copied, setCopied] = useState<'copied' | 'selected' | null>(null)
  const quote = useRef<HTMLQuoteElement>(null)
  useEffect(() => {
    let alive = true
    api.setup.mac().then(m => { if (alive) setAi(m.ai) }, e => console.error('Couldn’t check which AI apps are connected', e))
    return () => { alive = false }
  }, [])
  const connected = AI_APPS.filter(([id]) => ai?.[id] === 'connected').map(([, name]) => name)
  const installed = AI_APPS.filter(([id]) => ai?.[id] === 'not-connected').map(([, name]) => name)
  const copy = async () => {
    let done: 'copied' | 'selected' = 'copied'
    try { await navigator.clipboard.writeText(EXAMPLE) } catch {
      // The browser kept the clipboard closed: select the words so one ⌘C (Ctrl+C) copies them.
      const el = quote.current, sel = window.getSelection()
      if (el && sel) { const r = document.createRange(); r.selectNodeContents(el); sel.removeAllRanges(); sel.addRange(r) }
      done = 'selected'
    }
    setCopied(done)
    setTimeout(() => setCopied(c => (c === done ? null : c)), done === 'copied' ? 1800 : 4000)
  }
  const state = !ai ? null
    : connected.length ? `${connected.join(' and ')} ${connected.length > 1 ? 'are' : 'is'} connected. Just ask.`
      : installed.length ? `${installed.join(' and ')} ${installed.length > 1 ? 'are' : 'is'} here. Connect ${installed.length > 1 ? 'them' : 'it'} in one step.`
        : 'Works with Claude Code, Codex and other MCP apps.'
  return (
    <section className="home-section">
      <div className="home-head" data-reveal><h2>Two ways to work.</h2></div>
      <div className="ways">
        <article className="way way-ai" data-reveal style={{ '--i': 0 } as CSSProperties}>
          <span className="badge-soft way-badge">Recommended</span>
          <h3>Let your AI run the studio.</h3>
          <p>Ask Claude Code, Codex or another AI app for what you want. It picks the models, makes the shots, checks them and edits them together here while you watch.</p>
          <figure className="way-example">
            <blockquote ref={quote}>“{EXAMPLE}”</blockquote>
            <button className="quiet" onClick={copy} aria-label="Copy this example to ask your AI"><Icon name={copied === 'copied' ? 'check' : 'copy'} />{copied === 'copied' ? 'Copied' : copied === 'selected' ? `Press ${os === 'mac' ? '⌘C' : 'Ctrl+C'}` : 'Copy'}</button>
          </figure>
          <div className="way-foot">
            <span className="way-state" role="status">{state && <><span className={`dot${connected.length ? ' on' : ''}`} />{state}</>}</span>
            <button className={connected.length ? 'secondary' : 'primary'} onClick={onConnect}>{connected.length ? 'Connect another' : 'Connect your AI'}</button>
          </div>
        </article>
        <article className="way" data-reveal style={{ '--i': 1 } as CSSProperties}>
          <h3>Or make it yourself.</h3>
          <p>Work in the six studios below, or hand the whole job to the Director. It knows every model and asks before anything costs more than $1.</p>
          <div className="way-foot">
            <span className="way-state way-key faint"><kbd>{os === 'mac' ? '⌘J' : 'Ctrl+J'}</kbd> opens it anywhere</span>
            <button className="secondary" onClick={onDirector}><Icon name="sparkle" />Open the Director</button>
          </div>
        </article>
      </div>
    </section>
  )
}

/** The plans Take One runs on, each with its live state; one tap opens its settings. */
function Plans({ connectedChatGPT, plan, keys, onOpen, onKeys }: { connectedChatGPT: boolean; plan: string | null; keys: boolean; onOpen: () => void; onKeys: () => void }) {
  const [others, setOthers] = useState<AssistantStatus[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let alive = true
    api.assistants.list().then(r => { if (alive) { setOthers(r.assistants); setFailed(false) } }, () => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [attempt])
  const rows: { id: string; name: string; state: string; on: boolean }[] = [
    { id: 'chatgpt', name: 'ChatGPT', state: connectedChatGPT ? `${plan ?? 'Plan'} connected` : 'Not connected', on: connectedChatGPT },
    ...(others ?? []).map(a => ({ id: a.id, name: a.name.replace(/ \(.*\)$/, ''), state: a.installed && a.signedIn ? 'Connected' : a.installed ? 'Needs sign-in' : 'Not set up', on: !!(a.installed && a.signedIn) })),
  ]
  const ready = rows.filter(r => r.on).length + (keys ? 1 : 0)
  return (
    <section className="home-section">
      <div className="home-head" data-reveal>
        <h2>{ready || failed || others === null ? 'Runs on what you already pay for.' : 'Connect one plan to start.'}</h2>
      </div>
      {failed && <p className="plan-error" role="status">Couldn’t check your other plans. <button className="link-button" onClick={() => setAttempt(a => a + 1)}>Try again</button></p>}
      <div className="plan-strip" data-reveal>
        {rows.map(r => (
          <button key={r.id} className={`plan-card${r.on ? ' on' : ''}`} onClick={onOpen}>
            <strong>{r.name}</strong>
            <span><span className="dot" />{r.state}</span>
          </button>
        ))}
        {others === null && !failed && <span className="plan-card loading" aria-hidden="true" />}
        <button className={`plan-card${keys ? ' on' : ''}`} onClick={onKeys}>
          <strong>API keys</strong>
          <span><span className="dot" />{keys ? 'Added' : 'Optional'}</span>
        </button>
      </div>
    </section>
  )
}

/** One box for everything: pick what to make, type it, go. The Director takes it from there if asked. */
function Launcher({ onGo, onDirector }: { onGo: (t: Target, text: string) => void; onDirector: (text: string) => void }) {
  const router = useRouter()
  const [target, setTarget] = useState<Target>(TARGETS[0])
  const [text, setText] = useState('')
  const choices = TARGETS.filter(t => t.id !== 'editor')
  const go = (e?: FormEvent) => {
    e?.preventDefault()
    onGo(target, text.trim())
    router.push(target.id === 'long' && text.trim() ? `/long?idea=${encodeURIComponent(text.trim().slice(0, 600))}` : target.href)
  }
  return (
    <form className="launcher" onSubmit={go}>
      <div className="launcher-modes" role="radiogroup" aria-label="What to make">
        {choices.map(t => (
          <button key={t.id} type="button" role="radio" aria-checked={target.id === t.id} onClick={() => setTarget(t)}>
            <Icon name={t.icon} />{t.label}
          </button>
        ))}
      </div>
      <textarea value={text} onChange={e => setText(e.target.value)} placeholder={target.placeholder} aria-label={`Describe the ${target.label.toLowerCase()}`} rows={2}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) go(e) }} />
      <div className="launcher-row">
        <button type="button" className="quiet" disabled={!text.trim()} onClick={() => onDirector(text.trim())}><Icon name="sparkle" />Ask the Director</button>
        <button type="submit" className="primary" data-magnetic>{text.trim() ? 'Make it' : `Open ${target.label}`}</button>
      </div>
    </form>
  )
}
