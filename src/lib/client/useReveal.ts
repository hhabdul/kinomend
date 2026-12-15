'use client'
import { useEffect, type RefObject } from 'react'
import { motionAllowed } from './prefs'

/**
 * Scroll reveals for everything marked `data-reveal` inside `root`, including elements that
 * render later. Each gets `.in` once, when first seen; `--i` staggers siblings. Without
 * IntersectionObserver, or with reduced motion, everything shows immediately.
 */
export function useReveal(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const host = root.current
    if (!host) return
    const showAll = () => host.querySelectorAll('[data-reveal]').forEach(el => el.classList.add('in'))
    if (!motionAllowed() || typeof IntersectionObserver === 'undefined') {
      showAll()
      const mo = new MutationObserver(showAll)
      mo.observe(host, { childList: true, subtree: true })
      return () => mo.disconnect()
    }
    host.classList.add('reveals')
    const io = new IntersectionObserver(entries => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target) }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 })
    const watch = () => host.querySelectorAll('[data-reveal]:not(.in)').forEach(el => io.observe(el))
    watch()
    const mo = new MutationObserver(watch)
    mo.observe(host, { childList: true, subtree: true })
    return () => { io.disconnect(); mo.disconnect() }
  }, [root])
}
