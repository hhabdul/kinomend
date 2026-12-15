import type { Metadata } from 'next'
import { Suspense } from 'react'
import { LongView } from '@/components/long/LongView'

export const metadata: Metadata = { title: 'Long video' }

export default function Page() {
  return <Suspense><LongView /></Suspense>
}
