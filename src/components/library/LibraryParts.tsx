'use client'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '@/lib/client/api'
import { canRetry, productionOf, setCount, type LibrarySet } from '@/lib/library/sets'
import type { Job } from '@/lib/types'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { JobCard, timeAgo } from '../studio/JobCard'

export function kindOf(j: Job) { return j.outputs[0]?.kind ?? (j.mode === 'audio' ? 'audio' : j.mode === 'video' ? 'video' : 'image') }

const PAGE = 60

/** A grid that shows 60 at a time and adds the next 60 as you near the end. */
export function Paged<T>({ items, render, grid = 'feed-grid' }: { items: T[]; render: (item: T) => ReactNode; grid?: string }) {
  const [count, setCount] = useState(PAGE)
  const end = useRef<HTMLDivElement>(null)
  const more = count < items.length
  useEffect(() => {
    const el = end.current
    if (!el || !more) return
    // A new observer after every page gives a fresh first answer, so loading carries on while the end is still near.
    const io = new IntersectionObserver(e => { if (e[0]?.isIntersecting) setCount(c => c + PAGE) }, { rootMargin: '800px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [more, count])
  return (
    <>
      <div className={grid}>{items.slice(0, count).map(render)}</div>
      {more && <div ref={end} className="paged-end"><button className="quiet" onClick={() => setCount(c => c + PAGE)}>Show more</button></div>}
    </>
  )
}

const KIND_LABEL: Record<LibrarySet['kind'], string> = { production: 'Production', variations: 'Variations', takes: 'Takes', single: '' }

function Cover({ job }: { job: Job }) {
  const o = job.outputs[0]
  if (job.status === 'queued' || job.status === 'running') return <span className="set-pending"><span className="rec" />{job.stage ?? 'Making'}</span>
  if (!o) return <span className="set-blank"><Icon name="library" /></span>
  if (o.kind === 'image') return <img src={o.url} alt="" loading="lazy" />
  if (o.kind === 'video') return <><video src={o.url} muted loop playsInline preload="metadata" onMouseEnter={e => e.currentTarget.play().catch(() => {})} onMouseLeave={e => e.currentTarget.pause()} /><span className="play"><Icon name="play" /></span></>
  return <span className="set-blank"><Icon name={o.kind === 'audio' ? 'audio' : 'library'} /></span>
}

/** One set: its cover with the takes stacked behind it, a count, and what it is. */
export function SetCard({ set, onOpen }: { set: LibrarySet; onOpen: () => void }) {
  const { setViewer } = useApp()
  const count = setCount(set)
  const label = set.cover.endpoint === 'kinomend/action-shot' ? 'Action shot' : set.cover.endpoint === 'kinomend/long-video' ? 'Film' : KIND_LABEL[set.kind]
  const single = set.items.length === 1 && set.cover.status === 'done' && set.cover.outputs.length > 0
  return (
    <article className={`set-card${set.items.length > 2 ? ' deep' : set.items.length > 1 ? ' stacked' : ''}`}>
      <button className="set-cover" onClick={() => single ? setViewer({ job: set.cover, index: 0 }) : onOpen()} aria-label={`Open ${set.title || 'this set'}${count ? `, ${count}` : ''}${set.cover.favorite ? ', favourite' : ''}`}>
        <Cover job={set.cover} />
        {count && <span className="set-count"><Icon name="layers" />{count}</span>}
        {set.cover.favorite && <svg className="fav-mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" /></svg>}
      </button>
      <div className="set-meta">
        <p className="set-title">{set.title || set.cover.modelTitle}</p>
        <span className="set-line">{label && <span className="set-kind">{label}</span>}<span className="faint">{timeAgo(set.updatedAt)}</span></span>
      </div>
    </article>
  )
}

/** A set opened: every take in it, and for a film or action shot, the pieces it was made from. */
export function SetSheet({ set, onClose }: { set: LibrarySet; onClose: () => void }) {
  const { viewer, setCollecting } = useApp()
  const id = set.kind === 'production' ? set.items.map(productionOf).find(Boolean) ?? null : null
  const count = setCount(set)
  const finished = set.items.filter(j => j.status === 'done' && !j.trashedAt).map(j => j.id)
  return (
    // The Viewer opens on top; Escape there closes only the Viewer.
    <Dialog title={set.title || 'Set'} onClose={() => { if (!viewer) onClose() }} className="wide set-sheet">
      <div className="set-sheet-bar">
        <span className="faint small">{count ?? '1 creation'}</span>
        <button className="secondary" disabled={!finished.length} title={finished.length ? undefined : 'Nothing in this set has finished yet.'} onClick={() => setCollecting(finished)}><Icon name="layers" width={16} height={16} />Add to a collection</button>
      </div>
      <Paged items={set.items} render={(j: Job) => <JobCard key={j.id} job={j} />} />
      {id && <BehindTheScenes id={id} />}
    </Dialog>
  )
}

function BehindTheScenes({ id }: { id: string }) {
  const { setViewer } = useApp()
  const [pieces, setPieces] = useState<Job[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let alive = true
    api.piecesOf(id).then(p => { if (alive) { setError(null); setPieces(p.filter(j => j.status === 'done' && j.outputs.length > 0)) } }, e => { if (alive) setError((e as Error).message) })
    return () => { alive = false }
  }, [id, attempt])
  if (error) return (
    <p className="inline-error" role="alert">
      Couldn’t load the pieces this was made from ({error}). <button className="link" onClick={() => { setError(null); setAttempt(a => a + 1) }}>Try again</button>
    </p>
  )
  if (!pieces) return <p className="faint small behind-loading"><span className="spinner inline" />Loading the pieces it was made from</p>
  if (!pieces.length) return null
  return (
    <section className="behind">
      <h3>Behind the scenes</h3>
      <p className="help">The sheets, backgrounds and drawings this was made from.</p>
      <div className="behind-grid">
        {pieces.map(j => (
          <button key={j.id} onClick={() => setViewer({ job: j, index: 0 })} aria-label={`Open ${j.prompt.slice(0, 60) || 'piece'}`}>
            {j.outputs[0].kind === 'image' ? <img src={j.outputs[0].url} alt="" loading="lazy" /> : <span className="set-blank"><Icon name={j.outputs[0].kind === 'video' ? 'video' : 'audio'} /></span>}
          </button>
        ))}
      </div>
    </section>
  )
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

/** Runs that didn't finish: out of the grid, one tap away, each with Try again and Clear. */
export function UnfinishedTray({ jobs }: { jobs: Job[] }) {
  const { upsertJob, dropJob, toast } = useApp()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [now] = useState(() => Date.now())

  const retry = async (j: Job) => {
    setBusy(j.id)
    try { const next = await api.retryJob(j.id); dropJob(j.id); upsertJob(next); toast({ text: 'Trying again.' }) } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) } finally { setBusy(null) }
  }
  const clear = async (list: Job[]) => {
    setBusy('all')
    const done: Job[] = []
    for (const j of list) {
      try { upsertJob(await api.patchJob(j.id, { trashed: true })); done.push(j) } catch (e) {
        toast({ text: `${list.length > 1 ? `Cleared ${done.length} of ${list.length}. ` : ''}The rest didn’t clear: ${(e as Error).message}`, tone: 'error' })
        break
      }
    }
    setBusy(null)
    if (done.length) toast({
      text: done.length === 1 ? 'Cleared. It’s in the trash.' : `Cleared ${done.length}. They’re in the trash.`,
      action: { label: 'Undo', run: () => { void Promise.all(done.map(j => api.patchJob(j.id, { trashed: false }).then(upsertJob))).catch(e => toast({ text: (e as Error).message, tone: 'error' })) } },
    })
  }

  return (
    <section className={`tray${open ? ' open' : ''}`} aria-label="Didn’t finish">
      <div className="tray-bar">
        <button className="tray-toggle" onClick={() => setOpen(o => !o)} aria-expanded={open}>
          <span className="tray-dot" aria-hidden="true" />
          <strong>{jobs.length} didn’t finish</strong>
          <span className="faint small">{open ? 'Hide' : 'Show'}</span>
          <Icon name="down" width={14} height={14} />
        </button>
        <button className="quiet" onClick={() => clear(jobs)} disabled={!!busy}>Clear all</button>
      </div>
      {open && (
        <ul className="tray-list">
          {jobs.map(j => (
            <li key={j.id}>
              <span className="tray-text">
                <strong>{j.modelTitle}</strong>
                {j.prompt && <span className="tray-prompt">{j.prompt}</span>}
                <span className="tray-why">{j.status === 'canceled' ? 'Stopped' : j.retryAt && j.retryAt > now ? `Your plan’s pictures are paused until ${clock(j.retryAt)}.` : (j.error ?? 'It didn’t work.')}</span>
              </span>
              <span className="tray-actions">
                {canRetry(j) && <button className="secondary" onClick={() => retry(j)} disabled={!!busy}>{busy === j.id ? <><span className="spinner inline" />Sending</> : 'Try again'}</button>}
                <button className="quiet" onClick={() => clear([j])} disabled={!!busy} aria-label={`Clear ${j.modelTitle}`}>Clear</button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
