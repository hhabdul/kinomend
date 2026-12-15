import { computeSpend } from '@/lib/server/jobs'

export async function GET() {
  return Response.json(await computeSpend())
}
