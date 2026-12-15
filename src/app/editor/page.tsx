import type { Metadata } from 'next'
import { Suspense } from 'react'
import { EditorView } from '@/components/editor/EditorView'

export const metadata: Metadata = { title: 'Editor' }

export default function Page() {
  return <Suspense><EditorView /></Suspense>
}
