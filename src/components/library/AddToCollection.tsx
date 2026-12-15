'use client'
import { useState } from 'react'
import { api } from '@/lib/client/api'
import { putCollection, reloadCollections, useCollections } from '@/lib/client/collections'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'

/** Adds creations to a collection: pick one, or name a new one. Undo takes them out again. */
export function AddToCollection() {
  const { collecting, setCollecting } = useApp()
  return collecting?.length ? <Picker ids={collecting} close={() => setCollecting(null)} /> : null
}

function Picker({ ids, close }: { ids: string[]; close: () => void }) {
  const { toast } = useApp()
  const { list, error: loadError } = useCollections()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const what = ids.length === 1 ? 'it' : `these ${ids.length}`

  const addTo = async (id: string, label: string) => {
    setBusy(true); setError(null)
    try {
      // Read from the server just before, so Undo takes out only what this added (not what was already there).
      const before = (await api.collections.list()).find(c => c.id === id)?.jobIds ?? []
      const after = await api.collections.change(id, { add: ids })
      const added = after.jobIds.filter(x => !before.includes(x))
      putCollection(after)
      close()
      toast({
        text: added.length ? `Added to ${label}.` : `Already in ${label}.`,
        action: added.length ? { label: 'Undo', run: () => {
          api.collections.change(id, { remove: added }).then(c => { putCollection(c); toast({ text: `Taken out of ${label} again.` }) }, e => toast({ text: `Couldn’t undo: ${(e as Error).message}`, tone: 'error' }))
        } } : undefined,
      })
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  const create = async () => {
    if (!name.trim()) return
    setBusy(true); setError(null)
    try {
      const c = await api.collections.create(name, ids)
      putCollection(c)
      close()
      toast({ text: `Made ${c.name}.` })
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <Dialog title="Add to a collection" onClose={close} className="collect">
      <form className="collect-new" onSubmit={e => { e.preventDefault(); void create() }}>
        <input value={name} onChange={e => setName(e.target.value)} maxLength={60} placeholder="New collection, like “Coffee ads”" aria-label="New collection name" />
        <button className="primary" type="submit" disabled={busy || !name.trim()}>Make</button>
      </form>
      {list === null && !loadError && <p className="help"><span className="spinner inline" />Loading your collections</p>}
      {list && list.length > 0 && (
        <ul className="collect-list" aria-label="Your collections">
          {list.map(c => {
            const has = ids.every(x => c.jobIds.includes(x))
            return (
              <li key={c.id}>
                <button onClick={() => addTo(c.id, c.name)} disabled={busy}>
                  <span className="collect-name">{c.name}</span>
                  <span className="faint small">{has ? <><Icon name="check" />Has {what}</> : `${c.jobIds.length} ${c.jobIds.length === 1 ? 'item' : 'items'}`}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {list?.length === 0 && <p className="help">Collections keep a project’s pictures and videos together, like folders.</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {!error && loadError && <p className="inline-error" role="alert">Couldn’t load your collections ({loadError}). <button className="link" onClick={() => void reloadCollections()}>Try again</button></p>}
    </Dialog>
  )
}
