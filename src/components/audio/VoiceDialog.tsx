'use client'
import { useEffect, useRef, useState } from 'react'
import { api, type LocalVoice, type VoiceSpeed } from '@/lib/client/api'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { onRovingKeys, rovingTab } from '../roving'

type Tab = 'type' | 'record'
const TAB_KEY = 'kinomend.voice.tab'
const VOICE_KEY = 'kinomend.voice.pick'
const SPEEDS: { id: VoiceSpeed; label: string }[] = [{ id: 'slow', label: 'Slower' }, { id: 'normal', label: 'Normal' }, { id: 'fast', label: 'Faster' }]
const isMac = () => typeof navigator !== 'undefined' && /Mac/.test(navigator.userAgent)

const QUALITY: Record<LocalVoice['quality'], string> = { premium: 'Premium', enhanced: 'Enhanced', standard: '' }

type Place = (ref: string, title: string, start: number) => Promise<boolean>
/** What a busy tab tells the dialog: nothing, or a way to stop what it's doing when the dialog closes. */
type Busy = { cancel?: () => void; why: string } | null

/**
 * A voiceover, two ways: type the words and a voice on this computer reads them (free, offline), or
 * record yourself while the video plays, so the words land where you said them. Either goes on the
 * music lane as a voice, and music that ducks drops under it.
 */
export function VoiceDialog({ onClose, onMade, at, atText, onRecordStart, onRecordStop }: {
  onClose: () => void
  /** Places the new library sound where it should start; true once it's on the timeline. */
  onMade: Place
  /** Where it goes: the playhead, in seconds, and as shown. */
  at: number
  atText: string
  /** Plays and stops the video with a recording, when recording in the editor. */
  onRecordStart?: () => void
  onRecordStop?: () => void
}) {
  const { toast } = useApp()
  const [tab, setTabRaw] = useState<Tab>(() => { try { return localStorage.getItem(TAB_KEY) === 'record' ? 'record' : 'type' } catch { return 'type' } })
  const setTab = (t: Tab) => { setTabRaw(t); try { localStorage.setItem(TAB_KEY, t) } catch { /* private mode */ } }
  const [busy, setBusy] = useState<Busy>(null)
  const close = () => {
    if (!busy) { onClose(); return }
    if (busy.cancel) { busy.cancel(); onClose(); return }
    toast({ text: busy.why })
  }
  return (
    <Dialog title="Voiceover" onClose={close} className="vo-dialog">
      <div className="segmented vo-tabs" role="tablist" aria-label="How to make it" onKeyDown={onRovingKeys}>
        <button role="tab" id="vo-tab-type" aria-controls="vo-panel" aria-selected={tab === 'type'} tabIndex={rovingTab(tab === 'type')} onClick={() => setTab('type')} disabled={!!busy}><Icon name="type" />Type it</button>
        <button role="tab" id="vo-tab-record" aria-controls="vo-panel" aria-selected={tab === 'record'} tabIndex={rovingTab(tab === 'record')} onClick={() => setTab('record')} disabled={!!busy}><Icon name="mic" />Record it</button>
      </div>
      <div role="tabpanel" id="vo-panel" aria-labelledby={tab === 'type' ? 'vo-tab-type' : 'vo-tab-record'}>
        {tab === 'type'
          ? <TypeVoice onMade={onMade} at={at} atText={atText} busy={!!busy} setBusy={setBusy} />
          : <RecordVoice onMade={onMade} at={at} atText={atText} busy={!!busy} setBusy={setBusy} onStart={onRecordStart} onStop={onRecordStop} />}
      </div>
    </Dialog>
  )
}

const playError = (e: unknown) => {
  const name = (e as Error).name
  return name === 'NotAllowedError' ? 'The browser held the sound back. Press Listen again.'
    : name === 'NotSupportedError' ? 'This browser can’t play that sound.'
    : (e as Error).message
}

function TypeVoice({ onMade, at, atText, busy, setBusy }: { onMade: Place; at: number; atText: string; busy: boolean; setBusy: (b: Busy) => void }) {
  const { toast } = useApp()
  const [voices, setVoices] = useState<LocalVoice[] | null>(null)
  const [max, setMax] = useState(5000)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [voice, setVoice] = useState<string>(() => { try { return localStorage.getItem(VOICE_KEY) ?? '' } catch { return '' } })
  const [speed, setSpeed] = useState<VoiceSpeed>('normal')
  const [text, setText] = useState('')
  const [hearing, setHearing] = useState<'loading' | 'playing' | null>(null)
  const [making, setMaking] = useState(false)
  /** Words that are read and saved in the library, but didn't make it onto the timeline yet. */
  const [made, setMade] = useState<{ ref: string; title: string; words: string } | null>(null)
  const player = useRef<{ audio: HTMLAudioElement; url: string } | null>(null)
  const asking = useRef<AbortController | null>(null)
  const makeCtl = useRef<AbortController | null>(null)

  const load = (fresh = false) => {
    setLoadError(null)
    setVoices(null)
    return api.audio.voices(fresh)
      .then(r => { setVoices(r.voices); setMax(r.maxChars) })
      .catch(e => setLoadError((e as Error).message))
  }
  const releasePlayer = () => {
    const pl = player.current
    if (!pl) return
    pl.audio.pause()
    URL.revokeObjectURL(pl.url)
    player.current = null
  }
  useEffect(() => {
    let live = true
    api.audio.voices()
      .then(r => { if (!live) return; setVoices(r.voices); setMax(r.maxChars) })
      .catch(e => { if (live) setLoadError((e as Error).message) })
    return () => {
      live = false
      asking.current?.abort()
      const pl = player.current
      if (pl) { pl.audio.pause(); URL.revokeObjectURL(pl.url) }
      player.current = null
    }
  }, [])

  const chosen = voices?.find(v => v.id === voice) ?? voices?.[0]
  const pick = (id: string) => { setVoice(id); setMade(null); try { localStorage.setItem(VOICE_KEY, id) } catch { /* private mode */ } }
  const words = text.replace(/\s+/g, ' ').trim()
  const title = words.length > 40 ? `${words.slice(0, 38).trim()}…` : words

  const stopHearing = () => { asking.current?.abort(); releasePlayer(); setHearing(null) }
  const hear = async () => {
    if (hearing) { stopHearing(); return }
    const ctl = new AbortController()
    asking.current = ctl
    setHearing('loading')
    try {
      const blob = await api.audio.hear(words, chosen?.id, speed, ctl.signal)
      if (ctl.signal.aborted) return
      releasePlayer()
      const url = URL.createObjectURL(blob)
      const a = new Audio(url)
      player.current = { audio: a, url }
      a.onended = () => { if (player.current?.audio === a) { releasePlayer(); setHearing(null) } }
      a.onerror = () => { if (player.current?.audio === a) { releasePlayer(); setHearing(null); toast({ text: 'That preview couldn’t play.', tone: 'error' }) } }
      await a.play()
      if (player.current?.audio === a) setHearing('playing')
    } catch (e) {
      if (ctl.signal.aborted || (e as Error).name === 'AbortError') return
      releasePlayer()
      setHearing(null)
      toast({ text: playError(e), tone: 'error' })
    }
  }
  const add = async () => {
    stopHearing()
    if (made && made.words === words) {
      setMaking(true)
      setBusy({ why: 'Wait a moment: it’s going on the timeline.' })
      try { if (await onMade(made.ref, made.title, at)) setMade(null) } finally { setMaking(false); setBusy(null) }
      return
    }
    const ctl = new AbortController()
    makeCtl.current = ctl
    setMaking(true)
    setBusy({ why: 'Wait a moment: the voice is reading it.', cancel: () => ctl.abort() })
    try {
      const r = await api.audio.voice(words, chosen?.id, speed, ctl.signal)
      if (ctl.signal.aborted) return
      setBusy({ why: 'Wait a moment: it’s going on the timeline.' })
      if (!(await onMade(r.ref, title, at))) setMade({ ref: r.ref, title, words })
    } catch (e) {
      if (!ctl.signal.aborted) toast({ text: (e as Error).message, tone: 'error' })
    } finally {
      if (!ctl.signal.aborted) { setMaking(false); setBusy(null) }
    }
  }

  if (loadError) {
    return (
      <div className="vo-note" role="alert">
        <p>{loadError}</p>
        <button className="secondary" onClick={() => load(true)}><Icon name="refresh" />Check again</button>
      </div>
    )
  }
  if (voices && !voices.length) {
    return (
      <div className="vo-note">
        <p><strong>This computer has no voice for reading aloud yet.</strong></p>
        <p className="tiny faint">{isMac() ? 'Add one in System Settings > Accessibility > Spoken Content > System voice > Manage Voices.' : 'On Windows, add one in Settings > Time & language > Speech. On Linux, install espeak-ng.'} You can still record your own voice.</p>
        <button className="secondary" onClick={() => load(true)}><Icon name="refresh" />Check again</button>
      </div>
    )
  }
  const noPremium = isMac() && voices && !voices.some(v => v.quality !== 'standard')
  return (
    <div className="vo-type">
      <label className="ed-field">
        <span>Words</span>
        <textarea value={text} onChange={e => setText(e.target.value)} maxLength={max} rows={5} placeholder="What should the voice say?" disabled={busy} />
        <span className="tiny faint vo-count num">{text.length.toLocaleString()} / {max.toLocaleString()}</span>
      </label>
      <div className="vo-row">
        <label className="ed-field">
          <span>Voice</span>
          <select value={chosen?.id ?? ''} onChange={e => pick(e.target.value)} disabled={!voices || busy}>
            {!voices && <option>Finding voices…</option>}
            {voices?.map(v => <option key={v.id} value={v.id}>{v.name}{QUALITY[v.quality] ? `, ${QUALITY[v.quality]}` : ''} ({v.lang})</option>)}
          </select>
        </label>
        <div className="ed-field">
          <span>Speed</span>
          <div className="segmented" role="radiogroup" aria-label="Speed" onKeyDown={onRovingKeys}>
            {SPEEDS.map(s => <button key={s.id} role="radio" aria-checked={speed === s.id} tabIndex={rovingTab(speed === s.id)} onClick={() => { setSpeed(s.id); setMade(null) }} disabled={busy}>{s.label}</button>)}
          </div>
        </div>
      </div>
      {noPremium && <p className="tiny faint">For the most natural sound, add a Premium voice in System Settings &gt; Accessibility &gt; Spoken Content &gt; Manage Voices. It’s free.</p>}
      {made && made.words === words && <p className="tiny faint" role="status">It’s saved in your library, but didn’t go on the timeline. Try again.</p>}
      <div className="dialog-actions vo-actions">
        <button className="secondary" onClick={hear} disabled={!words || busy || !voices} aria-busy={hearing === 'loading'}>
          {hearing === 'loading' ? <span className="spinner" /> : <Icon name={hearing ? 'stop' : 'play'} />}{hearing ? 'Stop' : 'Listen'}
        </button>
        <button className="primary" onClick={add} disabled={!words || busy || !voices} aria-busy={making}>
          {making ? <><span className="spinner" />Making it</> : made && made.words === words ? 'Try adding it again' : <>Add at <span className="num">{atText}</span></>}
        </button>
      </div>
    </div>
  )
}

type RecState = 'idle' | 'asking' | 'recording' | 'saving'
/** A take that was recorded but isn't on the timeline yet, kept so it's never lost to a failed step. */
type Kept = { blob: Blob; mime: string; uploaded?: string; ref?: string; why: string }

const micError = (e: unknown) => {
  const name = (e as Error).name
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found. Plug one in and try again.'
  if (name === 'NotReadableError') return 'The microphone is busy in another app, or the computer is blocking it. Close the other app, or allow the browser in the computer’s privacy settings, then try again.'
  if (name === 'NotAllowedError' || name === 'SecurityError') return isMac()
    ? 'The microphone isn’t allowed. Allow it for this page in the browser’s site settings, and for the browser in System Settings > Privacy & Security > Microphone.'
    : 'The microphone isn’t allowed. Allow it for this page in the browser’s site settings, then try again.'
  return `Recording couldn’t start (${name || 'unknown error'}). Reload the page and try again.`
}

function RecordVoice({ onMade, at, atText, busy, setBusy, onStart, onStop }: {
  onMade: Place
  at: number
  atText: string
  busy: boolean
  setBusy: (b: Busy) => void
  onStart?: () => void
  onStop?: () => void
}) {
  const { toast } = useApp()
  const [state, setState] = useState<RecState>('idle')
  const [withVideo, setWithVideo] = useState(!!onStart)
  const [elapsed, setElapsed] = useState(0)
  const [kept, setKept] = useState<Kept | null>(null)
  const meter = useRef<HTMLSpanElement>(null)
  /** Where the recording goes: the playhead when it began. */
  const startAt = useRef(at)
  /** Set once this tab is gone: a microphone that arrives late is closed, and nothing is saved. */
  const gone = useRef(false)
  /** True when the take ended with the Stop button (not a lost microphone). */
  const byUser = useRef(false)
  /** Set when the recorder itself reported a problem during the take. */
  const broke = useRef(false)
  const saving = useRef<AbortController | null>(null)
  const live = useRef<Live | null>(null)
  /** The latest way to stop the video, for a take that ends after a re-render. */
  const stopVideo = useRef(onStop)
  useEffect(() => { stopVideo.current = onStop }, [onStop])

  /** Lets go of the microphone, the meter and the video, however the take ended. */
  const release = () => releaseLive(live, stopVideo.current)
  useEffect(() => {
    // React may set a component up twice (in development); it's here again, so it's not gone.
    gone.current = false
    const take = live
    const video = stopVideo
    return () => {
      gone.current = true
      const rec = take.current?.rec
      if (rec && rec.state !== 'inactive') rec.stop()
      releaseLive(take, video.current)
    }
  }, [])

  /** A take waiting to be saved holds the dialog open, so it can't be lost by closing it. */
  const holdFor = (k: Kept | null) => setBusy(k ? { why: 'Save your take, or discard it, first.' } : null)

  /** Uploads, cleans and places a take, picking up after whichever step failed last time. */
  const save = async (take: Kept) => {
    const ctl = new AbortController()
    saving.current = ctl
    setState('saving')
    setBusy({ why: 'Your recording is being saved. Press Stop saving to keep it for later.' })
    const k = { ...take }
    let left: Kept | null = null
    try {
      if (!k.ref) {
        if (!k.uploaded) {
          const ext = /mp4/.test(k.mime) ? 'm4a' : /ogg/.test(k.mime) ? 'ogg' : 'webm'
          k.uploaded = (await api.upload(new File([k.blob], `voice.${ext}`, { type: k.mime || 'audio/webm' }), ctl.signal)).url
        }
        k.ref = (await api.audio.record(k.uploaded, ctl.signal)).ref
      }
      if (!(await onMade(k.ref, 'Recorded voice', startAt.current))) left = { ...k, why: 'It’s saved in your library, but didn’t go on the timeline.' }
    } catch (e) {
      if (ctl.signal.aborted) left = { ...k, why: 'Saving was stopped. Your take is kept.' }
      else {
        console.error('Saving a recording failed', e)
        left = { ...k, why: `It couldn’t be saved: ${(e as Error).message}` }
      }
    } finally {
      saving.current = null
      if (!gone.current) { setKept(left); setState('idle'); holdFor(left) }
    }
  }
  const discard = () => {
    const k = kept
    setKept(null)
    holdFor(null)
    if (k) toast({ text: 'Take discarded', action: { label: 'Undo', run: () => { setKept(k); holdFor(k) } } })
  }

  const finish = (chunks: Blob[], mime: string, took: number) => {
    release()
    if (gone.current) return
    if (!chunks.length) { setState('idle'); setBusy(null); toast({ text: 'Nothing was recorded. Try again.', tone: 'error' }); return }
    if (broke.current) toast({ text: `The recording hit a problem after ${clock(took)}. What was recorded is kept.`, tone: 'error' })
    else if (!byUser.current) toast({ text: `The microphone stopped after ${clock(took)}. What was recorded is kept.`, tone: 'error' })
    void save({ blob: new Blob(chunks, { type: mime }), mime, why: '' })
  }

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast({ text: 'This browser can’t record sound. Open Kinomend in Chrome, Edge or Safari.', tone: 'error' })
      return
    }
    setState('asking')
    setBusy({ why: 'Allow or block the microphone first.' })
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    } catch (e) {
      console.error('Microphone request failed', e)
      if (!gone.current) { toast({ text: micError(e), tone: 'error' }); setState('idle'); setBusy(null) }
      return
    }
    if (gone.current) { stream.getTracks().forEach(t => t.stop()); return }
    startAt.current = at
    let ctx: AudioContext | null = null
    try {
      const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t))
      const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined)
      const chunks: Blob[] = []
      const began = Date.now()
      byUser.current = false
      broke.current = false
      rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
      rec.onerror = e => { console.error('Recorder error', e); broke.current = true }
      rec.onstop = () => finish(chunks, rec.mimeType, (Date.now() - began) / 1000)
      // A level meter, so it's clear the microphone hears you. Recording works without it.
      let raf = 0
      try {
        ctx = new AudioContext()
        const an = ctx.createAnalyser()
        an.fftSize = 512
        ctx.createMediaStreamSource(stream).connect(an)
        const data = new Uint8Array(an.fftSize)
        const draw = () => {
          an.getByteTimeDomainData(data)
          let peak = 0
          for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128)
          meter.current?.style.setProperty('--level', String(Math.min(1, peak * 1.6)))
          if (live.current) live.current.raf = requestAnimationFrame(draw)
        }
        raf = requestAnimationFrame(draw)
      } catch (e) {
        console.error('Level meter unavailable', e)
      }
      live.current = { rec, stream, ctx, raf, timer: setInterval(() => setElapsed((Date.now() - began) / 1000), 200), video: false }
      setElapsed(0)
      rec.start(1000)
      if (withVideo && onStart) { onStart(); live.current.video = true }
      // Only now that the new take is running does an older kept one give way.
      setKept(null)
      setState('recording')
      setBusy({ why: 'Stop the recording first.' })
    } catch (e) {
      console.error('Recording could not start', e)
      if (live.current) release()
      else { stream.getTracks().forEach(t => t.stop()); void ctx?.close().catch(() => { /* already closed */ }) }
      toast({ text: micError(e), tone: 'error' })
      setState('idle')
      setBusy(null)
    }
  }

  const stop = () => {
    byUser.current = true
    const l = live.current
    if (l?.video) { onStop?.(); l.video = false }
    l?.rec.stop()
  }

  const download = () => {
    if (!kept) return
    const url = URL.createObjectURL(kept.blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `voiceover.${/mp4/.test(kept.mime) ? 'm4a' : /ogg/.test(kept.mime) ? 'ogg' : 'webm'}`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  return (
    <div className="vo-record">
      <div className={`vo-mic ${state}`}>
        <button className="vo-rec-button" onClick={state === 'recording' ? stop : start} disabled={state === 'asking' || state === 'saving' || (busy && state === 'idle')}
          aria-label={state === 'recording' ? 'Stop recording' : 'Start recording'} aria-busy={state === 'asking' || state === 'saving'}>
          {state === 'saving' || state === 'asking' ? <span className="spinner" /> : state === 'recording' ? <Icon name="stop" /> : <Icon name="mic" />}
        </button>
        <div className="vo-mic-text" aria-live="polite">
          <strong>{state === 'recording' ? <span className="num">{clock(elapsed)}</span> : state === 'saving' ? 'Cleaning up the sound' : state === 'asking' ? 'Allow the microphone' : kept ? 'Your take is safe' : 'Record'}</strong>
          <span className="tiny faint">{state === 'recording' ? 'Press stop when you’re done.' : kept && state === 'idle' ? kept.why : <>Starts at <span className="num">{atText}</span> on the timeline.</>}</span>
        </div>
        {state === 'recording' && <span className="vo-meter" ref={meter} aria-hidden="true" />}
      </div>
      {kept && state === 'idle' && (
        <div className="vo-kept">
          <button className="primary" onClick={() => save(kept)}><Icon name="refresh" />Try again</button>
          <button className="secondary" onClick={download}><Icon name="download" />Save to computer</button>
          <button className="quiet" onClick={discard}><Icon name="trash" />Discard</button>
        </div>
      )}
      {state === 'saving' && (
        <div className="vo-kept">
          <button className="secondary" onClick={() => saving.current?.abort()}>Stop saving</button>
        </div>
      )}
      {onStart && (
        <label className="vo-check">
          <input type="checkbox" checked={withVideo} onChange={e => setWithVideo(e.target.checked)} disabled={state !== 'idle'} />
          <span><strong>Play the video while I record</strong><span className="tiny faint">Wear headphones, so the video’s sound stays out of your voice.</span></span>
        </label>
      )}
      <p className="tiny faint">The recording is cleaned up (low rumble and hiss taken out, the level evened) and saved to your library.</p>
    </div>
  )
}

type Live = { rec: MediaRecorder; stream: MediaStream; ctx: AudioContext | null; raf: number; timer: ReturnType<typeof setInterval>; video: boolean }

function releaseLive(live: { current: Live | null }, onStop?: () => void) {
  const l = live.current
  if (!l) return
  live.current = null
  cancelAnimationFrame(l.raf)
  clearInterval(l.timer)
  l.stream.getTracks().forEach(t => t.stop())
  void l.ctx?.close().catch(() => { /* already closed */ })
  if (l.video) onStop?.()
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
