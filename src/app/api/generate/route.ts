import { bad, fail, isEndpointId } from '@/lib/server/http'
import { startGeneration, type GenerateBody } from '@/lib/server/generate'

export async function POST(request: Request) {
  let body: GenerateBody
  try { body = await request.json() } catch { return bad('The request was not valid JSON.') }
  if (!isEndpointId(body?.endpoint)) return bad('Choose a model first.')
  if (!body.input || typeof body.input !== 'object') return bad('Missing model settings.')
  try { return Response.json(await startGeneration(body)) } catch (e) { return fail(e) }
}
