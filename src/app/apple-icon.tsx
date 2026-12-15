import { ImageResponse } from 'next/og'

export const size = { width: 180, height: 180 }
export const contentType = 'image/png'

/** The home-screen icon: the same mark as the favicon, drawn at 180 px. */
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', background: '#1d1d1f', position: 'relative' }}>
        <div style={{ position: 'absolute', left: 42, top: 53, width: 85, height: 85, borderRadius: 999, border: '14px solid #fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ width: 31, height: 31, borderRadius: 999, background: '#fff' }} />
        </div>
        <div style={{ position: 'absolute', left: 127, top: 25, width: 28, height: 28, borderRadius: 999, background: '#ff6a00' }} />
      </div>
    ),
    size,
  )
}
