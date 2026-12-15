'use client'
import { useRouter } from 'next/navigation'
import { useEffect, useEffectEvent } from 'react'
import { api } from '@/lib/client/api'
import { emitChat, emitReconnect, type ChatEvent } from '@/lib/client/directorEvents'
import type { Job, Mode, UiCommand } from '@/lib/types'
import { useApp } from '../AppState'
import { DOCK_QUERY } from '../editor/useAddToEditor'
import { isStudioPath } from './Prose'

const MODES: Mode[] = ['image', 'video', 'edit', 'audio']
const isMode = (m: unknown): m is Mode => MODES.includes(m as Mode)
/** Whether this page has had a live connection before: any later one may have missed updates. */
let connectedBefore = false
const parse = <T,>(e: Event): T | null => { try { return JSON.parse((e as MessageEvent<string>).data) as T } catch { console.warn('[director] skipped an unreadable event'); return null } }

/**
 * The live line between the Director and this window: chat updates for the panel, and the things
 * the Director asks the window to do (open a result, go to a page, fill a studio in, open an edit).
 * Mounted once, it connects only while a ChatGPT plan is signed in.
 */
export function DirectorLink() {
  const { codex, setViewer, setHandoff, setDock, toast, upsertJob } = useApp()
  const router = useRouter()
  const signedIn = !!codex?.signedIn
  // Reads the newest app functions without reconnecting when they change.
  const run = useEffectEvent((cmd: UiCommand) => {
    switch (cmd.type) {
      case 'navigate': if (isStudioPath(cmd.path)) router.push(cmd.path); return
      case 'toast': toast({ text: cmd.text.slice(0, 240) }); return
      case 'open':
        api.job(cmd.jobId)
          .then((job: Job) => { upsertJob(job); setViewer({ job, index: 0 }) })
          .catch(() => toast({ text: 'The Director tried to open a result that isn’t in the library.', tone: 'error' }))
        return
      case 'prefill': {
        if (!isMode(cmd.mode)) return
        setHandoff({ id: Date.now(), mode: cmd.mode, endpoint: cmd.endpoint, prompt: cmd.prompt, media: cmd.media?.map(url => ({ url })) })
        router.push(`/${cmd.mode}`)
        return
      }
      case 'editor':
        if (window.matchMedia(DOCK_QUERY).matches) setDock(cmd.projectId)
        else router.push(`/editor?p=${encodeURIComponent(cmd.projectId)}`)
        return
    }
  })

  useEffect(() => {
    if (!signedIn) return
    let es: EventSource | null = null
    let retry: ReturnType<typeof setTimeout> | undefined
    let wait = 1000
    const connect = () => {
      es = new EventSource('/api/codex/events')
      // Any connection after the first may have missed updates: the panel reloads its chat.
      es.addEventListener('open', () => { wait = 1000; if (connectedBefore) emitReconnect(); connectedBefore = true })
      es.addEventListener('chat', e => { const ev = parse<ChatEvent>(e); if (ev) emitChat(ev) })
      es.addEventListener('ui', e => { const cmd = parse<UiCommand>(e); if (cmd) run(cmd) })
      // EventSource retries a dropped line by itself, but gives up for good after an error reply: start over then.
      es.addEventListener('error', () => {
        if (es?.readyState !== EventSource.CLOSED) return
        es.close()
        retry = setTimeout(connect, wait)
        wait = Math.min(wait * 2, 30_000)
      })
    }
    connect()
    return () => { clearTimeout(retry); es?.close() }
  }, [signedIn])

  return null
}
