'use client'
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/client/api'
import { ELO_SOURCE, listedAnywhere, MODES, modeForCategory, PICKS, PROVIDER_LABEL } from '@/lib/featured'
import type { CatalogModel, Mode } from '@/lib/types'
import { useApp } from '../AppState'
import { Icon } from '../Icon'
import { timeAgo } from '../studio/JobCard'
import { badgeClass, priceText, QualityBar } from '../studio/ModelPicker'

const CATEGORY_LABEL: Record<string, string> = {
  'text-to-image': 'Text to image', 'image-to-image': 'Image editing', 'text-to-video': 'Text to video', 'image-to-video': 'Image to video',
  'video-to-video': 'Video editing', 'text-to-speech': 'Voice', 'text-to-audio': 'Music and sound', 'audio-to-video': 'Audio to video',
  'video-to-audio': 'Video to sound', 'audio-to-audio': 'Audio tools', 'speech-to-speech': 'Voice changer', 'image-to-3d': 'Image to 3D', 'text-to-3d': 'Text to 3D',
}

export function ModelsView() {
  const { toast } = useApp()
  const [catalog, setCatalog] = useState<{ fetchedAt: number; models: CatalogModel[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [tab, setTab] = useState<Mode>('video')
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('')
  const [sort, setSort] = useState<'newest' | 'cheapest'>('newest')

  useEffect(() => { api.catalog().then(setCatalog).catch(e => setError((e as Error).message)) }, [])
  const byId = useMemo(() => new Map((catalog?.models ?? []).map(m => [m.id, m])), [catalog])

  const refresh = async () => {
    setRefreshing(true)
    try { const c = await api.catalog(true); setCatalog(c); toast({ text: `Prices updated for ${c.models.length.toLocaleString()} models.` }) }
    catch (e) { toast({ text: (e as Error).message, tone: 'error' }) }
    finally { setRefreshing(false) }
  }

  const all = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const hits = (catalog?.models ?? []).filter(m => (!cat || m.category === cat || (cat.startsWith('provider:') && m.provider === cat.slice('provider:'.length))) && words.every(w => `${m.title} ${m.id} ${m.lab ?? ''} ${m.tags.join(' ')}`.toLowerCase().includes(w)))
    return sort === 'cheapest' ? hits.filter(m => m.pricing.base > 0).sort((a, b) => a.pricing.base - b.pricing.base) : hits
  }, [catalog, q, cat, sort])
  const categories = useMemo(() => [...new Set((catalog?.models ?? []).map(m => m.category))].sort(), [catalog])

  return (
    <div className="page models">
      <section className="section tight">
        <div className="section-inner">
          <div className="library-head">
            <div>
              <h1>Models and prices</h1>
              <p>Every price comes live from the provider that runs the model. {catalog ? <>Updated {timeAgo(catalog.fetchedAt)}.</> : null}</p>
            </div>
            <button className="secondary" onClick={refresh} disabled={refreshing}>{refreshing ? <span className="spinner" /> : <Icon name="refresh" width={16} height={16} />}Refresh prices</button>
          </div>
          {error && <p className="inline-error">{error}</p>}

          <div className="library-toolbar">
            <div className="segmented" role="tablist" aria-label="Studio">
              {MODES.map(m => <button key={m.mode} role="tab" aria-selected={tab === m.mode} data-on={tab === m.mode} onClick={() => setTab(m.mode)}>{m.label}</button>)}
            </div>
          </div>

          <div className="lineup">
            <div className="lineup-row head" aria-hidden="true"><span>Model</span><span>Quality</span><span>Price</span><span /></div>
            {PICKS.filter(p => p.mode === tab).map(p => {
              const m = listedAnywhere(byId, p.id, p.mode)
              return (
                <div key={p.id} className="lineup-row">
                  <span className="who"><strong>{p.name}</strong><span>{p.maker}{p.group ? `, ${p.group.toLowerCase()}` : ''}</span>{p.badge && <span className={badgeClass(p.badge)}>{p.badge}</span>}</span>
                  <span><QualityBar elo={p.elo} /></span>
                  <span className="price num" title={m?.pricing.note}>{m ? priceText(m.pricing, true, p.badge === 'In your plan') : catalog ? 'Not listed' : '…'}</span>
                  <span className="use"><Link className="button secondary" href={`/${p.mode}?model=${encodeURIComponent(p.id)}`}>Use</Link></span>
                </div>
              )
            })}
          </div>
          <p className="small faint" style={{ marginTop: '.8rem' }}>Quality is the {ELO_SOURCE}, from blind side-by-side votes. Higher is better; 100 points is a clear, consistent preference.</p>
        </div>
      </section>

      <section className="section alt tight">
        <div className="section-inner">
          <div className="section-head left">
            <h2>All {catalog ? catalog.models.length.toLocaleString() : ''} models</h2>
          </div>
          <div className="library-toolbar">
            <input type="search" placeholder="Search by name, maker or style" value={q} onChange={e => setQ(e.target.value)} aria-label="Search all models" />
            <select value={cat} onChange={e => setCat(e.target.value)} aria-label="Category" style={{ width: 'auto' }}>
              <option value="">Every kind</option>
              <option value="provider:higgsfield">Higgsfield API only</option>
              <option value="provider:openrouter">OpenRouter only</option>
              {categories.map(c => <option key={c} value={c}>{CATEGORY_LABEL[c] ?? c}</option>)}
            </select>
            <select value={sort} onChange={e => setSort(e.target.value as 'newest' | 'cheapest')} aria-label="Sort" style={{ width: 'auto' }}>
              <option value="newest">Newest first</option>
              <option value="cheapest">Cheapest first</option>
            </select>
          </div>
          <div className="catalog-table">
            {all.slice(0, 200).map(m => {
              const mode = modeForCategory(m.category)
              return (
                <div key={m.id} className="catalog-line">
                  <span className="who"><strong>{m.title} {m.provider && m.provider !== 'fal' && <span className="provider-tag">{PROVIDER_LABEL[m.provider]}</span>}</strong><span className="mono">{m.id.replace(/^(higgsfield|openrouter|custom):/, '')}</span></span>
                  <span className="kind">{CATEGORY_LABEL[m.category] ?? m.category}</span>
                  <span className="price num" title={m.pricing.note}>{priceText(m.pricing)}</span>
                  <span className="use">
                    {mode ? <Link className="button secondary" href={`/${mode}?model=${encodeURIComponent(m.id)}`}>Use</Link>
                      : <a className="button secondary" href={m.provider === 'higgsfield' ? `https://open.higgsfield.ai/models/${m.id.replace(/^higgsfield:/, '')}/playground` : m.provider === 'openrouter' ? `https://openrouter.ai/${m.id.replace(/^openrouter:/, '').replace(/\/edit$/, '')}` : `https://fal.ai/models/${m.id}`} target="_blank" rel="noreferrer">View</a>}
                  </span>
                </div>
              )
            })}
            {all.length > 200 && <p className="small faint" style={{ padding: '1rem' }}>Showing 200 of {all.length.toLocaleString()}. Search or pick a kind to narrow it down.</p>}
            {catalog && all.length === 0 && <p style={{ padding: '1rem' }}>No models match.</p>}
          </div>
        </div>
      </section>
    </div>
  )
}
