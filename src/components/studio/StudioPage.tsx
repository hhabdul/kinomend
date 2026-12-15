'use client'
import dynamic from 'next/dynamic'
import { useState } from 'react'
import type { Mode } from '@/lib/types'
import { useApp } from '../AppState'

// The studio reads this device's last session (localStorage) as it starts, so it renders on the client only.
const Studio = dynamic(() => import('./Studio').then(m => m.Studio), { ssr: false, loading: () => <div className="studio" aria-busy="true" /> })

/** A new hand-off ("Animate", "Reuse settings") restarts the studio with it, even on the same page. */
export function StudioPage({ mode }: { mode: Mode }) {
  const { handoff } = useApp()
  const [take, setTake] = useState(0)
  if (handoff && handoff.mode === mode && handoff.id !== take) setTake(handoff.id)
  return <Studio key={`${mode}-${take}`} mode={mode} />
}
