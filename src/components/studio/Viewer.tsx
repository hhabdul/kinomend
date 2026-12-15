'use client'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { api } from '@/lib/client/api'
import { EDITOR_ENDPOINT } from '@/lib/editor/model'
import { cleanSettings, FINISH_ENDPOINT } from '@/lib/finish'
import { PROVIDER_LABEL } from '@/lib/featured'
import { formatUsd } from '@/lib/pricing'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { useAddToEditor } from '../editor/useAddToEditor'
import { timeAgo } from './JobCard'
import { downloadName, useJobActions } from './useJobActions'
import { useComputer } from '../Computer'

/** Large preview of one creation, with every follow-up action beside it. */
export function Viewer() {
  const { here } = useComputer()
  const { viewer, setViewer, setFinishing, jobs, toast } = useApp()
  const addToEditor = useAddToEditor()
  const router = useRouter()
  const [ledFit, setLedFit] = useState<'fill' | 'fit'>('fill')
  const [ledBusy, setLedBusy] = useState<string | null>(null)
  const act = useJobActions()
  const promptText = useRef<HTMLParagraphElement>(null)
  const job = viewer ? jobs.find(j => j.id === viewer.job.id) ?? viewer.job : null
  const count = job?.outputs.length ?? 0
  const index = Math.min(viewer?.index ?? 0, Math.max(0, count - 1))

  useEffect(() => {
    if (!job || count < 2) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') setViewer({ job, index: (index + 1) % count })
      if (e.key === 'ArrowLeft') setViewer({ job, index: (index - 1 + count) % count })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [job, index, count, setViewer])

  if (!job) return null
  const o = job.outputs[index]

  /** H.264 8-bit 4:2:0 at the panel's exact size, then straight to Downloads. */
  const exportLed = async (size: string) => {
    setLedBusy(size)
    try {
      const r = await api.ledExport(job.id, index, size, ledFit)
      const a = document.createElement('a')
      a.href = `${r.url}?download=${encodeURIComponent(`${downloadName(job, o!).replace(/\.[^.]+$/, '')}-led-${size}.mp4`)}`
      a.click()
      toast({ text: `LED file ready: ${size.replace('x', ' × ')}, H.264 8-bit.` })
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'error' })
    } finally {
      setLedBusy(null)
    }
  }
  const settings = Object.fromEntries(Object.entries(job.input).filter(([k]) => k !== 'prompt' && k !== 'text'))
  // A finished video re-opens on its original, with the dish and text settings it was made with.
  const isFinished = job.endpoint === FINISH_ENDPOINT
  const isEdit = job.endpoint === EDITOR_ENDPOINT
  const local = isFinished || isEdit
  const original = isFinished ? jobs.find(j => j.id === job.input.sourceJob) : undefined
  const openFinish = () => {
    setViewer(null)
    if (original) setFinishing({ job: original, index: Number(job.input.sourceIndex) || 0, settings: cleanSettings(job.input.settings) })
    else setFinishing({ job, index })
  }

  return (
    <Dialog onClose={() => setViewer(null)} className="full" hideHead label="Creation">
      <div className="viewer">
        <div className="viewer-stage">
          {o?.kind === 'image' && <img src={o.url} alt={job.prompt} />}
          {o?.kind === 'video' && <video src={o.url} controls autoPlay loop playsInline />}
          {o?.kind === 'audio' && <audio src={o.url} controls autoPlay />}
          {!o && job.text && <p style={{ whiteSpace: 'pre-wrap', color: 'var(--text)' }}>{job.text}</p>}
          {count > 1 && (
            <>
              <button className="nav prev" onClick={() => setViewer({ job, index: (index - 1 + count) % count })} aria-label="Previous"><Icon name="chevron" /></button>
              <button className="nav next" onClick={() => setViewer({ job, index: (index + 1) % count })} aria-label="Next"><Icon name="chevron" /></button>
            </>
          )}
        </div>
        <aside className="viewer-side">
          <div className="top">
            <h2>{job.modelTitle}</h2>
            <button className="icon-button" onClick={() => setViewer(null)} aria-label="Close"><Icon name="close" /></button>
          </div>
          {job.prompt && <p className="prompt" ref={promptText}>{job.prompt}</p>}
          <div className="action-grid">
            {o && <a className="button primary" href={`${o.url}?download=${encodeURIComponent(downloadName(job, o))}`}><Icon name="download" />Download</a>}
            {o && (o.kind === 'image' || o.kind === 'video') && <button onClick={() => addToEditor(`job:${job.id}#${index + 1}`)}><Icon name="film" />Add to editor</button>}
            {o?.kind === 'image' && <button onClick={() => act.animate(o, job)}><Icon name="video" />Animate</button>}
            {o?.kind === 'video' && <button onClick={openFinish}><Icon name="layers" />{original ? 'Change finish' : 'Finish video'}</button>}
            {o && (o.kind === 'image' || o.kind === 'video') && <button onClick={() => act.edit(o)}><Icon name="edit" />Edit</button>}
            {o && (o.kind === 'image' || o.kind === 'video') && <button onClick={() => act.upscale(o)}><Icon name="upscale" />Upscale</button>}
            {o?.kind === 'image' && <button onClick={() => act.talk(o)}><Icon name="audio" />Make it talk</button>}
            {o?.kind === 'video' && <button onClick={() => act.lipsync(o)}><Icon name="audio" />Lip sync</button>}
            {o?.kind === 'image' && <button onClick={() => act.saveCharacter(o)}><Icon name="user" />Save character</button>}
            {!local && <button onClick={() => act.reuse(job)}><Icon name="reuse" />Reuse settings</button>}
            {job.prompt && <button onClick={() => act.copyPrompt(job, promptText.current)}><Icon name="copy" />Copy prompt</button>}
            <button onClick={() => act.favorite(job)}><Icon name="heart" />{job.favorite ? 'Unfavourite' : 'Favourite'}</button>
            <button className="danger" onClick={() => act.trash(job)}><Icon name="trash" />Move to trash</button>
          </div>
          {o?.kind === 'video' && (
            <div className="led-export">
              <span className="group-title">LED-safe export<span className="faint">H.264 8-bit, plays on LED players</span></span>
              <div className="led-buttons">
                {['3840x1160', '2080x624'].map(size => (
                  <button key={size} onClick={() => exportLed(size)} disabled={!!ledBusy}>
                    {ledBusy === size ? <span className="spinner" /> : <Icon name="download" />}<span className="num">{size.replace('x', ' × ')}</span>
                  </button>
                ))}
              </div>
              <div className="segmented" role="group" aria-label="How to fit the panel">
                <button aria-pressed={ledFit === 'fill'} onClick={() => setLedFit('fill')} title="Fill the panel, cropping the edges if the shape differs">Fill</button>
                <button aria-pressed={ledFit === 'fit'} onClick={() => setLedFit('fit')} title="Show the whole video, with black bars if the shape differs">Fit</button>
              </div>
            </div>
          )}
          <dl className="facts-list">
            {isEdit
              ? <><dt>Made from</dt><dd><button className="link" onClick={() => { setViewer(null); router.push(`/editor?p=${String(job.input.project)}`) }}>Editor project</button></dd><dt>Cost</dt><dd>Free, made on {here}</dd></>
              : isFinished
              ? <><dt>Made from</dt><dd>{original ? <button className="link" onClick={() => setViewer({ job: original, index: Number(job.input.sourceIndex) || 0 })}>{original.modelTitle}</button> : 'A video since deleted'}</dd><dt>Cost</dt><dd>Free, made on {here}</dd></>
              : <>{job.provider !== 'codex' && <><dt>Ran on</dt><dd>{PROVIDER_LABEL[job.provider ?? 'fal']}</dd></>}<dt>{job.provider === 'codex' ? 'Cost' : 'Estimated cost'}</dt><dd>{job.provider === 'codex' ? 'Included in your ChatGPT plan' : job.estCost != null ? formatUsd(job.estCost) : 'Unknown'}</dd></>}
            <dt>Made</dt><dd>{timeAgo(job.createdAt)}</dd>
            {job.finishedAt && <><dt>Took</dt><dd>{Math.round((job.finishedAt - job.createdAt) / 1000)}s</dd></>}
            {o?.width && o?.height && <><dt>Size</dt><dd>{o.width} × {o.height}</dd></>}
            {count > 1 && <><dt>Result</dt><dd>{index + 1} of {count}</dd></>}
          </dl>
          {!local && Object.keys(settings).length > 0 && (
            <details>
              <summary className="small muted" style={{ cursor: 'pointer' }}>All settings</summary>
              <dl className="facts-list settings-list">
                {Object.entries(settings).map(([k, v]) => <SettingRow key={k} name={k} value={v} />)}
              </dl>
            </details>
          )}
        </aside>
      </div>
    </Dialog>
  )
}

/** One setting a creation was made with, in words: "Aspect ratio 16:9", "Keep rest Yes", "Image urls 2 files". */
const SETTING_NAMES: Record<string, string> = {
  image_url: 'Picture', image_urls: 'Pictures', video_url: 'Video', audio_url: 'Audio', num_images: 'How many',
  keep_rest: 'Keep the rest', negative_prompt: 'Leave out', enable_safety_checker: 'Safety check',
}
function SettingRow({ name, value }: { name: string; value: unknown }) {
  const label = SETTING_NAMES[name] ?? name.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/^\w/, c => c.toUpperCase())
  const files = (x: unknown) => typeof x === 'string' && /^(https?:|data:|job:|\/)/.test(x)
  const text = typeof value === 'boolean' ? (value ? 'Yes' : 'No')
    : Array.isArray(value) ? (!value.length ? 'None' : value.every(files) ? `${value.length} ${value.length === 1 ? 'file' : 'files'}` : value.map(v => typeof v === 'object' ? JSON.stringify(v) : String(v)).join(', '))
      : files(value) ? '1 file'
        : value !== null && typeof value === 'object' ? JSON.stringify(value)
          : String(value)
  return <><dt>{label}</dt><dd>{text}</dd></>
}
