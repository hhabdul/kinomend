import { estimateCost } from '../pricing'
import type { CatalogModel, Field, ModelSchema } from '../types'

/** Field names that take the first reference image / start frame, best match first. */
export const START_FIELDS = ['image_url', 'start_image_url', 'first_frame_url', 'first_frame_image_url', 'input_image_url', 'reference_image_url', 'image']
export const END_FIELDS = ['end_image_url', 'tail_image_url', 'last_frame_url', 'last_frame_image_url', 'end_frame_url']
export const LIST_FIELDS = ['image_urls', 'reference_image_urls', 'input_image_urls', 'images', 'reference_images', 'input_references']

export type MediaState = Record<string, string[]>

/**
 * Which of a schema's fields the simple "Reference / Start frame" slot fills, and the end-frame slot.
 * A model with both a start frame and a list of references (OpenRouter video) gets the list as its
 * own "Reference photos" slot (`refList`), so a start frame and product photos can go in together.
 */
export function frameFields(schema: ModelSchema | null) {
  const names = new Set(schema?.fields.map(f => f.name) ?? [])
  const list = LIST_FIELDS.find(n => names.has(n))
  const start = START_FIELDS.find(n => names.has(n))
  const end = END_FIELDS.find(n => names.has(n))
  return start && list ? { list: undefined, start, end, refList: list } : { list, start, end, refList: undefined as string | undefined }
}

/** Whether a model can take every frame attached in the Image/Video studio, so switching service loses none. */
export function keepsFrames(schema: ModelSchema, media: MediaState) {
  const f = frameFields(schema)
  const refs = media.refs?.length ?? 0
  if ((media.end?.length ?? 0) > 0 && !f.end) return false
  const extra = media.references?.length ?? 0
  if (extra) {
    const field = f.refList ?? f.list
    const max = schema.fields.find(x => x.name === field)?.max
    if (!field || (max !== undefined && extra > max)) return false
  }
  if (!refs) return true
  if (f.list) { const max = schema.fields.find(x => x.name === f.list)?.max; return max === undefined || refs <= max }
  return !!f.start && refs === 1
}

/** Whether a schema accepts images at all (directly or as a list). */
export function acceptsImages(schema: ModelSchema | null) {
  const f = frameFields(schema)
  return !!(f.list || f.start)
}

function coerce(field: Field, value: unknown): unknown {
  if (value === '' || value === undefined || value === null) return undefined
  switch (field.kind) {
    case 'integer': { const n = Math.round(Number(value)); return Number.isFinite(n) ? n : undefined }
    case 'number': { const n = Number(value); return Number.isFinite(n) ? n : undefined }
    case 'boolean': return Boolean(value)
    case 'enum': {
      // Keep the option's own type (some enums are numbers, some numeric strings).
      const match = field.options?.find(o => String(o) === String(value))
      return match ?? undefined
    }
    case 'json': {
      if (typeof value !== 'string') return value
      try { return JSON.parse(value) } catch { throw new Error(`“${field.label}” isn’t valid JSON.`) }
    }
    default: return value
  }
}

export type Built = { input: Record<string, unknown>; missing: string[] }

const isImage = (url: string) => !/\.(mp4|webm|mov|mkv|mp3|wav|aac|m4a|flac|ogg)(\?|$)/i.test(url)
function imagesIn(media: MediaState) { return [...new Set(Object.values(media).flat().filter(isImage))] }

/**
 * Turn the composer's state into the endpoint's exact input. Only fields the schema knows
 * are sent; empty values are left out so the model's own defaults apply.
 */
export function buildInput(schema: ModelSchema, values: Record<string, unknown>, media: MediaState, opts: { prompt: string; framesMode: boolean }): Built {
  const input: Record<string, unknown> = {}
  const missing: string[] = []
  const frames = frameFields(schema)
  const refs = media.refs ?? []
  const end = media.end ?? []
  for (const field of schema.fields) {
    let value: unknown
    if (field.role === 'prompt') value = opts.prompt.trim() || undefined
    else if (field.role === 'media') {
      if (opts.framesMode) {
        if (field.name === frames.refList) value = media.references?.length ? media.references : undefined
        else if (field.name === frames.list) value = refs.length || media.references?.length ? [...refs, ...(media.references ?? [])] : undefined
        else if (field.name === frames.start && !frames.list) value = refs[0]
        else if (field.name === frames.end) value = end[0]
        else value = field.kind === 'media-list' ? media[field.name] : media[field.name]?.[0]
      } else {
        let list = media[field.name] ?? []
        // The same model on another service names its image field differently (OpenRouter's
        // "input_references" vs fal's "image_urls"): carry the images that were added across.
        if (!list.length && field.media === 'image') list = field.name === 'input_references' ? imagesIn(media) : media.input_references ?? []
        value = field.kind === 'media-list' ? (list.length ? list : undefined) : list[0]
      }
    } else {
      let raw = values[field.name]
      // "generate_audio" on one service is "audio" on another: keep the Sound choice across.
      if (raw === undefined && field.role === 'audio' && field.kind === 'boolean') raw = values.generate_audio ?? values.audio
      value = coerce(field, raw)
    }
    if (value === undefined) {
      if (field.required && field.default === undefined) missing.push(field.label)
      continue
    }
    input[field.name] = value
  }
  return { input, missing }
}

/** Values to show in a control: the person's choice, else the model's default. */
export function shown(field: Field, values: Record<string, unknown>): unknown {
  const v = values[field.name]
  // A value carried over from another model that this one doesn't offer falls back to its default.
  if (field.kind === 'enum' && v !== undefined && !field.options?.some(o => String(o) === String(v))) return field.default
  return v ?? field.default
}

export function estimate(model: CatalogModel | undefined, schema: ModelSchema | null, input: Record<string, unknown>): number | null {
  if (!model) return null
  const withDefaults: Record<string, unknown> = {}
  for (const f of schema?.fields ?? []) if (f.default !== undefined) withDefaults[f.name] = f.default
  const merged = { ...withDefaults, ...input }
  const durationField = schema?.fields.find(f => f.role === 'duration')
  const fallback = typeof durationField?.default === 'number' ? durationField.default : typeof durationField?.default === 'string' ? parseFloat(durationField.default) || 5 : 5
  if (merged.duration === 'auto') merged.duration = fallback
  return estimateCost(model.pricing, merged, { duration: fallback })
}
