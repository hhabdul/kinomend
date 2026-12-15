import { isPiece } from '@/lib/server/generate'
import { refreshJob } from '@/lib/server/jobs'
import { listJobs } from '@/lib/server/store'

/**
 * GET /api/jobs            the library (newest first, trash excluded)
 *     ?active=1            only unfinished jobs, refreshed against fal first
 *     ?trash=1             only jobs in the trash
 *     ?mode=video&limit=60 filters
 *     ?parts=1             also the pieces films and action shots are made from (hidden by default: they
 *                          live on their own page and behind the finished video in the library)
 *     ?of=<film or shot>   only the pieces of one film or action shot
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams
  if (q.get('active') === '1') {
    // The film engine keeps its own pieces up to date.
    const active = (await listJobs()).filter(j => (j.status === 'queued' || j.status === 'running') && !isPiece(j))
    const fresh = await Promise.all(active.map(j => refreshJob(j.id)))
    return Response.json(fresh.filter(Boolean))
  }
  const trash = q.get('trash') === '1'
  const mode = q.get('mode')
  const parts = q.get('parts') === '1'
  const of = q.get('of')
  if (of) {
    if (!/^[a-z0-9]{6,40}$/.test(of)) return Response.json({ error: 'That isn’t a film or shot id.' }, { status: 400 })
    return Response.json((await listJobs()).filter(j => !j.trashedAt && (j.batchId?.startsWith(`film:${of}:`) || j.batchId?.startsWith(`motion:${of}:`))))
  }
  const limit = Math.min(Number(q.get('limit') ?? 500) || 500, 2000)
  const jobs = (await listJobs())
    .filter(j => (trash ? !!j.trashedAt : !j.trashedAt))
    .filter(j => !mode || j.mode === mode)
    .filter(j => parts || !isPiece(j))
    .slice(0, limit)
  return Response.json(jobs)
}
