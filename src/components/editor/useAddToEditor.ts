'use client'
import { useRouter } from 'next/navigation'
import { useCallback } from 'react'
import { editorApi, lastProject } from '@/lib/client/editor'
import { useApp } from '../AppState'

/** Wide enough for the editor to sit beside a studio. */
export const DOCK_QUERY = '(min-width: 1100px)'
export const canDock = () => typeof window !== 'undefined' && window.matchMedia(DOCK_QUERY).matches

/**
 * "Add to editor": puts a library video or image at the end of the project you used last (or a new
 * one), then shows it: beside the studio on a wide screen, full screen on a phone.
 */
export function useAddToEditor() {
  const { toast, setDock, setViewer } = useApp()
  const router = useRouter()
  return useCallback(async (ref: string) => {
    try {
      let id = lastProject.get()
      let name = ''
      let fresh = false
      let at: number | undefined
      if (id) {
        const v = await editorApi.get(id).catch(() => null)
        if (!v || v.trashedAt) id = null
        else {
          const after = await editorApi.edit(id, [{ type: 'add', ref }])
          name = after.project.name
          at = after.undo.at(-1)?.at
        }
      }
      if (!id) {
        const p = await editorApi.create([ref])
        id = p.id
        name = p.name
        fresh = true
      }
      lastProject.set(id)
      setViewer(null)
      const target = id
      if (canDock()) setDock(target)
      else router.push(`/editor?p=${target}`)
      toast(fresh
        ? { text: `Started a new project: ${name}` }
        : { text: `Added to ${name}`, action: { label: 'Undo', run: () => { editorApi.history(target, 'undo', at).catch(e => toast({ text: (e as Error).message, tone: 'error' })) } } })
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'error' })
    }
  }, [toast, setDock, setViewer, router])
}
