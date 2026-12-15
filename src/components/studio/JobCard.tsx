'use client'
import { useEffect, useState } from 'react'
import { PROVIDER_LABEL } from '@/lib/featured'
import { formatUsd } from '@/lib/pricing'
import type { Job } from '@/lib/types'
import { useApp } from '../AppState'
import { Icon } from '../Icon'
import { downloadName, useJobActions } from './useJobActions'

function aspectOf(job: Job): string {
  const o = job.outputs[0]
  if (o?.width && o?.height) return `${o.width} / ${o.height}`
  const a = String(job.input.aspect_ratio ?? job.input.image_size ?? '')
  const m = a.match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/)
  if (m) return `${m[1]} / ${m[2]}`
  if (a.includes('portrait_16_9')) return '9 / 16'
  if (a.includes('portrait')) return '3 / 4'
  if (a.includes('landscape_16_9')) return '16 / 9'
  if (a.includes('landscape')) return '4 / 3'
  return job.mode === 'video' ? '16 / 9' : job.mode === 'audio' ? 'auto' : '1 / 1'
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const s = Math.max(0, Math.round((now - since) / 1000))
  return <span className="num">{s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`}</span>
}

export function timeAgo(ms: number) {
  const s = (Date.now() - ms) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** A video made below 1080p with a fixed seed: it can be finalized with the same settings. */
function isDraft(job: Job) {
  const r = String(job.input.resolution ?? '').toLowerCase()
  return job.status === 'done' && job.mode === 'video' && job.input.seed != null && /^(360|480|540|576|720)p$/.test(r)
}

export function JobCard({ job }: { job: Job }) {
  const { setViewer, setCollecting } = useApp()
  const act = useJobActions()
  const pending = job.status === 'queued' || job.status === 'running'
  const visible = job.outputs.slice(0, 4)
  const first = job.outputs[0]

  return (
    <article className="job">
      <div className={`job-media${visible.length > 1 ? ' multi' : ''}`} style={{ aspectRatio: job.status !== 'done' ? aspectOf(job) : visible.length > 1 ? '1 / 1' : undefined }}>
        {pending && (
          <div className="job-pending">
            <span className="rec" />
            <strong>{job.status === 'running' ? (job.stage ?? 'Rendering') : job.queuePosition ? `In queue, position ${job.queuePosition}` : 'In queue'}</strong>
            <Elapsed since={job.createdAt} />
          </div>
        )}
        {job.status === 'failed' && (
          <div className="job-failed">
            <strong>Didn’t work</strong>
            <p>{job.error}</p>
          </div>
        )}
        {job.status === 'canceled' && <div className="job-failed" style={{ color: 'var(--text-2)' }}><strong>Stopped</strong></div>}
        {job.status === 'done' && visible.map((o, i) => (
          <button key={o.url} className="cell" onClick={() => setViewer({ job, index: i })} aria-label="Open" draggable onDragStart={e => e.dataTransfer.setData('text/x-kinomend-media', o.url)}>
            {o.kind === 'image' && <img src={o.url} alt={job.prompt} loading="lazy" />}
            {o.kind === 'video' && (
              <>
                <video src={o.url} muted loop playsInline preload="metadata" onMouseEnter={e => e.currentTarget.play().catch(() => {})} onMouseLeave={e => { e.currentTarget.pause() }} />
                <span className="play"><Icon name="play" /></span>
              </>
            )}
            {o.kind === 'audio' && <audio src={o.url} controls preload="none" onClick={e => e.stopPropagation()} />}
            {o.kind === 'other' && <span className="text-result">{o.fileName}</span>}
            {i === 3 && job.outputs.length > 4 && <span className="more">+{job.outputs.length - 4}</span>}
          </button>
        ))}
        {job.status === 'done' && !visible.length && job.text && <div className="text-result">{job.text}</div>}
        {job.favorite && <svg className="fav-mark" viewBox="0 0 24 24" aria-label="Favourite"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" /></svg>}
      </div>

      <div className="job-actions">
        {pending ? (
          <button onClick={() => act.cancel(job)} aria-label="Stop" title="Stop"><Icon name="stop" /></button>
        ) : (
          <>
            {first && <a href={`${first.url}?download=${encodeURIComponent(downloadName(job, first))}`} aria-label="Download" title="Download"><Icon name="download" /></a>}
            {job.status === 'done' && <button className={job.favorite ? 'on' : ''} onClick={() => act.favorite(job)} aria-label={job.favorite ? 'Remove from favourites' : 'Add to favourites'} title="Favourite"><Icon name="heart" /></button>}
            {job.status === 'done' && !job.trashedAt && <button onClick={() => setCollecting([job.id])} aria-label="Add to a collection" title="Add to a collection"><Icon name="layers" /></button>}
            <button onClick={() => act.reuse(job)} aria-label="Reuse settings" title="Reuse settings"><Icon name="reuse" /></button>
            {isDraft(job) && <button onClick={() => act.finalize(job)} aria-label="Finalize at 1080p" title="Finalize at 1080p: same prompt, seed and photos"><Icon name="upscale" /></button>}
            <button onClick={() => act.trash(job)} aria-label="Move to trash" title="Move to trash"><Icon name="trash" /></button>
          </>
        )}
      </div>

      <div className="job-meta">
        <span className="line"><span className="title-row"><strong>{job.modelTitle}</strong>{job.provider && job.provider !== 'fal' && <span className="provider-tag">{PROVIDER_LABEL[job.provider]}</span>}{job.source === 'claude' && <span className="provider-tag claude">Claude</span>}{job.source === 'codex' && <span className="provider-tag claude">Director</span>}</span><span className="num">{job.provider === 'codex' && job.status !== 'failed' && job.status !== 'canceled' ? 'Included' : job.estCost != null && job.status !== 'failed' && job.status !== 'canceled' ? formatUsd(job.estCost, { approx: true }) : ''}</span></span>
        {job.prompt && <p>{job.prompt}</p>}
        <span className="line"><span>{timeAgo(job.createdAt)}</span>{job.finishedAt && job.status === 'done' ? <span className="num">{Math.round((job.finishedAt - job.createdAt) / 1000)}s</span> : null}</span>
      </div>
    </article>
  )
}
