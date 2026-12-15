import 'server-only'
import dns from 'node:dns'
import https from 'node:https'
import net from 'node:net'

/**
 * Downloads a provider's result without ever reaching this Mac or the local network.
 * The address is checked at the moment of connecting (not just looked up beforehand), so a name
 * that resolves to 127.0.0.1 or 192.168.x.x — or switches to one between two lookups — is refused,
 * and every redirect is checked the same way. The provider's auth header is only sent to its own origin.
 */
const PRIVATE = new net.BlockList()
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) PRIVATE.addSubnet(a, p, 'ipv4')
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]] as const) PRIVATE.addSubnet(a, p, 'ipv6')

export function isPrivateIp(ip: string): boolean {
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
  if (mapped) return PRIVATE.check(mapped[1], 'ipv4')
  const family = net.isIP(ip)
  if (!family) return true
  return PRIVATE.check(ip, family === 4 ? 'ipv4' : 'ipv6')
}

const safeLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return (callback as (e: Error | null, a: string, f: number) => void)(err, '', 0)
    const list = addresses as dns.LookupAddress[]
    const bad = list.find(a => isPrivateIp(a.address))
    if (bad || !list.length) return (callback as (e: Error | null, a: string, f: number) => void)(new Error('the result link points at a private network address'), '', 0)
    if ((options as dns.LookupOptions).all) return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list)
    ;(callback as (e: null, a: string, f: number) => void)(null, list[0].address, list[0].family)
  })
}

export type Downloaded = { status: number; contentType: string; data: Buffer }

const MAX_BYTES = 2 * 1024 ** 3

function once(url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<{ status: number; location?: string; contentType: string; data: Buffer }> {
  return new Promise((resolve, reject) => {
    if (url.protocol !== 'https:') return reject(new Error('the result link isn’t https'))
    if (net.isIP(url.hostname.replace(/^\[|\]$/g, '')) && isPrivateIp(url.hostname.replace(/^\[|\]$/g, ''))) return reject(new Error('the result link points at a private network address'))
    const req = https.get(url, { headers: { 'User-Agent': 'Kinomend', ...headers }, lookup: safeLookup, signal }, res => {
      const status = res.statusCode ?? 0
      if (status >= 300 && status < 400 && res.headers.location) { res.resume(); return resolve({ status, location: res.headers.location, contentType: '', data: Buffer.alloc(0) }) }
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BYTES) { req.destroy(new Error('the result is over 2 GB')); return } chunks.push(c) })
      res.on('end', () => resolve({ status, contentType: String(res.headers['content-type'] ?? ''), data: Buffer.concat(chunks) }))
      res.on('error', reject)
    })
    req.on('error', reject)
  })
}

export async function safeDownload(raw: string, auth?: { origin: string; headers: Record<string, string> }, timeoutMs = 10 * 60_000): Promise<Downloaded> {
  const signal = AbortSignal.timeout(timeoutMs)
  let url = new URL(raw)
  for (let hop = 0; hop < 6; hop++) {
    const headers = auth && url.href.startsWith(auth.origin) ? auth.headers : {}
    const r = await once(url, headers, signal)
    if (!r.location) return r
    url = new URL(r.location, url)
  }
  throw new Error('the result link redirected too many times')
}
