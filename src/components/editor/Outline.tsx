'use client'
import { useState } from 'react'
import { clipLength, projectLength, starts, timecode, type Project } from '@/lib/editor/model'
import { chapters, clockTime, type Marker } from '@/lib/editor/marks'
import { pieceName, type Piece } from '@/lib/editor/pieces'
import type { HistoryItem } from '@/lib/client/editor'
import { Icon } from '../Icon'

type Tab = 'markers' | 'clips' | 'top' | 'history'
const TAB_KEY = 'kinomend.editor.outline'
/** Rows drawn at once in a long list; a search narrows the rest. */
const ROWS = 150

/** "4.5 s" for a short video, "12:30" or "2:00:00" for a long one. */
export const lengthText = (t: number) => (t < 60 ? `${t.toFixed(1)} s` : clockTime(t))

/**
 * With nothing selected, the side panel is a map of the project: its markers (chapters), clips, pieces and
 * history, each a tap from going there. Long projects get a search, so hundreds of clips stay easy to find.
 */
export function Outline({ project, history, selectedMarker, onPickClip, onPickPiece, onPickMarker, onAddMarker, onSettings, onCopied }: {
  project: Project
  history: HistoryItem[]
  selectedMarker: string | null
  onPickClip: (id: string, t: number) => void
  onPickPiece: (k: Piece) => void
  onPickMarker: (m: Marker) => void
  onAddMarker: () => void
  onSettings: () => void
  /** Says what was copied (or why it couldn't be). */
  onCopied: (text: string, ok: boolean) => void
}) {
  const total = projectLength(project)
  const markers = project.markers ?? []
  const pieces = project.pieces ?? []
  const tabs: { id: Tab; label: string; n?: number }[] = [
    { id: 'markers', label: 'Markers', n: markers.length },
    { id: 'clips', label: 'Clips', n: project.clips.length },
    ...(pieces.length ? [{ id: 'top' as Tab, label: 'On top', n: pieces.length }] : []),
    { id: 'history', label: 'History' },
  ]
  const [tab, setTabRaw] = useState<Tab>(() => {
    try { const t = localStorage.getItem(TAB_KEY) as Tab | null; return t && ['markers', 'clips', 'top', 'history'].includes(t) ? t : 'markers' } catch { return 'markers' }
  })
  const shown = tabs.some(t => t.id === tab) ? tab : 'markers'
  const setTab = (t: Tab) => { setTabRaw(t); try { localStorage.setItem(TAB_KEY, t) } catch { /* private mode */ } }
  const { width, height, fps } = project.canvas

  return (
    <div className="ed-panel ed-outline">
      <div className="ed-facts">
        <div><span className="tiny faint">Length</span><strong className="num">{lengthText(total)}</strong></div>
        <div><span className="tiny faint">Clips</span><strong className="num">{project.clips.length}</strong></div>
        <div><span className="tiny faint">Markers</span><strong className="num">{markers.length}</strong></div>
      </div>
      <button className="ed-frame-button" onClick={onSettings} title="Size, frame rate, background and brand">
        <Icon name="settings" /><span className="num">{width} × {height}, {fps} fps</span><Icon name="chevron" />
      </button>
      <div className="segmented ed-tabs" role="tablist" aria-label="Project outline">
        {tabs.map(t => (
          <button key={t.id} role="tab" id={`ed-tab-${t.id}`} aria-controls="ed-tabpanel" aria-selected={shown === t.id} onClick={() => setTab(t.id)}>
            {t.label}{t.n ? <span className="ed-tab-n num">{t.n > 999 ? '999+' : t.n}</span> : null}
          </button>
        ))}
      </div>
      <div id="ed-tabpanel" role="tabpanel" aria-labelledby={`ed-tab-${shown}`} className="ed-tabpanel">
        {shown === 'markers' && <MarkerList project={project} selected={selectedMarker} onPick={onPickMarker} onAdd={onAddMarker} onCopied={onCopied} />}
        {shown === 'clips' && <ClipList project={project} onPick={onPickClip} />}
        {shown === 'top' && (
          <ol className="ed-rows">
            {[...pieces].reverse().map(k => (
              <li key={k.id}>
                <button onClick={() => onPickPiece(k)}>
                  <span className="num faint">{timecode(k.start, fps)}</span>
                  <span className="name">{pieceName(k)}</span>
                  {k.locked && <Icon name="lock" />}
                  <span className="num faint">{lengthText(k.length)}</span>
                </button>
              </li>
            ))}
          </ol>
        )}
        {shown === 'history' && (history.length
          ? <ol className="ed-history">
              {history.slice(-30).reverse().map(h => (
                <li key={h.at + h.label}>
                  <span>{h.label}</span>
                  <span className={`tiny ${h.author === 'claude' ? 'ed-by-claude' : 'faint'}`}>{h.author === 'claude' ? 'Claude' : 'You'}</span>
                </li>
              ))}
            </ol>
          : <p className="tiny faint ed-list-empty">Every change you make shows here, and Undo walks back through it.</p>)}
      </div>
    </div>
  )
}

function MarkerList({ project, selected, onPick, onAdd, onCopied }: {
  project: Project; selected: string | null; onPick: (m: Marker) => void; onAdd: () => void; onCopied: (text: string, ok: boolean) => void
}) {
  const markers = project.markers ?? []
  const fps = project.canvas.fps
  const copy = async () => {
    const ch = chapters(markers, projectLength(project))
    try {
      await navigator.clipboard.writeText(ch.text)
      onCopied(ch.problem ? `Chapters copied. ${ch.problem}` : 'Chapters copied. Paste them into the video’s description.', true)
    } catch {
      onCopied('Couldn’t copy. Allow the clipboard for this page and try again.', false)
    }
  }
  if (!markers.length) {
    return (
      <div className="ed-list-empty">
        <p className="tiny faint">Mark the moments that matter: chapters, a beat to hit, a note to come back to. Press M while it plays.</p>
        <button className="secondary" onClick={onAdd}><Icon name="flag" />Add a marker here</button>
      </div>
    )
  }
  return (
    <>
      <ol className="ed-rows">
        {markers.map(m => (
          <li key={m.id}>
            <button onClick={() => onPick(m)} aria-current={m.id === selected ? 'true' : undefined}>
              <span className={`ed-dot ${m.color}`} aria-hidden="true" />
              <span className="name">{m.name}</span>
              <span className="num faint">{timecode(m.t, fps)}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="ed-panel-row">
        <button className="secondary" onClick={onAdd}><Icon name="flag" />Add here</button>
        <button className="secondary" onClick={copy} title="Copy the markers as chapters for a video page"><Icon name="copy" />Copy chapters</button>
      </div>
    </>
  )
}

function ClipList({ project, onPick }: { project: Project; onPick: (id: string, t: number) => void }) {
  const [q, setQ] = useState('')
  const at = starts(project)
  const fps = project.canvas.fps
  const needle = q.trim().toLowerCase()
  const rows = project.clips.map((c, i) => ({ c, i, t: at[i] })).filter(r => !needle || r.c.source.title.toLowerCase().includes(needle) || String(r.i + 1) === needle)
  if (!project.clips.length) return <p className="tiny faint ed-list-empty">The main video is empty. Add a video or picture to start.</p>
  return (
    <>
      {project.clips.length > 8 && (
        <label className="ed-search">
          <Icon name="search" />
          <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Find a clip by name or number" aria-label="Find a clip" />
        </label>
      )}
      <ol className="ed-rows">
        {rows.slice(0, ROWS).map(({ c, i, t }) => (
          <li key={c.id}>
            <button onClick={() => onPick(c.id, t)}>
              <span className="num faint">{i + 1}</span>
              <span className="name">{c.source.title}</span>
              <span className="num faint">{timecode(t, fps)}</span>
              <span className="num faint ed-row-len">{lengthText(clipLength(c))}</span>
            </button>
          </li>
        ))}
      </ol>
      {rows.length > ROWS && <p className="tiny faint">Showing {ROWS} of {rows.length}. Search to find the others.</p>}
      {!rows.length && <p className="tiny faint">No clip matches “{q.trim()}”.</p>}
    </>
  )
}
