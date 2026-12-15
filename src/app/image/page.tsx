import type { Metadata } from 'next'
import { Suspense } from 'react'
import { StudioPage } from '@/components/studio/StudioPage'

export const metadata: Metadata = { title: 'Image' }

export default function Page() {
  return <Suspense><StudioPage mode="image" /></Suspense>
}
