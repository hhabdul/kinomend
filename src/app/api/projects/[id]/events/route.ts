import { fail } from '@/lib/server/http'
import { getProject, onProjectChange } from '@/lib/server/projects'

/** Live changes to one project (Server-Sent Events), so edits made by Claude appear as they happen. */
export async function GET(request: Request, ctx: RouteContext<'/api/projects/[id]/events'>) {
  const { id } = await ctx.params
  try { await getProject(id) } catch (e) { return fail(e) }
  const enc = new TextEncoder()
  let stop = () => {}
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => { try { controller.enqueue(enc.encode(text)) } catch { stop() } }
      const off = onProjectChange(id, v => send(`data: ${JSON.stringify(v)}\n\n`))
      const ping = setInterval(() => send(': ping\n\n'), 25_000)
      stop = () => { off(); clearInterval(ping) }
      request.signal.addEventListener('abort', () => { stop(); try { controller.close() } catch {} })
      send('retry: 2000\n\n')
      // The current version first, so nothing saved between page load and (re)connecting is missed.
      getProject(id).then(v => send(`data: ${JSON.stringify(v)}\n\n`)).catch(() => {})
    },
    cancel() { stop() },
  })
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' } })
}
