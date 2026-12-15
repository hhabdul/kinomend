/**
 * Turns fal's human-written pricing notes ("$0.04 per second at 768p, $0.08 at 1080p…") into
 * a small structure we can estimate from. It is deliberately forgiving: anything it cannot
 * read becomes `unknown`, and the UI then shows fal's own sentence instead of a number.
 */

export type PriceUnit = 'second' | 'image' | 'megapixel' | 'video' | 'minute' | 'kchars' | 'request' | 'tokens' | 'plan' | 'unknown'

export type PriceTier = { price: number; res?: string; audio?: boolean }

export type Pricing = {
  unit: PriceUnit
  /** The lowest-resolution / default price, in USD per unit. */
  base: number
  tiers: PriceTier[]
  /** fal's original sentence, Markdown stripped. */
  note: string
}

const RES = /\b(360p|480p|540p|576p|720p|768p|848px|1080p|1440p|2160p|2k|4k|1k|0\.5k)\b/gi

function unitOf(text: string): PriceUnit {
  const t = text.toLowerCase()
  if (/per\s+1,?000\s+char|per\s+1k\s+char|per\s+\*?\*?1,?000\*?\*?\s+char/.test(t)) return 'kchars'
  if (/tokens?\s*\(per\s*1m\)|per\s+1\s*m(illion)?\s+tokens|\/\s?1m\s+tokens|total token consumption/.test(t)) return 'tokens'
  if (/per\s+(\w+\s+)?(output\s+)?(video\s+|audio\s+)?seconds?\b|\/\s?sec\b|\/second|(every|each)\s+second|per\s+started\s+(source\s+)?second/.test(t)) return 'second'
  if (/per\s+(output\s+)?(audio\s+)?minute|\/\s?min\b/.test(t)) return 'minute'
  if (/per\s+megapixel|\/\s?mp\b/.test(t)) return 'megapixel'
  if (/per\s+(generated\s+|output\s+)?(1k\s+|4k\s+)?image|each\s+image|per\s+edit|\/\s?image|each\s+(edit|requested image)/.test(t)) return 'image'
  if (/per\s+video|each\s+video/.test(t)) return 'video'
  if (/your request will cost\s+\$?[\d.]+\s*\.?$|will cost\s+\*?\*?\$[\d.]+\*?\*?\.?\s*$/.test(t)) return 'request'
  return 'unknown'
}

export function parsePricing(raw: string | null | undefined): Pricing {
  const note = (raw ?? '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
  if (!note) return { unit: 'unknown', base: 0, tiers: [], note }
  // Drop the "For $1.00 you can run this N times" marketing sentence; it confuses the reader.
  const text = note.replace(/For \$1(\.00)? ?,? you can run[^.]*\./gi, '')

  const unit = unitOf(text)
  if (unit === 'tokens') {
    const avg = text.match(/approximately \$([\d.]+) per (second|image)|~\s?\$([\d.]+) per (generated )?image|average[^$]*\$([\d.]+) per image/i)
    const v = avg ? Number(avg[1] ?? avg[3] ?? avg[5]) : 0
    return { unit: v ? (avg?.[2] === 'second' ? 'second' : 'image') : 'tokens', base: v, tiers: v ? [{ price: v }] : [], note }
  }

  // Worked examples ("a 5s video costs $0.56") and list-price footnotes are not tiers.
  const kept = text.split(/(?<=\.)\s+/).filter(s => !/for example|e\.g\.|example,|list price|promotional|expires|would cost|costs? \$[\d.]+ (and|for) |\btokens?\b/i.test(s) || !/\$/.test(s)).join(' ')
  const body = /\$/.test(kept) ? kept : text
  const matches = [...body.matchAll(/\$\s?(\d*\.?\d+)|(\d*\.?\d+)\s?\$/g)]
  const tiers: PriceTier[] = []
  matches.forEach((m, i) => {
    const price = Number(m[1] ?? m[2])
    if (!Number.isFinite(price) || price <= 0) return
    const start = m.index ?? 0, end = start + m[0].length
    const prevEnd = i > 0 ? (matches[i - 1].index ?? 0) + matches[i - 1][0].length : 0
    const nextStart = i + 1 < matches.length ? matches[i + 1].index ?? body.length : body.length
    // A price's own clause: forward to the next comma/semicolon, back to the previous sentence break.
    const after = body.slice(end, Math.min(nextStart, end + 48)).split(/[;,]/)[0]
    const beforeRaw = body.slice(Math.max(prevEnd, start - 64), start)
    // "480p: $0.12" puts the label right before a colon; keep it with its price.
    const before = beforeRaw.replace(/[:\s]+$/, '').split(/[;.:](?!\d)/).pop() ?? beforeRaw
    // "480p: $0.12" (label just before the price) wins over a label after it, which belongs to the next tier.
    const tight = beforeRaw.match(/(360p|480p|540p|576p|720p|768p|848px|1080p|1440p|2160p|2k|4k|1k|0\.5k)\s*[:=-]?\s*$/i)
    const res = (tight?.[1] ?? (after.match(RES) ?? before.match(RES))?.[0])?.toLowerCase()
    const audioOf = (s: string) => /without audio|audio off|no audio|silent/i.test(s) ? false : /with audio|audio on|audio included/i.test(s) ? true : undefined
    const audio = audioOf(after.slice(0, 30)) ?? audioOf(before.slice(-30))
    // Token rates and optional add-ons ("an additional $0.015 for web search") are not tiers.
    if (/^\s*\/?\s*per\s+(1,?000|1k|million|1m)\s+(input\s+|output\s+|video\s+)?tokens/i.test(body.slice(end, end + 40)) || /additional\s*$/i.test(before) || /tokens?\b[^$]{0,40}$/i.test(before)) return
    tiers.push({ price, res, audio })
  })
  if (!tiers.length) return { unit: 'unknown', base: 0, tiers: [], note }
  // "From" means the cheapest resolution when prices are tiered by resolution.
  const byRes = tiers.filter(t => t.res)
  const base = byRes.length > 1 ? Math.min(...tiers.map(t => t.price)) : tiers[0].price
  return { unit: unit === 'unknown' ? 'request' : unit, base, tiers, note }
}

/** A price for one unit, given the chosen resolution and audio setting. */
export function unitPrice(p: Pricing, opts: { resolution?: string; audio?: boolean } = {}): number {
  if (!p.tiers.length) return p.base
  const res = opts.resolution?.toLowerCase().replace('p', 'p')
  let pool = p.tiers
  if (res) {
    const exact = pool.filter(t => t.res && normaliseRes(t.res) === normaliseRes(res))
    if (exact.length) pool = exact
  }
  if (opts.audio !== undefined) {
    const withAudio = pool.filter(t => t.audio === opts.audio)
    if (withAudio.length) pool = withAudio
  }
  return pool[0].price
}

function normaliseRes(r: string) {
  const s = r.toLowerCase()
  if (s === '768p' || s === '720p') return s
  return s.replace('px', 'p')
}

const MP: Record<string, number> = { '0.5k': 0.25, '1k': 1, '2k': 4, '4k': 16, '512sq': 0.25, '768sq': 0.59 }

export type CostInput = Record<string, unknown>

function seconds(input: CostInput, fallback = 5): number {
  const d = input.duration ?? input.duration_seconds ?? input.num_seconds ?? input.music_length_ms
  if (typeof d === 'number') return input.music_length_ms ? d / 1000 : d
  if (typeof d === 'string') { const n = parseFloat(d); if (Number.isFinite(n)) return n }
  return fallback
}

function count(input: CostInput): number {
  const n = input.num_images ?? input.num_outputs ?? input.num_samples ?? input.max_images ?? input.n
  return typeof n === 'number' && n > 0 ? n : 1
}

/** Best-effort cost estimate for one request. Returns null when we honestly cannot say. */
export function estimateCost(p: Pricing, input: CostInput, defaults: { duration?: number } = {}): number | null {
  // Included in a subscription (the ChatGPT plan through Codex): nothing is charged per run.
  if (p.unit === 'plan') return 0
  const resolution = typeof input.resolution === 'string' ? input.resolution : undefined
  const audioFlag = input.generate_audio ?? input.audio
  const audio = typeof audioFlag === 'boolean' ? audioFlag : undefined
  const price = unitPrice(p, { resolution, audio })
  if (!price) return null
  switch (p.unit) {
    case 'second': return price * seconds(input, defaults.duration ?? 5)
    case 'minute': return price * Math.max(1, Math.ceil(seconds(input, defaults.duration ?? 60) / 60))
    case 'image': return price * count(input)
    case 'megapixel': {
      const mp = resolution && MP[resolution.toLowerCase()] ? MP[resolution.toLowerCase()] : 1
      return price * mp * count(input)
    }
    case 'kchars': {
      const text = typeof input.text === 'string' ? input.text : typeof input.prompt === 'string' ? input.prompt : ''
      return price * Math.max(1, Math.ceil(text.length / 1000))
    }
    case 'video': case 'request': return price
    default: return null
  }
}

export function formatUsd(n: number | null | undefined, opts: { approx?: boolean } = {}): string {
  // No dash for a missing price: say what it is.
  if (n == null || !Number.isFinite(n)) return 'Varies'
  const digits = n === 0 ? 2 : n < 0.1 ? 4 : 2
  // Keep two decimals, drop any extra trailing zeros: $0.040 reads as $0.04, $0.0125 stays.
  const text = n.toFixed(digits).replace(/(\.\d\d\d*?)0+$/, '$1')
  return `${opts.approx ? '≈ ' : ''}$${text}`
}

export function unitLabel(unit: PriceUnit): string {
  return ({ second: '/ sec', image: '/ image', megapixel: '/ MP', video: '/ video', minute: '/ min', kchars: '/ 1k chars', request: '/ run', tokens: 'token-priced', plan: 'in your plan', unknown: '' } as const)[unit]
}
