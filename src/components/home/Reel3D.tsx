import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useMotionAllowed, usePrefs } from '@/lib/client/prefs'
import type { ReelItem } from './reelScene'
import { StudioCanvas } from './StudioCanvas'
import { STUDIO_LABEL } from './studioArt'

let webgl: boolean | undefined
function webglAvailable(): boolean {
  if (webgl === undefined) {
    try {
      const gl = document.createElement('canvas').getContext('webgl2')
      webgl = !!gl
      gl?.getExtension('WEBGL_lose_context')?.loseContext()
    } catch { webgl = false }
  }
  return webgl
}
const noop = () => () => {}

/**
 * The screening room, lazy-loaded. Without WebGL (or with 3D turned off) it shows the same work as a
 * still row of frames, each one a button that opens it.
 */
/** Whether the reel shows as still frames (no WebGL, or 3D turned off). */
export function useReelStill() {
  const { scenes3d } = usePrefs()
  const hasWebgl = useSyncExternalStore(noop, webglAvailable, () => true)
  return !hasWebgl || !scenes3d
}

export function Reel3D({ items, onOpen }: { items: ReelItem[]; onOpen: (index: number) => void }) {
  const host = useRef<HTMLDivElement>(null)
  const animate = useMotionAllowed()
  const noReel = useReelStill()
  const [failed, setFailed] = useState(false)
  const [generation, setGeneration] = useState(0)
  const still = failed || noReel
  const key = items.map(i => (i.kind === 'studio' ? `studio:${i.studio}` : i.url)).join('|')
  const open = useRef(onOpen)
  const list = useRef(items)
  useEffect(() => { open.current = onOpen; list.current = items }, [onOpen, items])

  useEffect(() => {
    if (still || !host.current) return
    let dispose: (() => void) | undefined
    let cancelled = false
    import('./reelScene')
      .then(({ mountReelScene }) => {
        if (cancelled || !host.current) return
        const el = host.current
        const progress = () => {
          const r = el.getBoundingClientRect()
          if (r.height <= 0) return 0
          const p = -r.top / (r.height * 0.9)
          return Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0
        }
        dispose = mountReelScene(el, { items: list.current, animate, progress, onOpen: i => open.current(i), onContextLost: () => setGeneration(g => g + 1) })
      })
      .catch(() => setFailed(true))
    return () => { cancelled = true; dispose?.() }
    // Rebuilt when the files change (`key`), not when a new array lists the same files.
  }, [still, animate, key, generation])

  if (still) {
    return (
      <div className="reel-still">
        {items.map((it, i) => (
          <button key={it.kind === 'studio' ? it.studio : it.url} className="reel-frame" onClick={() => onOpen(i)} aria-label={it.kind === 'studio' ? `Open ${STUDIO_LABEL[it.studio]}` : 'Open this creation'}>
            {it.kind === 'studio' ? <StudioCanvas id={it.studio} label /> : it.kind === 'video' ? <video src={it.url} muted playsInline preload="metadata" /> : <img src={it.url} alt="" />}
          </button>
        ))}
      </div>
    )
  }
  return <div className="reel-stage" ref={host} aria-hidden="true" />
}
