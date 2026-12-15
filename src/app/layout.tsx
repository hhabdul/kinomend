import type { Metadata, Viewport } from 'next'
import { AppProvider } from '@/components/AppState'
import { ComputerProvider } from '@/components/Computer'
import { GlobalNav, StatusBar, Toasts } from '@/components/Chrome'
import { ConnectChatGPT } from '@/components/codex/ConnectChatGPT'
import { BlenderSetup } from '@/components/setup/BlenderSetup'
import { AddToCollection } from '@/components/library/AddToCollection'
import { Director } from '@/components/codex/Director'
import { DirectorLink } from '@/components/codex/DirectorLink'
import { CommandPalette } from '@/components/CommandPalette'
import { CursorFX } from '@/components/CursorFX'
import { EditorDock } from '@/components/editor/Dock'
import { FinishDialog } from '@/components/studio/FinishDialog'
import { Viewer } from '@/components/studio/Viewer'
import { OS_NAME } from '@/lib/server/platform'
import { THEME_SCRIPT } from '@/lib/theme-script'
import '@/styles/tokens.css'
import '@/styles/base.css'
import '@/styles/chrome.css'
import '@/styles/studio.css'
import '@/styles/pages.css'
import '@/styles/editor.css'
import '@/styles/codex.css'
import '@/styles/settings.css'
import '@/styles/long.css'
import '@/styles/action.css'

export const metadata: Metadata = {
  title: { default: 'Kinomend', template: '%s | Kinomend' },
  description: 'Your own production studio for AI images, video and audio. Every top model, at cost.',
}

export const viewport: Viewport = {
  themeColor: '#ffffff',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <ComputerProvider os={OS_NAME}>
          <AppProvider>
            <GlobalNav />
            <main id="main">{children}</main>
            <EditorDock />
            <StatusBar />
            <Toasts />
            <CommandPalette />
            <Viewer />
            <FinishDialog />
            <Director />
            <DirectorLink />
            <ConnectChatGPT />
            <BlenderSetup />
            <AddToCollection />
            <CursorFX />
          </AppProvider>
        </ComputerProvider>
      </body>
    </html>
  )
}
