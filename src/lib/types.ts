import type { Pricing } from './pricing'

export type Mode = 'image' | 'video' | 'edit' | 'audio'
export type MediaKind = 'image' | 'video' | 'audio' | 'other'

/** One endpoint from fal's live catalog, trimmed to what the studio needs. */
export type Provider = 'fal' | 'higgsfield' | 'openrouter' | 'codex' | 'custom'

export type CatalogModel = {
  id: string
  /** Who runs it. Higgsfield ids carry a "higgsfield:" prefix, OpenRouter ids "openrouter:". */
  provider?: Provider
  title: string
  category: string
  lab: string | null
  family: string | null
  description: string
  thumbnail: string | null
  date: string
  tags: string[]
  pricing: Pricing
  /** The endpoint to use when the person attaches an image (text → image/video pairs). */
  withImage?: string
}

export type FieldKind = 'text' | 'textarea' | 'enum' | 'boolean' | 'integer' | 'number' | 'media' | 'media-list' | 'json'
export type FieldRole =
  | 'prompt' | 'negative' | 'aspect' | 'size' | 'resolution' | 'duration' | 'count' | 'audio'
  | 'quality' | 'voice' | 'seed' | 'media' | 'hidden' | 'advanced'

export type Field = {
  name: string
  label: string
  kind: FieldKind
  role: FieldRole
  required: boolean
  nullable: boolean
  description?: string
  /** What the empty input says, when the studio's general hint doesn't fit this model. */
  placeholder?: string
  options?: (string | number)[]
  default?: unknown
  min?: number
  max?: number
  media?: 'image' | 'video' | 'audio' | 'any'
}

export type ModelSchema = { id: string; fields: Field[] }

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled'

export type Output = {
  kind: MediaKind
  /** Local copy, served by /api/media. */
  url: string
  remoteUrl?: string
  contentType?: string
  width?: number
  height?: number
  fileName: string
}

export type Job = {
  id: string
  batchId?: string
  endpoint: string
  modelTitle: string
  mode: Mode
  prompt: string
  input: Record<string, unknown>
  status: JobStatus
  provider?: Provider
  /** Who started it: the studio UI, Claude (through the MCP connection), the Codex Director chat, or a long video. */
  source?: 'studio' | 'claude' | 'codex' | 'film'
  /** A failed run that can work again later (the plan's picture limit resets): when, in ms. */
  retryAt?: number
  requestId?: string
  statusUrl?: string
  responseUrl?: string
  cancelUrl?: string
  queuePosition?: number
  /** What a multi-step run is doing now ("Storyboarding", "Rendering"), when the provider says. */
  stage?: string
  error?: string
  createdAt: number
  finishedAt?: number
  estCost: number | null
  outputs: Output[]
  /** Text results (prompt helpers, transcripts). */
  text?: string
  favorite?: boolean
  trashedAt?: number
  /** Failed attempts to download a finished result (retried on the next poll). */
  downloadTries?: number
  /** The creation this one retries, when it's a retry. */
  parentId?: string
}

/** A collection the user made: a named group of creations, like a project folder. */
export type Collection = {
  id: string
  name: string
  /** Creations in it, newest added first. */
  jobIds: string[]
  createdAt: number
  updatedAt: number
}

export type CastMember = {
  id: string
  name: string
  images: string[]   // local /api/media URLs
  createdAt: number
}

export type Settings = {
  falKey?: string
  /** Higgsfield API credentials, "KEY_ID:KEY_SECRET". */
  higgsfieldKey?: string
  /** OpenRouter API key, "sk-or-…". Runs OpenRouter image models and the prompt helper. */
  openrouterKey?: string
  dailyBudget?: number
  /** Never use Higgsfield, even with a key saved: no runs, no uploads to its storage. */
  higgsfieldOff?: boolean
  /** Use my plans only: nothing charged per run starts (subscriptions and this computer's own tools only). */
  planOnly?: boolean
  /** How files on this Mac reach models that need a link: the studio's own tunnel, or a provider's storage. */
  publicLinks?: 'tunnel' | 'provider'
  enhancerModel: string
  /** Models the person pinned into each mode's picker, beyond the curated ones. */
  pinned: Partial<Record<Mode, string[]>>
  /** Keep Codex on its newest version by itself (on unless turned off). */
  codexAutoUpdate?: boolean
  /** The same for the other assistants' command-line tools (each on unless turned off). */
  assistantAutoUpdate?: Partial<Record<AssistantId, boolean>>
  /** Keep Blender and ffmpeg on their newest releases (on unless turned off). */
  toolsAutoUpdate?: boolean
  /** Prepare Kinomend's own updates in the background (on unless turned off). */
  appAutoUpdate?: boolean
  /** Which signed-in subscription new Director chats use. */
  directorAssistant?: AssistantId
}

export type PublicSettings = Omit<Settings, 'falKey' | 'higgsfieldKey' | 'openrouterKey'> & {
  hasKey: boolean; keySource: 'settings' | 'env' | null; keyHint: string | null
  hasHiggsfield: boolean; higgsfieldSource: 'settings' | 'env' | null; higgsfieldHint: string | null
  hasOpenRouter: boolean; openrouterSource: 'settings' | 'env' | null; openrouterHint: string | null
  /** A ChatGPT plan is signed in to Codex on this Mac. */
  hasCodex: boolean
  /** Something can make things: the ChatGPT plan, or a key that's allowed to run (plans only rules keys out). */
  canCreate: boolean
  /** The studio's public-link tunnel address while it's open. */
  tunnelUrl: string | null
}

/** A service the user added in Settings: OpenAI-compatible (OpenAI, xAI, Together, a local server…) or Replicate. */
export type CustomProviderKind = 'openai' | 'replicate'
export type CustomModel = {
  /** The provider's own model id ("gpt-image-1", "black-forest-labs/flux-schnell"). */
  id: string
  mode: 'image' | 'edit' | 'video'
  title?: string
  /** What the user pays per image (or per second of video), for estimates and the daily limit. null when unknown. */
  price: number | null
}
export type CustomProvider = { id: string; name: string; kind: CustomProviderKind; baseUrl: string; key: string; models: CustomModel[]; createdAt: number }
export type PublicCustomProvider = Omit<CustomProvider, 'key'> & { keyHint: string | null }

export type OrBalance = {
  /** What can still be spent through this key: the smallest of the account balance, the key's cap and any budget. null when no limit is known. */
  left: number | null
  account: number | null
  keyRemaining: number | null
  budgetRemaining: number | null
  usageToday: number | null
  /** Why the account balance is missing: OpenRouter only gives it to management keys. */
  accountNote?: string
  at: number
}

export type Spend = { today: number; month: number; total: number; byModel: { endpoint: string; title: string; usd: number; runs: number }[]; byDay: { day: string; usd: number }[] }

// ---------- Codex (ChatGPT plan) ----------
export type CodexWindow = { usedPercent: number; minutes: number | null; resetsAt: number | null }
export type CodexLimits = { fiveHour: CodexWindow | null; week: CodexWindow | null; credits: string | null; reached: string | null; allowed: boolean | null }
export type CodexModel = { id: string; name: string; description: string; isDefault: boolean; efforts: string[]; defaultEffort: string; images: boolean }
export type CodexStatus = {
  installed: boolean
  version: string | null
  latest: string | null
  updateAvailable: boolean
  updating: boolean
  updateError: string | null
  autoUpdate: boolean
  signedIn: boolean
  email: string | null
  plan: string | null
  login: { id: string; method: 'browser' | 'device'; authUrl?: string; verificationUrl?: string; userCode?: string; startedAt: number; done: boolean; success: boolean; error: string | null } | null
  limits: CodexLimits | null
  /** The plan's picture limit is reached: pictures can be made again at this time (ms). */
  picturesPausedUntil?: number | null
  /** The pause time is only when the studio checks again: the plan gave no reset time. */
  picturesPauseGuessed?: boolean
  /** Pictures the plan's image tool made today (since local midnight), counted by the studio. */
  picturesToday?: number
  models: CodexModel[]
  /** Animated loops from the image tool: true once seen working, false once refused, null before either. */
  gifLoops: boolean | null
  error: string | null
}

/** A subscription the studio can drive through its maker's own command-line tool. */
export type AssistantId = 'chatgpt' | 'claude' | 'gemini' | 'copilot' | 'grok'

export type AssistantStatus = {
  id: AssistantId
  name: string
  /** The plans that include it, as the maker names them. */
  plans: string
  installed: boolean
  version: string | null
  /** Newest published version; null when the maker doesn't publish one the studio can read. */
  latest: string | null
  updateAvailable: boolean
  /** An install or update is running now. */
  busy: 'install' | 'update' | null
  autoUpdate: boolean
  /** null when the tool can't say without a sign-in attempt. */
  signedIn: boolean | null
  account: string | null
  /** Models the Director can run on with this plan ('' is the tool's own default). */
  models: { id: string; label: string }[]
  /** Installing opens Terminal (the maker's installer) instead of running inside the studio. */
  installInTerminal: boolean
  /** The last install, update or sign-in problem, in plain words. */
  error: string | null
}

/** One entry in a Director chat, as the browser shows it. */
export type ChatEntry =
  | { kind: 'user'; id: string; text: string; images?: string[]; at: number }
  | { kind: 'assistant'; id: string; text: string; phase?: string; at: number }
  | { kind: 'tool'; id: string; tool: string; label: string; status: 'running' | 'done' | 'failed'; detail?: string; jobIds?: string[]; at: number }
  | { kind: 'image'; id: string; status: 'running' | 'done' | 'failed'; url?: string; jobId?: string; prompt?: string; error?: string; at: number }
  | { kind: 'error'; id: string; text: string; at: number }

export type ChatSummary = { id: string; title: string; createdAt: number; updatedAt: number
  /** Which subscription runs this chat; absent means ChatGPT (chats made before there was a choice). */
  assistant?: AssistantId
}
export type ChatThread = ChatSummary & {
  entries: ChatEntry[]; running: boolean; model: string | null; effort: string | null
  /** The last change this copy includes (see ChatEvent.seq); absent on a copy made in the browser. */
  seq?: number
}

/** Something the Director asks the open studio window to do. */
export type UiCommand =
  | { type: 'navigate'; path: string }
  | { type: 'open'; jobId: string }
  | { type: 'prefill'; mode: Mode; endpoint?: string; prompt?: string; media?: string[] }
  | { type: 'toast'; text: string }
  | { type: 'editor'; projectId: string }

/** Blender on this computer, for the setup popup: found or not, installing, and the last test render. */
export type BlenderSetup = {
  os: 'mac' | 'windows' | 'linux'
  found: boolean
  version: string | null
  /** Why Blender can't be used, when it can't. */
  reason: string | null
  /** Kinomend can install Blender itself: Homebrew is on this Mac, or blender.org makes a build for this PC. */
  canInstall: boolean
  installing: boolean
  /** The installer's latest progress line while it runs. */
  installLine: string | null
  installError: string | null
  testing: boolean
  /** The last test render with the Blender found now, or null when it hasn't run. */
  test: { ok: boolean; version: string; ms: number; error: string | null } | null
  /**
   * The system's sandbox that 3D film scenes run Blender in (written scripts never run without it). `fix` is what to
   * do when it's missing: a command to type when `command` is true, otherwise a sentence.
   */
  sandbox: { ok: boolean; why: string | null; fix: string | null; command: boolean }
}

/** What this Mac has for Kinomend, for Settings: the version, ffmpeg, and how to connect an AI. */
/** Kinomend's own updates. Only an installed copy updates itself; a copy run from source updates with git. */
export type AppUpdate = {
  installed: boolean
  current: string
  /** The newest release, when it is newer than this copy. */
  latest: string | null
  /** What's new in `latest`, from its CHANGELOG.md. */
  notes: string | null
  /** What's new in this version, from this copy's CHANGELOG.md. */
  currentNotes: string | null
  state: 'idle' | 'checking' | 'downloading' | 'installing' | 'building' | 'ready' | 'error'
  /** The last line of progress while an update is being prepared. */
  step?: string
  error?: string
  checkedAt?: number
  auto: boolean
  /** The version "Go back" returns to, when it is older than this one. */
  previous: string | null
  /**
   * A version Kinomend stepped away from, which updates won't install by themselves: it kept stopping right after it
   * took over, or the user went back from it.
   */
  skipped: { version: string; why: 'stopped' | 'back' } | null
}

export type MacSetup = {
  os: 'mac' | 'windows' | 'linux'
  version: string
  ffmpeg: boolean
  /** How to install ffmpeg on this system, as one command. */
  ffmpegInstall: string
  tools: ToolStatus[]
  /** Blender and ffmpeg update themselves while nothing is being made. */
  autoUpdate: boolean
  /** Commands that add Kinomend's tools to Claude Code and Codex. */
  mcp: { claude: string; codex: string }
  /** Whether each AI app already has Kinomend's tools. */
  ai: { claude: AIConnection; codex: AIConnection }
}

/** An AI app and Kinomend: connected, installed but not connected, not on this computer, or it didn't answer. */
export type AIConnection = 'connected' | 'not-connected' | 'not-installed' | 'unknown'

export type ToolId = 'blender' | 'ffmpeg'

/** A tool Kinomend uses, its newest release, and whether Kinomend can update it here. */
export type ToolStatus = {
  id: ToolId
  name: string
  installed: boolean
  version: string | null
  latest: string | null
  /** False when the newest release couldn't be looked up just now (offline, say), so "up to date" isn't known. */
  checked: boolean
  updateAvailable: boolean
  /** Kinomend can update it here: Homebrew on a Mac, the copy Kinomend installed, or winget on Windows. */
  canUpdate: boolean
  /** The system's own updates keep it current (Linux packages), so Kinomend doesn't look for releases. */
  system: boolean
  updating: boolean
  /** The updater's latest progress line while it runs. */
  line: string | null
  error: string | null
}
