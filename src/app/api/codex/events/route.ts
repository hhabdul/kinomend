import { events, type ChatEvent } from '@/lib/server/codex/chat'
import type { UiCommand } from '@/lib/types'

export const dynamic = 'force-dynamic'

/** One stream per open window: Director chat updates and studio-window commands, as server-sent events. */
export async function GET(request: Request) {
  const enc = new TextEncoder()
  let cleanup = () => {}
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown) => { try { controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)) } catch { cleanup() } }
      const onChat = (e: ChatEvent) => send('chat', e)
      const onUi = (c: UiCommand) => send('ui', c)
      events.on('chat', onChat)
      events.on('ui', onUi)
      const beat = setInterval(() => send('ping', Date.now()), 20_000)
      cleanup = () => { clearInterval(beat); events.off('chat', onChat); events.off('ui', onUi); try { controller.close() } catch { /* already closed */ } }
      request.signal.addEventListener('abort', cleanup, { once: true })
      send('ping', Date.now())
    },
    cancel() { cleanup() },
  })
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' } })
}
