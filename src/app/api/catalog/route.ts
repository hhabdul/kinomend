import { getCatalog } from '@/lib/server/catalog'
import { fail } from '@/lib/server/http'

export async function GET(request: Request) {
  try {
    const refresh = new URL(request.url).searchParams.get('refresh') === '1'
    return Response.json(await getCatalog({ refresh }))
  } catch {
    return fail(new Error('Could not reach fal’s model catalog. Check your internet connection and try again.'), 502)
  }
}
