import 'server-only'
import { estimate } from '../client/compose'
import { modeForCategory } from '../featured'
import type { Mode } from '../types'
import { getModel } from './catalog'
import { getSchema } from './schema'

/** Server-side estimate for a raw input, using the model's live price and its schema defaults. */
export async function estimateFor(endpoint: string, input: Record<string, unknown>): Promise<number | null> {
  const [model, schema] = await Promise.all([getModel(endpoint), getSchema(endpoint).catch(() => null)])
  return estimate(model, schema, input)
}

/** Which studio a model belongs to (for the library), from its catalog category. */
export async function modeFor(endpoint: string): Promise<Mode> {
  const model = await getModel(endpoint)
  return (model && modeForCategory(model.category)) ?? 'image'
}
