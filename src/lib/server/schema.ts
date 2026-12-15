import 'server-only'
import type { Field, FieldKind, FieldRole, ModelSchema } from '../types'
import { codexFields } from './codex/catalog'
import { CODEX_PREFIX } from './codex/runs'
import { CUSTOM_PREFIX, customFields, type FieldsOf } from './custom'
import { getHfDoc, HF_PREFIX } from './higgsfield'
import { getOrFields, OR_PREFIX } from './openrouter'
import { read, update } from './store'

/**
 * Reads an endpoint's OpenAPI schema from fal and turns its input into form fields.
 * This is what lets the studio drive any of fal's models without hand-written adapters.
 */
const MAX_AGE = 24 * 3600 * 1000
type JsonSchema = {
  $ref?: string; type?: string | string[]; enum?: unknown[]; default?: unknown; description?: string; title?: string
  minimum?: number; maximum?: number; exclusiveMinimum?: number; exclusiveMaximum?: number
  items?: JsonSchema; anyOf?: JsonSchema[]; oneOf?: JsonSchema[]; allOf?: JsonSchema[]
  properties?: Record<string, JsonSchema>; required?: string[]; 'x-fal-order-properties'?: string[]
  $defs?: Record<string, JsonSchema>; definitions?: Record<string, JsonSchema>
  const?: unknown
}

const HIDDEN = new Set(['sync_mode', 'end_user_id', 'webhook_url', 'limit_generations'])

function cacheFile(id: string) { return `schemas/${id.replace(/[^a-z0-9._-]+/gi, '__')}.json` }

export async function getSchema(id: string): Promise<ModelSchema> {
  if (id.startsWith(CODEX_PREFIX)) return { id, fields: codexFields(id.slice(CODEX_PREFIX.length)) }
  if (id.startsWith(CUSTOM_PREFIX)) return { id, fields: await customFields(id, fieldsOf as unknown as FieldsOf) }
  if (id.startsWith(OR_PREFIX)) return { id, fields: await getOrFields(id.slice(OR_PREFIX.length)) }
  if (id.startsWith(HF_PREFIX)) {
    const doc = await getHfDoc(id.slice(HF_PREFIX.length))
    if (!doc?.schema) throw new Error(`Higgsfield doesn’t list settings for ${id.slice(HF_PREFIX.length)}.`)
    const defs = (doc.schema.$defs ?? doc.schema.definitions ?? {}) as Record<string, JsonSchema>
    const resolve = (s: JsonSchema | undefined, depth = 0): JsonSchema => (s?.$ref && depth < 8 ? resolve(defs[s.$ref.split('/').pop()!], depth + 1) : s ?? {})
    return { id, fields: fieldsOf(doc.schema as JsonSchema, resolve) }
  }
  const cached = await read<{ at: number; schema: ModelSchema } | null>(cacheFile(id), null)
  if (cached && Date.now() - cached.at < MAX_AGE) return cached.schema
  try {
    const res = await fetch(`https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=${encodeURIComponent(id)}`, { cache: 'no-store' })
    if (!res.ok) throw new Error(`Could not load the settings for ${id} (${res.status}).`)
    const schema = simplify(id, await res.json())
    await update(cacheFile(id), { at: Date.now(), schema }, () => ({ at: Date.now(), schema }))
    return schema
  } catch (error) {
    if (cached) return cached.schema
    throw error
  }
}

function simplify(id: string, doc: { paths?: Record<string, { post?: { requestBody?: { content?: Record<string, { schema?: JsonSchema }> } } }>; components?: { schemas?: Record<string, JsonSchema> } }): ModelSchema {
  const comps = doc.components?.schemas ?? {}
  const resolve = (s: JsonSchema | undefined, depth = 0): JsonSchema => {
    if (!s || depth > 8) return s ?? {}
    if (s.$ref) return resolve(comps[s.$ref.split('/').pop()!], depth + 1)
    if (s.allOf?.length === 1) return { ...resolve(s.allOf[0], depth + 1), ...omit(s, 'allOf') }
    return s
  }
  const post = doc.paths?.[`/${id}`]?.post ?? Object.values(doc.paths ?? {}).find(p => p.post)?.post
  const input = resolve(post?.requestBody?.content?.['application/json']?.schema)
  return { id, fields: fieldsOf(input, resolve) }
}

/** Turn an object schema's properties into form fields, in the model's own order. */
function fieldsOf(input: JsonSchema, resolve: (s: JsonSchema | undefined) => JsonSchema) {
  const props = input.properties ?? {}
  const required = new Set(input.required ?? [])
  const order = input['x-fal-order-properties'] ?? Object.keys(props)
  const names = [...order.filter(n => n in props), ...Object.keys(props).filter(n => !order.includes(n))]
  return names.map(name => toField(name, resolve(props[name]), required.has(name), resolve)).filter((f): f is Field => !!f)
}

function omit<T extends object>(o: T, key: keyof T) { const c = { ...o }; delete c[key]; return c }

function toField(name: string, raw: JsonSchema, required: boolean, resolve: (s: JsonSchema | undefined) => JsonSchema): Field | null {
  // Unwrap "X or null" unions, and collect enum options from "enum or custom object" unions.
  let s = raw
  let nullable = false
  let options: (string | number)[] | undefined
  const union = raw.anyOf ?? raw.oneOf
  if (union) {
    const parts = union.map(u => resolve(u))
    nullable = parts.some(p => p.type === 'null')
    const real = parts.filter(p => p.type !== 'null')
    const enumPart = real.find(p => p.enum)
    if (enumPart) options = enumPart.enum as (string | number)[]
    // e.g. image_size is "preset enum or {width, height}": the presets cover what people need.
    s = { ...(enumPart ?? real.find(p => p.type !== 'object') ?? real[0] ?? {}), default: raw.default, description: raw.description, title: raw.title }
  }
  const type = Array.isArray(s.type) ? s.type.find(t => t !== 'null') : s.type
  options ??= s.enum as (string | number)[] | undefined
  const description = (raw.description ?? s.description)?.trim()
  const label = prettify(name)
  const lower = name.toLowerCase()

  let kind: FieldKind
  let media: Field['media']
  if (options?.length) kind = 'enum'
  else if (type === 'boolean') kind = 'boolean'
  else if (type === 'integer') kind = 'integer'
  else if (type === 'number') kind = 'number'
  else if (type === 'array') {
    const item = resolve(s.items)
    if ((item.type === 'string' || !item.type) && /_urls$|^urls$|images?$|references?$/.test(lower)) { kind = 'media-list'; media = mediaOf(lower) }
    else kind = 'json'
  } else if (type === 'object') kind = 'json'
  else if (/(^|_)urls?$/.test(lower) || /_url$/.test(lower)) { kind = 'media'; media = mediaOf(lower) }
  else if (lower === 'prompt' || lower === 'text' || lower === 'lyrics' || lower === 'negative_prompt' || lower === 'system_prompt') kind = 'textarea'
  else kind = 'text'

  const role = roleOf(lower, kind)
  if (role === 'hidden') return null
  const min = s.minimum ?? s.exclusiveMinimum
  const max = s.maximum ?? s.exclusiveMaximum
  return {
    name, label, kind, role, required, nullable, media, options,
    description: description && description.length < 400 ? description : description?.slice(0, 400),
    default: raw.default ?? s.default,
    min: typeof min === 'number' ? min : undefined,
    max: typeof max === 'number' ? max : undefined,
  }
}

function mediaOf(name: string): Field['media'] {
  if (/video/.test(name)) return 'video'
  if (/audio|voice|speech|music|sound/.test(name)) return 'audio'
  if (/pdf|document|file/.test(name)) return 'any'
  if (/image|frame|mask|photo|face|style|reference|^urls?$/.test(name)) return 'image'
  return 'any'
}

function roleOf(name: string, kind: FieldKind): FieldRole {
  if (HIDDEN.has(name)) return 'hidden'
  if (name === 'prompt' || name === 'text') return 'prompt'
  if (name === 'negative_prompt') return 'negative'
  if (kind === 'media' || kind === 'media-list') return 'media'
  if (name === 'aspect_ratio') return 'aspect'
  if (name === 'image_size') return 'size'
  if (name === 'resolution') return 'resolution'
  if (name === 'duration' || name === 'duration_seconds' || name === 'music_length_ms') return 'duration'
  if (name === 'num_images' || name === 'num_outputs' || name === 'num_samples') return 'count'
  if ((name === 'generate_audio' || name === 'audio') && kind === 'boolean') return 'audio'
  if (name === 'quality' || name === 'rendering_speed') return 'quality'
  if (name === 'voice' || name === 'voice_id') return 'voice'
  if (name === 'seed') return 'seed'
  return 'advanced'
}

function prettify(name: string) {
  const words = name.replace(/_url(s)?$/, '').replace(/_/g, ' ').trim()
  const fixed = words.replace(/\bpdf\b/, 'PDF').replace(/\bnum\b/, 'number of').replace(/\bcfg\b/, 'CFG').replace(/\bfps\b/, 'FPS').replace(/\bms\b/, '(ms)')
  return fixed.charAt(0).toUpperCase() + fixed.slice(1)
}
