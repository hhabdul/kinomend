'use client'
import { useMemo, useState } from 'react'
import { api } from '@/lib/client/api'
import { ELO_SOURCE, listedAnywhere, MODES, picksFor, PROVIDER_LABEL, type Pick } from '@/lib/featured'
import { formatUsd, unitLabel, type Pricing } from '@/lib/pricing'
import type { CatalogModel, Mode } from '@/lib/types'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'

export function priceText(p: Pricing | undefined, from = true): string {
  if (p?.unit === 'plan') return 'In your ChatGPT plan'
  if (!p || !p.base) return p?.unit === 'tokens' ? 'Billed by tokens' : 'Price not listed'
  return `${from && p.tiers.length > 1 ? 'from ' : ''}${formatUsd(p.base)} ${unitLabel(p.unit)}`
}

export function QualityBar({ elo }: { elo?: number }) {
  if (!elo) return <span className="faint">Not yet ranked</span>
  const pct = Math.max(6, Math.min(100, ((elo - 900) / 320) * 100))
  return <span className="quality" title={`Arena Elo ${elo} (${ELO_SOURCE})`}><span className="bar"><i style={{ width: `${pct}%` }} /></span>{elo}</span>
}

export function badgeClass(badge?: Pick['badge']) {
  if (!badge) return 'badge'
  if (badge === 'Best value' || badge === 'Cheapest') return 'badge value'
  if (badge === 'Best quality' || badge === 'Top ranked') return 'badge quality'
  return 'badge accent'
}

export function ModelPicker({ mode, catalog, selected, compare, onCompare, onSelect, onClose }: {
  mode: Mode; catalog: CatalogModel[]; selected: string[]; compare: boolean
  onCompare: (on: boolean) => void; onSelect: (ids: string[]) => void; onClose: () => void
}) {
  const { settings, reloadSettings, toast } = useApp()
  const [tab, setTab] = useState<'picks' | 'all'>('picks')
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<'newest' | 'cheapest'>('newest')
  const byId = useMemo(() => new Map(catalog.map(m => [m.id, m])), [catalog])
  const picks = picksFor(mode)
  const pinned = (settings?.pinned?.[mode] ?? []).map(id => byId.get(id)).filter((m): m is CatalogModel => !!m)
  const categories = MODES.find(m => m.mode === mode)!.categories

  const toggle = (id: string) => {
    if (!compare) { onSelect([id]); onClose(); return }
    if (selected.includes(id)) onSelect(selected.length > 1 ? selected.filter(x => x !== id) : selected)
    else if (selected.length >= 4) toast({ text: 'Compare up to four models at once.' })
    else onSelect([...selected, id])
  }

  const pin = async (id: string) => {
    const list = settings?.pinned?.[mode] ?? []
    const next = list.includes(id) ? list.filter(x => x !== id) : [...list, id]
    await api.saveSettings({ pinned: { ...(settings?.pinned ?? {}), [mode]: next } })
    await reloadSettings()
    toast({ text: list.includes(id) ? 'Removed from your picks.' : 'Added to your picks.' })
  }

  const all = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const pool = catalog.filter(m => categories.includes(m.category) && !(mode === 'image' || mode === 'video' ? m.category.startsWith('image-to-') && catalog.some(x => x.withImage === m.id) : false))
    const hits = pool.filter(m => words.every(w => `${m.title} ${m.id} ${m.lab ?? ''} ${m.tags.join(' ')}`.toLowerCase().includes(w)))
    if (sort === 'cheapest') return hits.filter(m => m.pricing.base > 0).sort((a, b) => a.pricing.base - b.pricing.base).concat(hits.filter(m => !m.pricing.base))
    return hits
  }, [catalog, categories, mode, q, sort])

  const groups = mode === 'edit' || mode === 'audio'
    ? [...new Set(picks.map(p => p.group ?? 'Models'))].map(g => ({ title: g, picks: picks.filter(p => (p.group ?? 'Models') === g) }))
    : [{ title: 'Recommended', picks }]

  return (
    <Dialog title="Choose a model" onClose={onClose} className="wide">
      <div className="picker-head">
        <div className="segmented" role="tablist" aria-label="Model list">
          <button role="tab" aria-selected={tab === 'picks'} data-on={tab === 'picks'} onClick={() => setTab('picks')}>Recommended</button>
          <button role="tab" aria-selected={tab === 'all'} data-on={tab === 'all'} onClick={() => setTab('all')}>All models</button>
        </div>
        {(mode === 'image' || mode === 'video') && (
          <label className="small muted" style={{ display: 'inline-flex', alignItems: 'center', gap: '.6rem' }}>
            Compare up to 4
            <button className="switch" role="switch" aria-checked={compare} aria-label="Compare models" onClick={() => onCompare(!compare)} />
          </label>
        )}
      </div>

      {tab === 'picks' && (
        <>
          {pinned.length > 0 && (
            <>
              <div className="pick-group">Your picks</div>
              <div className="pick-grid">
                {pinned.map(m => (
                  <button key={m.id} className="pick" aria-pressed={selected.includes(m.id)} onClick={() => toggle(m.id)}>
                    <span className="top"><strong>{m.title}</strong></span>
                    <span className="maker">{m.lab ?? m.id}</span>
                    <span className="blurb">{m.description.slice(0, 90)}</span>
                    <span className="facts"><span className="faint">{m.category}</span><span className="price">{priceText(m.pricing)}</span></span>
                    {selected.includes(m.id) && <span className="check"><Icon name="check" /></span>}
                  </button>
                ))}
              </div>
            </>
          )}
          {groups.map(g => (
            <div key={g.title}>
              <div className="pick-group">{g.title}</div>
              <div className="pick-grid">
                {g.picks.map(p => {
                  const m = listedAnywhere(byId, p.id, mode)
                  const on = selected.includes(p.id)
                  return (
                    <button key={p.id} className="pick" aria-pressed={on} onClick={() => toggle(p.id)}>
                      <span className="top"><strong>{p.name}</strong>{p.badge && !on && <span className={badgeClass(p.badge)}>{p.badge}</span>}</span>
                      <span className="maker">{p.maker}{p.withImage ? (mode === 'video' ? ', text or image' : ', accepts references') : ''}</span>
                      <span className="blurb">{p.blurb}</span>
                      <span className="facts"><QualityBar elo={p.elo} /><span className="price">{m ? priceText(m.pricing) : catalog.length ? 'Not listed' : '…'}</span></span>
                      {on && <span className="check"><Icon name="check" /></span>}
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
          <p className="small faint" style={{ marginTop: '1rem' }}>Quality is the {ELO_SOURCE}. Prices come from each provider and refresh every 12 hours.</p>
        </>
      )}

      {tab === 'all' && (
        <>
          <div className="picker-toolbar">
            <input autoFocus placeholder={`Search ${all.length} models`} value={q} onChange={e => setQ(e.target.value)} aria-label="Search models" />
            <select value={sort} onChange={e => setSort(e.target.value as 'newest' | 'cheapest')} aria-label="Sort">
              <option value="newest">Newest first</option>
              <option value="cheapest">Cheapest first</option>
            </select>
          </div>
          <div className="catalog-list">
            {all.slice(0, 150).map(m => {
              const isPinned = settings?.pinned?.[mode]?.includes(m.id)
              return (
                <div key={m.id} style={{ display: 'flex', alignItems: 'center', gap: '.3rem' }}>
                  <button className="catalog-row" style={{ flex: 1 }} aria-pressed={selected.includes(m.id)} onClick={() => toggle(m.id)}>
                    <span className="name"><strong>{m.title} {m.provider && m.provider !== 'fal' && <span className="provider-tag">{PROVIDER_LABEL[m.provider]}</span>}</strong><span>{m.lab ? `${m.lab}, ` : ''}{m.id.replace(/^(higgsfield|openrouter|custom):/, '')}</span></span>
                    <span className="price">{priceText(m.pricing)}</span>
                    <span className="date">{m.date.slice(0, 10)}</span>
                  </button>
                  <button className={`icon-button`} aria-pressed={!!isPinned} onClick={() => pin(m.id)} aria-label={isPinned ? 'Remove from your picks' : 'Add to your picks'} title={isPinned ? 'Remove from your picks' : 'Add to your picks'}>
                    <Icon name="pin" />
                  </button>
                </div>
              )
            })}
            {all.length > 150 && <p className="small faint" style={{ padding: '.8rem' }}>Showing 150 of {all.length}. Search to narrow it down.</p>}
            {all.length === 0 && <p style={{ padding: '1rem' }}>No models match “{q}”.</p>}
          </div>
        </>
      )}

      {compare && (
        <div className="picker-foot">
          <span className="small muted">{selected.length} selected. Each model runs once with the same prompt.</span>
          <button className="primary" onClick={onClose}>Done</button>
        </div>
      )}
    </Dialog>
  )
}
