'use client'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useSyncExternalStore } from 'react'
import { useApp } from '../AppState'
import { DOCK_QUERY } from './useAddToEditor'
import { Workspace } from './Workspace'

const subscribe = (fn: () => void) => { const m = window.matchMedia(DOCK_QUERY); m.addEventListener('change', fn); return () => m.removeEventListener('change', fn) }

/** The editor as a side panel next to whatever studio you're in, one tap from full screen. */
export function EditorDock() {
  const { dock, setDock } = useApp()
  const pathname = usePathname()
  const router = useRouter()
  const wide = useSyncExternalStore(subscribe, () => window.matchMedia(DOCK_QUERY).matches, () => false)
  const open = !!dock && wide && !pathname.startsWith('/editor')

  useEffect(() => {
    document.documentElement.classList.toggle('ed-docked', open)
    return () => document.documentElement.classList.remove('ed-docked')
  }, [open])

  if (!open) return null
  return (
    <aside className="ed-dock" aria-label="Editor">
      <Workspace
        key={dock}
        projectId={dock}
        mode="dock"
        onFull={() => { try { sessionStorage.setItem('kinomend.editor.from', pathname) } catch { /* private mode */ } setDock(null); router.push(`/editor?p=${dock}`) }}
        onClose={() => setDock(null)}
        onOpen={next => setDock(next)}
      />
    </aside>
  )
}
