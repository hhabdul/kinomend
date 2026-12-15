/** "8:48 PM", or "Mon 8:48 PM" when it isn't today. Shared by the server's messages and the status bar. */
export function clock(ms: number, now = Date.now()) {
  const d = new Date(ms), sameDay = d.toDateString() === new Date(now).toDateString()
  return d.toLocaleString(undefined, { ...(sameDay ? {} : { weekday: 'short' }), hour: 'numeric', minute: '2-digit' })
}
