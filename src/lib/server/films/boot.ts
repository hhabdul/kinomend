import { resumeAll } from './engine'

/** Resumes unfinished films a few seconds after start, once the server is answering. */
export function resumeFilms() {
  setTimeout(() => {
    try { resumeAll() } catch (e) { console.error('[films] couldn’t resume films:', e) }
  }, 4000).unref?.()
}
