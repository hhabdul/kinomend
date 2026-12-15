'use client'
import { useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError } from '@/lib/client/api'
import { acceptsImages, buildInput, estimate, frameFields, keepsFrames, shown, type MediaState } from '@/lib/client/compose'
import { MODES, pickById, picksFor, PROVIDER_LABEL, providerOfId, sameModelOn } from '@/lib/featured'
import { applyPresets, CAMERA_MOVES, LOOKS } from '@/lib/presets'
import { unfinished } from '@/lib/library/sets'
import { formatUsd } from '@/lib/pricing'
import { clock } from '@/lib/time'
import type { CatalogModel, Field, Mode, ModelSchema, OrBalance, Provider } from '@/lib/types'
import { useApp, type Handoff } from '../AppState'
import { Icon } from '../Icon'
import { planAllowance } from '../codex/PlanUsage'
import { FieldControl } from './FieldControl'
import { JobCard } from './JobCard'
import { ActionNudge } from './ActionNudge'
import { AttachRow, ShapePill, usePromptDrop, type AttachSlot } from './ComposerParts'
import { carriesMedia, MediaSlot, MediaThumb } from './MediaSlot'
import { ModelPicker, priceText } from './ModelPicker'

const SHAPE_ROLES = new Set(['aspect', 'size', 'resolution', 'duration', 'count', 'audio', 'quality', 'voice'])
const SHAPE_ORDER = ['aspect', 'size', 'resolution', 'duration', 'quality', 'voice', 'count', 'audio']
const SHORT: Record<string, string> = { aspect: 'Aspect ratio', size: 'Size', resolution: 'Resolution', duration: 'Length', count: 'Images', audio: 'Sound', quality: 'Quality', voice: 'Voice' }

const IDEAS: Record<Mode, string[]> = {
  image: [
    'A lighthouse keeper’s kitchen at dawn, steam rising from a copper kettle, soft window light',
    'Studio product shot of a matte black wristwatch on wet slate, dramatic rim light',
    'Portrait of an elderly fisherman in a yellow raincoat, overcast harbour, 85mm',
    'A poster that reads “NIGHT MARKET” in bold neon letters over a rainy Tokyo alley',
  ],
  video: [
    'A paper boat drifts down a rain-soaked street gutter at night, neon reflections ripple around it',
    'A barista pours latte art in slow motion, steam curling, warm café light',
    'Drone shot rising over a misty pine forest at sunrise, revealing a mountain lake',
    'A golden retriever runs through autumn leaves toward the camera, joyful, sun flares',
  ],
  edit: ['Change the background to a sunlit beach', 'Make it look like a 1970s film photograph', 'Remove the person in the background', 'Turn day into a rainy night'],
  audio: ['A warm, friendly narrator welcoming listeners to a cooking show', 'Lo-fi hip hop beat with soft piano and vinyl crackle, 80 bpm', 'Thunder rolling over distant hills, light rain on a tin roof', 'Upbeat synth-pop jingle for a tech product launch'],
}

const SCRIPTS = [
  'Welcome back to the kitchen. Today we’re making the simplest bread you’ll ever bake.',
  'Introducing Aurora: the lamp that wakes you with the light of a real sunrise.',
  'Chapter one. The storm had been building over the harbour all afternoon.',
]

type RunOn = 'cheapest' | Provider
/** Services charged per run. */
const PAID: string[] = ['fal', 'higgsfield', 'openrouter']
type Saved = { selected?: string[]; values?: Record<string, unknown>; presets?: string[]; runOn?: RunOn }
const storeKey = (mode: Mode) => `kinomend.studio.${mode}`
function loadSaved(mode: Mode): Saved { try { return JSON.parse(localStorage.getItem(storeKey(mode)) ?? '{}') } catch { return {} } }
function save(mode: Mode, s: Saved) { try { localStorage.setItem(storeKey(mode), JSON.stringify(s)) } catch { /* private mode */ } }
/** The prompt being written, kept for this tab only: a trip to Settings or a reload doesn't lose it, a new day starts clean. */
const draftKey = (mode: Mode) => `kinomend.studio.${mode}.draft`
function loadDraft(mode: Mode): string { try { return sessionStorage.getItem(draftKey(mode)) ?? '' } catch { return '' } }
function saveDraft(mode: Mode, text: string) { try { if (text) sessionStorage.setItem(draftKey(mode), text); else sessionStorage.removeItem(draftKey(mode)) } catch { /* private mode */ } }
/** The pictures and clips attached to that draft, by the links the studio serves them at (a local preview can't outlive the page). */
const draftMediaKey = (mode: Mode) => `kinomend.studio.${mode}.media`
const lasting = (media: MediaState): MediaState => Object.fromEntries(Object.entries(media)
  .map(([k, list]) => [k, Array.isArray(list) ? list.filter(u => typeof u === 'string' && !/^(blob|data):/.test(u)) : []] as const)
  .filter(([, list]) => list.length))
function loadDraftMedia(mode: Mode): MediaState {
  try { const m: unknown = JSON.parse(sessionStorage.getItem(draftMediaKey(mode)) ?? '{}'); return m && typeof m === 'object' ? lasting(m as MediaState) : {} } catch { return {} }
}
function saveDraftMedia(mode: Mode, media: MediaState) {
  const keep = lasting(media)
  try { if (Object.keys(keep).length) sessionStorage.setItem(draftMediaKey(mode), JSON.stringify(keep)); else sessionStorage.removeItem(draftMediaKey(mode)) } catch { /* private mode */ }
}

/** Where the composer starts: a ?model= link, a hand-off from another page, or your last session here. */
function initialState(mode: Mode, fromUrl: string | null, h: Handoff | null) {
  const framesMode = mode === 'image' || mode === 'video'
  const saved = loadSaved(mode)
  let first = fromUrl ?? h?.endpoint ?? saved.selected?.[0] ?? picksFor(mode)[0]?.id
  // A job made with a model's "with image" endpoint maps back to the model itself.
  const parent = first ? pickById(first) : undefined
  if (parent && parent.withImage === first && framesMode) first = parent.id
  const out = {
    selected: fromUrl || h?.endpoint ? [first!] : saved.selected?.length ? saved.selected : [first!],
    compare: !fromUrl && !h && (saved.selected?.length ?? 0) > 1,
    presets: saved.presets ?? [],
    runOn: (saved.runOn ?? 'cheapest') as RunOn,
    prompt: h ? '' : loadDraft(mode),
    // A hand-off with settings of its own (Reuse settings) starts from those; one that brings only words (Home) keeps
    // the shape and size chosen here last time.
    values: (h && Object.keys(h.input ?? {}).some(k => k !== 'prompt' && k !== 'text') ? {} : saved.values ?? {}) as Record<string, unknown>,
    media: (h ? {} : loadDraftMedia(mode)) as MediaState,
    pendingMedia: null as { url: string; field?: string }[] | null,
  }
  if (!h) return out
  const input = h.input ?? {}
  // A hand-off that brings no words (Animate a picture, say) keeps what you were writing here.
  out.prompt = h.prompt || String(input.prompt ?? input.text ?? '') || loadDraft(mode)
  for (const [k, val] of Object.entries(input)) {
    if (k === 'prompt' || k === 'text') continue
    const list = Array.isArray(val) ? val.map(String) : [String(val)]
    if (!/_urls?$|^input_references$/.test(k)) out.values[k] = val
    else if (!framesMode) out.media[k] = list
    else if (/end|tail|last/.test(k)) out.media.end = list.slice(0, 1)
    else if (mode === 'video' && /^(input_references|reference_image_urls)$/.test(k)) out.media.references = list
    else out.media.refs = [...(out.media.refs ?? []), ...list]
  }
  if (h.media?.length) {
    if (framesMode) out.media.refs = [...(out.media.refs ?? []), ...h.media.map(x => x.url)]
    else out.pendingMedia = h.media
  }
  return out
}

/** Tells the model how to read the layout guide image. Shown under the slot, so nothing is added silently. */
function layoutSentence(asStart: boolean) {
  return `${asStart ? 'The first frame is a layout guide' : 'The last reference image is a layout guide, not content'}: keep its blacked-out area completely empty (no products, food, text or objects there) and place products only in the open areas. Keep the framing so that area stays clear.`
}

const newSeed = () => Math.floor(Math.random() * 2 ** 31)
const newBatchId = () => `b${Date.now().toString(36)}`

/** "480p" → 480, "2k" → 2000: to sort resolution options from smallest to largest. */
function resRank(r: unknown) {
  const m = String(r).toLowerCase().match(/(\d+(?:\.\d+)?)\s*(k|p)?/)
  return m ? Number(m[1]) * (m[2] === 'k' ? 1000 : 1) : 0
}

export function Studio({ mode }: { mode: Mode }) {
  const { jobs, jobsLoaded, upsertJob, toast, settings, openSettings, setConnectOpen, handoff, setHandoff, reloadSpend, codex } = useApp()
  const [openedAt] = useState(() => Date.now())
  const params = useSearchParams()
  const info = MODES.find(m => m.mode === mode)!
  const framesMode = mode === 'image' || mode === 'video'

  const [initial] = useState(() => initialState(mode, params.get('model'), handoff && handoff.mode === mode ? handoff : null))
  // A link's ?model= picks the model once; left in the address, a reload would undo a model chosen since.
  const linkedModel = params.get('model')
  useEffect(() => {
    if (!linkedModel) return
    const url = new URL(window.location.href)
    url.searchParams.delete('model')
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
  }, [linkedModel])
  const [catalog, setCatalog] = useState<CatalogModel[]>([])
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string[]>(initial.selected)
  const [compare, setCompare] = useState(initial.compare)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [prompt, setPrompt] = useState(initial.prompt)
  const [values, setValues] = useState<Record<string, unknown>>(initial.values)
  const [media, setMedia] = useState<MediaState>(initial.media)
  const [presets, setPresets] = useState<string[]>(initial.presets)
  const [runOn, setRunOn] = useState<RunOn>(initial.runOn)
  const [orLeft, setOrLeft] = useState<OrBalance | null>(null)
  const [schemas, setSchemas] = useState<Record<string, ModelSchema>>({})
  const [layoutAs, setLayoutAs] = useState<'start' | 'reference'>('reference')
  /**
   * What the models get: the composer's slots plus the layout guide, placed as the start frame or as
   * one more reference (video), or as a reference (image). A start-frame guide replaces the start frame.
   */
  const layoutUrl = framesMode ? media.layout?.[0] : undefined
  // Video models that can't take reference photos get the guide as the start frame instead.
  const refCapable = mode === 'video' && selected.some(id => [...sameModelOn(id, mode, true), ...sameModelOn(id, mode, false)].some(e => schemas[e] && frameFields(schemas[e]).refList))
  const layoutStart = mode === 'video' && (layoutAs === 'start' || !refCapable)
  const runMedia = useMemo<MediaState>(() => {
    if (!layoutUrl) return media
    if (layoutStart) return { ...media, refs: [layoutUrl] }
    if (mode === 'video') return { ...media, references: [...(media.references ?? []), layoutUrl] }
    return { ...media, refs: [...(media.refs ?? []), layoutUrl] }
  }, [media, layoutUrl, layoutStart, mode])
  const [schemaError, setSchemaError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [enhancing, setEnhancing] = useState(false)
  const [tried, setTried] = useState(false)
  const pendingMedia = useRef(initial.pendingMedia)
  const [tray, setTray] = useState<'attach' | 'look' | null>(null)
  const [dropOver, setDropOver] = useState(false)
  /** Pictures still uploading, across every slot: shown in the box, and Generate waits for them. */
  const [uploads, setUploads] = useState(0)
  const onBusy = useCallback((d: number) => setUploads(n => Math.max(0, n + d)), [])
  const updateSlot = (id: string) => (fn: (prev: string[]) => string[]) => setMedia(m => ({ ...m, [id]: id === 'layout' ? fn(m[id] ?? []).slice(-1) : fn(m[id] ?? []) }))
  const trayToggle = useRef<HTMLButtonElement>(null)

  // ---------- Load the catalog once ----------
  useEffect(() => {
    api.catalog().then(c => setCatalog(c.models)).catch(e => setCatalogError((e as Error).message))
  }, [])
  const byId = useMemo(() => new Map(catalog.map(m => [m.id, m])), [catalog])

  // Consume a hand-off from another page once it has seeded the initial state.
  useEffect(() => { if (handoff?.mode === mode) setHandoff(null) }, [handoff, mode, setHandoff])

  // ---------- Which endpoint each selected model will actually call ----------
  const hasFrames = (runMedia.refs?.length ?? 0) > 0 || (runMedia.end?.length ?? 0) > 0 || (runMedia.references?.length ?? 0) > 0
  const endpointFor = useCallback((id: string) => {
    const withImage = byId.get(id)?.withImage ?? pickById(id)?.withImage
    return framesMode && hasFrames && withImage && withImage !== id ? withImage : id
  }, [byId, framesMode, hasFrames])

  /**
   * The same model on every service that offers it (fal, Higgsfield, OpenRouter), the endpoint
   * itself first. With images attached, a service whose version can't take them drops out.
   */
  const twinsOf = useCallback((endpoint: string) => {
    const withImages = framesMode && hasFrames
    // A twin is only offered when it keeps everything attached (end frame, every reference).
    // Before the catalog arrives nothing is known, so the endpoint stands alone. After, only services
    // that actually list the model are offered (fal sometimes drops one that others still sell).
    if (!byId.size) return [endpoint]
    const listed = sameModelOn(endpoint, mode, withImages).filter(e => byId.has(e) && (e === endpoint || !withImages || !schemas[e] || (acceptsImages(schemas[e]) && keepsFrames(schemas[e], runMedia))))
    return listed.length ? listed : [endpoint]
  }, [byId, mode, framesMode, hasFrames, schemas, runMedia])

  const needed = useMemo(() => {
    const ids = new Set<string>()
    const add = (x?: string) => { if (x) for (const t of twinsOf(x)) ids.add(t) }
    for (const id of selected) {
      add(id)
      if (framesMode) add(byId.get(id)?.withImage ?? pickById(id)?.withImage)
    }
    return [...ids]
  }, [selected, byId, framesMode, twinsOf])

  useEffect(() => {
    let alive = true
    for (const id of needed) {
      if (schemas[id]) continue
      api.schema(id).then(s => { if (alive) setSchemas(prev => ({ ...prev, [id]: s })) }).catch(e => { if (alive) setSchemaError((e as Error).message) })
    }
    return () => { alive = false }
  }, [needed, schemas])


  // What's left on the OpenRouter key, refreshed when a run finishes (that's when OpenRouter charges).
  const finishedCount = jobs.filter(j => j.status === 'done' || j.status === 'failed').length
  useEffect(() => {
    if (!settings?.hasOpenRouter) return
    let alive = true
    api.balance().then(b => { if (alive) setOrLeft(b.openrouter) }).catch(() => {})
    return () => { alive = false }
  }, [settings?.hasOpenRouter, finishedCount])

  // Remember choices per mode.
  useEffect(() => { save(mode, { selected, values, presets, runOn }) }, [mode, selected, values, presets, runOn])
  useEffect(() => { saveDraft(mode, prompt) }, [mode, prompt])
  useEffect(() => { saveDraftMedia(mode, media) }, [mode, media])

  // ---------- Inputs and cost for every selected model ----------
  const finalPrompt = useMemo(() => {
    const list = (mode === 'video' ? CAMERA_MOVES : mode === 'image' ? LOOKS : []).filter(p => presets.includes(p.id))
    const base = applyPresets(prompt, list)
    return layoutUrl ? `${base.trim()}\n\n${layoutSentence(layoutStart)}` : base
  }, [prompt, presets, mode, layoutUrl, layoutStart])

  /** Charged per run while plans only is on: the plan and the person's own services run (the server allows those on this computer). */
  const offPlan = useCallback((endpoint: string) => !!settings?.planOnly && PAID.includes(providerOfId(endpoint)), [settings])
  const hasProvider = useCallback((endpoint: string) => {
    const p = providerOfId(endpoint)
    if (offPlan(endpoint)) return false
    return p === 'higgsfield' ? !!settings?.hasHiggsfield : p === 'openrouter' ? !!settings?.hasOpenRouter : p === 'codex' ? !!settings?.hasCodex : p === 'custom' ? true : !!settings?.hasKey
  }, [settings, offPlan])

  // A run on the plan while it's at its limit fails, so say it before Generate, not after.
  const allowance = codex?.signedIn ? planAllowance(codex.limits) : null
  const planAtLimit = !!allowance?.atLimit

  /** Pick the service for an endpoint: the person's choice, else the cheapest one they can use. */
  const routeFor = useCallback((base: string, costOf: (e: string) => number | null) => {
    const options = twinsOf(base)
    if (options.length < 2) return options[0] ?? base
    const want = runOn !== 'cheapest' ? options.find(o => providerOfId(o) === runOn) : undefined
    // A service picked before plans only was turned on gives way to the same model in the plan.
    if (want && !offPlan(want)) return want
    const usable = options.filter(hasProvider)
    // The plan at its limit can't run until it's back: Cheapest goes to the next service that can, if there is one.
    const now = planAtLimit ? usable.filter(o => providerOfId(o) !== 'codex') : usable
    const pool = now.length ? now : usable.length ? usable : options
    return pool.slice().sort((a, b) => (costOf(a) ?? Infinity) - (costOf(b) ?? Infinity))[0]
  }, [twinsOf, runOn, hasProvider, offPlan, planAtLimit])

  const basePlans = useMemo(() => selected.map(id => {
    const costOf = (e: string) => {
      const sc = schemas[e]
      if (!sc) return null
      try { return estimate(byId.get(e), sc, buildInput(sc, values, runMedia, { prompt: finalPrompt, framesMode }).input) } catch { return null }
    }
    const base = endpointFor(id)
    const endpoint = routeFor(base, costOf)
    const options = twinsOf(base)
    const choices = options.length > 1 ? options.map(e => ({ endpoint: e, cost: costOf(e), usable: hasProvider(e) })) : []
    const schema = schemas[endpoint]
    const model = byId.get(endpoint)
    const title = pickById(id)?.name ?? byId.get(id)?.title ?? id
    if (!schema) return { id, endpoint, title, choices, schema: null, input: {}, missing: [] as string[], cost: null as number | null, error: null as string | null }
    try {
      const built = buildInput(schema, values, runMedia, { prompt: finalPrompt, framesMode })
      return { id, endpoint, title, choices, schema, input: built.input, missing: built.missing, cost: estimate(model, schema, built.input), error: null }
    } catch (e) {
      return { id, endpoint, title, choices, schema, input: {}, missing: [], cost: null, error: (e as Error).message }
    }
  }), [selected, endpointFor, routeFor, twinsOf, hasProvider, schemas, byId, values, runMedia, finalPrompt, framesMode])
  const plans = basePlans

  const primaryId = selected[0]
  const primaryEndpoint = plans[0]?.endpoint ?? (primaryId ? endpointFor(primaryId) : undefined)
  const primarySchema = primaryEndpoint ? schemas[primaryEndpoint] ?? null : null
  const baseSchema = primaryId ? schemas[primaryId] ?? null : null
  const withImageId = primaryId ? byId.get(primaryId)?.withImage ?? pickById(primaryId)?.withImage : undefined
  const imageSchema = withImageId ? schemas[withImageId] ?? null : baseSchema

  // Place media handed over from another page into the first matching slot once the schema is known.
  useEffect(() => {
    if (!primarySchema || !pendingMedia.current) return
    const next: MediaState = { ...media }
    for (const item of pendingMedia.current) {
      const kind = /\.(mp4|webm|mov)$/i.test(item.url) ? 'video' : /\.(mp3|wav|aac|m4a|flac|ogg)$/i.test(item.url) ? 'audio' : 'image'
      const field = (item.field && primarySchema.fields.find(f => f.name === item.field)) ?? primarySchema.fields.find(f => f.role === 'media' && (f.media === kind || f.media === 'any') && !/mask/i.test(f.name) && !(next[f.name]?.length))
      if (field) next[field.name] = field.kind === 'media-list' ? [...(next[field.name] ?? []), item.url] : [item.url]
    }
    pendingMedia.current = null
    setMedia(next)
  }, [primarySchema, media])

  const totalCost = plans.every(p => p.cost != null) ? plans.reduce((s, p) => s + (p.cost ?? 0), 0) : null
  /** Every run goes to the ChatGPT plan (Codex): nothing is charged per run. */
  const allOnPlan = plans.length > 0 && plans.every(p => providerOfId(p.endpoint) === 'codex')
  /** With "Use my plans only" on: the chosen models that are charged per run, by name. */
  // Only once the catalog is in: before that a model's plan twin isn't known yet.
  const onPlanAtLimit = allowance?.atLimit && plans.some(p => providerOfId(p.endpoint) === 'codex') ? allowance : null
  // A model that would run on the plan was moved off it while it's at its limit (by Cheapest, or because the chosen
  // service doesn't sell it): say why this run is charged.
  const offPlanForNow = allowance?.atLimit ? plans.filter(p => providerOfId(p.endpoint) !== 'codex' && p.choices.some(c => providerOfId(c.endpoint) === 'codex')
    && (runOn === 'cheapest' || !p.choices.some(c => providerOfId(c.endpoint) === runOn))) : []
  const offPlanOn = [...new Set(offPlanForNow.map(p => PROVIDER_LABEL[providerOfId(p.endpoint)]))].join(' and ')
  const notInPlan = byId.size ? plans.filter(p => offPlan(p.endpoint)).map(p => p.title).join(' and ') : ''
  const orPlans = plans.filter(p => providerOfId(p.endpoint) === 'openrouter')
  const orCost = orPlans.length && orPlans.every(p => p.cost != null) ? orPlans.reduce((s, p) => s + (p.cost ?? 0), 0) : null
  const missing = [...new Set(plans.flatMap(p => p.missing))]
  const loadingSchema = plans.some(p => !p.schema)

  const setValue = (name: string, v: unknown) => setValues(prev => ({ ...prev, [name]: v }))


  // ---------- Generate ----------
  /** The same runs with some settings changed (Draft and Finalize), on the same services. */
  const withValues = (over: Record<string, unknown>) => plans.map(p => {
    if (!p.schema) return p
    try {
      const built = buildInput(p.schema, { ...values, ...over }, runMedia, { prompt: finalPrompt, framesMode })
      return { ...p, input: built.input, missing: built.missing, cost: estimate(byId.get(p.endpoint), p.schema, built.input), error: null }
    } catch (e) { return { ...p, error: (e as Error).message } }
  })

  const generate = async (over?: Record<string, unknown>) => {
    setTried(true)
    const plans = over ? withValues(over) : basePlans
    const missing = [...new Set(plans.flatMap(p => p.missing))]
    const planError = plans.find(p => p.error)?.error
    const blocked = plans.find(p => !hasProvider(p.endpoint))
    if (blocked) {
      const which = providerOfId(blocked.endpoint)
      // Stays in the studio so nothing attached is lost; Settings is one press away.
      if (offPlan(blocked.endpoint)) {
        toast({ text: `${blocked.title} is charged per run, and you’ve chosen plans only. Pick a model in your plan.`, action: { label: 'Settings', run: () => openSettings('spending') } })
        return
      }
      if (which === 'codex') {
        setConnectOpen(true)
        toast({ text: `Connect your ChatGPT plan to run ${blocked.title}.` })
        return
      }
      openSettings('keys')
      toast({ text: which === 'higgsfield' && settings?.higgsfieldOff ? `Higgsfield is turned off in Settings. Pick another service for ${blocked.title}, or turn it back on.` : `Add your ${PROVIDER_LABEL[which]} API key to run ${blocked.title}.` })
      return
    }
    if (missing.length) { toast({ text: `Add ${missing.join(' and ').toLowerCase()} first.`, tone: 'error' }); return }
    if (planError) { toast({ text: planError, tone: 'error' }); return }
    setSubmitting(true)
    const batchId = selected.length > 1 ? newBatchId() : undefined
    try {
      const results = await Promise.allSettled(plans.map(p => api.generate({ endpoint: p.endpoint, modelTitle: p.title, mode, prompt: finalPrompt, input: p.input, estCost: p.cost, batchId })))
      for (const r of results) {
        if (r.status === 'fulfilled') upsertJob(r.value)
        else {
          const e = r.reason as ApiError
          toast({ text: e.message, tone: 'error', action: e.status === 402 || e.status === 401 ? { label: 'Settings', run: () => openSettings('keys') } : e.status === 403 ? { label: 'Settings', run: () => openSettings('spending') } : undefined })
        }
      }
      reloadSpend()
    } finally {
      setSubmitting(false)
    }
  }

  // ---------- Draft, then final ----------
  // A cheap low-resolution draft with a fixed seed to check the layout, then the same prompt, seed and
  // photos at full resolution on the same service. Same seed keeps the result close; models don't promise identical.
  const resField = primarySchema?.fields.find(f => f.role === 'resolution' && f.kind === 'enum')
  const seedField = primarySchema?.fields.find(f => f.role === 'seed')
  const resOptions = (resField?.options ?? []).slice().sort((a, b) => resRank(a) - resRank(b))
  const draftRes = resOptions.find(o => /^480p$/i.test(String(o))) ?? resOptions[0]
  // The final is made at the resolution the person chose, so a draft is only offered when it is smaller than that.
  const chosenRes = resField ? shown(resField, values) as string | number | undefined : undefined
  const finalRes = chosenRes !== undefined && resOptions.some(o => String(o) === String(chosenRes)) ? chosenRes : resOptions.find(o => /^1080p$/i.test(String(o))) ?? resOptions.at(-1)
  const canDraft = mode === 'video' && selected.length === 1 && !!resField && draftRes !== undefined && finalRes !== undefined && resRank(draftRes) < resRank(finalRes)
  const seedNow = seedField ? values[seedField.name] : undefined
  const draftOver = canDraft ? { [resField!.name]: draftRes, ...(seedField && seedNow != null ? { [seedField.name]: seedNow } : {}) } : null
  const finalOver = canDraft ? { [resField!.name]: finalRes } : null
  const draftCost = draftOver ? withValues(draftOver)[0]?.cost ?? null : null
  const finalCost = finalOver ? withValues(finalOver)[0]?.cost ?? null : null
  // Drafts only help when a run costs money; on a plan the full version costs the same nothing.
  // ... and only when the draft really costs less (some models charge the same at every size).
  const draftable = canDraft && !allOnPlan && finalCost != null && finalCost > 0 && draftCost != null && draftCost < finalCost
  const [draftFirst, setDraftFirst] = useState(false)
  const [drafted, setDrafted] = useState(false)
  const shownCost = draftable && draftFirst ? draftCost : totalCost
  const draft = () => {
    if (!draftOver) return
    setDrafted(true)
    // A seed is picked once, on the first draft, and kept until "New seed".
    const over = seedField && seedNow == null ? { ...draftOver, [seedField.name]: newSeed() } : draftOver
    setValues(v => ({ ...v, ...over }))
    generate(over)
  }
  const finalize = () => { if (finalOver) generate(finalOver) }
  const go = () => {
    if (uploads > 0) { toast({ text: 'Wait for the pictures to finish uploading.' }); return }
    if (draftable && draftFirst) draft(); else generate()
  }

  const enhance = async () => {
    if (!prompt.trim()) { toast({ text: 'Write a few words first, then enhance them.' }); return }
    if (!settings?.hasKey && !settings?.hasOpenRouter) { toast({ text: 'Enhance uses an OpenRouter or fal key. Add one in Settings, or write the prompt yourself.' }); return }
    setEnhancing(true)
    const before = prompt
    try {
      const r = await api.enhance(prompt, mode)
      setPrompt(r.prompt)
      toast({ text: 'Prompt enhanced.', action: { label: 'Undo', run: () => setPrompt(before) } })
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'error' })
    } finally {
      setEnhancing(false)
    }
  }

  // ---------- Fields to draw ----------
  const fields = primarySchema?.fields ?? []
  const promptField = fields.find(f => f.role === 'prompt')
  const shape = fields.filter(f => SHAPE_ROLES.has(f.role)).sort((a, b) => SHAPE_ORDER.indexOf(a.role) - SHAPE_ORDER.indexOf(b.role))
  const frames = frameFields(imageSchema)
  // Tools show the inputs they need up front (required ones, else the first); the rest wait in Advanced.
  const allMedia = fields.filter(f => f.role === 'media')
  const canTakeImages = framesMode && (!!withImageId || acceptsImages(baseSchema))
  // A model here that takes media of its own (footage, a logo) instead of start and end frames shows it up front.
  const ownMedia = framesMode && !canTakeImages && allMedia.length > 0
  const mediaFields = ownMedia ? allMedia.filter(f => !/mask/i.test(f.name)).slice(0, 3) : framesMode ? [] : allMedia.some(f => f.required) ? allMedia.filter(f => f.required) : allMedia.slice(0, 1)
  const shownMedia = new Set(framesMode && !ownMedia ? [frames.list, frames.start, frames.end, frames.refList, frameFields(primarySchema).refList].filter(Boolean) as string[] : mediaFields.map(f => f.name))
  const advanced = fields.filter(f => f.role === 'advanced' || f.role === 'seed' || f.role === 'negative' || (f.role === 'media' && !shownMedia.has(f.name)))
  const refsMultiple = !!frames.list
  // "Reference photos" for models that take them next to a start frame (OpenRouter video). Shown when
  // any service for this model takes them; adding photos then routes to one that does.
  const refTwin = primaryId ? twinsOf(endpointFor(primaryId)).map(e => schemas[e]).find(s => s && frameFields(s).refList) : undefined
  const refField = refTwin?.fields.find(f => f.name === frameFields(refTwin).refList)
  const presetList = mode === 'video' ? CAMERA_MOVES : mode === 'image' ? LOOKS : []
  const primaryPick = primaryId ? pickById(primaryId) : undefined
  const primaryModel = primaryEndpoint ? byId.get(primaryEndpoint) : undefined
  // Runs that didn't finish show here for an hour after; older ones wait in the library's "Didn't finish" tray.
  const feed = jobs.filter(j => j.mode === mode && !(unfinished(j) && openedAt - (j.finishedAt ?? j.createdAt) > 3600_000))
  const runChoices = plans.length === 1 ? plans[0].choices : []

  // The pictures a prompt can carry, in the order people reach for them.
  const slots: AttachSlot[] = !canTakeImages ? [] : [
    mode === 'video'
      ? { id: 'refs', label: 'Start frame', short: 'Start', hint: 'Animate this image.', multiple: false, max: 1 }
      : { id: 'refs', label: refsMultiple ? 'References' : 'Reference', short: 'Ref', hint: 'A face, product or style to keep.', multiple: refsMultiple, max: 8 },
    ...(refField ? [{ id: 'references', label: 'Reference photos', short: 'Ref', hint: 'Products or faces to keep in the shot.', multiple: true, max: refField.max ?? 9 }] : []),
    ...(mode === 'video' && frames.end && (media.refs?.length ?? 0) > 0 ? [{ id: 'end', label: 'End frame', short: 'End', hint: 'The shot lands on this image.', multiple: false, max: 1 }] : []),
    { id: 'layout', label: 'Layout guide', short: 'Layout', hint: 'A board with an area blacked out to keep empty.', multiple: false, max: 1 },
  ]
  const primaryDrop = usePromptDrop(slots[0], { urls: media.refs ?? [], update: updateSlot('refs'), onBusy })
  const attached = slots.flatMap(sl => (media[sl.id] ?? []).map((url, i) => ({ slot: sl.id, short: sl.short, url, i })))

  return (
    <div className="studio">
      <section className="composer" aria-label="Composer">
        <div className="composer-scroll">
          <div className="composer-head">
            <h1>{info.title}</h1>
          </div>

          {/* Model */}
          <button className="model-button" onClick={() => setPickerOpen(true)} aria-haspopup="dialog">
            <span className="model-glyph">{byId.get(primaryId ?? '')?.thumbnail ? <img src={byId.get(primaryId ?? '')!.thumbnail!} alt="" /> : <Icon name={mode === 'edit' ? 'edit' : mode} />}</span>
            <span className="model-text">
              <span className="model-label">{selected.length > 1 ? 'Models' : 'Model'}</span>
              <strong>{selected.length > 1 ? `${selected.length} side by side` : primaryPick?.name ?? byId.get(primaryId ?? '')?.title ?? (catalogError ? primaryId : 'Loading models')}</strong>
              <span>{selected.length > 1 ? plans.map(p => p.title).join(', ') : primaryModel ? priceText(primaryModel.pricing) : catalogError ?? ' '}</span>
            </span>
            <span className="model-change">Change</span>
          </button>

          {/* Media for edit and audio tools */}
          {mediaFields.map(f => (
            <MediaSlot key={f.name} label={f.label} kind={f.media ?? 'any'} multiple={f.kind === 'media-list'} required={f.required || (mediaFields.length === 1 && !ownMedia)}
              urls={media[f.name] ?? []} onChange={urls => setMedia(m => ({ ...m, [f.name]: urls }))} showCast={f.media === 'image'}
              hint={f.media === 'video' ? 'Drop a video, or click Add.' : f.media === 'audio' ? 'Drop an audio file, or click Add.' : f.media === 'any' ? 'Drop clips or pictures, or click Add.' : 'Drop an image, or click Add.'} />
          ))}

          {/* The prompt, with its pictures and look inside it */}
          {(promptField || !primarySchema) && (
            <div className={`prompt-box${dropOver ? ' over' : ''}`}
              onDragOver={slots.length ? e => { if (!carriesMedia(e.dataTransfer)) return; e.preventDefault(); setDropOver(true) } : undefined}
              onDragLeave={() => setDropOver(false)}
              onDrop={slots.length ? e => { setDropOver(false); if (!carriesMedia(e.dataTransfer)) return; e.preventDefault(); primaryDrop.drop(e.dataTransfer) } : undefined}>
              <textarea
                aria-label={promptField?.name === 'text' ? 'Text to speak' : 'Prompt'}
                placeholder={promptField?.placeholder ? promptField.placeholder : promptField?.name === 'text' ? 'Type what the voice should say' : mode === 'video' ? 'Describe the shot: subject, action, camera, light, sound' : mode === 'edit' ? (promptField && !promptField.required ? 'Optional: describe a change, or leave it empty' : 'Describe the change you want') : mode === 'audio' ? 'Describe the sound or music' : 'Describe the image you want'}
                value={prompt}
                onChange={e => setPrompt(e.target.value)}
                onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); go() } }}
              />
              {(attached.length > 0 || uploads > 0) && (
                <div className="attached">
                  {attached.map(a => (
                    <figure key={a.slot + a.url + a.i} className="att">
                      <MediaThumb url={a.url} onRemove={() => { updateSlot(a.slot)(prev => prev.filter((_, j) => j !== a.i)); trayToggle.current?.focus() }} />
                      <figcaption>{a.short}</figcaption>
                    </figure>
                  ))}
                  {Array.from({ length: uploads }, (_, i) => <figure key={`up${i}`} className="att"><div className="thumb"><span className="busy"><span className="spinner" /></span></div></figure>)}
                </div>
              )}
              {layoutUrl && (
                <div className="layout-line">
                  {mode === 'video' && (
                    <div className="segmented layout-as" role="group" aria-label="Use the layout guide as">
                      <button aria-pressed={!layoutStart} onClick={() => setLayoutAs('reference')} disabled={!refCapable} title={refCapable ? undefined : 'This model doesn’t take reference photos'}>As a reference</button>
                      <button aria-pressed={layoutStart} onClick={() => setLayoutAs('start')}>As the start frame</button>
                    </div>
                  )}
                  <details className="layout-note">
                    <summary>The layout guide adds one line to your prompt{layoutStart && (media.refs?.length ?? 0) > 0 ? ' and replaces the start frame' : ''}.</summary>
                    <p>“{layoutSentence(layoutStart)}”</p>
                  </details>
                </div>
              )}
              {(mode === 'image' || mode === 'video') && <ActionNudge prompt={prompt} />}
              <div className="prompt-tools">
                {slots.length > 0 && (
                  <button ref={trayToggle} className={`tool${tray === 'attach' ? ' on' : ''}`} aria-expanded={tray === 'attach'} onClick={() => setTray(t => t === 'attach' ? null : 'attach')}>
                    <Icon name="plus" />{mode === 'video' ? 'Image' : 'Reference'}
                  </button>
                )}
                {presetList.length > 0 && (
                  <button className={`tool${tray === 'look' || presets.length ? ' on' : ''}`} aria-expanded={tray === 'look'} onClick={() => setTray(t => t === 'look' ? null : 'look')}>
                    <Icon name={mode === 'video' ? 'film' : 'palette'} />{presets.length ? presetList.filter(p => presets.includes(p.id)).map(p => p.label).join(', ') : mode === 'video' ? 'Camera' : 'Look'}
                  </button>
                )}
                <span className="grow" />
                {promptField?.name !== 'text' && (
                  <button className="tool" onClick={enhance} disabled={enhancing}>{enhancing ? <span className="spinner" /> : <Icon name="sparkle" />}Enhance</button>
                )}
              </div>
              {tray === 'attach' && (
                <div className="tray">
                  {slots.map(sl => <AttachRow key={sl.id} slot={sl} urls={media[sl.id] ?? []} update={updateSlot(sl.id)} onBusy={onBusy} />)}
                  <p className="tray-note">Or drop pictures onto the box.</p>
                </div>
              )}
              {tray === 'look' && (
                <div className="tray">
                  <div className="chips">
                    {presetList.map(p => (
                      <button key={p.id} className="chip" aria-pressed={presets.includes(p.id)} onClick={() => setPresets(list => list.includes(p.id) ? list.filter(x => x !== p.id) : [...list.slice(-1), p.id])}>{p.label}</button>
                    ))}
                  </div>
                  <p className="tray-note">Pick up to two. They add a few words to your prompt.</p>
                </div>
              )}
              {primaryDrop.ui}
            </div>
          )}

          {/* Shape */}
          {shape.length > 0 && (
            <div className="shape-row">
              {shape.map(f => <ShapePill key={f.name} field={f} values={values} onChange={setValue} label={SHORT[f.role] ?? f.label} />)}
            </div>
          )}

          {schemaError && !primarySchema && <p className="inline-error">{schemaError}</p>}
          {loadingSchema && !schemaError && <p className="small faint"><span className="spinner" style={{ display: 'inline-block', verticalAlign: '-3px', marginRight: '.4rem' }} />Loading model settings</p>}

          {/* Everything else */}
          {(advanced.length > 0 || runChoices.length > 1) && (
            <details className="advanced">
              <summary>More settings<Icon name="down" /></summary>
              {runChoices.length > 1 && (
                <div className="group run-on-group">
                  <span className="group-title">Run on<span className="faint">{runOn === 'cheapest' ? 'Cheapest you can use' : ''}</span></span>
                  <div className="segmented run-on" role="group" aria-label="Run on">
                    <button aria-pressed={runOn === 'cheapest'} onClick={() => setRunOn('cheapest')}>Cheapest</button>
                    {runChoices.map(c => {
                      const which = providerOfId(c.endpoint)
                      return (
                        <button key={c.endpoint} aria-pressed={runOn === which} onClick={() => setRunOn(which)} title={c.usable ? undefined : offPlan(c.endpoint) ? 'Charged per run. You’ve chosen plans only.' : `Add your ${PROVIDER_LABEL[which]} key in Settings to use this`}>
                          {PROVIDER_LABEL[which]}<span className="price-tag">{which === 'codex' && c.cost === 0 ? 'Included' : formatUsd(c.cost)}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}
              {advanced.length > 0 && (
                <>
                  <div className="controls">
                    {advanced.map(f => f.role === 'media'
                      ? <div key={f.name} className="control wide"><MediaSlot label={f.label} kind={f.media ?? 'any'} multiple={f.kind === 'media-list'} urls={media[f.name] ?? []} onChange={urls => setMedia(m => ({ ...m, [f.name]: urls }))} /></div>
                      : <FieldControl key={f.name} field={f as Field} values={values} onChange={setValue} />)}
                  </div>
                  <p className="small faint" style={{ marginTop: '.9rem' }}>Leave anything blank to use the model’s default.</p>
                </>
              )}
            </details>
          )}
        </div>

        <div className="composer-foot">
          {draftable && (
            <div className="draft-toggle">
              <button className="switch" role="switch" aria-checked={draftFirst} aria-label="Draft first" onClick={() => setDraftFirst(d => !d)} />
              <span><strong>Draft first</strong> at {String(draftRes)} to check it cheaply{draftCost != null ? `, ${formatUsd(draftCost)}` : ''}</span>
            </div>
          )}
          <div className="generate-row">
            {draftable && drafted && (
              <button className="secondary finalize" onClick={finalize} disabled={submitting || loadingSchema || uploads > 0} title={seedField ? `Same prompt, seed and pictures at ${finalRes}` : 'This model can’t fix a seed, so the final may differ a little from the draft.'}>
                Finalize {String(finalRes)}
              </button>
            )}
            <button className="primary" data-magnetic title="Generate (⌘↵)" onClick={go} disabled={submitting || loadingSchema || uploads > 0 || !selected.length}>
              {submitting ? <><span className="spinner" />Sending</> : uploads > 0 ? <><span className="spinner" />Uploading</> : draftable && draftFirst ? `Draft at ${String(draftRes)}` : selected.length > 1 ? `Generate with ${selected.length} models` : 'Generate'}
            </button>
            <span className="cost" aria-live="polite">
              <strong>{shownCost === 0 && allOnPlan ? 'Included' : shownCost != null ? formatUsd(shownCost, { approx: true }) : 'Varies'}</strong>
              <span>{shownCost === 0 && allOnPlan ? 'in your plan' : shownCost != null ? 'estimated' : 'exact cost after'}</span>
            </span>
          </div>
          {tried && missing.length > 0 && <span className="foot-note warn">Needs {missing.join(' and ').toLowerCase()}.</span>}
          {orCost != null && orLeft?.left != null && orCost > orLeft.left && <span className="foot-note warn">This costs {formatUsd(orCost)}; you have {formatUsd(orLeft.left)} left on OpenRouter.</span>}
          {settings && !settings.canCreate && <span className="foot-note">{settings.planOnly ? 'Connect your ChatGPT plan to start.' : 'Connect your ChatGPT plan, or add a key in Settings, to start.'} <button className="link" onClick={() => setConnectOpen(true)}>Connect ChatGPT</button></span>}
          {notInPlan && <span className="foot-note warn">{notInPlan} {notInPlan.includes(' and ') ? 'are' : 'is'} charged per run, and you’ve chosen plans only. Pick a model in your plan, or <button className="link" onClick={() => openSettings('spending')}>change that</button>.</span>}
          {onPlanAtLimit && <span className="foot-note warn">Your ChatGPT plan is at its limit{onPlanAtLimit.resetsAt ? ` until ${clock(onPlanAtLimit.resetsAt)}` : ''}, so this won’t run on it before then.{runChoices.length > 1 ? ' Pick another service under More settings, Run on.' : ''}</span>}
          {/* Charged where it would have been included, so it's a warning; said once when the note above already gives the limit. */}
          {offPlanForNow.length > 0 && allowance && <span className="foot-note warn">{onPlanAtLimit
            ? `${offPlanForNow.map(p => p.title).join(' and ')} ${offPlanForNow.length > 1 ? 'run' : 'runs'} on ${offPlanOn} for now, charged per run.`
            : `Your ChatGPT plan is at its limit${allowance.resetsAt ? ` until ${clock(allowance.resetsAt)}` : ''}, so ${offPlanForNow.length > 1 ? 'these run' : 'this runs'} on ${offPlanOn} for now.`}</span>}
          {allOnPlan && settings && !settings.hasCodex && settings.canCreate &&<span className="foot-note warn">This runs on your ChatGPT plan. <button className="link" onClick={() => setConnectOpen(true)}>Connect ChatGPT</button></span>}
        </div>
      </section>

      <section className="feed" aria-label="Results">
        <div className="feed-inner">
          {feed.length > 0 ? (
            <>
              <div className="feed-head"><h2>{feed.length} {feed.length === 1 ? 'creation' : 'creations'}</h2></div>
              <div className="feed-grid">{feed.map(j => <JobCard key={j.id} job={j} />)}</div>
            </>
          ) : jobsLoaded ? (
            <div className="feed-empty">
              <span className="art"><Icon name={mode === 'edit' ? 'edit' : mode} /></span>
              <h2>{info.empty}</h2>
              <p>{mode === 'edit' ? 'Add an image or video on the left, describe the change, and generate.' : mode === 'audio' ? 'Pick a tool on the left, then describe what you want to hear.' : 'Try one of these to start.'}</p>
              {(mode === 'image' || mode === 'video' || mode === 'audio') && (
                <div className="ideas">
                  {(promptField?.name === 'text' ? SCRIPTS : IDEAS[mode]).map(idea => <button key={idea} onClick={() => setPrompt(idea)}>{idea}</button>)}
                </div>
              )}
            </div>
          ) : null}
        </div>
      </section>

      {pickerOpen && (
        <ModelPicker
          mode={mode} catalog={catalog} selected={selected} compare={compare}
          onCompare={on => { setCompare(on); if (!on) setSelected(s => s.slice(0, 1)) }}
          onSelect={setSelected} onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  )
}
