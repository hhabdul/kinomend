import type { Metadata } from 'next'
import { Suspense } from 'react'
import { SettingsView } from '@/components/settings/SettingsView'

export const metadata: Metadata = { title: 'Settings' }

// The open section comes from the address (?s=keys), read on the client.
export default function Page() {
  return <Suspense><SettingsView /></Suspense>
}
