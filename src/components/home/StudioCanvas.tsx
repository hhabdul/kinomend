import { useEffect, useRef } from 'react'
import { useMotionAllowed } from '@/lib/client/prefs'
import { drawStudio, type StudioId } from './studioArt'

/** A studio's moving picture. Plays only while on screen; one still frame under reduced motion. */
export function StudioCanvas({ id, label = false }: { id: StudioId; label?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const motion = useMotionAllowed()
  useEffect(() => {
    const c = ref.current
    const g = c?.getContext('2d')
    if (!c || !g) return
    let raf = 0
    let on = false
    const size = () => {
      const r = c.getBoundingClientRect()
      const k = Math.min(2, window.devicePixelRatio || 1)
      c.width = Math.max(1, Math.round(r.width * k))
      c.height = Math.max(1, Math.round(r.height * k))
    }
    const frame = (now: number) => {
      drawStudio(g, id, c.width, c.height, now / 1000, label)
      raf = on && motion ? requestAnimationFrame(frame) : 0
    }
    size()
    frame(2000)
    const io = new IntersectionObserver(([e]) => {
      on = e.isIntersecting
      if (on && motion && !raf) raf = requestAnimationFrame(frame)
    })
    io.observe(c)
    // Redraw once at the new size; the running loop (if any) carries on by itself.
    const ro = new ResizeObserver(() => { size(); drawStudio(g, id, c.width, c.height, (raf ? performance.now() : 2000) / 1000, label) })
    ro.observe(c)
    return () => { on = false; cancelAnimationFrame(raf); io.disconnect(); ro.disconnect() }
  }, [id, label, motion])
  return <canvas ref={ref} className="studio-canvas" aria-hidden="true" />
}
