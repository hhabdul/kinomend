'use client'
import { useRouter } from 'next/navigation'
import { useCallback } from 'react'
import { api } from '@/lib/client/api'
import { copyText } from '@/lib/client/clipboard'
import type { Job, Output } from '@/lib/types'
import { useApp, type Handoff } from '../AppState'
import { useComputer } from '../Computer'

/** Everything you can do with a finished creation, in one place so names stay consistent. */
export function useJobActions() {
  const { upsertJob, dropJob, toast, setHandoff, reloadCast, setViewer } = useApp()
  const { os } = useComputer()
  const router = useRouter()

  const favorite = useCallback(async (job: Job) => {
    const next = await api.patchJob(job.id, { favorite: !job.favorite })
    upsertJob(next)
  }, [upsertJob])

  const trash = useCallback(async (job: Job) => {
    await api.patchJob(job.id, { trashed: true })
    dropJob(job.id)
    setViewer(null)
    toast({
      text: 'Moved to trash.',
      action: { label: 'Undo', run: async () => upsertJob(await api.patchJob(job.id, { trashed: false })) },
    })
  }, [dropJob, toast, upsertJob, setViewer])

  const cancel = useCallback(async (job: Job) => {
    upsertJob(await api.cancelJob(job.id))
    // Each service bills a stopped run differently; say what this one does.
    const p = job.endpoint.startsWith('openrouter:') ? (job.mode === 'video' ? 'or-video' : 'openrouter') : job.endpoint.startsWith('higgsfield:') ? 'higgsfield' : 'fal'
    toast({ text: {
      'or-video': 'Stopped here. OpenRouter can’t stop a video once it starts, so it’s still billed.',
      openrouter: 'Stopped. OpenRouter may still bill an image it had already started.',
      higgsfield: 'Stopped. Higgsfield doesn’t charge for runs that hadn’t started.',
      fal: 'Stopped. fal doesn’t charge for runs that hadn’t started.',
    }[p] })
  }, [upsertJob, toast])

  const go = useCallback((h: Omit<Handoff, 'id'>, href: string) => {
    setHandoff({ ...h, id: Date.now() })
    setViewer(null)
    router.push(href)
  }, [router, setHandoff, setViewer])

  const reuse = useCallback((job: Job) => go({ mode: job.mode, endpoint: job.endpoint, prompt: job.prompt, input: job.input }, `/${job.mode}`), [go])
  /** A draft's exact prompt, seed and photos, loaded at 1080p: the price shows before anything runs. */
  const finalize = useCallback((job: Job) => go({ mode: job.mode, endpoint: job.endpoint, prompt: job.prompt, input: { ...job.input, resolution: '1080p' } }, `/${job.mode}`), [go])
  const animate = useCallback((o: Output, job?: Job) => go({ mode: 'video', media: [{ url: o.url }], prompt: job?.mode === 'image' ? '' : undefined }, '/video'), [go])
  const edit = useCallback((o: Output) => go({ mode: 'edit', media: [{ url: o.url }] }, '/edit'), [go])
  const upscale = useCallback((o: Output) => go({ mode: 'edit', endpoint: o.kind === 'video' ? 'topaz/upscale/video/precision' : 'topaz/upscale/image/precision', media: [{ url: o.url }] }, '/edit'), [go])
  const lipsync = useCallback((o: Output) => go({ mode: 'edit', endpoint: 'veed/lipsync/v2', media: [{ url: o.url, field: 'video_url' }] }, '/edit'), [go])
  const talk = useCallback((o: Output) => go({ mode: 'audio', endpoint: 'minimax/h3-max/lip-sync/image-to-video', media: [{ url: o.url, field: 'image_url' }] }, '/audio'), [go])

  const saveCharacter = useCallback(async (o: Output) => {
    const name = window.prompt('Name this character', '')?.trim()
    if (!name) return
    try {
      await api.saveCast({ name, images: [o.url] })
      await reloadCast()
      toast({ text: `${name} saved. Add them from any reference slot.` })
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'error' })
    }
  }, [reloadCast, toast])

  /** `shown` is where the prompt is on screen: selected for one ⌘C when the browser keeps the clipboard closed. */
  const copyPrompt = useCallback(async (job: Job, shown?: Element | null) => {
    const how = await copyText(job.prompt, shown)
    toast(how === 'copied' ? { text: 'Prompt copied.' }
      : how === 'selected' ? { text: `Prompt selected. Press ${os === 'mac' ? '⌘C' : 'Ctrl+C'} to copy it.` }
        : { text: 'Couldn’t reach the clipboard. Open the creation and select its prompt to copy it.', tone: 'error' })
  }, [toast, os])

  return { favorite, trash, cancel, reuse, finalize, animate, edit, upscale, lipsync, talk, saveCharacter, copyPrompt }
}

export function downloadName(job: Job, o: Output) {
  const base = (job.prompt || job.modelTitle).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'kinomend'
  return `${base}-${o.fileName}`
}
