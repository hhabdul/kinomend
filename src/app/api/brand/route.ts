import { fail } from '@/lib/server/http'
import { getBrand, setBrand } from '@/lib/server/brand'

/** The brand kit (colours and fonts). */
export async function GET() {
  return Response.json(await getBrand())
}

/** PUT { colors?, heading?, body?, logo? } changes the brand kit. */
export async function PUT(request: Request) {
  try { return Response.json(await setBrand((await request.json().catch(() => ({}))) ?? {})) } catch (e) { return fail(e) }
}
