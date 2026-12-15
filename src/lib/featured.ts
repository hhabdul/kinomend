import type { Mode, Provider } from './types'
import type { PriceUnit } from './pricing'

/**
 * The curated lineup: the best model at each price point, per mode.
 * Quality scores are Elo ratings from Artificial Analysis' blind human-preference arenas
 * (snapshot 2 Oct 2026). Prices are not stored here; they come live from fal's catalog.
 * Everything else on fal (1,500+ endpoints) stays one search away in "All models".
 */
export type Pick = {
  id: string
  name: string
  maker: string
  mode: Mode
  /** Endpoint used when an image (start frame / reference) is attached. */
  withImage?: string
  /** Arena Elo, when ranked. */
  elo?: number
  badge?: 'Best quality' | 'Best value' | 'Cheapest' | 'Best for edits' | 'Best for text' | 'Fastest' | 'Top ranked' | 'In your plan'
  blurb: string
  /** Picker group for task-based modes (Edit, Audio). */
  group?: string
  /** Our own estimate, used when fal bills by tokens or words its price unusually. */
  price?: { usd: number; unit: PriceUnit }
  /** The same model's OpenRouter id, so "Run on" can compare it. One OpenRouter model covers both make and edit. */
  openrouter?: string
  /** The same model on the ChatGPT plan (Codex), when there is one. */
  codex?: string
}

export const ELO_SOURCE = 'Artificial Analysis arena Elo, 2 Oct 2026'

export const PICKS: Pick[] = [
  // ---------- Your ChatGPT plan (Codex): included, so they lead each studio ----------
  { mode: 'image', id: 'codex:gpt-image', name: 'GPT Image on ChatGPT', maker: 'OpenAI', badge: 'In your plan', blurb: 'Top-tier images included in your ChatGPT plan. Codex checks and redraws misses.' },
  { mode: 'video', id: 'codex:design', name: 'Ad in code', maker: 'ChatGPT', badge: 'In your plan', blurb: 'Ads and explainers from your footage, type and a 3D phone, with voice and music. No AI pictures.' },
  { mode: 'video', id: 'codex:motion', name: 'Motion video', maker: 'ChatGPT', badge: 'In your plan', blurb: 'Consistent keyframes with camera moves and transitions, included in your plan.' },
  { mode: 'video', id: 'codex:loop', name: 'Animated loop', maker: 'ChatGPT', badge: 'In your plan', blurb: 'Seamless short loops from GPT Image, included in your plan.' },
  { mode: 'edit', group: 'Edit with words', id: 'codex:gpt-image/edit', name: 'One-prompt edit', maker: 'ChatGPT', badge: 'In your plan', blurb: 'Say the change once. Exact fixes in code, new pixels from GPT Image.' },
  { mode: 'edit', group: 'Edit with words', id: 'codex:photo-pass', name: 'Make it real', maker: 'ChatGPT', badge: 'In your plan', blurb: 'Turns a 3D render into a real-looking photo and keeps its layout and labels.' },
  { mode: 'edit', group: 'Video', id: 'codex:video-edit', name: 'Edit video with words', maker: 'ChatGPT', badge: 'In your plan', blurb: 'Trim, reframe, grade and add titles in one sentence, on your Mac.' },

  // ---------- Image ----------
  { mode: 'image', id: 'xai/grok-imagine-image/v2.0/text-to-image', withImage: 'xai/grok-imagine-image/v2.0/edit', name: 'Grok Imagine 2.0', maker: 'xAI', elo: 1155, badge: 'Best value', blurb: 'Top-4 quality for a fraction of the price.', openrouter: 'x-ai/grok-imagine-image-2.0' },
  { mode: 'image', id: 'openai/gpt-image-2.5/sunburst/text-to-image', withImage: 'openai/gpt-image-2.5/sunburst/edit', name: 'GPT Image 2.5', maker: 'OpenAI', elo: 1197, badge: 'Best quality', blurb: 'The highest-rated image model. Superb text and layout.', price: { usd: 0.21, unit: 'image' }, openrouter: 'openai/gpt-image-2.5-sunburst', codex: 'codex:gpt-image' },
  { mode: 'image', id: 'fal-ai/nano-banana-2', withImage: 'fal-ai/nano-banana-2/edit', name: 'Nano Banana 2', maker: 'Google', elo: 1125, badge: 'Best for edits', blurb: 'Keeps faces and products consistent across shots.', openrouter: 'google/gemini-3.1-flash-image' },
  { mode: 'image', id: 'meta/muse-image/text-to-image', withImage: 'meta/muse-image/edit', name: 'Muse Image', maker: 'Meta', elo: 1115, blurb: 'Strong quality at a very low price.', price: { usd: 0.01, unit: 'image' }, openrouter: 'meta/muse-image' },
  { mode: 'image', id: 'microsoft/mai-image-2.5', withImage: 'microsoft/mai-image-2.5/edit', name: 'MAI Image 2.5', maker: 'Microsoft', elo: 1104, blurb: 'Photoreal people and natural light.', openrouter: 'microsoft/mai-image-2.5' },
  { mode: 'image', id: 'google/nano-banana-2-lite', name: 'Nano Banana 2 Lite', maker: 'Google', elo: 1096, blurb: 'Nano Banana look at half the price.', price: { usd: 0.034, unit: 'image' }, openrouter: 'google/gemini-3.1-flash-lite-image' },
  { mode: 'image', id: 'bytedance/seedream/v5/pro/text-to-image', withImage: 'bytedance/seedream/v5/pro/edit', name: 'Seedream 5 Pro', maker: 'ByteDance', elo: 1081, blurb: 'Rich, cinematic colour up to 4K.', openrouter: 'bytedance-seed/seedream-5-0-pro' },
  { mode: 'image', id: 'alibaba/qwen-image-3/text-to-image', withImage: 'alibaba/qwen-image-3/edit', name: 'Qwen Image 3', maker: 'Alibaba', elo: 1076, blurb: 'Reliable all-rounder with good text.', openrouter: 'qwen/qwen-image-3' },
  { mode: 'image', id: 'blackforestlabs/flux-3/text-to-image', withImage: 'blackforestlabs/flux-3/edit-image', name: 'FLUX 3', maker: 'Black Forest Labs', blurb: 'Newest FLUX, at launch pricing.', openrouter: 'black-forest-labs/flux-3-image' },
  { mode: 'image', id: 'krea/v2/medium/turbo/text-to-image', name: 'Krea 2 Turbo', maker: 'Krea', elo: 1022, badge: 'Fastest', blurb: 'Quick, stylish drafts.', openrouter: 'krea/krea-2-medium-turbo' },
  { mode: 'image', id: 'ideogram/v4.5', withImage: 'ideogram/v4.5/edit', name: 'Ideogram 4.5', maker: 'Ideogram', elo: 1013, badge: 'Best for text', blurb: 'Posters, logos and type that reads right.' },
  { mode: 'image', id: 'recraft/v4.1/flash/text-to-image', name: 'Recraft 4.1 Flash', maker: 'Recraft', badge: 'Cheapest', blurb: 'Ideal for exploring ideas.', openrouter: 'recraft/recraft-v4.1-flash' },

  // ---------- Video ----------
  { mode: 'video', id: 'minimax/h3-max/text-to-video', withImage: 'minimax/h3-max/image-to-video', name: 'MiniMax H3 Max', maker: 'MiniMax', elo: 1133, badge: 'Best value', blurb: 'Top-5 video with sound, about $0.04 a second.' },
  { mode: 'video', id: 'alibaba/wan-3.0/text-to-video', withImage: 'alibaba/wan-3.0/image-to-video', name: 'Wan 3.0', maker: 'Alibaba', elo: 1158, badge: 'Top ranked', blurb: 'The #1 ranked video model, with audio.', openrouter: 'alibaba/wan-3.0' },
  { mode: 'video', id: 'bytedance/seedance-2.5/text-to-video', withImage: 'bytedance/seedance-2.5/image-to-video', name: 'Seedance 2.5', maker: 'ByteDance', elo: 1142, badge: 'Best quality', blurb: 'Cinematic motion and multi-shot scenes, up to 20s+.', openrouter: 'bytedance/seedance-2.5' },
  { mode: 'video', id: 'blackforestlabs/flux-3/text-to-video', withImage: 'blackforestlabs/flux-3/image-to-video', name: 'FLUX 3 Video', maker: 'Black Forest Labs', elo: 1129, blurb: 'Crisp detail and strong prompt following.', openrouter: 'black-forest-labs/flux-3-video' },
  { mode: 'video', id: 'google/gemini-omni-flash/v1.1/text-to-video', withImage: 'google/gemini-omni-flash/v1.1/image-to-video', name: 'Gemini Omni Flash', maker: 'Google', elo: 1116, blurb: 'Google’s newest, from 360p drafts to 4K.', openrouter: 'google/gemini-omni-1.1-flash' },
  { mode: 'video', id: 'fal-ai/kling-video/v3/turbo/pro/text-to-video', withImage: 'fal-ai/kling-video/v3/turbo/pro/image-to-video', name: 'Kling 3 Turbo', maker: 'Kling', elo: 1000, blurb: 'Smooth, physical motion. Multi-prompt shots.' },
  { mode: 'video', id: 'fal-ai/veo3.1/lite', withImage: 'fal-ai/veo3.1/lite/image-to-video', name: 'Veo 3.1 Lite', maker: 'Google', elo: 948, blurb: 'Veo with dialogue and sound, very affordable.', openrouter: 'google/veo-3.1-lite' },
  { mode: 'video', id: 'xai/grok-imagine-video/v1.5/lite/text-to-video', withImage: 'xai/grok-imagine-video/v1.5/lite/image-to-video', name: 'Grok Imagine Video Lite', maker: 'xAI', blurb: 'Fast, cheap 720p clips.', openrouter: 'x-ai/grok-imagine-video-1.5-lite' },
  { mode: 'video', id: 'minimax/h3-max-turbo/text-to-video', withImage: 'minimax/h3-max-turbo/image-to-video', name: 'MiniMax H3 Max Turbo', maker: 'MiniMax', badge: 'Cheapest', blurb: 'Quick, low-cost drafts.' },

  // ---------- Edit: images ----------
  { mode: 'edit', group: 'Edit with words', id: 'fal-ai/nano-banana-2/edit', name: 'Nano Banana 2', maker: 'Google', elo: 1125, badge: 'Best for edits', blurb: 'Change anything while keeping the subject the same.', openrouter: 'google/gemini-3.1-flash-image' },
  { mode: 'edit', group: 'Edit with words', id: 'xai/grok-imagine-image/v2.0/edit', name: 'Grok Imagine 2.0', maker: 'xAI', badge: 'Best value', blurb: 'High-quality edits at a low price.', openrouter: 'x-ai/grok-imagine-image-2.0' },
  { mode: 'edit', group: 'Edit with words', id: 'openai/gpt-image-2.5/sunburst/edit', name: 'GPT Image 2.5', maker: 'OpenAI', badge: 'Best quality', blurb: 'Most precise edits, with optional masks.', price: { usd: 0.21, unit: 'image' }, openrouter: 'openai/gpt-image-2.5-sunburst', codex: 'codex:gpt-image/edit' },
  { mode: 'edit', group: 'Edit with words', id: 'blackforestlabs/flux-3/edit-image', name: 'FLUX 3 Edit', maker: 'Black Forest Labs', badge: 'Cheapest', blurb: 'Fast, low-cost edits.', openrouter: 'black-forest-labs/flux-3-image' },
  { mode: 'edit', group: 'Edit with words', id: 'alibaba/qwen-image-3/edit', name: 'Qwen Image 3 Edit', maker: 'Alibaba', blurb: 'Good at changing text inside images.', openrouter: 'qwen/qwen-image-3' },
  { mode: 'edit', group: 'Upscale', id: 'topaz/upscale/image/precision', name: 'Topaz Precision', maker: 'Topaz', blurb: 'Faithful upscaling up to 6×, faces restored.' },
  { mode: 'edit', group: 'Upscale', id: 'topaz/upscale/image/creative', name: 'Topaz Creative', maker: 'Topaz', blurb: 'Adds new detail while it enlarges.' },
  { mode: 'edit', group: 'Expand and cut out', id: 'fal-ai/flux-2-pro/outpaint', name: 'Expand canvas', maker: 'Black Forest Labs', blurb: 'Extend the frame in any direction.' },
  { mode: 'edit', group: 'Expand and cut out', id: 'fal-ai/ideogram/remove-background', name: 'Remove background', maker: 'Ideogram', badge: 'Cheapest', blurb: 'Clean cut-outs in seconds.' },

  // ---------- Edit: videos ----------
  { mode: 'edit', group: 'Video', id: 'blackforestlabs/flux-3/edit-video', name: 'Edit video with words', maker: 'Black Forest Labs', badge: 'Best value', blurb: 'Restyle or change a clip.' },
  { mode: 'edit', group: 'Video', id: 'minimax/h3-max-turbo/extend-video', name: 'Extend video', maker: 'MiniMax', blurb: 'Continue a clip seamlessly.' },
  { mode: 'edit', group: 'Video', id: 'topaz/upscale/video/precision', name: 'Upscale video', maker: 'Topaz', blurb: 'Sharper, cleaner, up to 4K.', price: { usd: 0.01, unit: 'second' } },
  { mode: 'edit', group: 'Video', id: 'veed/lipsync/v2', name: 'Lip sync', maker: 'VEED', blurb: 'Make anyone in a video say your audio.' },
  { mode: 'edit', group: 'Video', id: 'bria/video/background-removal/v3', name: 'Remove video background', maker: 'Bria', blurb: 'Green-screen without a green screen.' },
  { mode: 'edit', group: 'Video', id: 'sonilo/v1.1/video-to-sound-effects', name: 'Add sound effects', maker: 'Sonilo', badge: 'Cheapest', blurb: 'Foley and ambience matched to the picture.' },

  // ---------- Audio ----------
  { mode: 'audio', group: 'Voice', id: 'elevenlabs/tts/eleven-v4', name: 'ElevenLabs v4', maker: 'ElevenLabs', badge: 'Best quality', blurb: 'The most natural voices.', price: { usd: 0.1, unit: 'kchars' } },
  { mode: 'audio', group: 'Voice', id: 'fal-ai/inworld-tts', name: 'Inworld TTS', maker: 'Inworld', badge: 'Cheapest', blurb: 'Good voices at a low price.' },
  { mode: 'audio', group: 'Music', id: 'elevenlabs/music/v2.5', name: 'ElevenLabs Music', maker: 'ElevenLabs', badge: 'Best quality', blurb: 'Full songs with vocals.' },
  { mode: 'audio', group: 'Music', id: 'sonilo/v1.1/text-to-music', name: 'Sonilo Music', maker: 'Sonilo', badge: 'Cheapest', blurb: 'Instrumental beds and scores.' },
  { mode: 'audio', group: 'Talking photo', id: 'minimax/h3-max/lip-sync/image-to-video', name: 'Talking photo', maker: 'MiniMax', badge: 'Best value', blurb: 'A photo plus a voice becomes a speaking video.' },
  { mode: 'audio', group: 'Sound effects', id: 'sonilo/v1.1/text-to-sound-effects', name: 'Sound effects', maker: 'Sonilo', blurb: 'Any sound you can describe.' },
]

export const MODES: { mode: Mode; label: string; title: string; lede: string; categories: string[]; empty: string }[] = [
  { mode: 'image', label: 'Image', title: 'Create images', lede: 'Describe a picture. Attach a reference to keep a face, product or style.', categories: ['text-to-image'], empty: 'Your images will appear here.' },
  { mode: 'video', label: 'Video', title: 'Create video', lede: 'Describe a shot, or attach a start frame to bring an image to life.', categories: ['text-to-video', 'image-to-video'], empty: 'Your videos will appear here.' },
  { mode: 'edit', label: 'Edit', title: 'Edit and enhance', lede: 'Change, upscale, expand or clean up images and video you already have.', categories: ['image-to-image', 'video-to-video'], empty: 'Edited results will appear here.' },
  { mode: 'audio', label: 'Audio', title: 'Voice, music and sound', lede: 'Voiceovers, songs, sound effects, and photos that talk.', categories: ['text-to-speech', 'text-to-audio', 'audio-to-video', 'video-to-audio'], empty: 'Your audio will appear here.' },
]

export const picksFor = (mode: Mode) => PICKS.filter(p => p.mode === mode)
export const pickById = (id: string) => PICKS.find(p => p.id === id || p.withImage === id)

export const PROVIDER_LABEL: Record<Provider, string> = { fal: 'fal', higgsfield: 'Higgsfield', openrouter: 'OpenRouter', codex: 'ChatGPT', custom: 'Your API' }
export const providerOfId = (id: string): Provider => id.startsWith('higgsfield:') ? 'higgsfield' : id.startsWith('openrouter:') ? 'openrouter' : id.startsWith('codex:') ? 'codex' : id.startsWith('custom:') ? 'custom' : 'fal'

/**
 * The same model on every service, for an endpoint id: fal "x", Higgsfield "higgsfield:x", and
 * OpenRouter's own id when a pick maps it. Edit studio entries use OpenRouter's "…/edit" form.
 * `withImage` says the run has reference images (Image and Video studios). The caller keeps
 * only the ids its catalog has. The given id comes first.
 */
export function sameModelOn(id: string, mode: Mode, withImage: boolean): string[] {
  if (id.startsWith('codex:')) {
    const p = PICKS.find(x => x.codex === id)
    if (!p) return [id]
    return [id, ...sameModelOn(p.id, mode, withImage).filter(x => x !== id)]
  }
  let fal = id.replace(/^higgsfield:/, '')
  if (id.startsWith('openrouter:')) {
    const or = id.slice('openrouter:'.length).replace(/\/edit$/, '')
    const p = PICKS.find(x => x.openrouter === or && (x.mode === 'edit') === (mode === 'edit')) ?? PICKS.find(x => x.openrouter === or)
    const back = !p ? undefined : mode === 'edit' ? (p.mode === 'edit' ? p.id : p.withImage) : withImage && p.withImage ? p.withImage : p.id
    if (!back) return [id]
    fal = back
  }
  const pick = PICKS.find(x => x.openrouter && (x.id === fal || x.withImage === fal))
  const or = pick ? `openrouter:${pick.openrouter}${mode === 'edit' ? '/edit' : ''}` : undefined
  // The plan's model for this studio: an Image pick lists the edit endpoint as its withImage, so the Edit studio's own
  // pick has to win there, or the Edit studio offers the Image studio's plan model as a second ChatGPT.
  const plans = PICKS.filter(x => x.codex && (x.id === fal || x.withImage === fal))
  const plan = (plans.find(x => (x.mode === 'edit') === (mode === 'edit')) ?? plans[0])?.codex
  return [id, ...[fal, `higgsfield:${fal}`, or, plan].filter((x): x is string => !!x && x !== id)]
}

/**
 * A catalog entry for a featured model on whichever service lists it: the id itself, else the
 * cheapest twin (a model fal drops can still be on Higgsfield or OpenRouter).
 */
export function listedAnywhere<M extends { pricing: { base?: number | null } }>(byId: Map<string, M>, id: string, mode: Mode): M | undefined {
  const own = byId.get(id)
  if (own) return own
  return sameModelOn(id, mode, false).map(x => byId.get(x)).filter((m): m is M => !!m)
    .sort((a, b) => (a.pricing.base ?? Infinity) - (b.pricing.base ?? Infinity))[0]
}

/** Which studio a catalog category opens in. */
export function modeForCategory(category: string): Mode | null {
  for (const m of MODES) if (m.categories.includes(category)) return m.mode
  if (category === 'audio-to-audio' || category === 'speech-to-speech') return 'audio'
  return null
}
