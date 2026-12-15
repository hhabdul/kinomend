/** Lets the tunnel check it can reach this computer. */
export function GET() {
  return new Response('ok', { headers: { 'Cache-Control': 'no-store' } })
}
