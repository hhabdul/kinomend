import { NextResponse, type NextRequest } from 'next/server'

/**
 * Kinomend runs on this Mac only. Two checks keep other websites out of it:
 *  - Host: a page on another domain can point its name at 127.0.0.1 ("DNS rebinding") and then
 *    read the studio as if it were its own. Only local names are answered.
 *  - Origin: a page elsewhere can still send a form or fetch to 127.0.0.1:3777 and start paid runs.
 *    Browsers always say where such a request came from, so anything not from the studio is refused.
 * Requests with no Origin (Claude's MCP server, curl) are from programs on this Mac and pass.
 * STUDIO_ALLOWED_HOSTS adds names, e.g. a tunnel you set up yourself.
 */
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|[\w-]+\.localhost)$/i

function allowedHost(hostHeader: string | null) {
  if (!hostHeader) return false
  const name = hostHeader.replace(/:\d+$/, '')
  if (LOCAL.test(name)) return true
  const extra = (process.env.STUDIO_ALLOWED_HOSTS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  return extra.includes(name.toLowerCase())
}

export function proxy(request: NextRequest) {
  const host = request.headers.get('host')
  const method = request.method.toUpperCase()
  // Signed, expiring file links reached through the studio's own tunnel (lib/server/tunnel.ts).
  // They answer on any host, but only for reading, and only with a valid signature.
  if (request.nextUrl.pathname.startsWith('/api/public/') && (method === 'GET' || method === 'HEAD')) return NextResponse.next()
  // Anything that came in through Cloudflare (the tunnel) carries these headers: it only ever reaches /api/public.
  const viaTunnel = request.headers.has('cf-ray') || request.headers.has('cf-connecting-ip')
  if (viaTunnel || !allowedHost(host)) return new NextResponse('Kinomend only answers on this Mac (open it at http://127.0.0.1:3777).', { status: 421 })
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const origin = request.headers.get('origin')
    const site = request.headers.get('sec-fetch-site')
    let sameOrigin = !origin
    if (origin) { try { sameOrigin = new URL(origin).host === host } catch { sameOrigin = false } }
    if (!sameOrigin || (site && site !== 'same-origin' && site !== 'none')) {
      return NextResponse.json({ error: 'Blocked: this request came from another website.' }, { status: 403 })
    }
  }
  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
