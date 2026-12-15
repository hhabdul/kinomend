import 'server-only'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import dns from 'node:dns'
import https from 'node:https'
import path from 'node:path'
import { read, update } from './store'
import { missingProgram } from './platform'

/**
 * The studio's own public links, so files never have to be copied into a provider's storage.
 *
 * A Cloudflare quick tunnel (`cloudflared`, no account needed) gives this Mac a temporary
 * https://….trycloudflare.com address. Only /api/public/… answers through it, and every link there
 * is signed for one file and expires, so the address alone opens nothing.
 */
type Tunnel = { proc: ChildProcess; url: Promise<string>; ready?: string }
const g = globalThis as unknown as { __tunnel?: Tunnel; __tunnelExitHook?: boolean }

const PORT = process.env.PORT ?? '3777'
const LINK_TTL = 6 * 3600

export function tunnelUrl(): string | null {
  const t = g.__tunnel
  return t && t.proc.exitCode === null && !t.proc.killed ? t.ready ?? null : null
}

export function ensureTunnel(): Promise<string> {
  const t = g.__tunnel
  if (t && t.proc.exitCode === null && !t.proc.killed) return t.url
  const proc = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] })
  if (!g.__tunnelExitHook) { g.__tunnelExitHook = true; process.on('exit', () => g.__tunnel?.proc.kill()) }
  const url = new Promise<string>((resolve, reject) => {
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; proc.kill(); reject(new Error('The private link didn’t open within 45 seconds. Check your internet connection and try again.')) }, 45_000)
    // The program's own last words, for the log and to tell a busy service from a lost connection.
    let lastLine = ''
    proc.stderr?.on('data', (chunk: Buffer) => { lastLine = chunk.toString().trim().split('\n').at(-1) ?? lastLine })
    const onData = (chunk: Buffer) => {
      const m = chunk.toString().match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)
      if (!m) return
      proc.stdout?.off('data', onData); proc.stderr?.off('data', onData)
      // A new quick-tunnel name takes a few seconds to resolve; wait until a request gets through.
      waitUntilReachable(m[0]).then(() => { clearTimeout(timer); entry.ready = m[0]; resolve(m[0]) }, e => { clearTimeout(timer); proc.kill(); reject(e) })
    }
    proc.stdout?.on('data', onData)
    proc.stderr?.on('data', onData)
    proc.on('error', e => {
      clearTimeout(timer)
      reject(new Error((e as NodeJS.ErrnoException).code === 'ENOENT' ? missingProgram('cloudflared') : `Couldn’t open the private link: ${e.message}`))
    })
    proc.on('exit', code => {
      clearTimeout(timer)
      if (entry.ready || timedOut) return
      console.error(`[tunnel] exited ${code} before opening: ${lastLine}`)
      reject(new Error(/\b429\b|too many requests/i.test(lastLine)
        ? 'The private link service is busy. Try again in a few minutes.'
        : 'The private link closed before it opened. Check your internet connection and try again.'))
    })
  })
  const entry: Tunnel = { proc, url }
  url.catch(() => { if (g.__tunnel === entry) g.__tunnel = undefined })
  g.__tunnel = entry
  return url
}

/**
 * Asks public DNS directly (not the Mac's resolver, which remembers the "not found" from a too-early
 * lookup for a while), then pings through the tunnel at that address.
 */
async function waitUntilReachable(base: string) {
  const host = new URL(base).hostname
  for (let i = 0; i < 30; i++) {
    try {
      const [ip] = await dns.promises.resolve4(host)
      if (ip && (await ping(host, ip)) === 'ok') return
    } catch { /* not published yet */ }
    await new Promise(r => setTimeout(r, 1500))
  }
  throw new Error('The private link opened but couldn’t be reached. Try again in a minute.')
}

function ping(host: string, ip: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = https.get({ host, path: '/api/public/ping', servername: host, timeout: 5000, lookup: ((_h: string, o: dns.LookupOptions, cb: (...a: unknown[]) => void) => o?.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4)) as never }, res => {
      let body = ''
      res.on('data', c => { body += c })
      res.on('end', () => resolve(body))
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

export function stopTunnel() {
  g.__tunnel?.proc.kill()
  g.__tunnel = undefined
}

// ---------- Signed links ----------
async function secret(): Promise<Buffer> {
  let s = (await read<{ key?: string }>('link-secret.json', {})).key
  if (!s) {
    const fresh = randomBytes(32).toString('base64url')
    await update<{ key?: string }>('link-secret.json', {}, v => { v.key ??= fresh; s = v.key })
  }
  return Buffer.from(s!, 'base64url')
}

const sign = (key: Buffer, payload: string) => createHmac('sha256', key).update(payload).digest('base64url')

/** A public https link to one file in the media folder, valid for six hours. Starts the tunnel if needed. */
export async function publicLink(rel: string): Promise<string> {
  const base = await ensureTunnel()
  const exp = Math.floor(Date.now() / 1000) + LINK_TTL
  const payload = `${Buffer.from(rel).toString('base64url')}.${exp}`
  const token = `${payload}.${sign(await secret(), payload)}`
  // The file name at the end keeps the extension, which some providers use to tell the file type.
  return `${base}/api/public/${token}/${encodeURIComponent(path.basename(rel))}`
}

/** The media path a token was signed for, or null if it's forged or expired. */
export async function verifyLink(token: string): Promise<string | null> {
  const [rel64, exp, sig] = token.split('.')
  if (!rel64 || !exp || !sig || !/^\d+$/.test(exp) || Number(exp) < Date.now() / 1000) return null
  const want = Buffer.from(sign(await secret(), `${rel64}.${exp}`))
  const got = Buffer.from(sig)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null
  return Buffer.from(rel64, 'base64url').toString()
}
