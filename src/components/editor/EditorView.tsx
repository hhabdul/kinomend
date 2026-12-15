'use client'
import { useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'
import { editorApi, lastProject, type ProjectSummary } from '@/lib/client/editor'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { AddMediaDialog } from './AddMediaDialog'
import { canDock } from './useAddToEditor'
import { Workspace } from './Workspace'

/** /editor: your projects, or one project full screen (?p=<id>). */
export function EditorView() {
  const params = useSearchParams()
  const router = useRouter()
  const { setDock } = useApp()
  const id = params.get('p')
  if (id && /^p[a-z0-9]{6,30}$/.test(id)) {
    return (
      <Workspace
        key={id}
        projectId={id}
        mode="page"
        onBack={() => router.push('/editor')}
        onOpen={next => router.push(`/editor?p=${next}`)}
        onDock={() => {
          let from = '/video'
          try { from = sessionStorage.getItem('kinomend.editor.from') || from } catch { /* private mode */ }
          if (canDock()) setDock(id)
          router.push(from)
        }}
      />
    )
  }
  return <ProjectList />
}

const ago = (t: number) => {
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 60) return 'Edited just now'
  if (s < 3600) return `Edited ${Math.round(s / 60)} min ago`
  if (s < 86400) return `Edited ${Math.round(s / 3600)} h ago`
  return `Edited ${new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
}

function ProjectList() {
  const router = useRouter()
  const { toast } = useApp()
  const [list, setList] = useState<ProjectSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<ProjectSummary | null>(null)

  const load = useCallback(() => editorApi.list().then(l => { setList(l); setError(null) }).catch(e => setError((e as Error).message)), [])
  useEffect(() => { let alive = true; editorApi.list().then(l => { if (alive) setList(l) }).catch(e => { if (alive) setError((e as Error).message) }); return () => { alive = false } }, [])

  const open = (id: string) => router.push(`/editor?p=${id}`)
  const create = async (refs: string[]) => {
    setPicking(false)
    setCreating(true)
    try { const p = await editorApi.create(refs); lastProject.set(p.id); open(p.id) } catch (e) { toast({ text: (e as Error).message, tone: 'error' }); setCreating(false) }
  }
  const trash = async (p: ProjectSummary, trashed: boolean) => {
    try {
      await editorApi.trash(p.id, trashed)
      await load()
      if (trashed) toast({ text: `Moved ${p.name} to the trash`, action: { label: 'Undo', run: () => { trash(p, false) } } })
    } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) }
  }
  const destroy = async (p: ProjectSummary) => {
    setDeleting(null)
    try { await editorApi.remove(p.id); if (lastProject.get() === p.id) lastProject.set(null); await load() } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) }
  }

  const live = list?.filter(p => !p.trashedAt) ?? []
  const trashed = list?.filter(p => p.trashedAt) ?? []

  return (
    <div className="page ed-home">
      <div className="ed-home-head">
        <div>
          <h1>Editor</h1>
          <p>Cut, trim and join your videos, down to a single frame.</p>
        </div>
        {!(list && !live.length) && <button className="primary large" onClick={() => setPicking(true)} disabled={creating || !list}>{creating ? <span className="spinner" /> : <Icon name="plus" />}New project</button>}
      </div>

      {error && <div className="ed-missing"><p>{error}</p><button className="secondary" onClick={load}>Try again</button></div>}
      {!list && !error && <div className="ed-cards" aria-busy="true">{[0, 1, 2].map(i => <div key={i} className="ed-card skeleton" />)}</div>}
      {list && !live.length && (
        <div className="ed-empty">
          <div className="ed-empty-art" aria-hidden="true"><span /><span /><span /></div>
          <h2>Make your first edit</h2>
          <p>Pick a video from your library. Then cut out what you don’t want, join clips and export one finished video.</p>
          <button className="primary large" onClick={() => setPicking(true)} disabled={creating}>{creating ? <span className="spinner" /> : <Icon name="plus" />}New project</button>
        </div>
      )}
      {live.length > 0 && (
        <div className="ed-cards">
          {live.map(p => (
            <div key={p.id} className="ed-card">
              <button className="ed-card-open" onClick={() => open(p.id)} aria-label={`Open ${p.name}`}>
                <span className="ed-card-art" style={p.poster ? { backgroundImage: `url("${p.poster}")` } : undefined}>{!p.poster && <Icon name="film" />}</span>
              </button>
              <div className="ed-card-meta">
                <div>
                  <strong>{p.name}</strong>
                  <span className="tiny faint num">{p.length.toFixed(1)} s, {p.clips} {p.clips === 1 ? 'clip' : 'clips'}. {ago(p.updatedAt)}</span>
                </div>
                <button className="icon-button" onClick={() => trash(p, true)} aria-label={`Move ${p.name} to the trash`} title="Move to trash"><Icon name="trash" /></button>
              </div>
            </div>
          ))}
        </div>
      )}
      {trashed.length > 0 && (
        <details className="ed-trash">
          <summary>Trash <span className="faint num">{trashed.length}</span></summary>
          <ul>
            {trashed.map(p => (
              <li key={p.id}>
                <span>{p.name}</span>
                <span className="ed-trash-actions">
                  <button className="quiet" onClick={() => trash(p, false)}>Restore</button>
                  <button className="danger" onClick={() => setDeleting(p)}>Delete</button>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {picking && <AddMediaDialog first where="lane" onClose={() => setPicking(false)} onPick={ref => create([ref])} />}
      {deleting && (
        <Dialog title={`Delete ${deleting.name}?`} onClose={() => setDeleting(null)}>
          <p>The project and its history go for good. The videos it used stay in your library.</p>
          <div className="dialog-actions">
            <button className="secondary" onClick={() => setDeleting(null)}>Keep it</button>
            <button className="primary" style={{ background: 'var(--danger)', color: '#fff' }} onClick={() => destroy(deleting)}>Delete project</button>
          </div>
        </Dialog>
      )}
    </div>
  )
}

