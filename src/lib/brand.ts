// The product's name in one place, and the names it had before, which installs made then still use.
// Plain TypeScript (no Next.js or Node imports), so screens, the server, the MCP server and scripts can all use it.

/** What the app is called. */
export const APP_NAME = 'Kinomend'
/** The name in folder and file names, settings and the AI connection. */
export const APP_SLUG = 'kinomend'

/**
 * The name the app had until version 1.1 ("Take One"). Installs made before then keep their folders, background service
 * and settings, so everything that finds them looks for the new name first and then the old one.
 */
export const LEGACY = {
  name: 'Take One',
  slug: 'take-one',
  /** The installer's settings file beside app/ and data/. */
  config: 'takeone.json',
  /** The background service on each system. */
  service: { mac: 'com.takeone.app', linux: 'takeone.service', windows: 'Take One' },
  /** Saved browser settings and drafts (localStorage and sessionStorage keys). */
  storage: 'takeone.',
  /** The Mac login item a source checkout can have, to run the studio from source at login. */
  sourceService: 'com.takeone.studio',
  /** Library entries the studio made itself (action shots, films, edits, sounds) were typed with these. */
  jobTypes: ['take-one/', 'takeone/'],
  /** Which of them used the second prefix; every other one used the first. */
  shortJobTypes: ['beat', 'effect', 'recording', 'voice'],
  /** The first version with the current name. Going back to an earlier one puts the older names back. */
  renamedIn: '1.1.0',
} as const

/** Saved browser settings and drafts start with this. */
export const STORAGE_PREFIX = 'kinomend.'
/** Library entries the studio makes itself (not a model's) are typed kinomend/<what>. */
export const JOB_TYPE_PREFIX = 'kinomend/'

/** A library entry's type under its current name (entries saved before the rename used the old prefixes). */
export function currentJobType(endpoint: string): string {
  for (const old of LEGACY.jobTypes) if (endpoint.startsWith(old)) return JOB_TYPE_PREFIX + endpoint.slice(old.length)
  return endpoint
}

/** A library entry's type as versions from before the rename wrote it, for going back to one of them. */
export function legacyJobType(endpoint: string): string {
  if (!endpoint.startsWith(JOB_TYPE_PREFIX)) return endpoint
  const what = endpoint.slice(JOB_TYPE_PREFIX.length)
  return ((LEGACY.shortJobTypes as readonly string[]).includes(what) ? LEGACY.jobTypes[1] : LEGACY.jobTypes[0]) + what
}

/** The installer's settings file for new installs. */
export const CONFIG_FILE = 'kinomend.json'

/**
 * A setting from the environment: KINOMEND_<name>, or TAKEONE_<name> as set by installs and scripts from before the
 * rename (an older start script runs the first start after an update, so both have to work).
 */
export function brandEnv(name: string, env: Record<string, string | undefined> = process.env): string | undefined {
  const value = env[`KINOMEND_${name}`]
  return value !== undefined && value !== '' ? value : env[`TAKEONE_${name}`]
}
