'use client'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/client/api'
import { setPrefs, resolvedTheme } from '@/lib/client/prefs'
import { modeForCategory, PICKS } from '@/lib/featured'
import { formatUsd, unitLabel } from '@/lib/pricing'
import type { CatalogModel } from '@/lib/types'
import { useApp } from './AppState'
import { Dialog } from './Chrome'
import { Icon } from './Icon'

type Item = { group: string; label: string; hint?: string; run: () => void }

export function CommandPalette() {
  const { paletteOpen, setPaletteOpen, openSettings, toast } = useApp()
  const router = useRouter()
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const [models, setModels] = useState<CatalogModel[]>([])

  useEffect(() => {
    if (!paletteOpen) return
    api.catalog().then(c => setModels(c.models)).catch(() => {})
  }, [paletteOpen])

  const items = useMemo<Item[]>(() => {
    const close = () => { setPaletteOpen(false); setQ('') }
    const go = (href: string) => () => { close(); router.push(href) }
    const base: Item[] = [
      { group: 'Go to', label: 'Create an image', hint: 'Image', run: go('/image') },
      { group: 'Go to', label: 'Create a video', hint: 'Video', run: go('/video') },
      { group: 'Go to', label: 'Edit or upscale', hint: 'Edit', run: go('/edit') },
      { group: 'Go to', label: 'Voice, music and sound', hint: 'Audio', run: go('/audio') },
      { group: 'Go to', label: 'Library', hint: 'Everything you’ve made', run: go('/library') },
      { group: 'Go to', label: 'Models and prices', hint: 'Models', run: go('/models') },
      { group: 'Actions', label: 'Settings', hint: '⌘,', run: () => { close(); openSettings() } },
      { group: 'Actions', label: 'Switch light or dark', run: () => { setPrefs({ theme: resolvedTheme() === 'dark' ? 'light' : 'dark' }); close() } },
      { group: 'Actions', label: 'Refresh model catalog and prices', run: () => { close(); api.catalog(true).then(c => toast({ text: `Catalog updated: ${c.models.length} models.` })).catch(e => toast({ text: e.message, tone: 'error' })) } },
    ]
    const needle = q.trim().toLowerCase()
    const match = (s: string) => !needle || needle.split(/\s+/).every(w => s.toLowerCase().includes(w))
    const picked = new Set(PICKS.map(p => p.id))
    const modelItems: Item[] = []
    for (const p of PICKS) {
      if (!match(`${p.name} ${p.maker} ${p.mode} ${p.group ?? ''}`)) continue
      modelItems.push({ group: 'Recommended models', label: `${p.name}`, hint: `${p.maker}, ${p.mode}`, run: go(`/${p.mode}?model=${encodeURIComponent(p.id)}`) })
    }
    if (needle.length > 1) {
      for (const m of models) {
        if (picked.has(m.id)) continue
        const mode = modeForCategory(m.category)
        if (!mode || !match(`${m.title} ${m.id} ${m.lab ?? ''} ${m.category}`)) continue
        const price = m.pricing.base ? `${formatUsd(m.pricing.base)} ${unitLabel(m.pricing.unit)}` : m.category
        modelItems.push({ group: 'All models', label: m.title, hint: `${m.lab ?? m.id.split('/')[0]}, ${price}`, run: go(`/${mode}?model=${encodeURIComponent(m.id)}`) })
        if (modelItems.length > 40) break
      }
    }
    return [...base.filter(i => match(`${i.label} ${i.hint ?? ''}`)), ...modelItems]
  }, [q, models, router, setPaletteOpen, openSettings, toast])

  if (!paletteOpen) return null

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(items.length - 1, a + 1)) }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(0, a - 1)) }
    if (e.key === 'Enter') { e.preventDefault(); items[active]?.run() }
  }

  let lastGroup = ''
  return (
    <Dialog onClose={() => { setPaletteOpen(false); setQ('') }} className="palette" hideHead label="Search">
      <div className="palette-field">
        <Icon name="search" />
        <input autoFocus placeholder="Search models, pages and actions" value={q} onChange={e => { setQ(e.target.value); setActive(0) }} onKeyDown={onKey} aria-label="Search" />
      </div>
      <div className="command-list" role="listbox">
        {items.length === 0 && <p>No matches. Try a model name like “kling” or “flux”.</p>}
        {items.map((item, i) => {
          const head = item.group !== lastGroup ? <div className="group" key={`g-${item.group}`}>{item.group}</div> : null
          lastGroup = item.group
          return [head, (
            <button key={`${item.group}-${item.label}-${i}`} role="option" aria-selected={i === active} data-active={i === active} onMouseEnter={() => setActive(i)} onClick={item.run}>
              <span>{item.label}</span>
              {item.hint && <span className="hint">{item.hint}</span>}
            </button>
          )]
        })}
      </div>
    </Dialog>
  )
}
