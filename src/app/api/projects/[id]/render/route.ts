import { promises as fs } from 'node:fs'
import { fail } from '@/lib/server/http'
import { renderStatus, startRender } from '@/lib/server/projects'
import { DATA_DIR } from '@/lib/server/store'

/** Starts exporting the timeline to one video in the library (or returns the export already running). */
export async function POST(_: Request, ctx: RouteContext<'/api/projects/[id]/render'>) {
  const { id } = await ctx.params
  try { return Response.json(await startRender(id)) } catch (e) { return fail(e) }
}

/** How far the latest export has got ({ progress 0..1, state, job?, error? } or null), and the free disk space. */
export async function GET(_: Request, ctx: RouteContext<'/api/projects/[id]/render'>) {
  const { id } = await ctx.params
  const freeBytes = await fs.statfs(DATA_DIR).then(s => s.bavail * s.bsize, () => null)
  return Response.json({ render: renderStatus(id), freeBytes })
}
