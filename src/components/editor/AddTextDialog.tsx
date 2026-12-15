'use client'
import { textStyle, TEXT_STYLES, type Brand, type FillSpec, type TextSpec, type TextStyle } from '@/lib/editor/pieces'
import { Dialog } from '../Chrome'

/** The browser's name for a font the export draws with. */
export const cssFont = (font: string) =>
  font === 'SF Pro' ? 'system-ui, -apple-system, sans-serif'
  : font === 'SF Pro Rounded' ? 'ui-rounded, system-ui, sans-serif'
  : font === 'New York' ? 'ui-serif, Georgia, serif'
  : `"${font}", system-ui, sans-serif`

/**
 * Words and colour on top: a heading, a line of text, a price tag, a label, or a block of colour.
 * Each one comes in the brand's fonts and colours, sized for this frame.
 */
export function AddTextDialog({ canvas, brand, onClose, onText, onFill }: {
  canvas: { width: number; height: number }
  brand: Brand
  onClose: () => void
  onText: (spec: TextSpec, style: TextStyle) => void
  onFill: (spec: FillSpec) => void
}) {
  const [accent = '#e8c27a', dark = '#14110f'] = brand.colors
  // The cards show each style at a size that fits; the real one is sized for the frame.
  const u = 100 / Math.min(canvas.width, canvas.height)
  return (
    <Dialog title="Add words or colour" onClose={onClose} className="wide">
      <div className="ed-styles">
        {TEXT_STYLES.map(s => {
          const t = textStyle(s.id, canvas, brand)
          const px = Math.max(11, Math.min(22, t.size * u * 2.6))
          // Shrinks with the card so the whole sample shows, padding and all (in em, so it scales too).
          const fit = 86 / ((t.text.length + (t.bg ? (2 * t.bg.padX) / t.size : 0)) * 0.6)
          const em = (n: number) => `${(n / t.size).toFixed(3)}em`
          return (
            <button key={s.id} className="ed-style" onClick={() => onText(t, s.id)} aria-label={`Add a ${s.label.toLowerCase()}`}>
              <span className="ed-style-art" aria-hidden="true">
                <span style={{
                  fontFamily: cssFont(t.font), fontWeight: t.weight, fontSize: `min(${px.toFixed(1)}px, ${fit.toFixed(2)}cqi)`, color: t.color, lineHeight: t.line,
                  letterSpacing: em(t.tracking), textTransform: t.caps ? 'uppercase' : undefined,
                  background: t.bg?.color, padding: t.bg ? `${em(t.bg.padY)} ${em(t.bg.padX)}` : undefined, borderRadius: t.bg ? em(t.bg.radius) : undefined,
                }}>{t.text}</span>
              </span>
              <span className="ed-style-name">{s.label}</span>
            </button>
          )
        })}
        <button className="ed-style" onClick={() => onFill({ color: accent, angle: 90 })} aria-label="Add a block of colour">
          <span className="ed-style-art" aria-hidden="true"><span className="ed-style-swatch" style={{ background: accent }} /></span>
          <span className="ed-style-name">Colour block</span>
        </button>
        <button className="ed-style" onClick={() => onFill({ color: dark, color2: accent, angle: 135 })} aria-label="Add a gradient">
          <span className="ed-style-art" aria-hidden="true"><span className="ed-style-swatch" style={{ background: `linear-gradient(135deg, ${dark}, ${accent})` }} /></span>
          <span className="ed-style-name">Gradient</span>
        </button>
      </div>
      <p className="tiny faint">They start at the playhead in your brand’s fonts and colours. Change the words, font and colour once it’s on.</p>
    </Dialog>
  )
}
