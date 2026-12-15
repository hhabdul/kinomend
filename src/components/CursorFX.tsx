'use client'
import { useEffect } from 'react'
import { motionAllowed, usePrefs } from '@/lib/client/prefs'

const INTERACTIVE = 'button, a, [role="tab"], select, summary, label, [data-cursor]'
const TEXT = 'input, textarea, [contenteditable="true"]'

/**
 * Mouse and trackpad only (never touch), off under reduced motion, switchable in Settings:
 * a ring that swells over controls, [data-magnetic] buttons that lean toward the pointer,
 * and [data-tilt] cards that tilt (≤ 11°) with a soft glare. The loop sleeps when still.
 */
export function CursorFX() {
  const { cursorEffects } = usePrefs()
  useEffect(() => {
    if (!cursorEffects || !motionAllowed() || !window.matchMedia('(pointer: fine)').matches) return
    const root = document.documentElement
    root.classList.add('fx-cursor')
    const dot = el('cursor-dot'), ring = el('cursor-ring')
    for (const n of [dot, ring]) n.style.transform = 'translate3d(-200px, -200px, 0)'
    document.body.append(ring, dot)
    let x = -100, y = -100, rx = x, ry = y, frame = 0
    let magnet: HTMLElement | null = null, tilt: HTMLElement | null = null

    const loop = () => {
      frame = 0
      rx += (x - rx) * 0.22; ry += (y - ry) * 0.22
      dot.style.transform = `translate3d(${x}px, ${y}px, 0)`
      ring.style.transform = `translate3d(${rx}px, ${ry}px, 0)`
      if (Math.abs(x - rx) > 0.3 || Math.abs(y - ry) > 0.3) frame = requestAnimationFrame(loop)
    }
    const wake = () => { if (!frame) frame = requestAnimationFrame(loop) }
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return
      x = e.clientX; y = e.clientY
      const target = e.target as Element
      const overText = !!target.closest?.(TEXT)
      ring.classList.toggle('active', !!target.closest?.(INTERACTIVE) && !overText)
      root.classList.toggle('fx-text', overText)
      const nextMagnet = target.closest?.('[data-magnetic]') as HTMLElement | null
      if (magnet && magnet !== nextMagnet) magnet.style.translate = ''
      magnet = nextMagnet
      if (magnet) {
        const r = magnet.getBoundingClientRect()
        const dx = clamp((x - (r.left + r.width / 2)) * 0.2, 7), dy = clamp((y - (r.top + r.height / 2)) * 0.26, 5)
        magnet.style.translate = `${dx}px ${dy}px`
      }
      const nextTilt = target.closest?.('[data-tilt]') as HTMLElement | null
      if (tilt && tilt !== nextTilt) resetTilt(tilt)
      tilt = nextTilt
      if (tilt) {
        const r = tilt.getBoundingClientRect()
        if (r.width > 0 && r.height > 0) {
          const px = (x - r.left) / r.width, py = (y - r.top) / r.height
          tilt.style.setProperty('--rx', `${((0.5 - py) * 8).toFixed(2)}deg`)
          tilt.style.setProperty('--ry', `${((px - 0.5) * 10).toFixed(2)}deg`)
          tilt.style.setProperty('--gx', `${(px * 100).toFixed(1)}%`)
          tilt.style.setProperty('--gy', `${(py * 100).toFixed(1)}%`)
          tilt.classList.add('tilting')
        }
      }
      wake()
    }
    const onDown = () => ring.classList.add('pressed')
    const onUp = () => ring.classList.remove('pressed')
    const onLeave = () => { x = y = -100; if (magnet) magnet.style.translate = ''; if (tilt) resetTilt(tilt); wake() }
    window.addEventListener('pointermove', onMove, { passive: true })
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('pointerup', onUp)
    document.documentElement.addEventListener('pointerleave', onLeave)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerdown', onDown); window.removeEventListener('pointerup', onUp)
      document.documentElement.removeEventListener('pointerleave', onLeave)
      root.classList.remove('fx-cursor', 'fx-text')
      ring.remove(); dot.remove()
      if (magnet) magnet.style.translate = ''
      if (tilt) resetTilt(tilt)
    }
  }, [cursorEffects])
  return null
}

function el(className: string) { const n = document.createElement('div'); n.className = className; n.setAttribute('aria-hidden', 'true'); return n }
function clamp(v: number, m: number) { return Math.max(-m, Math.min(m, v)) }
function resetTilt(n: HTMLElement) { n.classList.remove('tilting'); n.style.setProperty('--rx', '0deg'); n.style.setProperty('--ry', '0deg') }
