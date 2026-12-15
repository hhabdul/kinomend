import { fail } from '@/lib/server/http'
import { createProject, listProjects, resolveSource } from '@/lib/server/projects'

/** All editor projects, newest first. */
export async function GET() {
  try { return Response.json(await listProjects()) } catch (e) { return fail(e) }
}

/** POST { name?, refs?: ["job:<id>#1", …] } makes a project, optionally starting with those clips. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { name?: unknown; refs?: unknown } | null
  const refs = Array.isArray(body?.refs) ? body.refs.filter((r): r is string => typeof r === 'string').slice(0, 50) : []
  try {
    const sources = await Promise.all(refs.map(resolveSource))
    const name = typeof body?.name === 'string' && body.name.trim() ? body.name : sources[0]?.title ?? 'Untitled project'
    return Response.json(await createProject(name, sources))
  } catch (e) {
    return fail(e)
  }
}

