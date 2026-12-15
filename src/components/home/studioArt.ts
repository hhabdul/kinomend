/**
 * A moving picture for each studio, drawn in code: what the studio does, shown rather than told.
 * Used on the home reel's screens before you've made anything, and on the studio cards.
 * Neutral tones with the one signal orange; every frame is a pure function of time.
 */
export type StudioId = 'image' | 'video' | 'long' | 'edit' | 'audio' | 'editor'

export const STUDIO_LABEL: Record<StudioId, string> = {
  image: 'Image', video: 'Video', long: 'Long video', edit: 'Edit', audio: 'Audio', editor: 'Editor',
}
export const STUDIO_HREF: Record<StudioId, string> = {
  image: '/image', video: '/video', long: '/long', edit: '/edit', audio: '/audio', editor: '/editor',
}
export const STUDIO_IDS: StudioId[] = ['image', 'video', 'long', 'edit', 'audio', 'editor']

const ORANGE = '#ff6a00'
const INK = '#141416'

/** Draws one frame of a studio's picture at time t (seconds) on a w × h canvas. */
export function drawStudio(g: CanvasRenderingContext2D, id: StudioId, w: number, h: number, t: number, label = true) {
  g.save()
  g.fillStyle = INK
  g.fillRect(0, 0, w, h)
  switch (id) {
    case 'image': landscape(g, w, h, t); break
    case 'video': filmstrip(g, w, h, t); break
    case 'long': acts(g, w, h, t); break
    case 'edit': beforeAfter(g, w, h, t); break
    case 'audio': waveform(g, w, h, t); break
    case 'editor': tracks(g, w, h, t); break
  }
  if (label) {
    const s = h / 320
    const grad = g.createLinearGradient(0, h * 0.62, 0, h)
    grad.addColorStop(0, '#14141600'); grad.addColorStop(1, '#141416e6')
    g.fillStyle = grad
    g.fillRect(0, h * 0.62, w, h * 0.38)
    g.fillStyle = '#f5f5f7'
    g.font = `700 ${Math.round(30 * s)}px -apple-system, "SF Pro Display", system-ui, sans-serif`
    g.fillText(STUDIO_LABEL[id], 22 * s, h - 24 * s)
  }
  g.restore()
}

/** A dawn landscape that keeps re-developing like a photo coming up. */
function landscape(g: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const sky = g.createLinearGradient(0, 0, 0, h)
  sky.addColorStop(0, '#1d2030'); sky.addColorStop(0.55, '#5b4a52'); sky.addColorStop(0.78, '#c98a5e'); sky.addColorStop(1, '#2a2324')
  g.fillStyle = sky; g.fillRect(0, 0, w, h)
  const sunY = h * (0.62 - 0.08 * (0.5 + 0.5 * Math.sin(t * 0.35)))
  const halo = g.createRadialGradient(w * 0.62, sunY, 0, w * 0.62, sunY, h * 0.5)
  halo.addColorStop(0, '#ffb06a66'); halo.addColorStop(1, '#ffb06a00')
  g.fillStyle = halo; g.fillRect(0, 0, w, h)
  g.fillStyle = ORANGE
  g.beginPath(); g.arc(w * 0.62, sunY, h * 0.07, 0, Math.PI * 2); g.fill()
  const ridge = (base: number, amp: number, freq: number, speed: number, color: string) => {
    g.fillStyle = color
    g.beginPath(); g.moveTo(0, h)
    for (let x = 0; x <= w; x += 6) g.lineTo(x, h * base + Math.sin(x / w * freq + t * speed) * h * amp + Math.sin(x / w * freq * 2.3) * h * amp * 0.4)
    g.lineTo(w, h); g.closePath(); g.fill()
  }
  ridge(0.66, 0.05, 7, 0.05, '#3a2e33')
  ridge(0.74, 0.04, 11, 0.09, '#241e22')
  ridge(0.84, 0.03, 5, 0.14, '#171416')
}

/** Frames sliding past a gate, with the playhead's red dot. */
function filmstrip(g: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const fw = w * 0.34, fh = h * 0.46, gap = w * 0.03, y = h * 0.2
  const shift = (t * w * 0.06) % (fw + gap)
  for (let i = -1; i < 5; i++) {
    const x = i * (fw + gap) - shift + w * 0.04
    const hue = (i + Math.floor(t * 0.06 * w / (fw + gap))) % 3
    const grad = g.createLinearGradient(x, y, x + fw, y + fh)
    const pairs = [['#3b4a5c', '#c2875a'], ['#2d3a34', '#9fb08a'], ['#4a3346', '#e0a07a']][(hue + 3) % 3]
    grad.addColorStop(0, pairs[0]); grad.addColorStop(1, pairs[1])
    g.fillStyle = grad
    roundRect(g, x, y, fw, fh, 8 * h / 320); g.fill()
  }
  g.fillStyle = '#ffffff22'
  for (let x = -((t * 40) % 24); x < w; x += 24) { g.fillRect(x, y - 20 * h / 320, 12, 8 * h / 320); g.fillRect(x, y + fh + 12 * h / 320, 12, 8 * h / 320) }
  g.fillStyle = ORANGE
  g.beginPath(); g.arc(w - 30 * h / 320, 26 * h / 320, 7 * h / 320, 0, Math.PI * 2)
  g.globalAlpha = 0.55 + 0.45 * Math.sin(t * 3); g.fill(); g.globalAlpha = 1
}

/** A film planned in acts and scenes, filling in shot by shot. */
function acts(g: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const rows = [0.18, 0.34, 0.5]
  const done = (t * 0.25) % 1.4
  rows.forEach((ry, r) => {
    let x = w * 0.05
    const blocks = [5, 7, 4][r]
    for (let i = 0; i < blocks; i++) {
      const bw = (w * 0.9 - (blocks - 1) * 6) / blocks
      const p = Math.max(0, Math.min(1, done * 3 - r - i / blocks))
      g.fillStyle = '#26262a'
      roundRect(g, x, h * ry, bw, h * 0.11, 5); g.fill()
      g.fillStyle = r === 1 && i === 3 ? ORANGE : '#d8d3cc'
      g.globalAlpha = 0.25 + 0.75 * p
      roundRect(g, x, h * ry, bw * p, h * 0.11, 5); g.fill()
      g.globalAlpha = 1
      x += bw + 6
    }
  })
}

/** Before and after, with the divider sweeping across. */
function beforeAfter(g: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const split = w * (0.5 + 0.32 * Math.sin(t * 0.6))
  const scene = (warm: boolean) => {
    const sky = g.createLinearGradient(0, 0, 0, h)
    sky.addColorStop(0, warm ? '#3d2a3a' : '#2b2b2e'); sky.addColorStop(1, warm ? '#e39a62' : '#77777c')
    g.fillStyle = sky; g.fillRect(0, 0, w, h)
    g.fillStyle = warm ? '#ffd2a1' : '#bdbdc2'
    g.beginPath(); g.arc(w * 0.34, h * 0.42, h * 0.12, 0, Math.PI * 2); g.fill()
    g.fillStyle = warm ? '#2a1d1f' : '#222225'
    g.fillRect(0, h * 0.66, w, h * 0.34)
  }
  scene(false)
  g.save(); g.beginPath(); g.rect(split, 0, w - split, h); g.clip(); scene(true); g.restore()
  g.fillStyle = '#ffffff'; g.fillRect(split - 1.5, 0, 3, h)
  g.beginPath(); g.arc(split, h * 0.5, 13 * h / 320, 0, Math.PI * 2); g.fill()
}

/** A beat and its waveform; the loud hits glow orange. */
function waveform(g: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const bars = 48, bw = w * 0.9 / bars, mid = h * 0.42
  const beat = (t * 1.5) % 1
  for (let i = 0; i < bars; i++) {
    const x = w * 0.05 + i * bw
    const v = Math.abs(Math.sin(i * 0.55 + t * 2.1) * 0.5 + Math.sin(i * 0.21 - t * 1.3) * 0.35 + Math.sin(i * 1.7 + t * 4) * 0.15)
    const kick = Math.exp(-beat * 6) * (i % 8 === 0 ? 1 : 0.25)
    const hgt = h * 0.06 + h * 0.3 * Math.min(1, v + kick)
    g.fillStyle = kick > 0.5 ? ORANGE : '#d8d3cc'
    roundRect(g, x + 1, mid - hgt / 2, Math.max(2, bw - 3), hgt, 3); g.fill()
  }
}

/** Video, music and subtitle lanes with a playhead running across. */
function tracks(g: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const lanes: [number, string, number[]][] = [[0.14, '#4a5363', [0.22, 0.18, 0.3, 0.2]], [0.32, '#5c4a3c', [0.9]], [0.48, '#3c3c42', [0.12, 0.1, 0.16, 0.12, 0.14]]]
  for (const [y, color, parts] of lanes) {
    let x = w * 0.05
    for (const p of parts) {
      const bw = w * 0.9 * p - 6
      g.fillStyle = color
      roundRect(g, x, h * y, bw, h * 0.12, 6); g.fill()
      x += w * 0.9 * p + (parts.length > 1 ? 6 / parts.length : 0)
    }
  }
  g.strokeStyle = '#ffffff30'; g.lineWidth = 2
  g.beginPath()
  for (let x = w * 0.06; x < w * 0.94; x += 4) g.lineTo(x, h * 0.38 + Math.sin(x * 0.09 + t * 2) * h * 0.03)
  g.stroke()
  const px = w * 0.05 + ((t * 0.12) % 1) * w * 0.9
  g.fillStyle = ORANGE
  g.fillRect(px - 1, h * 0.08, 2.5, h * 0.56)
  g.beginPath(); g.arc(px, h * 0.08, 6 * h / 320, 0, Math.PI * 2); g.fill()
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  g.beginPath()
  g.roundRect(x, y, Math.max(0, w), Math.max(0, h), rr)
}
