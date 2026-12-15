import type { Metadata } from 'next'
import { Suspense } from 'react'
import { StudioPage } from '@/components/studio/StudioPage'

export const metadata: Metadata = { title: 'Video' }

export default function Page() {
  return <Suspense><StudioPage mode="video" /></Suspense>
}
