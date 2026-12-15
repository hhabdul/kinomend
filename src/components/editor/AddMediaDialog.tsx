'use client'
import { useMemo, useState } from 'react'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'

type Item = { ref: string; url: string; kind: 'video' | 'image'; title: string }

export type AddWhere = 'top' | 'lane'

/**
 * Pick a video or image from the library: on top as a piece you can move anywhere, or into the main
 * video lane. `replacing` names a piece whose file is being swapped, and `first` starts a new project with it in the
 * main video; neither has a choice of where.
 */
export function AddMediaDialog({ onClose, onPick, where: initial = 'top', replacing, first = false }: { onClose: () => void; onPick: (ref: string, where: AddWhere) => void; where?: AddWhere; replacing?: string; first?: boolean }) {
  const { jobs } = useApp()
  const [kind, setKind] = useState<'video' | 'image'>('video')
  const [where, setWhere] = useState<AddWhere>(initial)
  const [limit, setLimit] = useState(48)
  const all = useMemo(() => jobs
    .filter(j => j.status === 'done' && !j.trashedAt)
    .flatMap(j => j.outputs.map((o, i) => ({ o, i, j })))
    .filter(({ o }) => o.kind === 'video' || o.kind === 'image')
    .map(({ o, i, j }): Item => ({ ref: `job:${j.id}#${i + 1}`, url: o.url, kind: o.kind as Item['kind'], title: j.modelTitle })), [jobs])
  const counts = { video: all.filter(x => x.kind === 'video').length, image: all.filter(x => x.kind === 'image').length }
  const items = all.filter(x => x.kind === kind)
  return (
    <Dialog title={replacing ? `Replace ${replacing}` : first ? 'Start with a video or picture' : 'Add'} onClose={onClose} className="wide">
      {!replacing && !first && (
        <div className="ed-where" role="radiogroup" aria-label="Where it goes">
          <button role="radio" aria-checked={where === 'top'} onClick={() => setWhere('top')}>
            <strong>On top, anywhere</strong><span className="tiny faint">A piece you can move, resize, turn and animate over everything.</span>
          </button>
          <button role="radio" aria-checked={where === 'lane'} onClick={() => setWhere('lane')}>
            <strong>In the main video</strong><span className="tiny faint">Plays full frame, one clip after another.</span>
          </button>
        </div>
      )}
      {replacing && <p className="tiny faint" style={{ marginTop: '.2rem' }}>It keeps its place, size, shape and motion.</p>}
      <div className="segmented" role="tablist" aria-label="Kind" style={{ margin: '.4rem 0 1rem' }}>
        <button role="tab" aria-selected={kind === 'video'} onClick={() => setKind('video')}>Videos <span className="faint num">{counts.video}</span></button>
        <button role="tab" aria-selected={kind === 'image'} onClick={() => setKind('image')}>Images <span className="faint num">{counts.image}</span></button>
      </div>
      {items.length ? (
        <div className="ed-pick-grid">
          {items.slice(0, limit).map(x => (
            <button key={x.ref} className="ed-pick" onClick={() => onPick(x.ref, where)} aria-label={`${replacing ? 'Use' : 'Add'} ${x.title}`}>
              {x.kind === 'video'
                ? <video src={`${x.url}#t=0.1`} muted playsInline preload="metadata" onMouseEnter={e => e.currentTarget.play().catch(() => {})} onMouseLeave={e => e.currentTarget.pause()} />
                : <img src={x.url} alt="" loading="lazy" />}
              <span className="ed-pick-name">{x.title}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="ed-empty-note">No {kind === 'video' ? 'videos' : 'images'} in your library yet. Make one in the {kind === 'video' ? 'Video' : 'Image'} studio, then add it here.</p>
      )}
      {items.length > limit && <div className="center-actions"><button className="secondary" onClick={() => setLimit(l => l + 48)}>Show more</button></div>}
    </Dialog>
  )
}
