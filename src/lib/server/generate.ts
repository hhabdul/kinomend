import 'server-only'
import { formatUsd } from '../pricing'
import { canRetry } from '../library/sets'
import type { Job, Mode } from '../types'
import { estimateFor, modeFor } from './estimate'
import { committedToday, refreshJob, submitting } from './jobs'
import { orBalance } from './openrouter'
import { cancel, providerOf, settled, submit } from './providers'
import { getSettings, listJobs, newId, patchJob, removeJobs, saveJob } from './store'

const err = (message: string, status: number) => Object.assign(new Error(message), { status })

export type GenerateBody = {
  endpoint: string
  modelTitle: string
  mode: Mode
  prompt?: string
  input: Record<string, unknown>
  estCost?: number | null
  batchId?: string
  source?: 'studio' | 'claude' | 'codex' | 'film'
  /** For pricing only: the seconds a model without a length setting will make. */
  billSeconds?: number
  /** The creation this run retries. */
  parentId?: string
}

/**
 * Prices a run on the server, checks it against the daily limit and the OpenRouter balance, saves the
 * job and sends it. Throws a user-facing error (with a status) when it can't run.
 */
export async function startGeneration(body: GenerateBody): Promise<Job> {
  // The server prices every run itself; a caller's estimate is only trusted when it's higher.
  // Models without a length setting (video edits) are billed on the seconds they're given.
  const priced = body.billSeconds ? { ...body.input, duration: body.billSeconds } : body.input
  const server = await estimateFor(body.endpoint, priced).catch(() => null)
  const client = typeof body.estCost === 'number' && Number.isFinite(body.estCost) && body.estCost >= 0 ? body.estCost : null
  body.estCost = server == null ? client : client == null ? server : Math.max(server, client)
  if (!body.mode) body.mode = await modeFor(body.endpoint)

  // Checking the limit and saving the job happen as one step, so runs started together
  // each see the ones before them (queued and running runs count, not just finished ones).
  const job = await admit(body)

  submitting.add(job.id)
  try {
    const sub = await submit(body.endpoint, body.input)
    // Only attach the run while the job is still waiting for it. If it was stopped or deleted
    // meanwhile, stop the run at the provider too rather than bring the job back.
    const ids = { requestId: sub.requestId, statusUrl: sub.statusUrl, responseUrl: sub.responseUrl, cancelUrl: sub.cancelUrl }
    const saved = await patchJob(job.id, ids, j => j.status === 'queued' && !j.statusUrl)
    if (!saved || saved.statusUrl !== sub.statusUrl) {
      await cancel({ ...job, ...ids }).catch(() => {})
      if (saved) return saved
      throw err('This creation was deleted before it started; the run was stopped.', 409)
    }
    // Results held only in memory are saved the moment they arrive, even with no browser watching.
    void settled(saved).then(() => refreshJob(saved.id)).catch(() => {})
    return saved
  } catch (error) {
    await removeJobs([job.id])
    throw error
  } finally {
    submitting.delete(job.id)
  }
}

const g = globalThis as unknown as { __admit?: Promise<unknown> }

async function admit(body: GenerateBody): Promise<Job> {
  const prev = g.__admit ?? Promise.resolve()
  let release!: () => void
  g.__admit = new Promise<void>(r => (release = r))
  await prev.catch(() => {})
  try {
    const settings = await getSettings()
    if (settings.dailyBudget && settings.dailyBudget > 0) {
      if (body.estCost == null) throw err(`Kinomend can’t price this model, so it can’t keep it within your ${formatUsd(settings.dailyBudget)} daily limit. Pick a model with a price, or turn the limit off in Settings.`, 402)
      const next = (await committedToday()) + body.estCost
      if (next > settings.dailyBudget) {
        throw err(`This would take today’s spend to ${formatUsd(next)}, over your ${formatUsd(settings.dailyBudget)} daily limit (runs still going count too). Raise the limit in Settings to continue.`, 402)
      }
    }
    // OpenRouter: check what the key can still spend. Runs still going haven't been charged yet, so they count against it.
    if (providerOf(body.endpoint).provider === 'openrouter' && body.estCost != null) {
      const bal = await orBalance().catch(() => null)
      if (bal?.left != null) {
        const pending = (await listJobs()).filter(j => j.provider === 'openrouter' && (j.status === 'queued' || j.status === 'running')).reduce((s, j) => s + (j.estCost ?? 0), 0)
        const left = Math.max(0, bal.left - pending)
        if (body.estCost > left) {
          throw err(`This costs about ${formatUsd(body.estCost)}, and you have ${formatUsd(left)} left on this OpenRouter key${pending ? ` (after ${formatUsd(pending)} for runs still going)` : ''}. Add credit at openrouter.ai/settings/credits, or try a draft at a lower resolution.`, 402)
        }
      }
    }
    const job = newJob(body)
    // Saved before it is sent, so a run the provider accepted can never go missing locally.
    await saveJob(job)
    return job
  } finally { release() }
}

function newJob(body: GenerateBody): Job {
  return {
    id: newId('j'),
    batchId: body.batchId,
    endpoint: body.endpoint,
    modelTitle: body.modelTitle || body.endpoint,
    mode: body.mode,
    prompt: body.prompt ?? String(body.input.prompt ?? body.input.text ?? ''),
    input: body.input,
    status: 'queued',
    provider: providerOf(body.endpoint).provider,
    source: body.source === 'claude' || body.source === 'codex' || body.source === 'film' ? body.source : 'studio',
    createdAt: Date.now(),
    estCost: typeof body.estCost === 'number' ? body.estCost : null,
    outputs: [],
    ...(body.parentId ? { parentId: body.parentId } : {}),
  }
}

/** Sends a failed or stopped run again with the same model and settings. The new run points back to it. */
export function retryJob(j: Job): Promise<Job> {
  if (!canRetry(j)) throw err('This one can’t be tried again from here. Make it again from its studio.', 409)
  return startGeneration({
    endpoint: j.endpoint, modelTitle: j.modelTitle, mode: j.mode, prompt: j.prompt, input: j.input,
    estCost: j.estCost, batchId: j.batchId, source: j.source, parentId: j.id,
  })
}

export { canRetry, isPiece } from '../library/sets'
