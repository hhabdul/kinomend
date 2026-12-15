/**
 * One-tap shot recipes. A preset adds a short, model-agnostic direction to the prompt, so
 * it works with every model (no proprietary "motion" endpoint needed).
 */
export type Preset = { id: string; label: string; text: string }

export const CAMERA_MOVES: Preset[] = [
  { id: 'dolly-in', label: 'Dolly in', text: 'slow dolly-in camera move toward the subject' },
  { id: 'dolly-out', label: 'Dolly out', text: 'smooth dolly-out camera move revealing the scene' },
  { id: 'crash-zoom', label: 'Crash zoom', text: 'sudden fast crash zoom into the subject' },
  { id: 'orbit', label: 'Orbit 360', text: 'camera orbits 360 degrees around the subject' },
  { id: 'crane-up', label: 'Crane up', text: 'camera cranes up and rises above the scene' },
  { id: 'fpv', label: 'FPV drone', text: 'fast FPV drone shot flying through the scene' },
  { id: 'tracking', label: 'Tracking', text: 'tracking shot following the subject at walking pace' },
  { id: 'handheld', label: 'Handheld', text: 'handheld camera with natural subtle shake' },
  { id: 'whip-pan', label: 'Whip pan', text: 'quick whip pan transition' },
  { id: 'dolly-zoom', label: 'Dolly zoom', text: 'vertigo dolly zoom effect, background stretches while subject stays fixed' },
  { id: 'bullet-time', label: 'Bullet time', text: 'bullet-time freeze with the camera sweeping around frozen action' },
  { id: 'top-down', label: 'Top down', text: 'overhead top-down camera looking straight down' },
  { id: 'low-angle', label: 'Low angle', text: 'low-angle hero shot pushing in slowly' },
  { id: 'static', label: 'Locked off', text: 'static locked-off tripod shot, camera does not move' },
]

export const LOOKS: Preset[] = [
  { id: 'cinematic', label: 'Cinematic', text: 'cinematic film still, anamorphic lens, shallow depth of field, rich contrast' },
  { id: 'editorial', label: 'Editorial', text: 'high-end fashion editorial photograph, soft studio light' },
  { id: 'product', label: 'Product', text: 'premium product photograph on a seamless background, softbox lighting, crisp reflections' },
  { id: '35mm', label: '35mm film', text: 'shot on 35mm film, natural grain, Kodak Portra colours' },
  { id: 'golden-hour', label: 'Golden hour', text: 'warm golden-hour sunlight, long soft shadows' },
  { id: 'noir', label: 'Noir', text: 'black and white film noir, hard light and deep shadows' },
  { id: 'anime', label: 'Anime', text: 'anime key visual, clean line art, vibrant cel shading' },
  { id: '3d', label: '3D render', text: 'stylised 3D render, soft global illumination, clay materials' },
  { id: 'macro', label: 'Macro', text: 'extreme macro photograph, tiny details, creamy bokeh' },
  { id: 'ugc', label: 'Phone photo', text: 'casual smartphone photo, natural and unposed, realistic' },
]

export function applyPresets(prompt: string, presets: Preset[]): string {
  const extra = presets.map(p => p.text).filter(t => !prompt.toLowerCase().includes(t.toLowerCase()))
  if (!extra.length) return prompt
  const base = prompt.trim().replace(/[.\s]+$/, '')
  return base ? `${base}. ${capitalise(extra.join(', '))}.` : `${capitalise(extra.join(', '))}.`
}

function capitalise(s: string) { return s.charAt(0).toUpperCase() + s.slice(1) }
