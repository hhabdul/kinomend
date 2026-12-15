/**
 * Runs once when the studio's server starts. Films and action shots that were being made when it last stopped pick up
 * where they left off (every step is saved, and runs already sent to a service are waited on, not resent). Then the
 * tools the studio uses (Blender, ffmpeg and the AI apps), and an installed Kinomend itself, are kept on their newest
 * releases: checked every six hours and updated only while nothing is being made.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { resumeFilms } = await import('./lib/server/films/boot')
  resumeFilms()
  const { resumeAll: resumeActionShots } = await import('./lib/server/motion/engine')
  setTimeout(() => {
    try { resumeActionShots() } catch (e) { console.error('[motion] couldn’t resume action shots:', e) }
  }, 4000).unref?.()
  const bootedAt = Date.now()
  const keepCurrent = async () => {
    // Each step on its own, so one failing doesn't stop the others.
    try {
      const { autoUpdateTools } = await import('./lib/server/setup/tools')
      await autoUpdateTools()
    } catch (e) { console.error('[tools] keeping Blender and ffmpeg current failed:', e) }
    try {
      const [{ autoUpdate: autoUpdateAssistants }, { busyAssistants }] = await Promise.all([
        import('./lib/server/assistants/tools'), import('./lib/server/codex/chat'),
      ])
      const busy = busyAssistants()
      await autoUpdateAssistants(id => !busy.has(id))
    } catch (e) { console.error('[tools] keeping the AI apps current failed:', e) }
    try {
      const { keepAppCurrent } = await import('./lib/server/update')
      await keepAppCurrent(Date.now() - bootedAt)
    } catch (e) { console.error('[update] keeping Kinomend current failed:', e) }
  }
  setTimeout(() => { void keepCurrent() }, 2 * 60_000).unref?.()
  setInterval(() => { void keepCurrent() }, 30 * 60_000).unref?.()
}
