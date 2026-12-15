import 'server-only'
import type { Pricing } from '../../pricing'
import type { CatalogModel, Field } from '../../types'
import { MOVES } from './motion'
import { CODEX_PREFIX } from './runs'

/**
 * Codex's entries in the model catalog. Each one runs on the ChatGPT plan, so it's priced as
 * "included": the studio's spend shows $0, and the Codex allowance meter shows what it used.
 * The image engine is OpenAI's own GPT Image (whatever version Codex ships), so these improve
 * as Codex updates.
 */

const plan = (what: string): Pricing => ({ unit: 'plan', base: 0, tiers: [], note: `Included in your ChatGPT plan: no charge per ${what}. Uses your Codex allowance (shown in Settings and the Director).` })

const base = { provider: 'codex' as const, lab: 'OpenAI', family: 'Codex', thumbnail: null, date: '2026-12-12', tags: ['chatgpt', 'included'] }

export const CODEX_MODELS: CatalogModel[] = [
  { ...base, id: `${CODEX_PREFIX}gpt-image`, title: 'GPT Image on ChatGPT', category: 'text-to-image', withImage: `${CODEX_PREFIX}gpt-image`,
    description: 'OpenAI’s image model through your ChatGPT plan. Codex writes the brief, checks the result and redraws a miss.', pricing: plan('image') },
  { ...base, id: `${CODEX_PREFIX}gpt-image/edit`, title: 'One-prompt edit (ChatGPT)', category: 'image-to-image',
    description: 'Say the change. Exact fixes are done in code so nothing else moves; new pixels come from GPT Image.', pricing: plan('edit') },
  { ...base, id: `${CODEX_PREFIX}photo-pass`, title: 'Make it real (ChatGPT)', category: 'image-to-image',
    description: 'Turns a 3D render into a real-looking photo and keeps its layout: checked against the render, lined back up with it, and labels or logos you mark pasted back exactly.', pricing: plan('picture') },
  { ...base, id: `${CODEX_PREFIX}motion`, title: 'Motion video (ChatGPT)', category: 'text-to-video', withImage: `${CODEX_PREFIX}motion`,
    description: 'Codex storyboards consistent keyframes with GPT Image, then renders camera moves and transitions on your Mac.', pricing: plan('video') },
  { ...base, id: `${CODEX_PREFIX}loop`, title: 'Animated loop (ChatGPT)', category: 'text-to-video', withImage: `${CODEX_PREFIX}loop`,
    description: 'A seamless loop from GPT Image’s animation, or a seamless camera loop where your plan doesn’t have it yet.', pricing: plan('video') },
  { ...base, id: `${CODEX_PREFIX}design`, title: 'Ad in code (ChatGPT)', category: 'text-to-video',
    description: 'An ad or explainer made like a motion designer would: your footage, type, a 3D phone, a voice and music, rendered in Blender on your computer. No AI pictures.', pricing: plan('video') },
  { ...base, id: `${CODEX_PREFIX}video-edit`, title: 'Edit video with words (ChatGPT)', category: 'video-to-video',
    description: 'Trim, speed, reframe, grade, add titles or graphics: Codex edits the clip with ffmpeg on your Mac.', pricing: plan('edit') },
]

const prompt = (label = 'Prompt'): Field => ({ name: 'prompt', label, kind: 'textarea', role: 'prompt', required: true, nullable: false })
const thinking = (d: string): Field => ({ name: 'thinking', label: 'Thinking', kind: 'enum', role: 'advanced', required: false, nullable: false, options: ['low', 'medium', 'high'], default: d, description: 'More thinking plans better but uses more of your Codex allowance.' })
const aspect = (options: string[], d: string): Field => ({ name: 'aspect_ratio', label: 'Aspect ratio', kind: 'enum', role: 'aspect', required: false, nullable: false, options, default: d })

export function codexFields(model: string): Field[] {
  switch (model) {
    case 'gpt-image': return [
      prompt(),
      { name: 'input_references', label: 'References', kind: 'media-list', role: 'media', media: 'image', required: false, nullable: true, max: 10, description: 'Faces, products or a style to keep exactly.' },
      aspect(['auto', '1:1', '3:2', '2:3', '16:9', '9:16', '4:5'], 'auto'),
      { name: 'num_images', label: 'Number of images', kind: 'integer', role: 'count', required: false, nullable: false, min: 1, max: 4, default: 1 },
      { name: 'quality_check', label: 'Look and fix', kind: 'boolean', role: 'quality', required: false, nullable: false, default: true, description: 'Codex looks at each image and redraws a clear miss once.' },
      { name: 'transparent_background', label: 'Transparent background', kind: 'boolean', role: 'advanced', required: false, nullable: false, default: false },
      thinking('low'),
    ]
    case 'gpt-image/edit': return [
      prompt('What to change'),
      { name: 'image_urls', label: 'Images', kind: 'media-list', role: 'media', media: 'image', required: true, nullable: false, min: 1, max: 10, description: 'The image to edit, plus any it should borrow from.' },
      { name: 'keep_rest', label: 'Keep everything else', kind: 'boolean', role: 'quality', required: false, nullable: false, default: true },
      { name: 'num_images', label: 'Number of results', kind: 'integer', role: 'count', required: false, nullable: false, min: 1, max: 4, default: 1 },
      { name: 'quality_check', label: 'Look and fix', kind: 'boolean', role: 'advanced', required: false, nullable: false, default: true },
      thinking('low'),
    ]
    case 'photo-pass': return [
      { name: 'image_url', label: 'Render', kind: 'media', role: 'media', media: 'image', required: true, nullable: false, description: 'A 3D render (Blender or any other) to make look photographed.' },
      { name: 'prompt', label: 'Look (optional)', kind: 'textarea', role: 'prompt', required: false, nullable: true, description: 'Only if the light or mood should change, e.g. "golden hour, light rain". Leave empty to keep it as rendered.' },
      { name: 'keep_mask_url', label: 'Keep exactly (mask)', kind: 'media', role: 'media', media: 'image', required: false, nullable: true, description: 'White where the render must stay exact (labels, logos, text). Blender can render this from the label objects.' },
      thinking('low'),
    ]
    case 'motion': case 'loop': return [
      prompt(),
      { name: 'image_url', label: 'Start frame', kind: 'media', role: 'media', media: 'image', required: false, nullable: true },
      ...(model === 'motion' ? [{ name: 'end_image_url', label: 'End frame', kind: 'media', role: 'media', media: 'image', required: false, nullable: true } as Field] : []),
      { name: 'input_references', label: 'Reference photos', kind: 'media-list', role: 'media', media: 'image', required: false, nullable: true, max: 6, description: 'People, products or places every shot keeps.' },
      { name: 'duration', label: 'Duration', kind: 'enum', role: 'duration', required: false, nullable: false, options: model === 'loop' ? [2, 3, 4, 6, 8] : [4, 6, 8, 10, 12, 15, 20, 30], default: model === 'loop' ? 4 : 8 },
      aspect(['16:9', '9:16', '1:1', '4:5', '21:9'], '16:9'),
      { name: 'resolution', label: 'Resolution', kind: 'enum', role: 'resolution', required: false, nullable: false, options: ['720p', '1080p'], default: '1080p' },
      ...(model === 'motion' ? [
        { name: 'camera', label: 'Camera', kind: 'enum', role: 'advanced', required: false, nullable: false, options: ['auto', ...MOVES], default: 'auto', description: 'Auto lets Codex direct a move per shot.' } as Field,
        thinking('low'),
      ] : []),
    ]
    case 'design': return [
      { ...prompt('What it’s for'), placeholder: 'What it’s for: the product, the one idea, and who should care' },
      { name: 'media_urls', label: 'Footage and pictures', kind: 'media-list', role: 'media', media: 'any', required: false, nullable: true, max: 8, description: 'Real clips and photos for the world in the ad (food, people, places), and screenshots of your app.' },
      { name: 'logo_url', label: 'Logo', kind: 'media', role: 'media', media: 'image', required: false, nullable: true, description: 'Shown exactly as it is, never redrawn.' },
      { name: 'duration', label: 'Duration', kind: 'enum', role: 'duration', required: false, nullable: false, options: [6, 10, 15, 20, 30, 45, 60], default: 15 },
      aspect(['9:16', '16:9', '1:1', '4:5'], '9:16'),
      { name: 'voice', label: 'Voice-over', kind: 'boolean', role: 'voice', required: false, nullable: false, default: true, description: 'Spoken by this computer’s best voice.' },
      { name: 'music', label: 'Music', kind: 'enum', role: 'advanced', required: false, nullable: false, options: ['auto', 'none', 'cinematic', 'pop', 'house', 'synthwave', 'hiphop', 'trap', 'lofi', 'chill'], default: 'auto' },
      { name: 'fps', label: 'Frame rate', kind: 'enum', role: 'advanced', required: false, nullable: false, options: [30, 60], default: 30, description: '60 is smoother and takes twice as long to render.' },
    ]
    case 'video-edit': return [
      prompt('What to change'),
      { name: 'video_url', label: 'Video', kind: 'media', role: 'media', media: 'video', required: true, nullable: false },
      { name: 'image_urls', label: 'Logos or pictures to use', kind: 'media-list', role: 'media', media: 'image', required: false, nullable: true, max: 4 },
      thinking('medium'),
    ]
    default: throw new Error(`Codex has no model called ${model}.`)
  }
}
