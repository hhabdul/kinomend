import 'server-only'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CelLook } from '@/lib/motion'
import { defaultModel } from '../codex/account'
import { parseFinal, runTurn, text } from '../codex/turn'

/**
 * The character's look for Blender, read from the user's words. One short text answer from Codex on the ChatGPT plan
 * (no pictures): the words become colours and garment kinds the 3D character is built from.
 */

const HEX = /^#[0-9a-f]{6}$/i

export const DEFAULT_LOOK: CelLook = {
  skin: '#f1c9a5', eyes: '#3b5f8f', build: 'lean',
  hair: { color: '#2a2230', style: 'short', undercut: false, braid: false },
  top: { kind: 'tank', color: '#2f6f73', collar: false }, belt: null,
  bottoms: { kind: 'trousers', color: '#3a3a44' },
  hands: { kind: 'wraps', color: '#202024', accent: null },
  shoes: { color: '#1d1d22' },
}

/**
 * Any answer made safe: every field present, colours as #rrggbb, kinds from the lists Blender knows. The names of
 * fields that fell back to the defaults go into `missed`, so the caller can say so.
 */
export function cleanLook(raw: unknown, missed: string[] = []): CelLook {
  const pick = <T extends string>(name: string, v: unknown, list: readonly T[], fallback: T): T => {
    if (list.includes(v as T)) return v as T
    missed.push(name); return fallback
  }
  const hex = (name: string, v: unknown, fallback: string) => {
    if (typeof v === 'string' && HEX.test(v)) return v.toLowerCase()
    missed.push(name); return fallback
  }
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, Record<string, unknown> | string | null | undefined>
  const o = (k: string) => (r[k] && typeof r[k] === 'object' ? r[k] : {}) as Record<string, unknown>
  const d = DEFAULT_LOOK
  const hair = o('hair'), top = o('top'), bottoms = o('bottoms'), hands = o('hands'), shoes = o('shoes'), belt = r.belt && typeof r.belt === 'object' ? r.belt as Record<string, unknown> : null
  return {
    skin: hex('skin', r.skin, d.skin), eyes: hex('eyes', r.eyes, d.eyes), build: pick('build', r.build, ['lean', 'average', 'heavy'] as const, d.build),
    hair: { color: hex('hair colour', hair.color, d.hair.color), style: pick('hair style', hair.style, ['short', 'spiky', 'long', 'ponytail', 'buzz'] as const, d.hair.style), undercut: hair.undercut === true, braid: hair.braid === true },
    top: { kind: pick('top', top.kind, ['none', 'tank', 'tshirt', 'long-sleeve', 'hoodie'] as const, d.top.kind), color: hex('top colour', top.color, d.top.color), collar: top.collar === true },
    belt: belt && HEX.test(String(belt.color)) ? { color: String(belt.color).toLowerCase() } : null,
    bottoms: { kind: pick('bottoms', bottoms.kind, ['shorts', 'trousers'] as const, d.bottoms.kind), color: hex('bottoms colour', bottoms.color, d.bottoms.color) },
    hands: { kind: pick('hands', hands.kind, ['gloves', 'wraps', 'bare'] as const, d.hands.kind), color: hex('hands colour', hands.color, d.hands.color), accent: typeof hands.accent === 'string' && HEX.test(hands.accent) ? hands.accent.toLowerCase() : null },
    shoes: { color: hex('shoes colour', shoes.color, d.shoes.color) },
  }
}

const str = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }
const obj = (props: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(props), properties: props })
const SCHEMA = obj({
  skin: str, eyes: str, build: { type: 'string', enum: ['lean', 'average', 'heavy'] },
  hair: obj({ color: str, style: { type: 'string', enum: ['short', 'spiky', 'long', 'ponytail', 'buzz'] }, undercut: { type: 'boolean' }, braid: { type: 'boolean' } }),
  top: obj({ kind: { type: 'string', enum: ['none', 'tank', 'tshirt', 'long-sleeve', 'hoodie'] }, color: str, collar: { type: 'boolean' } }),
  belt: { anyOf: [obj({ color: str }), { type: 'null' }] },
  bottoms: obj({ kind: { type: 'string', enum: ['shorts', 'trousers'] }, color: str }),
  hands: obj({ kind: { type: 'string', enum: ['gloves', 'wraps', 'bare'] }, color: str, accent: { anyOf: [str, { type: 'null' }] } }),
  shoes: obj({ color: str }),
})

const TASK = [
  'You turn a character description into the colour design of a 2D TV-anime character for a cel-shaded 3D model.',
  'Answer only with the JSON the output schema asks for. Do not make images, run commands or read files.',
  'Colours are the LIT base colours an anime colour designer would pick (sRGB hex): readable, not muddy, not neon.',
  'Map garments to the nearest kind: a sleeveless jacket or vest is "tank" with collar true when it has a high collar;',
  'a sash or belt is belt; hand wraps are "wraps" with the tape or knuckle colour as accent; boxing gloves are "gloves".',
  'Hair: "short" for short or undercut hair (undercut true for a shaved undercut), braid true for a braid or plait.',
  'When the description doesn’t say, choose what suits the character and keep the palette to a few colours.',
].join('\n')

/** The look from the description. Throws when Codex can't answer (the caller says so and uses DEFAULT_LOOK). */
export async function lookFromWords(character: string, signal?: AbortSignal): Promise<CelLook> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kinomend-look-'))
  try {
    const r = await runTurn({
      cwd: dir, sandbox: 'read-only', model: await defaultModel(), effort: 'low', developerInstructions: TASK,
      input: [text(`<character>\n${character.slice(0, 1500)}\n</character>`)], outputSchema: SCHEMA, signal, timeoutMs: 4 * 60_000,
    })
    if (r.status !== 'completed') throw new Error(r.error || 'Codex didn’t finish reading the character.')
    const answer = parseFinal<unknown>(r.final)
    if (!answer) throw new Error('Codex didn’t answer with the character’s colours.')
    const missed: string[] = []
    const look = cleanLook(answer, missed)
    if (missed.length) console.warn(`[motion] the character's ${missed.join(', ')} came back unusable, so Blender uses its own there.`)
    return look
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
