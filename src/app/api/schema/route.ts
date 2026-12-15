import { bad, fail, isEndpointId } from '@/lib/server/http'
import { getSchema } from '@/lib/server/schema'

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get('id')
  if (!isEndpointId(id)) return bad('Missing or invalid model id.')
  try {
    return Response.json(await getSchema(id))
  } catch (error) {
    return fail(error, 502)
  }
}
