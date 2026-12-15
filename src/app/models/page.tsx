import type { Metadata } from 'next'
import { ModelsView } from '@/components/library/ModelsView'

export const metadata: Metadata = { title: 'Models' }

export default function Page() {
  return <ModelsView />
}
