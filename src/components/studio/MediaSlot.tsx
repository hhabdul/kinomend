'use client'
import { useRef, useState } from 'react'
import { api } from '@/lib/client/api'
import type { MediaKind } from '@/lib/types'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'

type Kind = 'image' | 'video' | 'audio' | 'any'

const ACCEPT: Record<Kind, string> = { image: 'image/*', video: 'video/*', audio: 'audio/*', any: 'image/*,video/*,audio/*' }

export function kindOfUrl(url: string): MediaKind {
  if (/\.(png|jpe?g|webp|gif|avif)$/i.test(url)) return 'image'
  if (/\.(mp4|webm|mov|mkv)$/i.test(url)) return 'video'
  if (/\.(mp3|wav|aac|m4a|flac|ogg)$/i.test(url)) return 'audio'
  return 'other'
}

export function MediaThumb({ url, onRemove, busy }: { url: string; onRemove?: () => void; busy?: boolean }) {
  const kind = kindOfUrl(url)
  return (
    <div className="thumb">
      {kind === 'image' && <img src={url} alt="" />}
      {kind === 'video' && <video src={url} muted playsInline preload="metadata" />}
      {(kind === 'audio' || kind === 'other') && <span className="audio-glyph"><Icon name="audio" width={22} height={22} /></span>}
      {busy && <span className="busy"><span className="spinner" /></span>}
      {onRemove && <button className="remove" onClick={onRemove} aria-label="Remove"><Icon name="close" /></button>}
    </div>
  )
}

type MediaInputOpts = {
  label: string; kind: Kind; urls: string[]; onChange: (urls: string[]) => void; multiple?: boolean; max?: number; showCast?: boolean
  /** Change the list from its latest value, so overlapping uploads and removals never overwrite each other. */
  update?: (fn: (prev: string[]) => string[]) => void
  /** Told when uploads start (+n) and end (−n), so the page can show them and wait for them. */
  onBusy?: (delta: number) => void
}

/**
 * Adding files to one media input: upload from the device, drop, or pick from the library and characters.
 * Render `ui` once (the hidden file input and the library dialog).
 */
export function useMediaInput({ label, kind, urls, onChange, multiple = false, max = 8, showCast, update, onBusy }: MediaInputOpts) {
  const { toast, jobs, cast } = useApp()
  const input = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(0)
  const [picking, setPicking] = useState(false)
  /** The picker's search words and how many matches it shows (60 more each time). */
  const [q, setQ] = useState('')
  const [limit, setLimit] = useState(60)
  const grid = useRef<HTMLDivElement>(null)
  const room = multiple ? Math.max(0, max - urls.length) : 1

  const add = (more: string[]) => {
    if (!more.length) return
    const next = (prev: string[]) => multiple ? [...prev, ...more].slice(0, max) : more.slice(-1)
    if (update) update(next)
    else onChange(next(urls))
    // A single picture is replaced, never silently: say so, with a way back.
    if (!multiple && urls.length) {
      const before = urls
      toast({ text: `${label} replaced.`, action: { label: 'Undo', run: () => (update ? update(() => before) : onChange(before)) } })
    }
  }

  const upload = async (files: File[]) => {
    if (!files.length) return
    const matching = files.filter(f => kind === 'any' || f.type.startsWith(`${kind}/`))
    const usable = matching.slice(0, room)
    if (matching.length > usable.length) toast({ text: room === 1 && !multiple ? `${label} takes one picture, so the first one was used.` : `Only ${usable.length} more fit here, so the rest were left out.` })
    if (!usable.length) { toast({ text: `That file isn’t ${kind === 'audio' ? 'audio' : `a${kind === 'image' ? 'n' : ''} ${kind}`}.`, tone: 'error' }); return }
    setUploading(n => n + usable.length)
    onBusy?.(usable.length)
    try {
      const done = await Promise.all(usable.map(f => api.upload(f).then(r => r.url)))
      add(done)
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'error' })
    } finally {
      setUploading(n => Math.max(0, n - usable.length))
      onBusy?.(-usable.length)
    }
  }

  /** A drop: a library item dragged from the feed, or files from the desktop. Anything else is ignored. */
  const drop = (data: DataTransfer) => {
    const url = data.getData('text/x-takeone-media')
    if (url) add([url])
    else if (data.files.length) upload([...data.files])
  }

  const all = jobs.flatMap(j => j.outputs.filter(o => kind === 'any' || o.kind === kind).map(o => ({ url: o.url, job: j })))
  // Every word must appear in the prompt or the model's name, so pictures past the newest 60 (of the creations the
  // studio has loaded) can be found.
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matching = words.length ? all.filter(({ job }) => { const t = `${job.prompt} ${job.modelTitle}`.toLowerCase(); return words.every(w => t.includes(w)) }) : all
  const library = matching.slice(0, limit)
  const canLibrary = all.length > 0 || (!!showCast && cast.length > 0)
  const closePicker = () => { setPicking(false); setQ(''); setLimit(60) }

  const ui = (
    <>
      <input ref={input} type="file" accept={ACCEPT[kind]} multiple={multiple} hidden onChange={e => { upload([...(e.target.files ?? [])]); e.target.value = '' }} />
      {picking && (
        <Dialog title={`Choose ${label.toLowerCase()}`} onClose={closePicker} className="wide">
          {showCast && cast.length > 0 && (
            <>
              <div className="pick-group">Characters</div>
              <div className="chips" style={{ marginBottom: '.6rem' }}>
                {cast.map(c => (
                  <button key={c.id} className="chip" onClick={() => { add(c.images); closePicker() }}>
                    <Icon name="user" width={14} height={14} />{c.name}<span className="faint">{c.images.length}</span>
                  </button>
                ))}
              </div>
            </>
          )}
          {all.length > 0 && (
            <input type="search" className="pick-search" placeholder="Search your library" value={q} onChange={e => { setQ(e.target.value); setLimit(60) }} aria-label="Search your library"
              // Escape clears the words first (the field's own behaviour); only an empty field lets it close the picker.
              onKeyDown={e => { if (e.key === 'Escape' && q) { e.preventDefault(); e.stopPropagation(); setQ(''); setLimit(60) } }} />
          )}
          <div className="pick-group" aria-live="polite">{words.length ? `${matching.length} found` : 'Recent'}</div>
          {all.length === 0 && <p>Nothing here yet. Your generated {kind === 'any' ? 'media' : `${kind}s`} will appear here.</p>}
          {all.length > 0 && matching.length === 0 && <p className="muted" role="status">Nothing matches “{q.trim()}”. Try other words.</p>}
          <div ref={grid} className="pick-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))' }}>
            {library.map(({ url, job }) => (
              <button key={url} className="pick" style={{ padding: 0, overflow: 'hidden', aspectRatio: '1' }} onClick={() => { add([url]); closePicker() }} aria-label={job.prompt || 'Library item'}>
                {kindOfUrl(url) === 'image' && <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
                {kindOfUrl(url) === 'video' && <video src={url} muted playsInline preload="metadata" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
                {kindOfUrl(url) === 'audio' && <span className="small muted" style={{ padding: '.8rem' }}>{job.prompt.slice(0, 60) || 'Audio'}</span>}
              </button>
            ))}
          </div>
          {matching.length > library.length && (
            <div className="pick-more">
              <button className="secondary" onClick={() => {
                // Focus moves to the first new picture, so it isn't lost when this button goes away.
                const from = library.length
                setLimit(n => n + 60)
                requestAnimationFrame(() => (grid.current?.children[from] as HTMLElement | undefined)?.focus())
              }}>Show more</button>
              <span className="small muted">{library.length} of {matching.length}</span>
            </div>
          )}
        </Dialog>
      )}
    </>
  )

  return { room, uploading, drop, openFile: () => input.current?.click(), openLibrary: () => setPicking(true), canLibrary, ui }
}

export function MediaSlot({ label, kind, urls, onChange, multiple = false, max = 8, hint, required, showCast }: {
  label: string; kind: Kind; urls: string[]; onChange: (urls: string[]) => void
  multiple?: boolean; max?: number; hint?: string; required?: boolean; showCast?: boolean
}) {
  const [over, setOver] = useState(false)
  const m = useMediaInput({ label, kind, urls, onChange, multiple, max, showCast })

  return (
    <div className="slot">
      <span className="group-title">{label}{required ? '' : <span className="faint">Optional</span>}</span>
      <div
        className={`drop${over ? ' over' : ''}`}
        onDragOver={e => { e.preventDefault(); setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={e => { e.preventDefault(); setOver(false); m.drop(e.dataTransfer) }}
      >
        {urls.map((u, i) => <MediaThumb key={u + i} url={u} onRemove={() => onChange(urls.filter((_, j) => j !== i))} />)}
        {Array.from({ length: m.uploading }, (_, i) => <div key={`up${i}`} className="thumb"><span className="busy"><span className="spinner" /></span></div>)}
        {m.room > 0 && (
          <button className="add" onClick={m.openFile} aria-label={`Add ${label.toLowerCase()}`}>
            <Icon name="plus" />
            Add
          </button>
        )}
        {urls.length === 0 && !m.uploading && (
          <span className="hint">
            {hint ?? 'Drop a file here.'}{' '}
            {m.canLibrary && <button onClick={m.openLibrary}>Choose from library</button>}
          </span>
        )}
        {urls.length > 0 && m.room > 0 && m.canLibrary && (
          <span className="hint"><button onClick={m.openLibrary}>From library</button></span>
        )}
      </div>
      {m.ui}
    </div>
  )
}

/** Whether a drag carries something a media slot can take (files, or a creation from the feed), not text. */
export const carriesMedia = (data: DataTransfer) => [...data.types].some(t => t === 'Files' || t === 'text/x-takeone-media')
