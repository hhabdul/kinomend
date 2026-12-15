'use client'
import { useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/client/api'
import { putCollection, useCollections } from '@/lib/client/collections'
import { buildSets, unfinished, type LibrarySet } from '@/lib/library/sets'
import { formatUsd } from '@/lib/pricing'
import type { Collection, Job, Spend } from '@/lib/types'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { JobCard } from '../studio/JobCard'
import { MediaSlot } from '../studio/MediaSlot'
import { Paged, SetCard, SetSheet, UnfinishedTray, kindOf } from './LibraryParts'
import { useComputer } from '../Computer'

type Tab = 'sets' | 'all' | 'collections' | 'trash'
type Kind = 'any' | 'image' | 'video' | 'audio' | 'favorites'
const TABS: { id: Tab; label: string }[] = [{ id: 'sets', label: 'Sets' }, { id: 'all', label: 'Everything' }, { id: 'collections', label: 'Collections' }, { id: 'trash', label: 'Trash' }]
const KINDS: { id: Kind; label: string }[] = [{ id: 'any', label: 'All' }, { id: 'image', label: 'Images' }, { id: 'video', label: 'Videos' }, { id: 'audio', label: 'Audio' }, { id: 'favorites', label: 'Favourites' }]

const matches = (j: Job, words: string[], kind: Kind) =>
  (kind === 'any' || (kind === 'favorites' ? !!j.favorite : kindOf(j) === kind)) &&
  words.every(w => `${j.prompt} ${j.modelTitle}`.toLowerCase().includes(w))

/** 30 days of estimated spend: one series, bars on a baseline, a value on hover. */
function SpendChart({ spend }: { spend: Spend }) {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(...spend.byDay.map(d => d.usd), 0.01)
  const h = hover != null ? spend.byDay[hover] : null
  return (
    <figure className="spend-chart">
      <figcaption>
        <span>Daily spend, last 30 days</span>
        <span className="num faint">{h ? `${new Date(h.day + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}: ${formatUsd(h.usd)}` : `Peak ${formatUsd(max === 0.01 ? 0 : max)}`}</span>
      </figcaption>
      <div className="bars" role="img" aria-label={`Daily spend over the last 30 days. Total this month ${formatUsd(spend.month)}.`} onMouseLeave={() => setHover(null)}>
        {spend.byDay.map((d, i) => (
          <span key={d.day} className={`bar-hit${hover === i ? ' on' : ''}`} onMouseEnter={() => setHover(i)}>
            <i style={{ height: d.usd > 0 ? `${Math.max(4, (d.usd / max) * 100)}%` : 0 }} />
          </span>
        ))}
      </div>
    </figure>
  )
}

/**
 * The library, organised like a studio: sets stack the takes, variations and edits of one idea; collections
 * are the user's own projects; runs that didn't finish wait in a quiet tray instead of filling the grid.
 */
export function LibraryView() {
  const { here } = useComputer()
  const { jobs, jobsLoaded, spend, reloadSpend, cast, reloadCast, toast, upsertJob } = useApp()
  const [tab, setTab] = useState<Tab>('sets')
  const [kind, setKind] = useState<Kind>('any')
  const [q, setQ] = useState('')
  const [trash, setTrash] = useState<Job[] | null>(null)
  // The open set is remembered by its creations, not its id: trashing a take or adding an edit can change the id.
  const [openSet, setOpenSet] = useState<string[] | null>(null)
  const [openCollection, setOpenCollection] = useState<string | null>(null)
  const [castOpen, setCastOpen] = useState(false)
  const [spendOpen, setSpendOpen] = useState(false)
  const [draft, setDraft] = useState<{ id?: string; name: string; images: string[] } | null>(null)

  useEffect(() => { void reloadSpend() }, [reloadSpend])
  useEffect(() => {
    if (tab !== 'trash') return
    let alive = true
    api.jobs({ trash: true }).then(t => { if (alive) setTrash(t) }, () => { if (alive) setTrash([]) })
    return () => { alive = false }
  }, [tab, jobs])

  const words = useMemo(() => q.trim().toLowerCase().split(/\s+/).filter(Boolean), [q])
  const sets = useMemo(() => buildSets(jobs), [jobs])
  const shownSets = useMemo(() => sets.filter(s => s.items.some(j => matches(j, words, kind))), [sets, words, kind])
  const made = useMemo(() => jobs.filter(j => !unfinished(j) && matches(j, words, kind)), [jobs, words, kind])
  const failed = useMemo(() => jobs.filter(unfinished), [jobs])
  const total = jobs.length - failed.length
  const trashShown = useMemo(() => (trash ?? []).filter(j => matches(j, words, 'any')), [trash, words])
  const sheet = openSet ? sets.find(s => s.items.some(j => openSet.includes(j.id))) ?? null : null

  const restore = async (j: Job) => {
    try { upsertJob(await api.patchJob(j.id, { trashed: false })); setTrash(t => t?.filter(x => x.id !== j.id) ?? null); toast({ text: 'Restored.' }) } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) }
  }
  const destroy = async (j: Job) => {
    if (!window.confirm('Delete this for good? This removes the files from your computer and can’t be undone.')) return
    try { await api.deleteJob(j.id); setTrash(t => t?.filter(x => x.id !== j.id) ?? null); toast({ text: 'Deleted.' }) } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) }
  }
  const saveDraft = async () => {
    if (!draft) return
    try { await api.saveCast(draft); await reloadCast(); setDraft(null); toast({ text: `${draft.name} saved.` }) } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) }
  }

  const empty = (title: string, body: string, icon: 'library' | 'trash' | 'layers' = 'library') => (
    <div className="feed-empty library-empty">
      <span className="art"><Icon name={icon} /></span>
      <h2>{title}</h2>
      <p>{body}</p>
    </div>
  )
  const searching = words.length > 0 || kind !== 'any'
  // Typed words that match nothing, or a filter with nothing in it yet: each says what belongs there.
  const filteredEmpty = () => words.length ? empty('No matches', 'Try fewer or different words.')
    : kind === 'favorites' ? empty('No favourites yet', 'Press the heart on anything you make to keep it here.')
      : empty(`No ${KINDS.find(k => k.id === kind)?.label.toLowerCase() ?? 'creations'} yet`, 'They’ll collect here as you make them.')

  return (
    <div className="page library">
      <section className="section tight">
        <div className="section-inner">
          <div className="library-head">
            <div>
              <h1>Library</h1>
              <p>{jobsLoaded ? `${sets.length} ${sets.length === 1 ? 'set' : 'sets'} from ${total} ${total === 1 ? 'creation' : 'creations'}, saved on ${here}.` : `Everything you make, saved on ${here}.`}</p>
            </div>
            <div className="library-head-actions">
              {spend && <button className="secondary" onClick={() => setSpendOpen(true)}><span className="faint">This month</span> <strong className="num">{formatUsd(spend.month)}</strong></button>}
              <button className="secondary" onClick={() => setCastOpen(true)}><Icon name="user" width={16} height={16} />Characters{cast.length ? ` (${cast.length})` : ''}</button>
            </div>
          </div>

          <div className="library-toolbar">
            <div className="segmented library-tabs" role="group" aria-label="Show">
              {TABS.map(t => <button key={t.id} aria-pressed={tab === t.id} onClick={() => { setTab(t.id); setOpenCollection(null) }}>{t.label}</button>)}
            </div>
            {tab !== 'collections' && tab !== 'trash' && (
              <div className="segmented library-kinds" role="group" aria-label="Kind">
                {KINDS.map(k => <button key={k.id} aria-pressed={kind === k.id} onClick={() => setKind(k.id)}>{k.label}</button>)}
              </div>
            )}
            <input type="search" placeholder="Search prompts and models" value={q} onChange={e => setQ(e.target.value)} aria-label="Search the library" />
          </div>

          {(tab === 'sets' || tab === 'all') && failed.length > 0 && <UnfinishedTray jobs={failed} />}

          {tab === 'sets' && (!jobsLoaded ? <p className="help"><span className="spinner inline" />Loading</p>
            : shownSets.length === 0 ? (searching ? filteredEmpty() : empty('Nothing here yet', 'Everything you make collects here, grouped into sets: every take of an idea in one stack.'))
            : <Paged key={`s${kind}${q}`} grid="set-grid" items={shownSets} render={(s: LibrarySet) => <SetCard key={s.id} set={s} onOpen={() => setOpenSet(s.items.map(j => j.id))} />} />)}

          {tab === 'all' && (made.length === 0 ? (searching ? filteredEmpty() : empty('Nothing here yet', 'Your creations will collect here as you make them.'))
            : <Paged key={`a${kind}${q}`} items={made} render={(j: Job) => <JobCard key={j.id} job={j} />} />)}

          {tab === 'collections' && <Collections openId={openCollection} setOpenId={setOpenCollection} words={words} />}

          {tab === 'trash' && (trash === null ? <p className="help"><span className="spinner inline" />Loading</p>
            : trashShown.length === 0 ? empty(q ? 'No matches' : 'Trash is empty', q ? 'Try fewer or different words.' : 'Things you move to the trash wait here until you delete them for good.', 'trash')
            : <Paged key={`t${q}`} items={trashShown} render={(j: Job) => (
                <div key={j.id} className="trash-item">
                  <JobCard job={j} />
                  <div className="trash-actions"><button className="secondary" onClick={() => restore(j)}>Restore</button><button className="danger" onClick={() => destroy(j)}>Delete for good</button></div>
                </div>
              )} />)}
        </div>
      </section>

      {sheet && <SetSheet set={sheet} onClose={() => setOpenSet(null)} />}

      {spendOpen && spend && (
        <Dialog title="Spending" onClose={() => setSpendOpen(false)} className="wide">
          <div className="spend-row">
            <div className="stat"><span>Today</span><strong className="num">{formatUsd(spend.today)}</strong></div>
            <div className="stat"><span>This month</span><strong className="num">{formatUsd(spend.month)}</strong></div>
            <div className="stat"><span>All time</span><strong className="num">{formatUsd(spend.total)}</strong></div>
            <SpendChart spend={spend} />
          </div>
          {spend.byModel.length > 0 && (
            <table className="by-model-table">
              <thead><tr><th>Model</th><th className="r">Runs</th><th className="r">Estimated</th></tr></thead>
              <tbody>{spend.byModel.slice(0, 12).map(r => <tr key={r.endpoint}><td>{r.title}</td><td className="r num">{r.runs}</td><td className="r num">{formatUsd(r.usd)}</td></tr>)}</tbody>
            </table>
          )}
          <p className="small faint">Runs on your AI plans are included in the plan. Paid runs are estimated from each service’s published prices; your exact charges are on the service’s own billing page.</p>
        </Dialog>
      )}

      {castOpen && (
        <Dialog title="Characters" onClose={() => { setCastOpen(false); setDraft(null) }} className="wide">
          <p>A character is a name and a few reference images. Add one from any reference slot to keep a face or product consistent across images and videos.</p>
          {draft ? (
            <div className="form-row">
              <label className="field-label" htmlFor="cast-name">Name</label>
              <input id="cast-name" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Maya" />
              <MediaSlot label="Reference images" kind="image" multiple max={8} required urls={draft.images} onChange={images => setDraft({ ...draft, images })} hint="Clear, well-lit photos from a few angles work best." />
              <div className="dialog-actions"><button className="secondary" onClick={() => setDraft(null)}>Cancel</button><button className="primary" onClick={saveDraft}>Save character</button></div>
            </div>
          ) : (
            <>
              <div className="cast-grid">
                {cast.map(c => (
                  <div key={c.id} className="cast-card">
                    <div className="cast-faces">{c.images.slice(0, 3).map(u => <img key={u} src={u} alt="" />)}</div>
                    <strong>{c.name}</strong>
                    <span className="small faint">{c.images.length} {c.images.length === 1 ? 'image' : 'images'}</span>
                    <div className="row">
                      <button className="quiet" onClick={() => setDraft({ id: c.id, name: c.name, images: c.images })}>Edit</button>
                      <button className="danger" onClick={async () => { try { await api.deleteCast(c.id); await reloadCast(); toast({ text: `${c.name} removed.` }) } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) } }}>Remove</button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="dialog-actions"><button className="primary" onClick={() => setDraft({ name: '', images: [] })}><Icon name="plus" width={16} height={16} />New character</button></div>
            </>
          )}
        </Dialog>
      )}
    </div>
  )
}

/** The user's collections: a grid of covers, then one collection's creations. */
function Collections({ openId, setOpenId, words }: { openId: string | null; setOpenId: (id: string | null) => void; words: string[] }) {
  const { jobs, toast } = useApp()
  const { list, error } = useCollections()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  // Which collection is being renamed, so the form never carries over to another one.
  const [renamingState, setRenamingState] = useState<{ id: string; name: string } | null>(null)
  const byId = useMemo(() => new Map(jobs.map(j => [j.id, j])), [jobs])
  const open = list?.find(c => c.id === openId) ?? null
  const renaming = renamingState && renamingState.id === open?.id ? renamingState.name : null
  const setRenaming = (name: string | null) => setRenamingState(name === null || !open ? null : { id: open.id, name })
  /** The creations of a collection that can be shown here (finished, not in the trash, among those loaded). */
  const shownOf = (c: Collection) => c.jobIds.map(id => byId.get(id)).filter((j): j is Job => !!j && !j.trashedAt)

  const create = async () => {
    if (!name.trim()) return
    setBusy(true)
    try { const c = await api.collections.create(name); putCollection(c); setName(''); setOpenId(c.id) } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) } finally { setBusy(false) }
  }
  const rename = async (c: Collection) => {
    if (!renaming?.trim() || renaming.trim() === c.name) { setRenaming(null); return }
    try { putCollection(await api.collections.change(c.id, { name: renaming })); setRenaming(null) } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) }
  }
  const remove = async (c: Collection) => {
    try {
      await api.collections.remove(c.id)
      putCollection({ id: c.id, removed: true })
      setOpenId(null)
      toast({ text: `${c.name} deleted. Its creations are still in your library.`, action: { label: 'Undo', run: () => { api.collections.create(c.name, c.jobIds).then(putCollection, e => toast({ text: (e as Error).message, tone: 'error' })) } } })
    } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) }
  }
  const takeOut = async (c: Collection, j: Job) => {
    try {
      putCollection(await api.collections.change(c.id, { remove: [j.id] }))
      toast({ text: `Taken out of ${c.name}.`, action: { label: 'Undo', run: () => { api.collections.change(c.id, { add: [j.id] }).then(putCollection, e => toast({ text: (e as Error).message, tone: 'error' })) } } })
    } catch (e) { toast({ text: (e as Error).message, tone: 'error' }) }
  }

  if (error && !list) return <p className="inline-error" role="alert">{error}</p>
  if (!list) return <p className="help"><span className="spinner inline" />Loading</p>

  if (open) {
    const all = shownOf(open)
    const hidden = open.jobIds.length - all.length
    const items = all.filter(j => words.every(w => `${j.prompt} ${j.modelTitle}`.toLowerCase().includes(w)))
    return (
      <div className="collection-open">
        <div className="collection-head">
          <button className="quiet" onClick={() => setOpenId(null)}><Icon name="back" width={16} height={16} />Collections</button>
          {renaming !== null ? (
            <form className="collection-rename" onSubmit={e => { e.preventDefault(); void rename(open) }}>
              <input value={renaming} onChange={e => setRenaming(e.target.value)} maxLength={60} aria-label="Collection name" autoFocus onFocus={e => e.currentTarget.select()} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setRenaming(null) } }} />
              <button className="primary" type="submit">Save</button>
              <button className="quiet" type="button" onClick={() => setRenaming(null)}>Cancel</button>
            </form>
          ) : <h2>{open.name}</h2>}
          <div className="collection-tools">
            {renaming === null && <button className="quiet" onClick={() => setRenaming(open.name)}>Rename</button>}
            <button className="quiet danger-text" onClick={() => remove(open)}>Delete collection</button>
          </div>
        </div>
        {items.length === 0
          ? <div className="feed-empty library-empty"><span className="art"><Icon name="layers" /></span><h2>Nothing in {open.name} yet</h2><p>Press the collection button on any creation, or Add to a collection on a set, to put it here.</p></div>
          : <Paged key={open.id} items={items} render={(j: Job) => (
              <div key={j.id} className="trash-item">
                <JobCard job={j} />
                <div className="trash-actions"><button className="quiet" onClick={() => takeOut(open, j)}>Take out</button></div>
              </div>
            )} />}
        {hidden > 0 && <p className="faint small collection-hidden">{hidden === 1 ? '1 more is' : `${hidden} more are`} in the trash or no longer in your library.</p>}
      </div>
    )
  }

  return (
    <>
      <form className="collect-new library-new" onSubmit={e => { e.preventDefault(); void create() }}>
        <input value={name} onChange={e => setName(e.target.value)} maxLength={60} placeholder="Name a new collection" aria-label="New collection name" />
        <button className="primary" type="submit" disabled={busy || !name.trim()}><Icon name="plus" width={16} height={16} />Make collection</button>
      </form>
      {list.length === 0 ? (
        <div className="feed-empty library-empty"><span className="art"><Icon name="layers" /></span><h2>No collections yet</h2><p>Collections keep a project’s pictures and videos together, like folders. Make one above, then add to it from any creation.</p></div>
      ) : (
        <div className="collection-grid">
          {list.map(c => {
            const shown = shownOf(c)
            const covers = shown.filter(j => j.outputs.length > 0).slice(0, 3)
            return (
              <button key={c.id} className="collection-card" onClick={() => setOpenId(c.id)}>
                <span className="collection-covers" aria-hidden="true">
                  {covers.length ? covers.map(j => <CoverThumb key={j.id} job={j} />) : <span className="collection-blank"><Icon name="layers" /></span>}
                </span>
                <span className="collection-name">{c.name}</span>
                <span className="faint small">{shown.length} {shown.length === 1 ? 'item' : 'items'}</span>
              </button>
            )
          })}
        </div>
      )}
    </>
  )
}

function CoverThumb({ job }: { job: Job }) {
  const o = job.outputs[0]
  if (o.kind === 'image') return <img src={o.url} alt="" loading="lazy" />
  if (o.kind === 'video') return <video src={o.url} muted playsInline preload="metadata" />
  return <span className="collection-blank"><Icon name={o.kind === 'audio' ? 'audio' : 'library'} /></span>
}
