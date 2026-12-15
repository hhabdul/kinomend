/**
 * The studio pages an AI may open in the window the user is looking at (studio_window navigate). Shared by the MCP
 * server, which checks before sending, and the studio, which checks again before showing.
 */
export const STUDIO_PATH = /^\/(image|video|edit|audio|editor|library|models|long(\?(film=[a-z0-9]{1,40}|mode=action|shot=a[a-z0-9]{6,40}))?)?$/
