'use client'
import { useEffect, useState } from 'react'
import { projectLength, type Project } from '@/lib/editor/model'
import { editorApi, formatBytes, type RenderState } from '@/lib/client/editor'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { useComputer } from '../Computer'

/** Exports the timeline to one MP4 in the library, with real progress from the encoder. */
export function ExportDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const { here } = useComputer()
  const { upsertJob, setViewer } = useApp()
  const [render, setRender] = useState<RenderState | null>(null)
  const [free, setFree] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const total = projectLength(project)
  const { width: W, height: H, fps } = project.canvas
  // About what an H.264 file at this quality takes.
  const estimate = total * W * H * fps * 0.075 / 8

  useEffect(() => {
    let alive = true
    editorApi.renderStatus(project.id).then(s => {
      if (!alive) return
      setFree(s.freeBytes)
      if (s.render?.state === 'running') setRender(s.render)
    }).catch(() => {})
    return () => { alive = false }
  }, [project.id])

  const running = render?.state === 'running'
  useEffect(() => {
    if (!running) return
    const id = setInterval(async () => {
      setNow(Date.now())
      try {
        const s = await editorApi.renderStatus(project.id)
        if (!s.render) return
        setRender(s.render)
        if (s.render.state === 'done' && s.render.job) upsertJob(s.render.job)
        if (s.render.state === 'failed') setError(s.render.error ?? 'The export didn’t finish.')
      } catch { /* next tick */ }
    }, 400)
    return () => clearInterval(id)
  }, [running, project.id, upsertJob])

  const start = async () => {
    setError(null)
    try { setRender(await editorApi.render(project.id)); setNow(Date.now()) } catch (e) { setError((e as Error).message) }
  }

  const done = render?.state === 'done' && render.job
  const stale = done && render.version !== project.version
  const elapsed = render ? Math.max(0, Math.round((now - render.startedAt) / 1000)) : 0
  const low = free !== null && free < estimate * 2 + 500e6

  return (
    <Dialog title={done ? 'Your video is ready' : 'Export video'} onClose={onClose}>
      <div className="ed-export-facts num">
        <div><span className="tiny faint">Length</span><strong>{total.toFixed(1)} s</strong></div>
        <div><span className="tiny faint">Size</span><strong>{W} × {H}</strong></div>
        <div><span className="tiny faint">Frame rate</span><strong>{fps} fps</strong></div>
      </div>
      {running && (
        <div className="ed-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(render.progress * 100)} aria-label="Export progress">
          <span style={{ transform: `scaleX(${Math.max(0.02, render.progress)})` }} />
          <p className="small num">{Math.round(render.progress * 100)}%<span className="faint">&nbsp;&nbsp;{elapsed} s</span></p>
        </div>
      )}
      {done && <p className="small" style={{ marginTop: '1rem' }}>Saved to your library as an MP4 that plays everywhere.{project.wall ? ' Open it for the LED-safe export.' : ''}{stale ? ' You’ve edited since, so export again to include those changes.' : ''}</p>}
      {!render && !error && <p className="small" style={{ marginTop: '1rem' }}>Makes one MP4 in your library. About {formatBytes(estimate)}.</p>}
      {low && !done && <p className="small" style={{ marginTop: '.6rem', color: 'var(--warn)' }}>Only {formatBytes(free!)} free on {here}. Free up space if the export stops.</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        {done ? <>
          {stale && <button className="secondary" onClick={start}>Export again</button>}
          <button className="primary" onClick={() => { const job = render.job!; onClose(); setViewer({ job, index: 0 }) }}>Open video</button>
        </> : <>
          <button className="secondary" onClick={onClose}>{running ? 'Keep going in the background' : 'Cancel'}</button>
          {!running && <button className="primary" onClick={start}>{error ? 'Try again' : 'Export'}</button>}
        </>}
      </div>
    </Dialog>
  )
}
