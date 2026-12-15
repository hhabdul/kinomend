import { useId, type SVGProps } from 'react'

/** A small, consistent line-icon set (1.6px strokes, 24px grid). */
const PATHS: Record<string, string> = {
  image: 'M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5zM4.5 16l4.6-4.6a1.5 1.5 0 0 1 2.1 0L16 16.2M14 14l1.4-1.4a1.5 1.5 0 0 1 2.1 0L20 15M15.5 8.5h.01',
  video: 'M3.5 7.5A2.5 2.5 0 0 1 6 5h8a2.5 2.5 0 0 1 2.5 2.5v9A2.5 2.5 0 0 1 14 19H6a2.5 2.5 0 0 1-2.5-2.5zM16.5 10.2l3.2-2.1a.8.8 0 0 1 1.3.7v6.4a.8.8 0 0 1-1.3.7l-3.2-2.1',
  edit: 'M14.5 5.5l4 4M4 20l1-4.5L15.6 4.9a2 2 0 0 1 2.8 0l.7.7a2 2 0 0 1 0 2.8L8.5 19z',
  audio: 'M9 18V6l11-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  library: 'M4 5.5A1.5 1.5 0 0 1 5.5 4h3A1.5 1.5 0 0 1 10 5.5v13A1.5 1.5 0 0 1 8.5 20h-3A1.5 1.5 0 0 1 4 18.5zM14 5.5A1.5 1.5 0 0 1 15.5 4h3A1.5 1.5 0 0 1 20 5.5v5a1.5 1.5 0 0 1-1.5 1.5h-3a1.5 1.5 0 0 1-1.5-1.5zM14 15.5a1.5 1.5 0 0 1 1.5-1.5h3a1.5 1.5 0 0 1 1.5 1.5v3a1.5 1.5 0 0 1-1.5 1.5h-3a1.5 1.5 0 0 1-1.5-1.5z',
  models: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5',
  search: 'M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15zM16 16l5 5',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  close: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
  download: 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
  trash: 'M4.5 7h15M9.5 7V5.5A1.5 1.5 0 0 1 11 4h2a1.5 1.5 0 0 1 1.5 1.5V7M6.5 7l.8 11.2A2 2 0 0 0 9.3 20h5.4a2 2 0 0 0 2-1.8L17.5 7',
  sparkle: 'M12 3.5l1.9 5.1a2 2 0 0 0 1.2 1.2l5.1 1.9-5.1 1.9a2 2 0 0 0-1.2 1.2L12 19.9l-1.9-5.1a2 2 0 0 0-1.2-1.2L3.8 11.7l5.1-1.9a2 2 0 0 0 1.2-1.2z',
  play: 'M8 5.5v13a1 1 0 0 0 1.5.9l10.4-6.5a1 1 0 0 0 0-1.8L9.5 4.6A1 1 0 0 0 8 5.5z',
  refresh: 'M20 11a8 8 0 0 0-14.6-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.6 4.5L20 16M20 20v-4h-4',
  copy: 'M9 9.5A1.5 1.5 0 0 1 10.5 8h8A1.5 1.5 0 0 1 20 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 9 17.5zM15 8V6.5A1.5 1.5 0 0 0 13.5 5h-8A1.5 1.5 0 0 0 4 6.5v8A1.5 1.5 0 0 0 5.5 16H9',
  reuse: 'M4 12a8 8 0 0 1 13.7-5.6L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.6L4 15.5M4 20v-4.5h4.5',
  upscale: 'M4 14v6h6M20 10V4h-6M4 20l7-7M20 4l-7 7',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20a7.5 7.5 0 0 1 15 0',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  chevron: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  stop: 'M7 7h10v10H7z',
  pause: 'M9 6v12M15 6v12',
  layers: 'M12 4l8.5 4.5L12 13 3.5 8.5zM3.5 12.5L12 17l8.5-4.5M3.5 16.5L12 21l8.5-4.5',
  external: 'M14 4h6v6M20 4l-9 9M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10',
  compare: 'M4 5.5A1.5 1.5 0 0 1 5.5 4H10v16H5.5A1.5 1.5 0 0 1 4 18.5zM14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14',
  pin: 'M9 4h6l-1 5 3 3v2H7v-2l3-3zM12 14v6',
  minus: 'M5 12h14',
  scissors: 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.1 7.9L20 19M8.1 16.1L20 5M14 12h.01',
  undo: 'M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  redo: 'M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13',
  film: 'M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5zM8 4v16M16 4v16M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4',
  panel: 'M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5zM14 4v16',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  volume: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11',
  mute: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4zM16 9.5l5 5M21 9.5l-5 5',
  back: 'M6 6v12M18 6l-9 6 9 6z',
  forward: 'M18 6v12M6 6l9 6-9 6z',
  left: 'M15 6l-6 6 6 6',
  target: 'M12 3v3M12 18v3M3 12h3M18 12h3M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM12 11.99h.01',
  type: 'M5 7V5h14v2M12 5v14M9 19h6',
  'align-left': 'M4 4v16M8 7h10M8 12h6M8 17h12',
  'align-centre': 'M12 4v16M6 7h12M8 12h8M5 17h14',
  'align-right': 'M20 4v16M6 7h10M10 12h6M4 17h12',
  'align-top': 'M4 4h16M7 8v10M12 8v6M17 8v12',
  'align-middle': 'M4 12h16M7 6v12M12 8v8M17 5v14',
  'align-bottom': 'M4 20h16M7 6v10M12 10v6M17 4v12',
  'spread-x': 'M4 4v16M20 4v16M9.5 8h5v8h-5z',
  'spread-y': 'M4 4h16M4 20h16M8 9.5h8v5H8z',
  group: 'M4 9h10v11H4zM10 4h10v11h-6',
  lock: 'M7.5 11V8a4.5 4.5 0 0 1 9 0v3M5.5 11h13v9h-13zM12 14.5v2',
  palette: 'M12 4a8 8 0 1 0 0 16c1 0 1.5-.8 1.5-1.6 0-1.1-.8-1.4-.8-2.4 0-.8.7-1.5 1.5-1.5H17a3 3 0 0 0 3-3c0-4-3.6-7.5-8-7.5zM8 11.5h.01M10.5 7.5h.01M15 8h.01',
  wall: 'M3.5 5.5h17v13h-17zM3.5 12h17M9.2 5.5v13M14.8 5.5v13',
  resize: 'M4 9V4h5M20 15v5h-5M4 4l6 6M20 20l-6-6',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  flag: 'M5.5 21V4.5M5.5 4.5h11.5l-2.4 4 2.4 4H5.5',
  magnet: 'M5.5 4.5v6.5a6.5 6.5 0 0 0 13 0V4.5h-4v6.5a2.5 2.5 0 0 1-5 0V4.5zM5.5 8.5h4M14.5 8.5h4',
  fit: 'M4 5v14M20 5v14M7.5 12h9M10 9.5L7.5 12l2.5 2.5M14 9.5l2.5 2.5-2.5 2.5',
  keyboard: 'M3.5 7.5A1.5 1.5 0 0 1 5 6h14a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 18H5a1.5 1.5 0 0 1-1.5-1.5zM7 10h.01M10 10h.01M13 10h.01M16 10h.01M8.5 14h7',
  list: 'M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01',
  mic: 'M12 3.5a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0v-5a3 3 0 0 1 3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7',
  beat: 'M4 5h3v3H4zM10.5 5h3v3h-3zM17 11h3v3h-3zM4 11h3v3H4zM10.5 16h3v3h-3zM17 16h3v3h-3z',
  dice: 'M6.5 4h11A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5v-11A2.5 2.5 0 0 1 6.5 4zM8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01',
  wave: 'M3 12h1.5M7 8v8M11 5v14M15 9v6M19 7v10M21.5 12h-.5',
}

export type IconName = keyof typeof PATHS

export function Icon({ name, ...props }: { name: IconName } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d={PATHS[name]} />
    </svg>
  )
}

/**
 * The brand mark, "the Pin": a steel needle whose eye is a play button, threaded with gold, on an ink tile. This is the
 * bold small version of the app icon (scripts/brand/pin.mjs), which reads at header and badge sizes.
 */
export function BrandMark(props: SVGProps<SVGSVGElement>) {
  // Gradient ids must be unique on the page: the mark can appear more than once.
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const url = (name: string) => `url(#${id}${name})`
  return (
    <svg viewBox="0 0 512 512" aria-hidden="true" {...props}>
      <defs>
        <radialGradient id={`${id}ink`} cx=".3" cy=".22" r="1">
          <stop offset="0" stopColor="#2e2a26" /><stop offset=".6" stopColor="#171513" /><stop offset="1" stopColor="#0c0b0a" />
        </radialGradient>
        <linearGradient id={`${id}gold`} gradientUnits="userSpaceOnUse" x1="300" y1="70" x2="470" y2="440">
          <stop offset="0" stopColor="#ffe2a3" /><stop offset=".3" stopColor="#ffab42" /><stop offset=".68" stopColor="#ff6a00" /><stop offset="1" stopColor="#c04c00" />
        </linearGradient>
        <linearGradient id={`${id}steel`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#a69e92" /><stop offset=".3" stopColor="#f4efe6" /><stop offset=".45" stopColor="#fff" /><stop offset=".62" stopColor="#e2dbcf" /><stop offset="1" stopColor="#8e867b" />
        </linearGradient>
        <clipPath id={`${id}eye`}><polygon points={PIN_EYE} /></clipPath>
      </defs>
      <rect width="512" height="512" rx="115" fill={url('ink')} />
      {/* A faint inner edge, so the dark tile still has a shape on a dark header. */}
      <rect x="6" y="6" width="500" height="500" rx="109" fill="none" stroke="#fff" strokeOpacity=".16" strokeWidth="12" />
      <path d="M386 102 C448 96 462 176 426 236 C394 290 404 362 452 396" fill="none" stroke={url('gold')} strokeWidth="30" strokeLinecap="round" />
      <path d={PIN_NEEDLE} transform="translate(236 272) rotate(35) scale(1.95 1.2)" fill={url('steel')} />
      <polygon points={PIN_EYE} fill="#100f0e" stroke="#100f0e" strokeWidth="10" strokeLinejoin="round" />
      <path d="M318 128 L392 106" clipPath={url('eye')} stroke={url('gold')} strokeWidth="22" />
    </svg>
  )
}

const PIN_NEEDLE = 'M0 212 C4 140 18 20 20 -96 C22 -128 30 -140 30 -166 C30 -196 16 -214 0 -214 C-16 -214 -30 -196 -30 -166 C-30 -140 -22 -128 -20 -96 C-18 20 -4 140 0 212 Z'
const PIN_EYE = '333,72 333,138 383,105'
