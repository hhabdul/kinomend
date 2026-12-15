/**
 * Offline checks for the parts that turn fal's responses into files and prices.
 * Run with: npm run check
 */
import assert from 'node:assert/strict'
import { findMedia, isSafeMediaUrl } from '../src/lib/server/jobs'
import { isEndpointId } from '../src/lib/server/http'
import { isPrivateIp } from '../src/lib/server/download'
import { orPricing, orVideoPricing } from '../src/lib/server/openrouter'
import { listedAnywhere, sameModelOn } from '../src/lib/featured'
import { cleanSettings, opacityAt, placeCutout, shownBetween } from '../src/lib/finish'
import { apply, cleanText, clipAt, describe, emptyProject, projectLength, resized, starts, timecode, type Op, type Project, type Source } from '../src/lib/editor/model'
import { chapters, nearMarker, parseTime, rulerStep, zoomRange } from '../src/lib/editor/marks'
import { beatCuts, cleanTrack, timelineBeats, trackGain, type AudioSource } from '../src/lib/editor/sound'
import { listenForBeats } from '../src/lib/editor/beats'
import { barSeconds, barsFor, beatTitle, chordNotes, cleanSpec, hasSound, renderBeat, renderEffect, SOUND_EFFECTS, styleSpec, wavBytes } from '../src/lib/audio/synth'
import { alignBoxes, contentRect, layoutBoxes, pieceSourceTime, poseAt, presetKeys, savedBoxes, textStyle, type Box } from '../src/lib/editor/pieces'
import { buildInput, keepsFrames } from '../src/lib/client/compose'
import { estimateCost, parsePricing } from '../src/lib/pricing'
import type { ChatThread, Job, ModelSchema } from '../src/lib/types'
import { applyChatEvent } from '../src/lib/client/directorEvents'
import { frameSize, renderMotion } from '../src/lib/server/codex/motion'
import { isStudioTool } from '../src/lib/server/assistants/agent'
import { threadConfig } from '../src/lib/server/codex/chat'
import { ACTION_WORDS, actionFor, blenderGuidance } from '../src/lib/blender-guide'
import { craftBrief, listReferences, listSkills, planFor, readReference, readSkill, routeSkills, splitSkill } from '../src/lib/server/blenderSkills'
import { STUDIO_PATH } from '../src/lib/studio-paths'
import { ACTIONS } from '../src/lib/motion'
import { blenderCandidates, blenderSupported, newerVersion, ownBlenders, parseBlenderVersion } from '../src/lib/server/motion/blender'
import { blenderBuild, missingLibraryHelp, parseBuilds, parseChecksum, parseReleaseFolders } from '../src/lib/server/setup/blenderGet'
import { commandLine, defaultInstallHome, installHint, legacyInstallHome, startServiceCommands } from '../src/lib/server/platform'
import { APP_SLUG, brandEnv, CONFIG_FILE, currentJobType, LEGACY, legacyJobType, STORAGE_PREFIX } from '../src/lib/brand'
import { STORAGE_MOVED_KEY, THEME_SCRIPT } from '../src/lib/theme-script'
import { toSpeed } from '../src/lib/server/films/voice'
import { mergeLimits, planAllowance } from '../src/lib/plan'
import { pickTake, type EngineQuote } from '../src/lib/server/redo'
import { parseFfmpegVersion } from '../src/lib/server/setup/tools'
import { progressLine, testScript } from '../src/lib/server/setup/blender'
import { connectionFrom, mcpCommands } from '../src/lib/server/setup/status'
import { changelogSection, compareVersions, latestTag, parseVersion } from '../src/lib/update/versions'
import { step as updateStep } from '../src/lib/server/update'
import { buildSets, promptWords, setCount, shorten, similarPrompts, sourcesOf, unfinished } from '../src/lib/library/sets'
import { canRetry, isPiece } from '../src/lib/server/generate'
import { gate, register } from '../src/lib/server/motion/register'
import { LOCAL_REF, parseActionBrief } from '../src/lib/server/motion/api'
import { backgroundPrompt, drawingPrompt, figureHeight, isLostRun, isPlanLimit, isStalled, opaqueEdges } from '../src/lib/server/motion/draw'
import { ELEVATION, lightWords, plateLight } from '../src/lib/server/motion/light.mjs'
import { composite, workerError } from '../src/lib/server/motion/composite'
import { pictureLimitFrom } from '../src/lib/server/codex/pictureLimit'
import { align, alignToRender, covered, fidelityOf, grey, maskInfo, measure, mix, passes, pasteBack, pickBest, preparePicture, shortfall, warp, type Raw } from '../src/lib/server/photoPass'
import { anchorRefs, buildGrid, cellBox, closestRedraw, cutCell, DRAWN_SIZE, findCells, GRID, GRID_H, GRID_W, gridPlan, keyCell, readGrid, redrawPrompt, shapeMatch, type GridItem } from '../src/lib/server/motion/redraw'
import { redrawPictures, stageLabel } from '../src/lib/motion'
import { groundReady, type Layout } from '../src/lib/server/motion/guides'
import { isLocalUrl } from '../src/lib/server/planOnly'
import { chargedMotion, inWords, motionBy, paidSteps, wantsMotion, type Film, type Shot } from '../src/lib/films'
import { countPictures, type LedgerEntry } from '../src/lib/server/codex/pictureLedger'
import { inFlightRun } from '../src/lib/server/films/engine'
import { cleanFigure, renderScene, sceneKey, stillness } from '../src/lib/server/films/scene3d'
import { appArmorAllow, bubblewrapArgs, bubblewrapInstall, isCommand, lookForSandbox, sandboxLaunch, sandboxProfile, sandboxWords, windowsCommandLine } from '../src/lib/server/films/sandbox3d'
import { findBlender } from '../src/lib/server/motion/blender'
import { probe } from '../src/lib/server/films/ff'
import sharp, { type OutputInfo } from 'sharp'
import { buildDesign } from '../src/lib/server/design/make'
import { LOUDNESS, measure as loudnessOf } from '../src/lib/server/films/render'
import { checkVideo, encode, fitLines, mixSound, prepareAssets, soundCues } from '../src/lib/server/design/media'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, promises as fs, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Media extraction across the result shapes fal models use.
assert.deepEqual(findMedia({ images: [{ url: 'https://v3.fal.media/a.png', content_type: 'image/png', width: 1024, height: 768 }], seed: 1 }).map(m => m.url), ['https://v3.fal.media/a.png'])
assert.deepEqual(findMedia({ video: { url: 'https://v3.fal.media/v.mp4', content_type: 'video/mp4' }, thumbnail: { url: 'https://v3.fal.media/t.jpg' } }).map(m => m.url), ['https://v3.fal.media/v.mp4'])
assert.deepEqual(findMedia({ audio: { url: 'https://v3.fal.media/s.mp3' } }).map(m => m.url), ['https://v3.fal.media/s.mp3'])
assert.deepEqual(findMedia({ audio_url: 'https://v3.fal.media/x.wav' }).map(m => m.url), ['https://v3.fal.media/x.wav'])
assert.equal(findMedia({ output: 'just text' }).length, 0)

// Results are only fetched from public https hosts.
assert.equal(isSafeMediaUrl('https://v3b.fal.media/files/x.png'), true)
for (const bad of ['http://v3.fal.media/x.png', 'https://localhost/x', 'https://127.0.0.1/x', 'https://192.168.1.4/x', 'https://[::1]/x', 'https://10.0.0.2/x', 'file:///etc/passwd']) assert.equal(isSafeMediaUrl(bad), false, bad)

// Building inputs: only schema fields, frames routed to the right field, defaults left to the model.
const schema: ModelSchema = { id: 'x', fields: [
  { name: 'prompt', label: 'Prompt', kind: 'textarea', role: 'prompt', required: true, nullable: false },
  { name: 'image_url', label: 'Image', kind: 'media', role: 'media', required: true, nullable: false, media: 'image' },
  { name: 'end_image_url', label: 'End image', kind: 'media', role: 'media', required: false, nullable: true, media: 'image' },
  { name: 'duration', label: 'Duration', kind: 'enum', role: 'duration', required: false, nullable: false, options: ['5', '10'], default: '5' },
  { name: 'seed', label: 'Seed', kind: 'integer', role: 'seed', required: false, nullable: true },
] }
const built = buildInput(schema, { duration: '10', seed: '', stray: 1 }, { refs: ['/api/media/a.png'], end: ['/api/media/b.png'] }, { prompt: ' a cat ', framesMode: true })
assert.deepEqual(built.input, { prompt: 'a cat', image_url: '/api/media/a.png', end_image_url: '/api/media/b.png', duration: '10' })
assert.deepEqual(buildInput(schema, {}, {}, { prompt: '', framesMode: true }).missing, ['Prompt', 'Image'])

// Prices: resolution tiers, audio tiers, per-image, per-character.
const h3 = parsePricing('Video costs **$0.025** per second at **480p**, **$0.04** per second at **768p**, and **$0.08** per second at **1080p**.')
assert.equal(estimateCost(h3, { resolution: '768P', duration: 5 }), 0.2)
const veo = parsePricing('For every second of video you generate you will be charged **$0.05** for 720p with audio, **$0.03** for 720p without audio')
assert.equal(estimateCost(veo, { resolution: '720p', duration: '8s', generate_audio: false }), 0.24)
assert.equal(estimateCost(parsePricing('Your request will cost **$0.08** per image.'), { num_images: 3 }), 0.24)
assert.equal(estimateCost(parsePricing('Your request will cost **$0.01** per 1000 character.'), { text: 'x'.repeat(1500) }), 0.02)
// Higgsfield's "label: price" form.
const hfSeedance = parsePricing('Standard self-serve rates in USD per video second: 480p: $0.1177; 720p: $0.2647; 1080p: $0.6518. Total price = selected rate × output duration in seconds.')
assert.deepEqual(hfSeedance.tiers.map(t => t.res), ['480p', '720p', '1080p'])
assert.equal(Math.round(estimateCost(hfSeedance, { resolution: '1080p', duration: 10 })! * 1e4) / 1e4, 6.518)

// OpenRouter: per-image prices by resolution, token prices left honest, inline images, ids.
const flux = orPricing([{ billable: 'output_image', unit: 'image', cost_usd: 0.041, variant: '768' }, { billable: 'output_image', unit: 'image', cost_usd: 0.048, variant: '1k' }, { billable: 'output_image', unit: 'image', cost_usd: 0.1, variant: '2k' }])
assert.equal(flux.base, 0.048)
assert.equal(estimateCost(flux, { resolution: '2K', n: 2 }), 0.2)
assert.equal(estimateCost(flux, {}), 0.048)
const seedream = orPricing([{ billable: 'output_image', unit: 'image', cost_usd: 0.02 }, { billable: 'output_image', unit: 'image', cost_usd: 0.035, variant: 'high_resolution' }, { billable: 'input_image', unit: 'image', cost_usd: 0.008 }])
assert.deepEqual([seedream.unit, seedream.base, seedream.tiers.length], ['image', 0.02, 1])
const tokens = orPricing([{ billable: 'output_image', unit: 'token', cost_usd: 3e-5 }])
assert.equal(tokens.unit, 'tokens')
assert.equal(estimateCost(tokens, {}), null)
assert.deepEqual(findMedia({ images: [{ url: 'data:image/png;base64,iVBORw0KGgo=', content_type: 'image/png' }] }).map(m => m.contentType), ['image/png'])
assert.equal(isEndpointId('openrouter:openai/gpt-image-2'), true)
assert.equal(isEndpointId('openrouter:openai/gpt-image-2/edit'), true)
assert.equal(isEndpointId('openrouter:../x'), false)

// OpenRouter video: Seedance video tokens (w×h×24/1024 per second), per-second dollars, cents.
const seedance = orVideoPricing({ video_tokens: '0.0000107', video_tokens_1080p: '0.0000117', video_tokens_without_audio: '0.0000107', video_tokens_with_video_input: '0.0000064' }, ['480p', '720p', '1080p'], '720p')
assert.equal(seedance.unit, 'second')
assert.equal(estimateCost(seedance, { resolution: '720p', duration: 5 }), 1.1555)
assert.equal(estimateCost(seedance, { resolution: '1080p', duration: 5 }), 2.843)
const veoLite = orVideoPricing({ duration_seconds_with_audio: '0.08', duration_seconds_without_audio: '0.05', duration_seconds_with_audio_720p: '0.05', duration_seconds_without_audio_720p: '0.03' }, ['720p', '1080p'], '720p')
assert.equal(estimateCost(veoLite, { resolution: '1080p', duration: 8, generate_audio: true }), 0.64)
assert.equal(estimateCost(veoLite, { resolution: '720p', duration: 8, generate_audio: false }), 0.24)
const grok = orVideoPricing({ cents_per_image_input: '1', cents_per_video_output_second_480p: '2', cents_per_video_output_second_720p: '3' }, ['480p', '720p'], '720p')
assert.equal(estimateCost(grok, { duration: 10 }), 0.3)
assert.deepEqual(sameModelOn('bytedance/seedance-2.5/image-to-video', 'video', true).at(-1), 'openrouter:bytedance/seedance-2.5')

// The same model across services, in the Image and Edit studios.
assert.deepEqual(sameModelOn('fal-ai/nano-banana-2', 'image', false), ['fal-ai/nano-banana-2', 'higgsfield:fal-ai/nano-banana-2', 'openrouter:google/gemini-3.1-flash-image'])
assert.deepEqual(sameModelOn('fal-ai/nano-banana-2/edit', 'edit', false), ['fal-ai/nano-banana-2/edit', 'higgsfield:fal-ai/nano-banana-2/edit', 'openrouter:google/gemini-3.1-flash-image/edit'])
assert.deepEqual(sameModelOn('openrouter:google/gemini-3.1-flash-image', 'image', true), ['openrouter:google/gemini-3.1-flash-image', 'fal-ai/nano-banana-2/edit', 'higgsfield:fal-ai/nano-banana-2/edit'])
assert.deepEqual(sameModelOn('openrouter:recraft/recraft-v3', 'image', false), ['openrouter:recraft/recraft-v3'])
// The plan's edit model has one ChatGPT twin, not the Image studio's plan model as well (it showed "ChatGPT" twice).
assert.deepEqual(sameModelOn('codex:gpt-image/edit', 'edit', false), ['codex:gpt-image/edit', 'openai/gpt-image-2.5/sunburst/edit', 'higgsfield:openai/gpt-image-2.5/sunburst/edit', 'openrouter:openai/gpt-image-2.5-sunburst/edit'])
assert.deepEqual(sameModelOn('openai/gpt-image-2.5/sunburst/edit', 'edit', false).at(-1), 'codex:gpt-image/edit')
assert.equal(sameModelOn('openai/gpt-image-2.5/sunburst/text-to-image', 'image', true).at(-1), 'codex:gpt-image')

// Images added under one service's field name reach the other's (Edit studio twins).
const orEdit: ModelSchema = { id: 'openrouter:x/y/edit', fields: [
  { name: 'prompt', label: 'Prompt', kind: 'textarea', role: 'prompt', required: true, nullable: false },
  { name: 'input_references', label: 'Images', kind: 'media-list', role: 'media', required: true, nullable: false, media: 'image' },
] }
assert.deepEqual(buildInput(orEdit, {}, { image_urls: ['/api/media/a.png'] }, { prompt: 'x', framesMode: false }).input.input_references, ['/api/media/a.png'])
const falEdit: ModelSchema = { id: 'x', fields: [{ name: 'image_urls', label: 'Images', kind: 'media-list', role: 'media', required: true, nullable: false, media: 'image' }] }
assert.deepEqual(buildInput(falEdit, {}, { input_references: ['/api/media/a.png'] }, { prompt: '', framesMode: false }).input.image_urls, ['/api/media/a.png'])

// Tiers written without punctuation between them keep their own resolution.
const plain = parsePricing('Per second: 480p $0.10 720p $0.20 1080p $0.40')
assert.deepEqual(plain.tiers.map(t => [t.res, t.price]), [['480p', 0.1], ['720p', 0.2], ['1080p', 0.4]])

// A twin is offered only when it keeps every attached frame.
const startOnly: ModelSchema = { id: 's', fields: [{ name: 'image_url', label: 'Image', kind: 'media', role: 'media', required: false, nullable: true, media: 'image' }] }
assert.equal(keepsFrames(startOnly, { refs: ['a'] }), true)
assert.equal(keepsFrames(startOnly, { refs: ['a', 'b'] }), false)
assert.equal(keepsFrames(startOnly, { refs: ['a'], end: ['b'] }), false)
assert.equal(keepsFrames(schema, { refs: ['a'], end: ['b'] }), true)
assert.equal(keepsFrames({ ...orEdit, fields: orEdit.fields.map(f => f.name === 'input_references' ? { ...f, max: 2 } : f) }, { refs: ['a', 'b', 'c'] }), false)

// The Sound switch carries across services that name it differently.
const sound = (name: string): ModelSchema => ({ id: name, fields: [{ name, label: 'Sound', kind: 'boolean', role: 'audio', required: false, nullable: false, default: true }] })
assert.deepEqual(buildInput(sound('generate_audio'), { audio: false }, {}, { prompt: '', framesMode: true }).input, { generate_audio: false })
assert.deepEqual(buildInput(sound('audio'), { generate_audio: false }, {}, { prompt: '', framesMode: true }).input, { audio: false })

// Result downloads never reach this Mac or the local network, however the address is written.
for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.4', '172.20.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1', 'not-an-ip']) assert.equal(isPrivateIp(ip), true, ip)
for (const ip of ['104.18.2.3', '8.8.8.8', '2606:4700::1111']) assert.equal(isPrivateIp(ip), false, ip)

// OpenRouter video: start frame and reference photos fill their own fields; twins must keep the photos.
const orVideo: ModelSchema = { id: 'openrouter:bytedance/seedance-2.5', fields: [
  { name: 'prompt', label: 'Prompt', kind: 'textarea', role: 'prompt', required: true, nullable: false },
  { name: 'image_url', label: 'Start frame', kind: 'media', role: 'media', required: false, nullable: true, media: 'image' },
  { name: 'input_references', label: 'Reference photos', kind: 'media-list', role: 'media', required: false, nullable: true, media: 'image', max: 9 },
] }
assert.deepEqual(buildInput(orVideo, {}, { refs: ['/s.png'], references: ['/a.png', '/b.png'] }, { prompt: 'x', framesMode: true }).input, { prompt: 'x', image_url: '/s.png', input_references: ['/a.png', '/b.png'] })
assert.equal(keepsFrames(orVideo, { refs: ['/s.png'], references: ['/a.png'] }), true)
assert.equal(keepsFrames(startOnly, { refs: ['/s.png'], references: ['/a.png'] }), false)

// ---------- Finish: real dish on top, code-drawn text ----------
// A start frame of the video's own shape covers the frame exactly; size and nudges move it from there.
assert.deepEqual(placeCutout(1914, 1082, 2688, 1520, { scale: 1, dx: 0, dy: 0 }), { w: 1914, h: 1082, x: 0, y: 0 })
assert.deepEqual(placeCutout(1920, 1080, 1000, 1000, { scale: 1, dx: 0, dy: 0 }), { w: 1920, h: 1920, x: 0, y: -420 })
assert.deepEqual(placeCutout(1000, 500, 1000, 500, { scale: 1.1, dx: 0.1, dy: -0.1 }), { w: 1100, h: 550, x: 50, y: -75 })
// Timing: the preview's opacity and ffmpeg's fade window agree.
assert.deepEqual(shownBetween('start', 2, 5), { on: 0, off: 2 })
assert.deepEqual(shownBetween('end', 3, 5), { on: 2, off: 5 })
assert.equal(opacityAt(1.9, 'start', 2, 5), 1)
assert.ok(opacityAt(2.4, 'start', 2, 5) < 1e-9)
assert.equal(opacityAt(1.9, 'end', 3, 5), 0)
assert.equal(opacityAt(2.4, 'end', 3, 5), 1)
assert.equal(opacityAt(3, 'all', 3, 5), 1)
// Requests are cleaned: bad values clamp, empty text means no text layer, no photo means no lock.
assert.deepEqual(cleanSettings({ lock: { photo: '/api/media/a/01.png', when: 'nope', hold: 99, scale: 9, dx: -3, dy: 'x' }, text: { name: '  ', price: '', line: '' } }),
  { lock: { photo: '/api/media/a/01.png', when: 'all', hold: 30, scale: 2, dx: -0.5, dy: 0 }, text: null })
assert.equal(cleanSettings({ lock: { when: 'all' } }).lock, null)
assert.equal(cleanSettings({ text: { price: '$8.99', size: 'xl' } }).text?.size, 'm')
// A featured model fal stopped listing still finds its price on another service.
{
  const byId = new Map([['openrouter:bytedance/seedance-2.5', { pricing: { base: 0.1 } }], ['higgsfield:bytedance/seedance-2.5/text-to-video', { pricing: { base: 0.12 } }]])
  assert.equal(listedAnywhere(byId, 'bytedance/seedance-2.5/text-to-video', 'video')?.pricing.base, 0.1)
  assert.equal(listedAnywhere(new Map(), 'bytedance/seedance-2.5/text-to-video', 'video'), undefined)
}

// ---------- Editor: every edit is a pure function of the project ----------
{
  const vid: Source = { ref: 'job:a#1', url: '/api/media/a/01.mp4', kind: 'video', duration: 5, width: 1919, height: 1081, fps: 24, hasAudio: true, title: 'A' }
  const still: Source = { ref: 'job:b#1', url: '/api/media/b/01.png', kind: 'image', duration: 60, width: 1080, height: 1920, fps: 30, hasAudio: false, title: 'B' }
  const run = (p: Project, ...ops: Op[]) => ops.reduce(apply, p)
  const base = emptyProject('ptest01', 'Test')
  const p = run(base, { type: 'add', source: vid }, { type: 'add', source: still })
  // The first clip sets the size (even numbers) and frame rate; a still shows for 3 s.
  assert.deepEqual(p.canvas, { width: 1920, height: 1082, fps: 24 })
  assert.equal(projectLength(p), 8)
  assert.equal(p.version, 2)
  assert.equal(base.clips.length, 0, 'apply never changes its input')
  // Split snaps to a frame and keeps the total length.
  const q = apply(p, { type: 'split', at: 2.01 })
  assert.equal(q.clips.length, 3)
  assert.equal(q.clips[0].out, 2)
  assert.equal(q.clips[1].in, 2)
  assert.equal(projectLength(q), 8)
  assert.throws(() => apply(p, { type: 'split', at: 0.02 }), /edge/)
  // Trim clamps to the file and to the shortest clip.
  const t = apply(q, { type: 'trim', clipId: q.clips[1].id, in: 4.98, out: 99 })
  assert.equal(t.clips[1].out, 5)
  assert.equal(t.clips[1].in, 4.9)
  // Move, duplicate, remove.
  const m = apply(q, { type: 'move', clipId: q.clips[2].id, index: 0 })
  assert.equal(m.clips[0].source.kind, 'image')
  const d = apply(q, { type: 'duplicate', clipId: q.clips[0].id })
  assert.equal(d.clips.length, 4)
  assert.notEqual(d.clips[0].id, d.clips[1].id)
  assert.equal(apply(q, { type: 'remove', clipId: q.clips[0].id }).clips.length, 2)
  assert.throws(() => apply(q, { type: 'remove', clipId: 'nope' }), /isn’t in the project/)
  // Where things play.
  assert.deepEqual(starts(q), [0, 2, 5])
  assert.equal(clipAt(q, 2)?.index, 1)
  assert.equal(clipAt(q, 2)?.sourceTime, 2)
  assert.equal(clipAt(q, 99)?.index, 2, 'past the end shows the last clip')
  assert.equal(timecode(2.5, 24), '0:02.12')
  assert.equal(timecode(61, 30), '1:01.00')
  assert.equal(timecode(3725.5, 30), '1:02:05.15', 'an hour or more shows the hours')
  assert.equal(timecode(7200, 10), '2:00:00.00')
  // Canvas checks.
  assert.deepEqual(apply(p, { type: 'canvas', width: 3840, height: 1160 }).canvas, { width: 3840, height: 1160, fps: 24 })
  assert.throws(() => apply(p, { type: 'canvas', fps: 500 }), /frame rate/)
  assert.throws(() => apply(p, { type: 'rename', name: '   ' }), /name/)
  // Cuts stay on their frame: within a microsecond of 16/30 s, and clips still meet exactly.
  const v30: Source = { ...vid, fps: 30, width: 1080, height: 1920 }
  const c30 = apply(run(base, { type: 'add', source: v30 }), { type: 'split', at: 0.5 + 1 / 30 })
  assert.ok(Math.abs(c30.clips[1].in - 16 / 30) < 1e-6)
  assert.equal(Math.round(c30.clips[1].in * 30), 16)
  assert.equal(starts(c30)[1], c30.clips[0].out)
  // A huge first file is scaled down to fit 8K.
  const big: Source = { ...vid, width: 16000, height: 9000, fps: 240 }
  assert.deepEqual(run(base, { type: 'add', source: big }).canvas, { width: 7680, height: 4320, fps: 120 })
  // Redo seconds: the span becomes its own clip, with what's left either side.
  const one = run(base, { type: 'add', source: vid })
  const sp = apply(one, { type: 'span', clipId: one.clips[0].id, from: 1, to: 3, stack: 's1' })
  assert.deepEqual(sp.clips.map(c => [c.in, c.out, c.stack ?? null, c.take ?? null]), [[0, 1, null, null], [1, 3, 's1', 'original'], [3, 5, null, null]])
  assert.equal(sp.clips[1].id, one.clips[0].id, 'the redone clip keeps its id')
  assert.equal(projectLength(sp), projectLength(one))
  assert.throws(() => apply(sp, { type: 'span', clipId: sp.clips[1].id, from: 1.5, to: 2, stack: 's2' }), /already being redone/)
  assert.throws(() => apply(p, { type: 'span', clipId: p.clips[1].id, from: 0, to: 1, stack: 's3' }), /Only video/)
  // At the very start there's nothing left before it.
  assert.equal(apply(one, { type: 'span', clipId: one.clips[0].id, from: 0, to: 2, stack: 's4' }).clips.length, 2)
  // A take swaps the picture, not the length; splitting a redone clip makes plain clips.
  const takeSrc: Source = { ...vid, ref: '/api/media/edit-x/t1.mp4', url: '/api/media/edit-x/t1.mp4', duration: 2, title: 'A, take 1' }
  const tk = apply(sp, { type: 'take', clipId: sp.clips[1].id, take: 't1', source: takeSrc, in: 0, out: 2, label: 'take 1' })
  assert.equal(tk.clips[1].take, 't1')
  assert.equal(projectLength(tk), projectLength(one))
  assert.throws(() => apply(one, { type: 'take', clipId: one.clips[0].id, take: 't1', source: takeSrc, in: 0, out: 2, label: 'take 1' }), /no takes/)
  const halves = apply(tk, { type: 'split', at: 2 })
  assert.ok(halves.clips.every(c => !c.stack && !c.take))
}

// Pieces: anywhere on the frame, over the main lane.
{
  const vid: Source = { ref: 'job:a#1', url: '/api/media/a/01.mp4', kind: 'video', duration: 4, width: 1920, height: 1080, fps: 24, hasAudio: false, title: 'Steam' }
  const menu: Source = { ref: 'job:m#1', url: '/api/media/m/01.png', kind: 'image', duration: 60, width: 3000, height: 1000, fps: 24, hasAudio: false, title: 'Menu' }
  const run = (p: Project, ...ops: Op[]) => ops.reduce(apply, p)
  const led = { ...emptyProject('ptest02', 'Board'), canvas: { width: 3840, height: 1160, fps: 30 } }
  // A picture alone makes a 5 s video; a video piece plays once; the project is as long as its last piece.
  let b = run(led, { type: 'piece.add', source: menu, id: 'menu' })
  assert.equal(projectLength(b), 5)
  assert.equal(b.pieces![0].box.w, 1740, 'half the frame, its own shape')
  assert.equal(b.pieces![0].box.h, 580)
  b = run(b, { type: 'piece.add', source: vid, id: 'left', start: 1 }, { type: 'piece.add', source: vid, id: 'right' })
  assert.equal(projectLength(b), 5)
  assert.deepEqual(b.pieces!.map(k => k.id), ['menu', 'left', 'right'], 'new pieces go on top')
  // Out-of-range values are pulled back in; the length of a video that doesn't loop is its file.
  const wild = run(b, { type: 'piece.set', pieceId: 'left', set: { box: { x: 0, y: 0, w: -5, h: 1e9 }, opacity: 3, length: 99, rotation: 540, blend: 'nope' as never, feather: { l: 9999, r: 0, t: 0, b: 0 } } })
  const wl = wild.pieces![1]
  assert.deepEqual([wl.box.w, wl.box.h, wl.opacity, wl.length, wl.rotation, wl.blend, wl.feather.l], [8, 4640, 1, 4, -180, 'normal', 4])
  // Looping lets a video stay as long as you like, playing its span again and again.
  const lp = run(b, { type: 'piece.set', pieceId: 'left', set: { loop: true, length: 10, in: 1, out: 3 } })
  assert.equal(projectLength(lp), 11)
  assert.equal(pieceSourceTime(lp.pieces![1], 1 + 2.5), 1.5)
  assert.equal(pieceSourceTime(lp.pieces![1], 1 + 0.5), 1.5)
  // Asked to show a video longer than it lasts, it loops instead of being cut short; loop: false cuts it.
  const long = run(led, { type: 'piece.add', source: vid, id: 'long', length: 9 }, { type: 'piece.add', source: vid, id: 'once', length: 9, loop: false })
  assert.deepEqual(long.pieces!.map(k => [k.loop, k.length]), [[true, 9], [false, 4]])
  // Layouts keep the left-to-right order you can see: the menu dragged to the middle stays in the middle.
  const placed = run(b,
    { type: 'piece.set', pieceId: 'menu', set: { box: { x: 1500, y: 0, w: 900, h: 600 } } },
    { type: 'piece.set', pieceId: 'left', set: { box: { x: 10, y: 0, w: 400, h: 400 } } },
    { type: 'piece.set', pieceId: 'right', set: { box: { x: 3000, y: 0, w: 400, h: 400 } } })
  const laid = run(placed, { type: 'arrange', pieceIds: ['menu', 'left', 'right'], layout: 'centre', gap: 0 })
  const [m, l, r] = laid.pieces!
  assert.ok(l.box.x < m.box.x && m.box.x < r.box.x, 'left, middle, right')
  assert.ok(m.box.w > l.box.w * 2, 'the middle is the wide one')
  assert.equal(l.box.w + m.box.w + r.box.w, 3840)
  // Every layout fills the frame without spilling out.
  for (const lay of ['side', 'stack', 'three', 'centre', 'hero', 'grid', 'corner', 'full'] as const) for (const n of [1, 2, 3, 5]) {
    for (const bx of layoutBoxes(lay, n, led.canvas, 24, 40)) assert.ok(bx.x >= 40 && bx.y >= 40 && bx.x + bx.w <= 3800 + 1 && bx.y + bx.h <= 1120 + 1, `${lay} ${n}`)
  }
  // Motion: Move across ends mirrored on the other side; poses ease between keys and hold at the ends.
  const ac = run(laid, { type: 'motion', pieceId: 'left', preset: 'across' }).pieces![1]
  const end = poseAt(ac, ac.length)
  assert.equal(ac.box.x + end.dx, 3840 - ac.box.w - ac.box.x)
  assert.equal(poseAt(ac, -1).dx, 0)
  assert.equal(poseAt(ac, ac.length / 2).dx, end.dx / 2, 'steady motion is linear')
  const pop = presetKeys('pop', { box: { x: 0, y: 0, w: 100, h: 100 }, length: 3, rotation: 0, opacity: 1 }, led.canvas)!
  assert.equal(poseAt({ keys: pop, rotation: 0, opacity: 1 }, 0).opacity, 0)
  assert.equal(poseAt({ keys: pop, rotation: 0, opacity: 1 }, 2).scale, 1)
  assert.equal(run(laid, { type: 'motion', pieceId: 'left', preset: 'across' }, { type: 'motion', pieceId: 'left', preset: 'still' }).pieces![1].keys, undefined)
  // Splitting a moving piece: both halves meet exactly where it was.
  const mv = run(laid, { type: 'motion', pieceId: 'left', preset: 'across' })
  const k0 = mv.pieces![1]
  const sp = run(mv, { type: 'piece.split', pieceId: 'left', at: k0.start + 2, id: 'left2' })
  const [lh, rh] = [sp.pieces![1], sp.pieces![2]]
  assert.equal(lh.length + rh.length, k0.length)
  assert.equal(poseAt(lh, lh.length).dx, poseAt(rh, 0).dx)
  assert.equal(rh.in, 2, 'the second half plays on from where the first stopped')
  assert.throws(() => run(mv, { type: 'piece.split', pieceId: 'left', at: k0.start + 0.01 }), /away from its ends/)
  // Order, duplicate, remove, background.
  const ord = run(laid, { type: 'piece.order', pieceId: 'right', index: 0 })
  assert.equal(ord.pieces![0].id, 'right')
  assert.equal(run(laid, { type: 'piece.duplicate', pieceId: 'menu', id: 'm2' }).pieces![1].box.x, m.box.x + 40)
  assert.equal(run(laid, { type: 'piece.remove', pieceId: 'menu' }).pieces!.length, 2)
  assert.equal(run(laid, { type: 'canvas', background: '#1A2B3C' }).background, '#1a2b3c')
  assert.throws(() => run(laid, { type: 'canvas', background: 'red' }), /colour/)
  // The picture inside a box: fill covers it, fit shows it whole, the focus point moves it.
  const fill = contentRect({ box: { x: 0, y: 0, w: 100, h: 100 }, fit: 'fill', focus: { x: 0.5, y: 0.5 }, zoom: 1, source: menu })
  assert.deepEqual([fill.w, fill.h, fill.x, fill.y], [300, 100, -100, 0])
  const fitR = contentRect({ box: { x: 0, y: 0, w: 100, h: 100 }, fit: 'fit', focus: { x: 0, y: 1 }, zoom: 1, source: menu })
  assert.deepEqual([fitR.w, Math.round(fitR.h), fitR.x, Math.round(fitR.y)], [100, 33, 0, 67])
  assert.throws(() => run(laid, { type: 'piece.set', pieceId: 'gone', set: {} }), /isn’t in the project/)

  // Lining up and spacing: edges meet, gaps come out equal; one piece lines up with the frame.
  const al = alignBoxes([{ x: 10, y: 0, w: 100, h: 50 }, { x: 300, y: 80, w: 50, h: 50 }, { x: 900, y: 20, w: 200, h: 50 }], 'across', led.canvas)
  assert.deepEqual(al.map(x => x.x), [10, 480, 900], 'equal gaps between the three')
  assert.deepEqual(alignBoxes([{ x: 10, y: 0, w: 100, h: 50 }, { x: 300, y: 80, w: 50, h: 50 }], 'right', led.canvas).map(x => x.x + x.w), [350, 350])
  assert.deepEqual(alignBoxes([{ x: 10, y: 10, w: 100, h: 60 }], 'centre', led.canvas)[0].x, 1870, 'one piece centres in the frame')
  const lined = run(laid, { type: 'align', pieceIds: ['left', 'right'], how: 'top' })
  assert.equal(lined.pieces![1].box.y, lined.pieces![2].box.y)
  // Groups: given together, kept by everything but a copy, taken apart again.
  const gr = run(laid, { type: 'group', pieceIds: ['left', 'right'], id: 'gpair' })
  assert.deepEqual(gr.pieces!.map(k => k.group), [undefined, 'gpair', 'gpair'])
  assert.equal(run(gr, { type: 'piece.duplicate', pieceId: 'left', id: 'lcopy' }).pieces![2].group, undefined, 'a copy is on its own')
  assert.deepEqual(run(gr, { type: 'ungroup', pieceIds: ['left'] }).pieces!.map(k => k.group), [undefined, undefined, 'gpair'])
  assert.throws(() => run(laid, { type: 'group', pieceIds: ['left'] }), /two pieces/)
  // Reveal in reading order: the top row first, then left to right, each a step later.
  const rv = run(laid,
    { type: 'piece.set', pieceId: 'menu', set: { box: { x: 100, y: 600, w: 300, h: 300 }, start: 0 } },
    { type: 'piece.set', pieceId: 'left', set: { box: { x: 900, y: 0, w: 300, h: 300 }, start: 0 } },
    { type: 'piece.set', pieceId: 'right', set: { box: { x: 100, y: 0, w: 300, h: 300 }, start: 0 } },
    { type: 'reveal', pieceIds: ['menu', 'left', 'right'], preset: 'pop', step: 0.5 })
  const firstSeen = (id: string) => { const k = rv.pieces!.find(x => x.id === id)!; return k.keys!.find(x => x.opacity > 0 && x.t > 0)!.t }
  assert.ok(firstSeen('right') < firstSeen('left') && firstSeen('left') < firstSeen('menu'), 'top left, top right, then the row below')
  assert.equal(poseAt(rv.pieces!.find(x => x.id === 'menu')!, 0.9).opacity, 0, 'holds hidden until its turn')
  // Delayed motion waits before it starts.
  const dl = run(laid, { type: 'motion', pieceId: 'menu', preset: 'pop', delay: 1 })
  assert.equal(poseAt(dl.pieces![0], 0.99).opacity, 0)
  assert.equal(poseAt(dl.pieces![0], 4).scale, 1)
  // Centre on the dish: a wide picture filling a square box slides so the dish sits in the middle.
  const sq = run(laid, { type: 'piece.set', pieceId: 'menu', set: { box: { x: 0, y: 0, w: 1000, h: 1000 }, fit: 'fill' } }, { type: 'piece.centre', pieceId: 'menu', x: 0.25, y: 0.5 })
  assert.equal(sq.pieces![0].focus.x, 0.125)
  const cr = contentRect(sq.pieces![0])
  assert.equal(cr.x + 0.25 * cr.w, 500, 'the dish lands in the middle of the box')
  // Saved layouts are fractions of the frame, so they fit any size.
  assert.deepEqual(savedBoxes([{ x: 0.5, y: 0.25, w: 0.25, h: 0.5 }], { width: 1080, height: 1920 }), [{ x: 540, y: 480, w: 270, h: 960 }])
  const own = run(laid, { type: 'arrange', pieceIds: ['right', 'menu'], layout: 'saved', boxes: [{ x: 0, y: 0, w: 0.5, h: 1 }, { x: 0.5, y: 0, w: 0.5, h: 1 }] })
  assert.deepEqual([own.pieces!.find(k => k.id === 'right')!.box.x, own.pieces!.find(k => k.id === 'menu')!.box.x], [0, 1920], 'in the order given')
  // Words: cleaned to safe values; a style is sized for the frame.
  const ct = cleanText({ text: 'x'.repeat(2500), font: 'Comic Sans', weight: 1234, size: -4, color: 'red', align: 'middle' as never, line: 9, tracking: 0, width: -1, caps: false })
  assert.deepEqual([ct.text.length, ct.font, ct.weight, ct.size, ct.color, ct.align, ct.line, ct.width], [2000, 'SF Pro', 900, 6, '#ffffff', 'left', 3, 0])
  assert.equal(textStyle('heading', { width: 1920, height: 1080 }).size, 86)
  assert.ok(textStyle('price', { width: 1920, height: 1080 }).bg, 'a price comes on a tag')
  // New words with a box sent: the box places them but takes the new picture's size (never stretched).
  const card: Source = { ...menu, ref: 'card', url: '/api/media/cards/a.png', width: 200, height: 50, title: 'Hi' }
  const wd = run(led, { type: 'piece.add', source: card, id: 'words', text: textStyle('body', led.canvas) })
  const wd2 = run(wd, { type: 'piece.set', pieceId: 'words', set: { source: { ...card, url: '/api/media/cards/b.png', width: 400, height: 90 }, text: { ...wd.pieces![0].text!, size: 99 }, box: { x: 100 } as Box } })
  assert.deepEqual([wd2.pieces![0].box.x, wd2.pieces![0].box.w, wd2.pieces![0].box.h], [100, 400, 90])
  // Another size: same places as fractions, sizes scaled to fit, words re-sized, a full-frame background still fills.
  const bgd = run(laid, { type: 'piece.set', pieceId: 'menu', set: { box: { x: 0, y: 0, w: 3840, h: 1160 } } })
  const tall = resized(bgd, 1080, 1920)
  assert.deepEqual(tall.canvas, { width: 1080, height: 1920, fps: 30 })
  assert.deepEqual(tall.pieces![0].box, { x: 0, y: 0, w: 1080, h: 1920 }, 'the background fills the new frame')
  const lb = laid.pieces![1].box, tb = tall.pieces![1].box
  assert.ok(Math.abs((tb.x + tb.w / 2) / 1080 - (lb.x + lb.w / 2) / 3840) < 0.01, 'stays at the same place across')
  assert.ok(Math.abs(tb.w / lb.w - 1080 / 3840) < 0.01, 'scaled by the smaller side')
}

// ---------- ChatGPT plan (Codex) ----------
// Plan models are their own provider and cost nothing per run.
assert.equal(isEndpointId('codex:motion'), true)
assert.equal(isEndpointId('codex:gpt-image/edit'), true)
assert.equal(estimateCost({ unit: 'plan', base: 0, tiers: [], note: 'Included in your ChatGPT plan' }, {}), 0)

// The plan's allowance: the tighter window decides, and at the limit the time it is back is the latest used-up reset.
{
  const w = (usedPercent: number, resetsAt: number | null) => ({ usedPercent, minutes: null, resetsAt })
  const base = { credits: null, reached: null, allowed: true }
  assert.equal(planAllowance(null), null)
  assert.deepEqual(planAllowance({ ...base, fiveHour: w(30, 100), week: w(80, 900) }), { left: 20, span: 'this week', resetsAt: 900, atLimit: false })
  const both = planAllowance({ ...base, fiveHour: w(100, 100), week: w(100, 900) })
  assert.ok(both?.atLimit && both.resetsAt === 900, 'both windows used up: back when the later one resets')
  const short = planAllowance({ ...base, fiveHour: w(100, 100), week: w(40, 900) })
  assert.ok(short?.atLimit && short.resetsAt === 100, 'only the 5 hours used up: back when it resets')
  const credits = planAllowance({ ...base, reached: 'workspace_member_credits_depleted', fiveHour: w(10, 100), week: w(20, 900) })
  assert.ok(credits?.atLimit && credits.resetsAt === null, 'stopped for credits: no reset time is promised')
  assert.deepEqual(planAllowance({ ...base, allowed: false, fiveHour: null, week: null }), { left: 0, span: '', resetsAt: null, atLimit: true })
  // A rolling update that leaves a value out doesn't clear it.
  const full = { fiveHour: w(100, 100), week: w(50, 900), credits: '5', reached: 'rate_limit', allowed: false }
  const merged = mergeLimits(full, { fiveHour: w(100, 100), week: null, credits: null, reached: null, allowed: null })
  assert.deepEqual(merged, full)
  assert.equal(planAllowance(merged)?.atLimit, true, 'still at the limit after a sparse update')
  assert.equal(mergeLimits(full, { ...full, week: w(60, 900) }).week?.usedPercent, 60, 'a value in the update replaces the old one')
  assert.deepEqual(mergeLimits(null, full), full)
}

// Redo seconds: a take runs on the service the quote offered, at the price shown, or not at all.
{
  const v = (endpoint: string, costs: Record<string, number | null>, extra: Partial<EngineQuote> = {}): EngineQuote => ({
    id: 'bridge', kind: 'bridge', title: 'Bridge', blurb: '', modelTitle: '', endpoint, available: true, from: 0, to: 4, seconds: 4,
    resolutions: Object.keys(costs), resolution: '720p', costs, ...extra,
  })
  const fal = v('bytedance/seedance-2.5/image-to-video', { '720p': 0.9, '1080p': 2.0 })
  const or = v('openrouter:bytedance/seedance-2.5', { '720p': 0.8, '1080p': 2.4 })
  const hf = v('higgsfield:bytedance/seedance-2.5/image-to-video', { '720p': 0.7 }, { available: false, reason: 'Add a Higgsfield key in Settings to use Bridge.' })
  const all = [fal, or, hf]
  assert.equal(pickTake(all, { engine: 'bridge', endpoint: fal.endpoint }).endpoint, fal.endpoint, 'the quoted service, even when another is cheaper')
  assert.throws(() => pickTake(all, { engine: 'bridge', endpoint: 'fal-ai/gone' }), /changed/, 'never quietly another service')
  assert.equal(pickTake(all, { engine: 'bridge', endpoint: hf.endpoint }).available, false, 'a quoted service that can no longer run it is refused, not swapped')
  assert.equal(pickTake(all, { engine: 'bridge' }).endpoint, or.endpoint, 'unnamed: the cheapest that can run it')
  assert.equal(pickTake(all, { engine: 'bridge', resolution: '1080p' }).endpoint, fal.endpoint, 'unnamed: cheapest at the quality asked for')
  const span = v(fal.endpoint, { '720p': 0.9 }, { available: false, reason: 'Redo at most 30 seconds at a time with Bridge.' })
  assert.equal(pickTake([hf, span], { engine: 'bridge' }).reason, span.reason, 'none can: the reason about the span, not a key')
  assert.throws(() => pickTake(all, { engine: 'rework' }), /Choose how/)
}

// Video sizes: the short side is the quality, both sides even.
assert.deepEqual(frameSize('9:16', '720p'), [720, 1280])
assert.deepEqual(frameSize('16:9', '1080p'), [1920, 1080])
assert.deepEqual(frameSize('21:9', '720p').map(n => n % 2), [0, 0])

// The Director's stream: words append, the saved message replaces the panel's own copy.
{
  const base: ChatThread = { id: 'c', title: 'New chat', createdAt: 0, updatedAt: 0, running: true, model: null, effort: null,
    entries: [{ kind: 'user', id: 'local-1', text: 'hi', at: 1 }] }
  const saved = applyChatEvent(base, { type: 'entry', chatId: 'c', entry: { kind: 'user', id: 'u1', text: 'hi', at: 2 } })
  assert.deepEqual(saved.entries.map(e => e.id), ['u1'], 'no duplicate of the sent message')
  const a = applyChatEvent(applyChatEvent(saved, { type: 'delta', chatId: 'c', id: 'm1', delta: 'Hel' }), { type: 'delta', chatId: 'c', id: 'm1', delta: 'lo' })
  const last = a.entries.at(-1)
  assert.ok(last?.kind === 'assistant' && last.text === 'Hello', 'streamed words join up')
  const tool = applyChatEvent(a, { type: 'entry', chatId: 'c', entry: { kind: 'tool', id: 't1', tool: 'generate', label: 'Creating', status: 'running', at: 3 } })
  const doneTool = applyChatEvent(tool, { type: 'entry', chatId: 'c', entry: { kind: 'tool', id: 't1', tool: 'generate', label: 'Creating', status: 'done', at: 4 } })
  assert.deepEqual(doneTool.entries.map(e => e.id), ['u1', 'm1', 't1'], 'an update replaces in place')
  assert.equal(applyChatEvent(doneTool, { type: 'running', chatId: 'c', running: false }).running, false)
  // A snapshot already holding a change skips it when the change arrives late; newer ones still apply.
  const snap: ChatThread = { ...doneTool, seq: 10 }
  assert.equal(applyChatEvent(snap, { type: 'delta', chatId: 'c', id: 'm1', delta: '!', seq: 9 }), snap, 'an older change is skipped')
  const newer = applyChatEvent(snap, { type: 'running', chatId: 'c', running: false, seq: 11 })
  assert.ok(!newer.running && newer.seq === 11, 'a newer change applies and moves the mark')
  assert.equal(applyChatEvent(newer, { type: 'running', chatId: 'c', running: true, seq: 11 }), newer, 'the same change twice applies once')
}

// Motion render: a hard cut followed by a dissolve (this used to fail in libx264), at an exact size and length.
// ---------- Editor: the music lane ----------
{
  const vid: Source = { ref: 'job:a#1', url: '/api/media/a/01.mp4', kind: 'video', duration: 6, width: 1920, height: 1080, fps: 30, hasAudio: true, title: 'A' }
  const song: AudioSource = { ref: '/api/media/uploads/u1.wav', url: '/api/media/uploads/u1.wav', duration: 30, title: 'Song' }
  const beats = Array.from({ length: 60 }, (_, i) => 0.25 + i * 0.5)
  const run = (p: Project, ...ops: Op[]) => ops.reduce(apply, p)
  const base = run(emptyProject('ptest03', 'Ad'), { type: 'add', source: vid, out: 2.1 }, { type: 'add', source: vid, in: 1, out: 3.3 })
  // Music goes on the lane with sensible defaults; it doesn't make the video longer.
  let p = run(base, { type: 'music.add', source: song, id: 'msong1', beats, bpm: 120 })
  assert.equal(p.sound!.tracks.length, 1)
  assert.deepEqual([p.sound!.tracks[0].start, p.sound!.tracks[0].in, p.sound!.tracks[0].out, p.sound!.tracks[0].volume, p.sound!.tracks[0].duck], [0, 0, 30, 0.8, false])
  assert.equal(projectLength(p), projectLength(base), 'music never lengthens the video')
  assert.equal(base.sound, undefined, 'apply never changes its input')
  // Changes are clamped to the file: no end past it, fades at most half the length, volume 0–2.
  p = run(p, { type: 'music.set', trackId: 'msong1', set: { in: 2, out: 99, volume: 5, fadeIn: 40, duck: true } })
  const t = p.sound!.tracks[0]
  assert.deepEqual([t.in, t.out, t.volume, t.fadeIn, t.duck], [2, 30, 2, 14, true])
  assert.throws(() => apply(p, { type: 'music.set', trackId: 'nope', set: { volume: 1 } }), /isn’t in the project/)
  // Fades shape the level the preview plays at.
  const g = { in: 0, out: 10, volume: 1, fadeIn: 2, fadeOut: 4 }
  assert.equal(trackGain(g, 1), 0.5)
  assert.equal(trackGain(g, 5), 1)
  assert.equal(trackGain(g, 8), 0.5)
  assert.equal(trackGain(g, 11), 0)
  // Beats are given in timeline time from where the track starts and which seconds it plays.
  const shifted = run(p, { type: 'music.set', trackId: 'msong1', set: { start: 1, in: 0.25 } })
  assert.equal(timelineBeats(shifted.sound!.tracks[0])[0], 1)
  assert.equal(timelineBeats(shifted.sound!.tracks[0], 4)[1], 3, 'every fourth beat is the bar')
  // Cut to the beat: each cut moves to the nearest beat, never past the end of its file.
  const cut = run(base, { type: 'music.add', source: song, id: 'msong2', beats }, { type: 'beat.cut', trackId: 'msong2' })
  assert.deepEqual(starts(cut).map(x => Math.round(x * 1000) / 1000), [0, 2.25], 'the second clip now starts on a beat')
  assert.equal(Math.round(projectLength(cut) * 1000) / 1000, 4.75, 'and ends on the beat nearest its old end (4.55)')
  assert.ok(cut.clips.every(c => c.out <= vid.duration))
  assert.throws(() => apply(run(base, { type: 'music.add', source: song, id: 'msong3' }), { type: 'beat.cut', trackId: 'msong3' }), /No beat/)
  // Redone seconds keep their length when the cuts move.
  assert.deepEqual([...beatCuts([{ id: 'a', in: 0, out: 2.1, max: 6, fixed: true }, { id: 'b', in: 1, out: 3.3, max: 6 }], beats)], [['b', 3.15]])
  // The video's own sound, and removing music.
  p = run(p, { type: 'mix', clipVolume: 3 }, { type: 'music.remove', trackId: 'msong1' })
  assert.equal(p.sound!.clipVolume, 2)
  assert.equal(p.sound!.tracks.length, 0)
  // A copy at another size keeps its music.
  assert.equal(resized(run(base, { type: 'music.add', source: song }), 1080, 1920).sound?.tracks.length, 1)
}

// ---------- Editor: markers and moving around a long timeline ----------
{
  const vid: Source = { ref: 'job:a#1', url: '/api/media/a/01.mp4', kind: 'video', duration: 7200, width: 320, height: 180, fps: 10, hasAudio: true, title: 'Stream' }
  const run = (p: Project, ...ops: Op[]) => ops.reduce(apply, p)
  const base = run(emptyProject('ptest05', 'Long'), { type: 'add', source: vid })
  // Markers land on a frame, keep time order, get a name, and can't share a frame.
  let p = run(base, { type: 'marker.add', t: 600.04, id: 'nmark01' }, { type: 'marker.add', t: 12.3, name: '  Intro   part ', color: 'green' })
  assert.deepEqual(p.markers!.map(m => [m.t, m.name, m.color]), [[12.3, 'Intro part', 'green'], [600, 'Marker 1', 'yellow']])
  assert.equal(base.markers, undefined, 'apply never changes its input')
  assert.throws(() => apply(p, { type: 'marker.add', t: 600.01 }), /already a marker/)
  assert.throws(() => apply(p, { type: 'marker.add', t: Number.NaN }), /time/)
  // Moving keeps the order; a bad colour keeps the old one; removing the last drops the list.
  p = apply(p, { type: 'marker.set', markerId: 'nmark01', set: { t: 5, name: 'Cold open', color: 'pink' as never } })
  assert.deepEqual(p.markers!.map(m => [m.t, m.name, m.color]), [[5, 'Cold open', 'yellow'], [12.3, 'Intro part', 'green']])
  assert.throws(() => apply(p, { type: 'marker.set', markerId: 'nope', set: { name: 'x' } }), /isn’t in the project/)
  assert.equal(describe({ type: 'marker.set', markerId: 'nmark01', set: { t: 9 } }, p), 'Move Cold open')
  const gone = run(p, ...p.markers!.map(m => ({ type: 'marker.remove', markerId: m.id }) as Op))
  assert.equal(gone.markers, undefined)
  // Next and previous marker skip the one the playhead is on.
  assert.equal(nearMarker(p.markers, 5, 1, 10)?.name, 'Intro part')
  assert.equal(nearMarker(p.markers, 5, -1, 10), null)
  assert.equal(nearMarker(p.markers, 100, -1, 10)?.name, 'Intro part')
  // Chapters: 0:00 is added, hours are written when the video is that long, and problems are named.
  const ch = chapters([{ id: 'n1', t: 65, name: 'Setup', color: 'yellow' }, { id: 'n2', t: 3700, name: 'Q&A', color: 'red' }], 7200)
  assert.equal(ch.text, '0:00:00 Start\n0:01:05 Setup\n1:01:40 Q&A')
  assert.equal(ch.problem, null)
  assert.match(chapters([{ id: 'n1', t: 4, name: 'Hi', color: 'yellow' }, { id: 'n2', t: 30, name: 'Body', color: 'yellow' }], 60).problem ?? '', /“Start” is shorter than 10 seconds/)
  assert.match(chapters([], 60).problem ?? '', /at least three/)
  // Typed times: seconds, m:ss, frames after the dot, and hours.
  assert.equal(parseTime('90.5', 30), 90.5)
  assert.equal(parseTime('1:30', 30), 90)
  assert.equal(parseTime('1:30.15', 30), 90.5)
  assert.equal(parseTime('1:02:03', 30), 3723)
  assert.equal(parseTime(' 0:05,10 ', 20), 5.5)
  for (const bad of ['', 'abc', '1:75', '1:30.30', '1:60:00', '-3']) assert.equal(parseTime(bad, 30), null, bad)
  // Zoom: "whole video" really fits two hours, and the closest still shows a handful of frames.
  const z = zoomRange(1248, 7200, 10)
  assert.ok(Math.abs(z.fit * 7200 - 1200) < 1e-6)
  assert.ok(z.max * 7200 <= 8_000_000 && z.max / 10 >= 100, 'up close: a frame is 100+ px, and the lane stays layout-sized')
  assert.ok(Math.abs(zoomRange(1248, 60, 30).max * 0.2 - 1200) < 1e-6, 'a short video zooms to six frames across')
  assert.ok(rulerStep(z.fit, 10).major >= 600, 'labels stay apart at whole-video zoom')
  assert.ok(rulerStep(z.max, 10).major < 1, 'and go to frames up close')
  // A copy at another size keeps its markers.
  assert.equal(resized(p, 1080, 1920).markers?.length, 2)
}

// ---------- The music maker, sound effects and voice tracks ----------
{
  // Settings from anywhere are made safe: out-of-range numbers clamp, unknown values fall back to the style's.
  const wild = cleanSpec({ style: 'trap', bpm: 900, root: -4, progression: 'nope', chordSound: 'kazoo', swing: 7, drums: { kick: [true, 'yes', true] }, parts: { melody: 'on' } })
  assert.equal(wild.bpm, 180)
  assert.equal(wild.root, 0)
  assert.equal(wild.progression, styleSpec('trap').progression)
  assert.equal(wild.chordSound, styleSpec('trap').chordSound)
  assert.equal(wild.swing, 1)
  assert.deepEqual(wild.drums.kick.slice(0, 4), [true, false, true, false])
  assert.equal(wild.drums.kick.length, 16)
  assert.equal(wild.parts.melody, styleSpec('trap').parts.melody)
  assert.equal(cleanSpec(null).style, 'lofi')
  // Chords are built from the key: A minor's own chord is A C E, its fifth step E G B, a seventh adds the next third.
  assert.deepEqual(chordNotes(9, true, 0, false, 48), [57, 60, 64])
  assert.deepEqual(chordNotes(9, true, 4, false, 48), [64, 67, 71])
  assert.deepEqual(chordNotes(0, false, 1, true, 48), [50, 53, 57, 60])
  assert.equal(beatTitle(styleSpec('lofi')), 'Lo-fi beat, 78 BPM, A minor')
  // Nothing to hear when every part is off and the drums are empty.
  const silent = styleSpec('house')
  silent.parts = { drums: true, bass: false, chords: false, melody: false }
  for (const k of Object.keys(silent.drums) as (keyof typeof silent.drums)[]) silent.drums[k] = silent.drums[k].map(() => false)
  assert.equal(hasSound(silent), false)
  assert.equal(hasSound(styleSpec('house')), true)
  // A render is exactly its bars long, never clips, isn't silent, and the same settings give the same sound.
  const rate = 11025
  const house = styleSpec('house', 3)
  const a = renderBeat(house, 4, rate, { loop: true })
  assert.equal(a.left.length, Math.round(4 * barSeconds(124) * rate))
  let peak = 0, energy = 0
  for (let i = 0; i < a.left.length; i++) { peak = Math.max(peak, Math.abs(a.left[i]), Math.abs(a.right[i])); energy += a.left[i] ** 2 }
  assert.ok(peak <= 0.9 && peak > 0.8, `peak ${peak}`)
  assert.ok(Math.sqrt(energy / a.left.length) > 0.03, 'the beat is too quiet')
  const b = renderBeat(house, 4, rate, { loop: true })
  assert.ok(a.left.every((v, i) => v === b.left[i]), 'the same settings sounded different')
  const other = renderBeat({ ...house, seed: 4, parts: { ...house.parts, melody: true } }, 4, rate, { loop: true })
  assert.ok(other.left.some((v, i) => v !== a.left[i]))
  // The beat listener hears the tempo the maker wrote (so cutting to the beat works on made music).
  const heard = listenForBeats(renderBeat(styleSpec('house', 1), 8, rate).left, rate)
  assert.ok(heard.bpm && Math.abs(heard.bpm - 124) < 2.5, `124 BPM heard as ${heard.bpm}`)
  assert.equal(barsFor(120, 60), 30)
  assert.equal(barsFor(120, 1), 2)
  // Every sound effect renders, peaks just under full scale and isn't silent.
  for (const fx of SOUND_EFFECTS) {
    const r = renderEffect(fx.id, rate)
    let m = 0
    for (const v of r.left) m = Math.max(m, Math.abs(v))
    assert.ok(m > 0.5 && m <= 0.9, `${fx.id} peak ${m}`)
  }
  // A WAV file: RIFF header, 2 channels, the rate, 16-bit, and 4 bytes a frame.
  const wav = wavBytes({ left: new Float32Array([0, 1, -1]), right: new Float32Array([0.5, 2, -2]), sampleRate: 48000 })
  const v = new DataView(wav.buffer)
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF')
  assert.equal(v.getUint16(22, true), 2)
  assert.equal(v.getUint32(24, true), 48000)
  assert.equal(v.getUint16(34, true), 16)
  assert.equal(v.getUint32(40, true), 12)
  assert.deepEqual([v.getInt16(48, true), v.getInt16(50, true), v.getInt16(52, true), v.getInt16(54, true)], [32767, 32767, -32767, -32767])

  // A voice track is never ducked itself, takes no beats, and is louder by default.
  const vid: Source = { ref: 'job:a#1', url: '/api/media/a/01.mp4', kind: 'video', duration: 30, width: 320, height: 180, fps: 30, hasAudio: false, title: 'Clip' }
  const said: AudioSource = { ref: 'job:v#1', url: '/api/media/v/01.m4a', duration: 4, title: 'Hello' }
  let p = apply(emptyProject('ptest06', 'Voice'), { type: 'add', source: vid })
  p = apply(p, { type: 'music.add', source: said, voice: true, duck: true, start: 2, bpm: 105, beats: [0.5, 1] })
  const t = p.sound!.tracks[0]
  assert.deepEqual([t.voice, t.duck, t.volume, t.bpm, t.beats, t.start], [true, false, 1, undefined, undefined, 2])
  assert.equal(cleanTrack({ ...t, duck: true }).duck, false)
  const music = apply(p, { type: 'music.add', source: { ...said, ref: 'job:m#1', title: 'Song' }, duck: true }).sound!.tracks[1]
  assert.deepEqual([music.voice, music.duck, music.volume], [undefined, true, 0.8])
  // Reading speed from a request: only the three names, never what every object has (toString and co).
  assert.deepEqual(['slow', 'normal', 'fast', 'toString', '__proto__', 'constructor', 7, undefined].map(toSpeed), ['slow', 'normal', 'fast', undefined, undefined, undefined, undefined, undefined])
  console.log('Music maker, effects and voice tracks: ok')
}

// ---------- The beat listener: synthetic drums at known tempos ----------
{
  const rate = 11025
  const drums = (bpm: number, seconds: number, offset: number) => {
    const s = new Float32Array(rate * seconds)
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5)
    for (let i = 0; i < s.length; i++) s[i] = rnd() * 0.02
    const gap = 60 / bpm
    for (let t = offset; t < seconds; t += gap) {
      const at = Math.round(t * rate)
      for (let k = 0; k < 600 && at + k < s.length; k++) s[at + k] += Math.sin(2 * Math.PI * 60 * k / rate) * Math.exp(-k / 150) * 0.8
      // Hi-hats between the beats, which must not pull the beats onto them.
      const h = Math.round((t + gap / 2) * rate)
      for (let k = 0; k < 200 && h + k < s.length; k++) s[h + k] += rnd() * 0.3 * Math.exp(-k / 40)
    }
    return s
  }
  for (const [bpm, offset] of [[92, 0.1], [128, 0.3], [174, 0.05]]) {
    const r = listenForBeats(drums(bpm, 20, offset), rate)
    assert.ok(r.bpm && Math.abs(r.bpm - bpm) / bpm < 0.02, `${bpm} BPM found as ${r.bpm}`)
    const gap = 60 / bpm
    const worst = Math.max(...r.beats.map(b => Math.abs(b - (offset + Math.round((b - offset) / gap) * gap))))
    assert.ok(worst < 0.025, `${bpm} BPM beats within 25 ms (worst ${Math.round(worst * 1000)} ms)`)
    assert.ok(r.beats.length >= Math.floor((20 - offset) / gap) - 2, `${bpm} BPM: nearly every beat found`)
  }
  assert.deepEqual(listenForBeats(new Float32Array(rate * 5), rate), { beats: [] }, 'silence has no beat')
}

/**
 * Server and shared code must not import itself in a loop. In the dev server a loop changes which module finishes
 * loading first, and a file that reads an imported value at load time (render.ts builds its encoder flags from
 * ff.ts's FPS) then fails with "Cannot access before initialization", which took down every video in the library.
 * Type-only imports are left out: they vanish when compiled.
 */
function importCycleCheck() {
  const src = path.resolve('src')
  const resolve = (from: string, spec: string) => {
    const base = spec.startsWith('@/') ? path.join(src, spec.slice(2)) : spec.startsWith('.') ? path.resolve(path.dirname(from), spec) : ''
    if (!base) return ''
    return [base, `${base}.ts`, `${base}.tsx`, `${base}.mts`, `${base}.mjs`, path.join(base, 'index.ts')]
      .find(c => statSync(c, { throwIfNoEntry: false })?.isFile()) ?? ''
  }
  const files: string[] = []
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(ts|tsx|mts|mjs)$/.test(e.name)) files.push(p)
    }
  }
  walk(path.join(src, 'lib')); walk(path.join(src, 'app'))
  const deps = new Map<string, string[]>()
  for (const f of files) {
    const text = readFileSync(f, 'utf8'), out = new Set<string>()
    for (const m of text.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^'";]*?from\s+['"]([^'"]+)['"]/gm)) out.add(resolve(f, m[1]))
    for (const m of text.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) out.add(resolve(f, m[1]))
    out.delete('')
    deps.set(f, [...out])
  }
  // Tarjan's strongly connected components: any group of two or more files is a loop.
  let next = 0
  const index = new Map<string, number>(), low = new Map<string, number>(), onStack = new Set<string>(), stack: string[] = [], loops: string[][] = []
  const visit = (v: string) => {
    index.set(v, next); low.set(v, next++); stack.push(v); onStack.add(v)
    for (const w of deps.get(v) ?? []) {
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)) }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!))
    }
    if (low.get(v) === index.get(v)) {
      const group: string[] = []
      let w: string
      do { w = stack.pop()!; onStack.delete(w); group.push(path.relative(src, w)) } while (w !== v)
      if (group.length > 1) loops.push(group.sort())
    }
  }
  for (const f of files) if (!index.has(f)) visit(f)
  assert.ok(files.length > 100, `the cycle check found only ${files.length} files`)
  assert.deepEqual(loops, [], `import loops: ${loops.map(l => l.join(' <-> ')).join('; ')}`)
  console.log(`Import cycles: none across ${files.length} files.`)
}

async function motionCheck() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kinomend-check-'))
  try {
    const stills = ['red', 'green', 'blue'].map(c => {
      const f = path.join(dir, `${c}.png`)
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${c}:s=400x300`, '-frames:v', '1', f])
      return f
    })
    const out = path.join(dir, 'm.mp4')
    await renderMotion(stills.map((image, i) => ({ image, move: 'drift' as const, seconds: 2, transition: i === 1 ? 'cut' as const : 'fade' as const })), out, { aspect: '9:16', resolution: '720p' })
    const probe = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', out]).toString()
    const j = JSON.parse(probe) as { streams: { width: number; height: number }[]; format: { duration: string } }
    assert.deepEqual([j.streams[0].width, j.streams[0].height], [720, 1280])
    // 3 × 2 s, less a one-frame cut and a 0.6 s dissolve.
    assert.ok(Math.abs(Number(j.format.duration) - (6 - 1 / 30 - 0.6)) < 0.1, `length ${j.format.duration}`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// Assistants may only run the studio's own tools on their own; decided on the tool, not its arguments.
assert.equal(isStudioTool({ kind: 'other', title: `generate (${APP_SLUG} MCP Server)` }), true)
assert.equal(isStudioTool({ title: `mcp__${APP_SLUG}__editor_edit` }), true)
assert.equal(isStudioTool({ kind: 'other', title: `${APP_SLUG}/list_models` }), true)
for (const bad of [
  { kind: 'execute', title: `generate (${APP_SLUG} MCP Server)` },
  { kind: 'other', title: 'rm -rf ~ (shell)' },
  { kind: 'other', title: `${APP_SLUG}-evil helper` },
  { kind: 'fetch', title: `${APP_SLUG} generate` },
  { kind: 'other', title: 'write_file (filesystem)' },
  { kind: 'other', title: `run_shell_command ${APP_SLUG}` },
  { kind: 'other', title: `generate (${APP_SLUG} MCP Server) && rm -rf ~` },
  { kind: 'other', title: `mcp__${APP_SLUG}__generate; curl evil` },
  { kind: 'other', title: `${APP_SLUG}/run_shell` },
  { kind: 'unknown_kind', title: `mcp__${APP_SLUG}__generate` },
  undefined,
]) assert.equal(isStudioTool(bad), false, JSON.stringify(bad))
// The Director may run the action-shot tools on its own (they draw on the plan, nothing charged per run).
assert.equal(isStudioTool({ kind: 'other', title: `action_shot_start (${APP_SLUG} MCP Server)` }), true)
assert.equal(isStudioTool({ title: `mcp__${APP_SLUG}__action_shot` }), true)
assert.equal(isStudioTool({ title: `mcp__${APP_SLUG}__action_shot_control` }), true)
// A server under the older name is one the person set up themselves, without the studio's file guard: its calls ask first.
for (const title of [`mcp__${LEGACY.slug}__upload_media`, `generate (${LEGACY.slug} MCP Server)`, `${LEGACY.slug}/list_models`])
  assert.equal(isStudioTool({ kind: 'other', title }), false, title)
assert.equal(isStudioTool({ kind: 'other', title: `mcp__${APP_SLUG}x__generate` }), false)
// The Director's threads replace a connection made under either name with the guarded copy.
{
  const cfg = threadConfig() as Record<string, { env: Record<string, string> }>
  for (const name of [APP_SLUG, LEGACY.slug]) {
    assert.equal(cfg[`mcp_servers.${name}`]?.env.KINOMEND_SOURCE, 'codex', name)
    assert.equal(cfg[`mcp_servers.${name}`]?.env.KINOMEND_MAX_COST_USD, '1', name)
  }
}

// Blender guidance: every action preset has words, prompts find the move, and every AI is told about it.
for (const a of ACTIONS) assert.ok(ACTION_WORDS[a.id], `${a.id} has prompt words`)
for (const p of ['A boxer throws a right cross into a heavy bag', 'woman punching a bag in a night gym', 'A right-cross into a hanging bag', 'right  cross into the bag',
  'She punches the heavy bag, sweat flying', 'a fighter hitting the heavy bag at night', 'The boxer throws a straight right', 'Boxer punching, slow motion'])
  assert.equal(actionFor(p)?.id, 'right-cross', p)
for (const p of ['A glass of fruit punch on a picnic table', 'fruit  punch', 'a punch-bowl of sangria', 'a glass of punch', 'A hole punch on a desk', 'Give the product shot more punch',
  'a punchline on a poster', 'Boxing Day sale poster', 'A boxer puppy on a beach', 'boxer dog on a beach', 'man in boxers', 'A heavy bag of groceries', 'A ballerina mid-leap', 'A lantern city at dusk', ''])
  assert.equal(actionFor(p), null, p)
assert.match(blenderGuidance(), /action_shot_start/)
assert.match(blenderGuidance(), /right cross into a heavy bag/)
assert.match(blenderGuidance(), /about 4 plan pictures/, 'the redraw count comes from the grid plan (17 drawings: 4 pictures)')

// The Blender Skills pack: every Blender build is told to follow it, and the 3D scene writer reads it.
async function skillsCheck() {
  assert.match(blenderGuidance(), /blender_skills/, 'AIs are told to read the guides before any Blender build')
  assert.ok(isStudioTool({ kind: 'other', title: `mcp__${APP_SLUG}__blender_skills` }), 'reading the guides needs no permission')
  const skills = await listSkills()
  assert.ok(skills.length >= 95, `the whole pack is bundled (${skills.length})`)
  assert.deepEqual(skills.filter(s => s.role === 'orchestrator').map(s => s.name), ['blender-director'], 'one director, even though its front matter lists two roles')
  assert.ok(skills.every(s => s.description.length > 20), 'every guide says what it is for')
  assert.deepEqual(splitSkill('---\nname: a\nrole: x\nrole: y\n---\nBody').meta.role, 'y', 'the last of a repeated key wins')
  // Routing: a robot job brings up hard surface and animation; word edges and plurals, not substrings.
  const names = async (t: string) => (await routeSkills(t)).map(s => s.name)
  const robot = await names('a very detailed robot with animation, textures and an environment')
  for (const n of ['hard-surface', 'animation', 'environment-artist']) assert.ok(robot.includes(n), `${n} in ${robot}`)
  assert.ok((await names('two robots fighting')).includes('hard-surface'), 'a plural counts')
  assert.ok(!(await names('a robot')).includes('rigging'), 'a word inside another word does not count')
  assert.deepEqual(await names('a dog'), [], 'nothing to say about a task no guide covers')
  // Names from a caller never leave the pack.
  for (const bad of ['../../../etc/passwd', 'a/b', '', '.', 'BLENDER-DIRECTOR']) assert.equal(await readSkill(bad), null, bad)
  assert.equal(await readReference('../../LICENSE'), null)
  assert.equal(await readReference('x', '../..'), null)
  assert.match((await readSkill('blender-director')) ?? '', /^# Blender Director/, 'front matter is removed')
  assert.match((await readReference('validation-checklist')) ?? '', /Validation Checklist/)
  assert.ok((await listReferences()).includes('asset-pipeline') && (await listReferences()).includes('prop-artist/prop-tiers'))
  // What the scene writer is given: bounded, always the light and the lens, plus what the shot shows.
  const brief = await craftBrief('a robot walks through a workshop at dusk')
  assert.ok(brief.length <= 9500, `bounded (${brief.length})`)
  for (const n of ['### lighting', '### camera-cinematography', '### materials', '### lookdev', '### hard-surface']) assert.ok(brief.includes(n), n)
  assert.ok((await names('a robot walking through a neon city street at night')).includes('animation'), 'walking brings up animation')
  assert.ok((await names('a robot walking through a neon city street at night')).includes('environment-artist'), 'a street brings up environment art')
  assert.match(brief, /the rules above win/, 'the scene kit’s rules stay first')
  assert.match(brief, /<craft_notes>[\s\S]*<\/craft_notes>/, 'the third-party notes are fenced off as reference')
  assert.equal((brief.match(/^```/gm) ?? []).length % 2, 0, 'no code block is left open by a cut')
  assert.ok((await craftBrief('a dog')).includes('### lighting'), 'a shot no guide names still gets light and lens')
  const plan = await planFor('a robot')
  assert.ok(plan.startsWith('Read blender-director first') && plan.includes('- hard-surface:'))
  // The MCP server is started from the user's own folder: it finds the pack from KINOMEND_ROOT, not the working folder.
  const here = path.resolve(process.cwd())
  const out = execFileSync(path.join(here, 'node_modules/.bin/tsx'), ['-e', `import('${path.join(here, 'src/lib/server/blenderSkills.ts')}').then(m => m.listSkills()).then(s => console.log('SKILLS', s.length))`], { cwd: os.tmpdir(), env: { ...process.env, KINOMEND_ROOT: here }, encoding: 'utf8' })
  assert.match(out, /SKILLS 9\d/, `the pack loads from another working folder (${out})`)
  console.log('Blender Skills pack: ok')
}

// The studio window opens only its own pages, now including action shots.
for (const p of ['/', '/image', '/long', '/long?film=f12ab', '/long?mode=action', '/long?shot=amxnfhq83d86b8e']) assert.ok(STUDIO_PATH.test(p), p)
for (const p of ['/long?shot=xyz', '/long?mode=film', '/long?shot=a1234567&x=1', '//evil.com', '/long?film=F!', '/settings']) assert.equal(STUDIO_PATH.test(p), false, p)

// Action shots: Blender is found by its banner and needs 3.6 or newer.
assert.equal(parseBlenderVersion('Blender 4.2.3 LTS\n\tbuild date: 2024-10-15'), '4.2.3')
assert.equal(parseBlenderVersion('Blender 5.0\n'), '5.0')
assert.equal(parseBlenderVersion('zsh: command not found: blender'), null)
for (const [v, ok] of [['3.6', true], ['3.5.1', false], ['4.0', true], ['10.1', true], ['2.93', false]] as const) assert.equal(blenderSupported(v), ok, v)
// A Blender named in TAKEONE_BLENDER is the only one tried; otherwise the usual places, then the PATH.
assert.deepEqual(blenderCandidates({ NODE_ENV: 'test', TAKEONE_BLENDER: '/nope/blender', PATH: '/usr/bin' }, '/home/x'), ['/nope/blender'])
// KINOMEND_BLENDER is the new name, and wins over the old one when both are set.
assert.deepEqual(blenderCandidates({ NODE_ENV: 'test', KINOMEND_BLENDER: '/new/blender', TAKEONE_BLENDER: '/old/blender', PATH: '/usr/bin' }, '/home/x'), ['/new/blender'])
assert.deepEqual(blenderCandidates({ NODE_ENV: 'test', PATH: '/opt/bin' }, '/home/x', 'mac'), ['/Applications/Blender.app/Contents/MacOS/Blender', '/home/x/Applications/Blender.app/Contents/MacOS/Blender', '/opt/bin/blender'])
// Linux: Kinomend's own copy first, then snap, the system, flatpak, and the PATH.
assert.deepEqual(blenderCandidates({ NODE_ENV: 'test', PATH: '/opt/bin:/usr/bin' }, '/home/x', 'linux', ['/data/tools/blender/5.3.1/b/blender']), [
  '/data/tools/blender/5.3.1/b/blender', '/snap/bin/blender', '/usr/bin/blender', '/usr/local/bin/blender',
  '/home/x/.local/share/flatpak/exports/bin/org.blender.Blender', '/var/lib/flatpak/exports/bin/org.blender.Blender', '/opt/bin/blender',
])
// Windows: its own copy, then each Blender under Program Files (none here), then blender.exe on the PATH.
assert.deepEqual(blenderCandidates({ NODE_ENV: 'test', ProgramFiles: 'Z:\\Nowhere', Path: 'C:\\Tools;D:\\B' }, 'C:\\Users\\x', 'windows', ['C:\\own\\blender.exe']),
  ['C:\\own\\blender.exe', 'C:\\Tools\\blender.exe', 'D:\\B\\blender.exe'])
{
  // Kinomend's own copies: one folder per version, holding blender.org's folder; half-unpacked ones are skipped.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kinomend-own-'))
  for (const d of ['5.3.1/blender-5.3.1-linux-x64', '5.4.0.part/blender-5.4.0-linux-x64', '.download']) execFileSync('mkdir', ['-p', path.join(dir, d)])
  assert.deepEqual(ownBlenders(dir, 'linux'), [path.join(dir, '5.3.1', 'blender-5.3.1-linux-x64', 'blender')])
  rmSync(dir, { recursive: true, force: true })
}
// blender.org: this computer's build, the newest release folder, its builds and their checksums.
assert.deepEqual(blenderBuild('linux', 'x64'), { suffix: 'linux-x64', ext: 'tar.xz' })
assert.deepEqual(blenderBuild('windows', 'arm64'), { suffix: 'windows-arm64', ext: 'zip' })
assert.equal(blenderBuild('linux', 'arm64'), null)
assert.equal(blenderBuild('mac', 'arm64'), null)
assert.deepEqual(parseReleaseFolders('<a href="Blender2.79/">x</a><a href="Blender5.10/">x</a><a href="Blender5.3/">x</a><a href="Benchmark/">x</a>'), ['5.10', '5.3', '2.79'])
const blenderFolder = 'href="blender-5.3.0-linux-x64.tar.xz" href="blender-5.3.1-linux-x64.tar.xz" href="blender-5.3.1-windows-x64.zip" href="blender-5.3.2-macos-arm64.dmg" href="blender-5.3.1.sha256"'
assert.deepEqual(parseBuilds(blenderFolder, { suffix: 'linux-x64', ext: 'tar.xz' }), ['5.3.1', '5.3.0'])
assert.deepEqual(parseBuilds(blenderFolder, { suffix: 'windows-arm64', ext: 'zip' }), [])
const blenderSums = `${'a'.repeat(64)}  blender-5.3.1-linux-x64.tar.xz\n${'B'.repeat(64)}  blender-5.3.1-windows-x64.zip\n`
assert.equal(parseChecksum(blenderSums, 'blender-5.3.1-windows-x64.zip'), 'b'.repeat(64))
assert.equal(parseChecksum(blenderSums, 'blender-5.3.1-linux-x64.tar'), null)
// A Linux without Blender's libraries gets told which one is missing and what to install, and the packages named
// are the ones install.sh installs.
const libHelp = missingLibraryHelp('blender exited with code 127: /data/blender: error while loading shared libraries: libX11.so.6: cannot open shared object file')
assert.ok(libHelp?.includes('libX11.so.6') && libHelp.includes('sudo apt install') && libHelp.includes('sudo dnf install'))
assert.equal(missingLibraryHelp('blender exited with code 1: Segmentation fault'), null)
const installSh = readFileSync('install.sh', 'utf8')
for (const [manager, line] of [['apt', /WANT="([^"]+)"/], ['dnf', /dnf \]; then\n\s*WANT="([^"]+)"/]] as const) {
  const wanted = new Set(line.exec(installSh)![1].split(' '))
  const named = new RegExp(`sudo ${manager} install ([^”]+)”`).exec(libHelp!)![1].split(' ')
  for (const pkg of named) assert.ok(wanted.has(pkg), `install.sh installs ${pkg} with ${manager}`)
}
// Windows PowerShell 5.1 reads a script without a byte-order mark as the old Windows code page, so the Windows
// scripts stay plain ASCII (a curly quote there would arrive garbled, or break a string).
for (const f of ['install.ps1', 'scripts/windows/run.ps1', 'scripts/windows/open.ps1']) {
  assert.ok(/^[\x00-\x7f]*$/.test(readFileSync(f, 'utf8')), `${f} is plain ASCII`)
}
// Install commands people can paste on each system.
assert.equal(installHint('ffmpeg', 'mac'), 'brew install ffmpeg')
assert.equal(installHint('ffmpeg', 'windows'), 'winget install --id Gyan.FFmpeg --exact')
assert.equal(installHint('ffmpeg', 'linux', 'apt'), 'sudo apt install -y ffmpeg')
assert.equal(installHint('ffmpeg', 'linux', 'dnf'), 'sudo dnf install -y ffmpeg-free')
assert.equal(commandLine(['C:\\Users\\Ana Ruiz\\tsx.cmd', 'say "hi"'], 'windows'), '"C:\\Users\\Ana Ruiz\\tsx.cmd" "say ""hi"""')

// Keeping tools current: versions compare part by part, so 5.10 is newer than 5.9 and 5.3 equals 5.3.0.
for (const [a, b, newer] of [['5.3.1', '5.3.0', true], ['5.10', '5.9.2', true], ['5.3', '5.3.0', false], ['4.2.3', '5.3.0', false], ['9.1', '8.1.1', true], ['8.1.1', '8.1.1', false]] as const) assert.equal(newerVersion(a, b), newer, `${a} > ${b}`)
assert.equal(parseFfmpegVersion('ffmpeg version 8.1.1 Copyright (c) 2000-2026 the FFmpeg developers'), '8.1.1')
assert.equal(parseFfmpegVersion('ffmpeg version n7.0 Copyright'), '7.0')
assert.equal(parseFfmpegVersion('ffmpeg version N-118000-gabcdef Copyright'), null)

// Blender setup: the installer's last line becomes the progress, and the test render writes where it's told.
assert.equal(progressLine('==> Downloading https://x/blender.dmg\n\x1b[1m==> Installing Cask blender\x1b[0m\n'), 'Installing Cask blender')
assert.equal(progressLine('\n\n'), null)
assert.match(testScript('/tmp/a "b".png'), /scn\.render\.filepath = "\/tmp\/a \\"b\\"\.png"/)
assert.match(testScript('/tmp/t.png'), /KINOMEND_RENDER_OK/)
// The commands that connect an AI quote a path with spaces, so they paste into Terminal as they are.
assert.equal(mcpCommands('/Volumes/Work/My Studio/app').claude, "claude mcp add kinomend --scope user -- '/Volumes/Work/My Studio/app/node_modules/.bin/tsx' '/Volumes/Work/My Studio/app/mcp/server.mts'")
assert.equal(mcpCommands('/srv/kinomend').codex, 'codex mcp add kinomend -- /srv/kinomend/node_modules/.bin/tsx /srv/kinomend/mcp/server.mts')
assert.equal(mcpCommands('C:\\Users\\Ana Ruiz\\AppData\\Local\\Kinomend\\app', 'windows').codex,
  'codex mcp add kinomend -- "C:\\Users\\Ana Ruiz\\AppData\\Local\\Kinomend\\app\\node_modules\\.bin\\tsx.cmd" "C:\\Users\\Ana Ruiz\\AppData\\Local\\Kinomend\\app\\mcp\\server.mts"')
// The rename: settings read KINOMEND_ first, then TAKEONE_ (an older start script runs the first start after an update);
// an empty new value doesn't hide the old one.
assert.equal(brandEnv('HOME', { KINOMEND_HOME: '/new', TAKEONE_HOME: '/old' }), '/new')
assert.equal(brandEnv('HOME', { TAKEONE_HOME: '/old' }), '/old')
assert.equal(brandEnv('HOME', { KINOMEND_HOME: '', TAKEONE_HOME: '/old' }), '/old')
assert.equal(brandEnv('HOME', {}), undefined)
assert.equal(APP_SLUG, 'kinomend')
assert.notEqual(CONFIG_FILE, LEGACY.config)
// New installs go in a Kinomend folder; installs made before the rename keep their Take One folder.
assert.equal(defaultInstallHome('mac', '/Volumes/Home/ana'), '/Volumes/Home/ana/Library/Application Support/Kinomend')
assert.equal(legacyInstallHome('mac', '/Volumes/Home/ana'), '/Volumes/Home/ana/Library/Application Support/Take One')
if (!process.env.XDG_DATA_HOME) {
  assert.equal(defaultInstallHome('linux', '/home/ana'), '/home/ana/.local/share/kinomend')
  assert.equal(legacyInstallHome('linux', '/home/ana'), `/home/ana/.local/share/${LEGACY.slug}`)
}
// Library entries saved by older versions are read with the current job types; other models' types are untouched.
for (const old of LEGACY.jobTypes) assert.equal(currentJobType(`${old}action-shot`), 'kinomend/action-shot')
assert.equal(currentJobType('fal-ai/flux/dev'), 'fal-ai/flux/dev')
assert.equal(currentJobType('kinomend/editor'), 'kinomend/editor')
// Saved browser settings move from the older key prefix to the current one before the page reads them; a value already
// saved under the current name wins, and keys of other sites' apps are left alone.
{
  const fake = (init: Record<string, string>) => {
    const m = new Map(Object.entries(init))
    return { m, get length() { return m.size }, key: (i: number) => [...m.keys()][i] ?? null, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) } }
  }
  const local = fake({ [`${LEGACY.storage}prefs`]: '{"theme":"dark"}', [`${LEGACY.storage}studio.image`]: 'old', [`${STORAGE_PREFIX}studio.image`]: 'new', other: 'x' })
  const session = fake({ [`${LEGACY.storage}editor.from`]: '/image' })
  const dataset: Record<string, string> = {}
  new Function('localStorage', 'sessionStorage', 'document', 'matchMedia', THEME_SCRIPT)(local, session, { documentElement: { dataset } }, () => ({ matches: false }))
  const old = { [`${LEGACY.storage}prefs`]: '{"theme":"dark"}', [`${LEGACY.storage}studio.image`]: 'old' }
  assert.deepEqual(Object.fromEntries(local.m), { ...old, [`${STORAGE_PREFIX}prefs`]: '{"theme":"dark"}', [`${STORAGE_PREFIX}studio.image`]: 'new', other: 'x', [STORAGE_MOVED_KEY]: '1' })
  assert.deepEqual(Object.fromEntries(session.m), { [`${LEGACY.storage}editor.from`]: '/image', [`${STORAGE_PREFIX}editor.from`]: '/image', [STORAGE_MOVED_KEY]: '1' })
  assert.equal(dataset.theme, 'dark', 'the theme is read after the copy')
  // Copied once: a draft deleted afterwards doesn't come back from the older key on the next load.
  local.removeItem(`${STORAGE_PREFIX}studio.image`)
  new Function('localStorage', 'sessionStorage', 'document', 'matchMedia', THEME_SCRIPT)(local, session, { documentElement: { dataset } }, () => ({ matches: false }))
  assert.equal(local.getItem(`${STORAGE_PREFIX}studio.image`), null)
}
// Going back to a version from before the rename puts the older entry types back, exactly as they were written.
for (const [now, then] of [['kinomend/action-shot', 'take-one/action-shot'], ['kinomend/editor', 'take-one/editor'], ['kinomend/finish', 'take-one/finish'],
  ['kinomend/long-video', 'take-one/long-video'], ['kinomend/beat', 'takeone/beat'], ['kinomend/effect', 'takeone/effect'], ['kinomend/recording', 'takeone/recording'],
  ['kinomend/voice', 'takeone/voice'], ['fal-ai/flux/dev', 'fal-ai/flux/dev']]) {
  assert.equal(legacyJobType(now), then)
  assert.equal(currentJobType(then), now.startsWith('fal') ? then : now)
}
// Starting the background service tries its new name, then the name an updated install still has.
assert.deepEqual(startServiceCommands('mac', 501), [['launchctl', ['kickstart', 'gui/501/com.kinomend.app']], ['launchctl', ['kickstart', 'gui/501/com.takeone.app']]])
assert.deepEqual(startServiceCommands('linux').map(c => c[1][2]), ['kinomend.service', 'takeone.service'])
assert.deepEqual(startServiceCommands('windows').map(c => c[1][2]), ['Kinomend', 'Take One'])
// Whether an AI app has Kinomend: found, not found (it answered with an exit code), or no answer (timed out, couldn't start).
assert.equal(connectionFrom({ ok: true }), 'connected')
assert.equal(connectionFrom({ ok: false, error: Object.assign(new Error('exit 1'), { code: 1 }) }), 'not-connected')
assert.equal(connectionFrom({ ok: false, error: Object.assign(new Error('timed out'), { code: null, killed: true }) }), 'unknown')
assert.equal(connectionFrom({ ok: false, error: Object.assign(new Error('spawn EACCES'), { code: 'EACCES' }) }), 'unknown')

// The drawing gate: silhouette, legs, the planted front foot, the rear foot only when flat, and the floor gap.
const good = { iou: 0.7, lowerIou: 0.7, soleFront: 0.9, soleRear: 0.8, floorGap: 1 }
assert.deepEqual(gate(good), [])
assert.equal(gate({ ...good, iou: 0.6 }).length, 1)
assert.deepEqual(gate({ ...good, iou: 0.6 }, true), [], 'a smear frame is allowed a looser silhouette')
assert.equal(gate({ ...good, lowerIou: 0.59 }).length, 1)
assert.equal(gate({ ...good, soleFront: 0.5 }).length, 1)
assert.equal(gate({ ...good, soleRear: 0.3 }).length, 1)
assert.deepEqual(gate({ ...good, soleRear: null }), [], 'a lifted rear heel is not scored')
assert.equal(gate({ ...good, floorGap: -4.5 }).length, 1)

// Briefs from the browser: who and where (or library pictures), only library links, pose guides on unless turned off.
// Anything it can't use is refused with a reason, never quietly dropped.
assert.throws(() => parseActionBrief({ setting: 'a rooftop' }), /who/i)
assert.throws(() => parseActionBrief({ character: 'a boxer' }), /where/i)
const who = { character: 'a boxer', setting: 'a gym' }
assert.throws(() => parseActionBrief({ ...who, sheet: '/api/media/../../etc/passwd' }), /library/)
assert.throws(() => parseActionBrief({ ...who, sheet: '/api/media/%2e%2e/%2e%2e/etc/passwd' }), /library/)
assert.throws(() => parseActionBrief({ ...who, background: 'https://evil.example/x.png' }), /library/)
// Only still pictures: a video or a sound from the library can't be a background or a character sheet.
assert.throws(() => parseActionBrief({ ...who, background: '/api/media/jx/01.mp4' }), /library/)
assert.throws(() => parseActionBrief({ ...who, sheet: '/api/media/jx/voice.wav' }), /library/)
assert.equal(parseActionBrief({ ...who, background: '/api/media/jx/01.JPG' }).background, '/api/media/jx/01.JPG')
assert.throws(() => parseActionBrief({ ...who, action: 'roundhouse' }), /Pick a move/)
assert.throws(() => parseActionBrief({ ...who, poseGuides: 'maybe' }), /Pose guides/)
assert.throws(() => parseActionBrief(null), /object/)
const brief = parseActionBrief({ character: '  a  boxer ', setting: 'a gym' })
assert.deepEqual([brief.character, brief.sheet, brief.background, brief.poseGuides, brief.action], ['a boxer', undefined, undefined, 'blender', 'right-cross'])
assert.equal(parseActionBrief({ sheet: '/api/media/jx/01.png', setting: 'a gym', poseGuides: 'off' }).poseGuides, 'off')
// Blender poses, the plan draws: always on Blender's guides, and Blender needs the words (a sheet alone won't do).
assert.deepEqual(parseActionBrief({ ...who, drawnBy: 'redraw', poseGuides: 'off' }), { action: 'right-cross', character: 'a boxer', setting: 'a gym', background: undefined, poseGuides: 'blender', drawnBy: 'redraw' })
assert.throws(() => parseActionBrief({ sheet: '/api/media/jx/01.png', setting: 'a gym', drawnBy: 'redraw' }), /who/i)
assert.throws(() => parseActionBrief({ ...who, drawnBy: 'magic' }), /Drawn by/)
assert.equal(stageLabel('guides', 'redraw'), 'Blender poses the frames')
assert.equal(stageLabel('drawings', 'redraw'), 'ChatGPT draws the frames')
assert.equal(stageLabel('drawings', 'plan'), 'In-between drawings')

// Redraw grids: six frames in the first picture, then a drawing to match and five frames in each of the others; the
// prop in a spare cell of the last grid (none spare: Blender's prop stays).
{
  const fr = (n: number) => Array.from({ length: n }, (_, i) => ({ frame: i, file: `/f/${i}.png` }))
  const g17 = gridPlan(fr(17), '/prop.png')
  assert.equal(g17.length, 4)
  assert.deepEqual(g17[0].map(i => i.kind), ['frame', 'frame', 'frame', 'frame', 'frame', 'frame'])
  assert.deepEqual(g17[1].map(i => i.kind), ['anchor', 'frame', 'frame', 'frame', 'frame', 'frame'])
  assert.deepEqual(g17[3].map(i => i.kind), ['anchor', 'frame', 'prop', 'empty', 'empty', 'empty'])
  assert.deepEqual(g17.flat().flatMap(i => i.kind === 'frame' ? [i.frame] : []), fr(17).map(f => f.frame), 'every frame once, in order')
  for (let n = 0; n <= 40; n++) assert.equal(redrawPictures(n), gridPlan(fr(n), '/prop.png').length, `the form counts the pictures the engine sends (${n} frames)`)
  const g11 = gridPlan(fr(11), '/prop.png')
  assert.equal(g11.length, 2)
  assert.ok(!g11.flat().some(i => i.kind === 'prop' || i.kind === 'empty'), 'no spare cell: the prop isn’t redrawn')
  assert.deepEqual(gridPlan(fr(4), null)[0].map(i => i.kind), ['frame', 'frame', 'frame', 'frame', 'empty', 'empty'])
  assert.deepEqual(cellBox(4), { left: GRID.gutter * 2 + GRID.cell, top: GRID.gutter * 2 + GRID.cell, width: GRID.cell, height: GRID.cell })
  const words = redrawPrompt({ character: 'a boxer', items: g17[3], prop: 'heavy bag', anchored: true })
  assert.match(words, /The top-left cell is a FINISHED drawing of the character/)
  assert.match(words, /holds 1 frame from the same animation/)
  assert.match(words, /The top-right cell is the heavy bag/)
  assert.match(words, /Leave the bottom-left, bottom-middle and bottom-right cells plain grey/)
  assert.match(words, /The character: a boxer\. /)
  // The first grid gave nothing usable: the others go alone, the drawing's cell left empty.
  const alone = redrawPrompt({ character: 'a boxer', items: g17[1], prop: 'heavy bag', anchored: false })
  assert.doesNotMatch(alone, /FINISHED/)
  assert.match(alone, /grid of 5 frames/)
  assert.match(alone, /Leave the top-left cell plain grey/)
  const first = redrawPrompt({ character: 'a boxer', items: gridPlan(fr(4), null)[0], prop: 'heavy bag', anchored: false })
  assert.match(first, /small hair highlight, light from the left\./)
  assert.match(redrawPrompt({ character: 'a boxer', items: gridPlan(fr(4), null)[0], prop: 'heavy bag', anchored: false, light: 'light from the right' }), /small hair highlight, light from the right\./)
  assert.doesNotMatch(first, /FINISHED|Image 2/)
  assert.match(first, /Leave the bottom-middle and bottom-right cells plain grey/)
}

// Keying a cell: background reached from the edge goes, a white top inside its outline stays, and a closed-in pocket
// of background goes only where Blender's figure isn't.
{
  const w = 40, h = 40, bg = [233, 235, 238]
  const rgb = Buffer.alloc(w * h * 3)
  const paint = (x: number, y: number, c: number[]) => { const p = (y * w + x) * 3; rgb[p] = c[0]; rgb[p + 1] = c[1]; rgb[p + 2] = c[2] }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) paint(x, y, bg)
  // A black square outline (5..20) filled white, and a black outline (25..35) round a pocket of background grey.
  for (let y = 5; y <= 20; y++) for (let x = 5; x <= 20; x++) paint(x, y, x === 5 || x === 20 || y === 5 || y === 20 ? [10, 10, 12] : [255, 255, 255])
  for (let y = 25; y <= 35; y++) for (let x = 25; x <= 35; x++) if (x === 25 || x === 35 || y === 25 || y === 35) paint(x, y, [10, 10, 12])
  const alpha = (o: Buffer, x: number, y: number) => o[(y * w + x) * 4 + 3]
  const none = new Uint8Array(w * h)
  const keyed = keyCell(rgb, w, h, none)
  assert.equal(alpha(keyed, 1, 1), 0, 'background goes')
  assert.equal(alpha(keyed, 12, 12), 255, 'a white top inside its outline stays')
  assert.equal(alpha(keyed, 5, 12), 255, 'the outline stays')
  assert.equal(alpha(keyed, 30, 30), 0, 'a closed-in pocket outside the figure goes')
  const all = new Uint8Array(w * h).fill(1)
  assert.equal(alpha(keyCell(rgb, w, h, all), 30, 30), 255, 'a closed-in pocket inside the figure stays')
  // The model sometimes draws a cell smaller, on the sent grey inside a white margin: both go, the drawing stays.
  const m = Buffer.alloc(w * h * 3)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = x < 8 || x > 31 ? [255, 255, 255] : x >= 16 && x <= 23 && y >= 10 && y <= 30 ? [120, 72, 40] : bg
    const p = (y * w + x) * 3; m[p] = c[0]; m[p + 1] = c[1]; m[p + 2] = c[2]
  }
  const framed = keyCell(m, w, h, none)
  assert.equal(alpha(framed, 2, 20), 0, 'a white margin goes')
  assert.equal(alpha(framed, 10, 20), 0, 'the grey panel inside it goes too')
  assert.equal(alpha(framed, 20, 20), 255, 'the drawing on the panel stays')
}

// Redraw grids for any length of shot: six cells each, every frame once and in order, the drawing to match only first
// in a later grid, the prop once in the last grid's first spare cell, and words that describe exactly that grid.
{
  const fr = (n: number) => Array.from({ length: n }, (_, i) => ({ frame: i, file: `/f/${i}.png` }))
  for (let n = 0; n <= 40; n++) for (const prop of ['/prop.png', null]) {
    const grids = gridPlan(fr(n), prop)
    assert.ok(grids.every(g => g.length === GRID.cols * GRID.rows), `${n}: six cells a grid`)
    assert.deepEqual(grids.flat().flatMap(i => i.kind === 'frame' ? [i.frame] : []), fr(n).map(f => f.frame), `${n}: every frame once, in order`)
    grids.forEach((g, k) => g.forEach((it, i) => { if (it.kind === 'anchor') assert.ok(k > 0 && i === 0, `${n}: the drawing to match is only first, in a later grid`) }))
    const props = grids.flatMap((g, k) => g.flatMap((it, i) => it.kind === 'prop' ? [[k, i]] : []))
    const last = grids.at(-1)
    const spare = !!last && last.some(it => it.kind === 'empty' || it.kind === 'prop')
    assert.equal(props.length, prop && spare ? 1 : 0, `${n}: the prop once when there is room`)
    if (props.length) {
      assert.equal(props[0][0], grids.length - 1)
      assert.ok(last!.slice(0, props[0][1]).every(it => it.kind !== 'empty'), `${n}: the prop takes the first spare cell`)
    }
    for (const [k, g] of grids.entries()) for (const anchored of k ? [true, false] : [false]) {
      const words = redrawPrompt({ character: 'a boxer!!', items: g, prop: 'heavy bag', anchored })
      const frames = g.filter(i => i.kind === 'frame').length
      assert.ok(words.includes(`${frames} frame${frames === 1 ? '' : 's'}`), `${n}/${k}: the frame count`)
      assert.equal(/heavy bag/.test(words), g.some(i => i.kind === 'prop'), `${n}/${k}: the prop named only when there`)
      assert.equal(/match the finished drawing/.test(words), anchored, `${n}/${k}: matching only with a drawing to match`)
      const empty = g.flatMap((it, i) => it.kind === 'empty' || (it.kind === 'anchor' && !anchored) ? [i] : [])
      const names = ['top-left', 'top-middle', 'top-right', 'bottom-left', 'bottom-middle', 'bottom-right']
      for (let i = 0; i < 6; i++) {
        const listed = new RegExp(`Leave the [^.]*\\b${names[i]}\\b[^.]*plain grey`).test(words)
        assert.equal(listed, empty.includes(i), `${n}/${k}: ${names[i]} listed as empty only when it is`)
      }
      assert.match(words, /The character: a boxer\. /)
    }
  }
  assert.deepEqual(gridPlan(fr(4), '/prop.png')[0].map(i => i.kind), ['frame', 'frame', 'frame', 'frame', 'prop', 'empty'])
}

// A redraw shot: the character sheet isn't used (Blender draws from the words).
assert.equal(parseActionBrief({ ...who, sheet: '/api/media/jx/01.png', drawnBy: 'redraw' }).sheet, undefined)
// Drawings kept in the shot's folder: only plain names, never a path.
for (const ok of ['drawn:jmxabc123-3.png', 'cel:0021.png', 'drawn:jmxabc123-prop.png']) assert.ok(LOCAL_REF.test(ok), ok)
for (const bad of ['drawn:../x.png', 'drawn:a/b.png', 'drawn:a.b.png', 'drawn:x.png\n', 'sq:0001.png', 'drawn:x.jpg']) assert.ok(!LOCAL_REF.test(bad), bad)

// The drawing later grids match: a frame the plan drew that kept its pose, in grid order; never a closest try or
// Blender's own frame. And the closest try only when it is near Blender's pose, else Blender's frame stays.
{
  const grid: GridItem[] = [0, 1, 2, 3].map(f => ({ kind: 'frame', frame: f, file: '' }))
  const rec = (frame: number, chosen?: string, escalated?: boolean) => ({ frame, jobs: [], candidates: [], chosen, escalated })
  assert.deepEqual(anchorRefs(grid, { 0: rec(0, 'cel:0000.png', true), 1: rec(1, 'drawn:j-1.png', true), 2: rec(2), 3: rec(3, 'drawn:j-3.png') }), ['drawn:j-3.png'])
  assert.deepEqual(anchorRefs(grid, { 0: rec(0, 'drawn:j-0.png'), 3: rec(3, 'drawn:j-3.png') }), ['drawn:j-0.png', 'drawn:j-3.png'])
  assert.deepEqual(anchorRefs(grid, {}), [])
  const c = (ref: string, iou: number, floorGap = 0) => ({ ref, iou, lowerIou: iou, soleFront: 1, floorGap, fails: ['pose off the guide'] })
  assert.equal(closestRedraw([c('drawn:a-1.png', 0.62), c('drawn:a-2.png', 0.64)])?.ref, 'drawn:a-2.png')
  assert.equal(closestRedraw([c('drawn:a-1.png', 0.4), c('drawn:a-2.png', 0.9, 12)]), undefined, 'too far from the pose: Blender’s frame stays')
  assert.equal(closestRedraw([c('cel:0001.png', 0.99), { ref: 'run:x', fails: ['picture failed: no'] }]), undefined, 'only redraws count')
}

// Keying keeps light clothes and cleans edges: a light shirt or off-white top inside its outline stays (inside
// Blender's figure); a light halo just outside the ink goes; an edge pixel half ink, half grey gets half alpha in the
// ink's colour; a pocket mostly inside the figure stays, one mostly outside goes.
{
  const w = 60, h = 60, bg = [233, 235, 238], ink = [20, 20, 24]
  const canvas = () => { const b = Buffer.alloc(w * h * 3); for (let i = 0; i < w * h; i++) { b[i * 3] = bg[0]; b[i * 3 + 1] = bg[1]; b[i * 3 + 2] = bg[2] } return b }
  const paint = (b: Buffer, x: number, y: number, c: number[]) => { const p = (y * w + x) * 3; b[p] = c[0]; b[p + 1] = c[1]; b[p + 2] = c[2] }
  const box = (b: Buffer, x0: number, y0: number, x1: number, y1: number, fill: number[] | null) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const edge = x === x0 || x === x1 || y === y0 || y === y1; if (edge) paint(b, x, y, ink); else if (fill) paint(b, x, y, fill) } }
  const A = (o: Buffer, x: number, y: number) => o[(y * w + x) * 4 + 3]
  const all = new Uint8Array(w * h).fill(1), none = new Uint8Array(w * h)
  const shirt = canvas(); box(shirt, 10, 10, 40, 40, [220, 222, 225])
  assert.equal(A(keyCell(shirt, w, h, none), 25, 25), 255, 'a light grey shirt stays')
  const offWhite = canvas(); box(offWhite, 10, 10, 40, 40, [244, 244, 244])
  assert.equal(A(keyCell(offWhite, w, h, all), 25, 25), 255, 'an off-white top inside the figure stays')
  const halo = canvas(); box(halo, 10, 10, 40, 40, [255, 255, 255]); for (let y = 9; y <= 41; y++) paint(halo, 9, y, [245, 246, 248])
  const hk = keyCell(halo, w, h, none)
  assert.equal(A(hk, 9, 25), 0, 'a light halo outside the ink goes')
  assert.equal(A(hk, 10, 25), 255, 'the ink stays')
  assert.equal(A(hk, 11, 25), 255, 'the white just inside it stays')
  // A light rim two pixels wide with a tint (too far from the grey for the last pass) still goes, the ink stops it.
  const tinted = canvas(); box(tinted, 10, 10, 40, 40, [255, 255, 255]); for (let y = 8; y <= 42; y++) { paint(tinted, 8, y, [255, 255, 205]); paint(tinted, 9, y, [255, 255, 205]) }
  const tk = keyCell(tinted, w, h, none)
  assert.deepEqual([A(tk, 8, 25), A(tk, 9, 25), A(tk, 10, 25)], [0, 0, 255], 'a tinted light rim goes, the ink stays')
  const blend = canvas(); for (let y = 0; y < h; y++) for (let x = 20; x <= 30; x++) paint(blend, x, y, ink)
  for (let y = 0; y < h; y++) { paint(blend, 31, y, [126, 127, 131]); paint(blend, 32, y, [228, 230, 233]) }
  const bk = keyCell(blend, w, h, none)
  assert.ok(Math.abs(A(bk, 31, 30) - 128) <= 12, `half ink, half grey: half alpha (${A(bk, 31, 30)})`)
  assert.deepEqual([...bk.subarray((30 * w + 31) * 4, (30 * w + 31) * 4 + 3)], ink, 'in the ink’s colour')
  assert.equal(A(bk, 32, 30), 0, 'almost all grey: gone')
  const pocket = canvas(); box(pocket, 10, 10, 40, 40, null)
  const mostlyIn = new Uint8Array(w * h), mostlyOut = new Uint8Array(w * h)
  for (let y = 11; y <= 39; y++) for (let x = 11; x <= 39; x++) { const inside = x <= 31; if (inside) mostlyIn[y * w + x] = 1; else mostlyOut[y * w + x] = 1 }
  assert.equal(A(keyCell(pocket, w, h, mostlyIn), 25, 25), 255, 'a pocket mostly inside the figure stays')
  assert.equal(A(keyCell(pocket, w, h, mostlyOut), 25, 25), 0, 'a pocket mostly outside the figure goes')
  const margined = canvas(); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < 6 || x > 53) paint(margined, x, y, [255, 255, 255])
  box(margined, 15, 10, 45, 50, [255, 255, 255])
  const mk = keyCell(margined, w, h, all)
  assert.equal(A(mk, 2, 30), 0, 'a white margin goes')
  assert.equal(A(mk, 30, 30), 255, 'a white top inside its outline stays in a cell drawn inside a white margin')
}

// Drawing prompts number their pictures in the order they are sent.
const plan = { frame: 9, hero: 0, pose: 'LOADING, body exactly as the mannequin' }
// The light in the words follows the background: the drawing prompts name its side, and the background is asked for
// an empty floor (a painted post or frame would fight the stand Blender builds).
assert.match(drawingPrompt(plan, { guided: true, keyRef: true, feet: '', light: 'light from the right' }), /one hard shadow tone, light from the right\./)
assert.match(drawingPrompt(plan, { guided: true, keyRef: true, feet: '' }), /light from the left\./)
assert.match(backgroundPrompt('a rooftop'), /no posts, poles, frames/)
assert.doesNotMatch(backgroundPrompt('a rooftop'), /LEFT/)
const traced = drawingPrompt(plan, { guided: true, keyRef: true, feet: 'Both shoes flat.' })
assert.match(traced, /^Image 1 is a POSE GUIDE.*Image 2 is the CHARACTER MODEL SHEET\. Image 3 is an APPROVED KEY DRAWING/)
assert.match(traced, /no mannequin/)
const free = drawingPrompt(plan, { guided: false, keyRef: true, feet: 'Both shoes flat.' })
assert.match(free, /^Image 1 is the CHARACTER MODEL SHEET\. Image 2 is an APPROVED KEY DRAWING/)
assert.match(free, /same size and position in the square as Image 2/)
assert.doesNotMatch(free, /mannequin/)
assert.doesNotMatch(drawingPrompt(plan, { guided: false, keyRef: false, feet: '' }), /Image 2/)

// The plan's picture limit, worded however the model wrote it, waits; other failures don't. Lost runs are resent.
for (const why of ['The image generation usage limit was reached.', 'GPT Image hit its usage limit for now', 'Your generation quota was reached', 'Rate limit exceeded', '429 Too Many Requests'])
  assert.ok(isPlanLimit(why), why)
for (const why of ['Disk quota exceeded', 'The picture didn’t finish.', 'Content policy refused this prompt'])
  assert.ok(!isPlanLimit(why), why)
assert.ok(isLostRun('The studio restarted while Codex was working on this, so the result was lost. Run it again; it’s included in your plan.'))
assert.ok(isLostRun('This job never reached the provider.'))
assert.ok(!isLostRun('The image generation usage limit was reached.'))
// A run that hung until Codex was stopped is waited out like the limit; nothing else counts as hung.
assert.ok(isStalled('Codex took longer than 15 minutes, so the studio stopped it.'))
assert.ok(!isStalled('The image generator reached its usage limit.') && !isStalled('The picture didn’t finish.'))
// The image tool's own failure carries the picture limit's reset time; anything else is not the limit.
{
  const now = 1_797_000_000_000
  const guess = { until: now + 20 * 60_000, known: false }
  assert.deepEqual(pictureLimitFrom({ type: 'usageLimitExceeded', limitId: 'imagegen_premium', resetsAt: 1_797_212_930 }, now), { until: 1_797_212_930_000, known: true })
  assert.deepEqual(pictureLimitFrom({ type: 'usageLimitExceeded' }, now), guess, 'no time given: check back in 20 minutes, and it is not a reset time')
  assert.deepEqual(pictureLimitFrom({ type: 'usageLimitExceeded', resetsAt: 1_000 }, now), guess, 'a reset in the past is not trusted')
  assert.deepEqual(pictureLimitFrom({ type: 'usageLimitExceeded', resetsAt: 1.8e15 }, now), guess, 'a time months away (milliseconds sent as seconds) is not trusted')
  assert.deepEqual(pictureLimitFrom({ type: 'usageLimitExceeded', resetsAt: Infinity }, now), guess, 'a time that is not a number is not trusted')
  assert.deepEqual(pictureLimitFrom({ type: 'usageLimitExceeded', resetsAt: now / 1000 + 6 * 86400 }, now), { until: now + 6 * 86400_000, known: true }, 'a weekly reset is kept')
  assert.equal(pictureLimitFrom({ type: 'contentPolicy', message: 'no' }, now), null)
  assert.equal(pictureLimitFrom('usage limit', now), null)
  assert.equal(pictureLimitFrom(null, now), null)
}

// A cel must come back on a transparent background, and its height is what keeps an unguided shot's size steady.
const blankMask = (w: number, h: number, fill: (x: number, y: number) => boolean) => {
  const a = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) a[y * w + x] = fill(x, y) ? 255 : 0
  return { a, w, h }
}
assert.equal(opaqueEdges(blankMask(64, 64, () => true)), true, 'an opaque picture is refused')
assert.equal(opaqueEdges(blankMask(64, 64, (x, y) => x > 20 && x < 40 && y > 8 && y < 60)), false, 'a figure on transparency passes')
assert.equal(figureHeight(blankMask(64, 64, () => false)), undefined)
assert.equal(figureHeight(blankMask(64, 64, (x, y) => y >= 16 && y < 48 && x === 30)), 0.5)

// The renderer's own plain-language errors reach the user; its bugs don't leak as stack traces.
assert.equal(workerError('file:///x/compositor.mjs:63\n  ^\n\nError: No drawing for frame 7.\n    at file:///x\n\nNode.js v25'), 'No drawing for frame 7.')
assert.match(workerError('TypeError: Cannot read properties of undefined (reading \'cast\')\n    at x')!, /problem of its own/)
assert.equal(workerError('just noise'), null)

/** A painted plate for the light reader: a sky (flat, or brighter to one side, or a low glow) over a floor. */
async function plate(kind: 'left' | 'right' | 'flat' | 'sunset' | 'day' | 'wall', glowX = 0.7) {
  const sky = kind === 'flat' ? '<rect width="540" height="500" fill="#a9c8ef"/>'
    : kind === 'day' ? '<defs><linearGradient id="d" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4f86d0"/><stop offset="1" stop-color="#e3f0fb"/></linearGradient></defs><rect width="540" height="500" fill="url(#d)"/>'
    : kind === 'wall' ? '<rect width="540" height="500" fill="#6c9be0"/><rect y="380" width="540" height="120" fill="#f4f1ea"/>'
    : kind === 'sunset' ? `<defs><linearGradient id="v" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4b3a8c"/><stop offset="1" stop-color="#d86a5a"/></linearGradient><radialGradient id="s" cx="${glowX}" cy="0.85" r="0.35"><stop offset="0" stop-color="#fff2c0"/><stop offset="1" stop-color="#fff2c0" stop-opacity="0"/></radialGradient></defs><rect width="540" height="500" fill="url(#v)"/><rect width="540" height="500" fill="url(#s)"/>`
    : `<defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="${kind === 'left' ? '#cfe6ff' : '#6c9be0'}"/><stop offset="1" stop-color="${kind === 'left' ? '#6c9be0' : '#cfe6ff'}"/></linearGradient></defs><rect width="540" height="500" fill="url(#g)"/>`
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="540" height="960">${sky}<rect y="500" width="540" height="460" fill="#9a7f70"/></svg>`)).png().toBuffer()
}

async function actionShotCheck() {
  // The light is read from the background: a clear day sky brighter to one side lights from that side, from behind the
  // camera; a low glow means backlight, its side from where the glow sits, its height kept readable.
  const left = await plateLight(await plate('left')), right = await plateLight(await plate('right')), flat = await plateLight(await plate('flat'))
  assert.deepEqual([left.back, left.side < 0, left.azimuth < -90], [false, true, true], JSON.stringify(left))
  assert.deepEqual([right.back, right.side > 0, right.azimuth > 90], [false, true, true], JSON.stringify(right))
  assert.equal(flat.side, -1, 'no clear side: the house light from the left')
  // A day sky brightening toward the horizon, or a sunlit wall along it, is no sun: not backlit.
  for (const k of ['day', 'wall'] as const) assert.equal((await plateLight(await plate(k))).back, false, `${k} read as backlit`)
  const dusk = await plateLight(await plate('sunset', 0.75)), duskL = await plateLight(await plate('sunset', 0.2))
  assert.ok(dusk.back && dusk.side > 0.2 && dusk.azimuth > 0 && dusk.sunAt && Math.abs(dusk.sunAt[0] - 0.75) < 0.1, JSON.stringify(dusk))
  assert.ok(duskL.back && duskL.side < -0.2 && duskL.azimuth < 0, JSON.stringify(duskL))
  assert.ok(dusk.elevation >= ELEVATION.min && dusk.elevation <= ELEVATION.max)
  assert.ok(dusk.shade.every(v => v >= 0.35 * 255 - 1 && v <= 0.8 * 255 + 1), 'a shadow never goes black or vanishes')
  assert.equal(lightWords(right), 'light from the right')
  assert.equal(lightWords(duskL), 'light from the left')

  // The ground is ready only when every file Blender writes for it is there.
  const gr = mkdtempSync(path.join(os.tmpdir(), 'kinomend-ground-'))
  try {
    const blank = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    const rectOn = (w: number, h: number, x: number, y: number, rw: number, rh: number, c: { r: number; g: number; b: number }) =>
      blank(w, h).composite([{ input: { create: { width: rw, height: rh, channels: 4, background: { ...c, alpha: 1 } } }, left: x, top: y }]).png()
    for (const sub of ['cast', 'contact']) await fs.mkdir(path.join(gr, sub))
    // The character's sun shadow on the floor below the feet (half size, like Blender's), a contact patch, the stand.
    for (const f of ['0000', '0001']) {
      await rectOn(540, 960, 200, 800, 100, 100, { r: 0, g: 0, b: 0 }).toFile(path.join(gr, 'cast', `${f}.png`))
      await rectOn(540, 960, 220, 782, 60, 8, { r: 0, g: 0, b: 0 }).toFile(path.join(gr, 'contact', `${f}.png`))
    }
    // The stand: green steel inside a 1 px dark ink line (the line must survive the rim light).
    await blank(1080, 1920).composite([
      { input: { create: { width: 26, height: 1232, channels: 4, background: { r: 10, g: 10, b: 10, alpha: 1 } } }, left: 299, top: 229 },
      { input: { create: { width: 24, height: 1230, channels: 4, background: { r: 0, g: 220, b: 0, alpha: 1 } } }, left: 300, top: 230 },
    ]).png().toFile(path.join(gr, 'stand.png'))
    for (const f of ['stand_cast.png', 'stand_contact.png']) await blank(540, 960).png().toFile(path.join(gr, f))
    assert.equal(await groundReady(gr, [0, 1], true), false, 'no set.json yet')
    await blank(540, 960).png().toFile(path.join(gr, 'bag_cast.png'))
    await fs.writeFile(path.join(gr, 'set.json'), JSON.stringify({ sun: { azimuth: 10, elevation: 30 }, frames: [0, 1], scale: 0.5, bag: { centre: [700, 870], hook: [700, 230], top: [700, 520], pxPerM: 600, shadowPxPerM: 1000 } }))
    assert.equal(await groundReady(gr, [0, 1], true), true)
    assert.equal(await groundReady(gr, [0, 1, 2], true), false, 'a frame without its shadow')
    // A damaged or foreign set.json is never used: it is rebuilt.
    const setJson = await fs.readFile(path.join(gr, 'set.json'), 'utf8')
    await fs.writeFile(path.join(gr, 'set.json'), JSON.stringify({ ...JSON.parse(setJson), plate: '/media/bg-1.png' }))
    assert.equal(await groundReady(gr, [0, 1], true, '/media/bg-1.png'), true)
    assert.equal(await groundReady(gr, [0, 1], true, '/media/bg-2.png'), false, 'cast from another background')
    await fs.writeFile(path.join(gr, 'set.json'), setJson.slice(0, 40))
    assert.equal(await groundReady(gr, [0, 1], true), false, 'a truncated set.json')
    await fs.writeFile(path.join(gr, 'set.json'), JSON.stringify({ ...JSON.parse(setJson), bag: { ...JSON.parse(setJson).bag, pxPerM: 0 } }))
    assert.equal(await groundReady(gr, [0, 1], true), false, 'a bag with no scale')
    await fs.writeFile(path.join(gr, 'set.json'), setJson)

    // The compositor grounds the character: with Blender's set, the floor under the cast shadow darkens, the stand is
    // drawn, and the bag's chain stops at the hook. Without it, a 2D shadow still darkens the floor at the feet and the
    // chain runs on up.
    const figure = await rectOn(1000, 1000, 450, 100, 110, 900, { r: 40, g: 30, b: 30 }).toBuffer()
    for (const f of ['c0.png', 'c1.png']) await sharp(figure).toFile(path.join(gr, f))
    await sharp(await plate('sunset', 0.6)).toFile(path.join(gr, 'bg.png'))
    await blank(300, 900).composite([
      { input: { create: { width: 200, height: 600, channels: 4, background: { r: 120, g: 72, b: 40, alpha: 1 } } }, left: 50, top: 300 },
      { input: { create: { width: 12, height: 300, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } } }, left: 144, top: 0 },
    ]).png().toFile(path.join(gr, 'prop.png'))
    const layout: Layout = { width: 1080, height: 1920, pxPerM: 600, floorY: 1563, figureH: 900, crop: { left: 0, top: 563, size: 1000 },
      hipsX: [500, 500, 500], rearToe: [[450, 1563], [450, 1563], [450, 1563]], front: [0, 1, 2].map(() => ({ toe: 560, heel: 450, sole: 1563 })) }
    const place = { left: 0, top: 563, width: 1000 }
    const run = async (ground: string | undefined, name: string) => {
      const keep = path.join(gr, `${name}-frames`)
      await composite({ out: path.join(gr, `${name}.mp4`), layout, cels: { 0: { file: path.join(gr, 'c0.png'), place }, 1: { file: path.join(gr, 'c1.png'), place } }, placement: 'guide',
        contact: 1, exposure: [[0, 0, 0], [1, 1, 1]], shot: { hitstop: 5, bagKick: 7, strikeFrom: 0, pushOff: [0, 1], whooshFrom: 0, exhaleAt: 1 },
        background: path.join(gr, 'bg.png'), prop: path.join(gr, 'prop.png'), ground, keepFrames: keep })
      return sharp(path.join(keep, '0000.png')).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    }
    const patch = (img: { data: Buffer; info: OutputInfo }, x0: number, y0: number, n = 30) => {
      let t = 0
      for (let y = y0; y < y0 + n; y++) for (let x = x0; x < x0 + n; x++) { const p = (y * img.info.width + x) * 3; t += img.data[p] + img.data[p + 1] + img.data[p + 2] }
      return t / (n * n * 3)
    }
    const find = (img: { data: Buffer; info: OutputInfo }, y0: number, y1: number, x0: number, x1: number, hit: (r: number, g: number, b: number) => boolean) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const p = (y * img.info.width + x) * 3; if (hit(img.data[p], img.data[p + 1], img.data[p + 2])) return true }
      return false
    }
    const blue = (r: number, g: number, b: number) => b > 150 && b > r + 80 && b > g + 80
    const lit = await run(gr, 'set')
    assert.ok(patch(lit, 485, 1660) < 0.88 * patch(lit, 880, 1660), `the cast shadow darkens the floor (${patch(lit, 485, 1660).toFixed(0)} vs ${patch(lit, 880, 1660).toFixed(0)})`)
    assert.ok(find(lit, 880, 920, 150, 700, (r, g, b) => g > r + 60 && g > b + 60), 'the stand is drawn')
    // Its ink line stays dark beside the steel: the backlit rim starts inside the line instead of painting over it.
    const inkBeside = (() => {
      const { data, info } = lit
      for (let y = 880; y < 920; y++) for (let x = 151; x < 699; x++) {
        const p = (y * info.width + x) * 3, green = (q: number) => data[q + 1] > data[q] + 60 && data[q + 1] > data[q + 2] + 60
        const dark = (q: number) => data[q] + data[q + 1] + data[q + 2] < 3 * 70
        if (green(p) && (dark(p - 3) || dark(p + 3))) return true
      }
      return false
    })()
    assert.ok(inkBeside, 'the stand keeps its ink line under the rim light')
    assert.ok(!find(lit, 0, 190, 0, 1080, blue), 'no chain above the hook')
    assert.ok(find(lit, 260, 480, 0, 1080, blue), 'the chain from the hook to the bag')
    const flat2D = await run(undefined, 'flat')
    assert.ok(patch(flat2D, 470, 1585, 20) < 0.92 * patch(flat2D, 880, 1585, 20), `the 2D shadow darkens the floor below the feet (${patch(flat2D, 470, 1585, 20).toFixed(0)} vs ${patch(flat2D, 880, 1585, 20).toFixed(0)})`)
    assert.ok(find(flat2D, 0, 190, 0, 1080, blue), 'without a stand the chain runs on up')
  } finally {
    rmSync(gr, { recursive: true, force: true })
  }

  // The renderer runs in its own process and fails with plain words (here: an exposure sheet naming a missing drawing).
  const out = path.join(mkdtempSync(path.join(os.tmpdir(), 'kinomend-comp-')), 'shot.mp4')
  try {
    const layout: Layout = { width: 1080, height: 1920, pxPerM: 600, floorY: 1571, figureH: 958, crop: { left: 0, top: 0, size: 1 }, hipsX: [], rearToe: [], front: [] }
    await assert.rejects(composite({ out, layout, cels: {}, placement: 'feet', sizeFrom: 0, contact: 0, exposure: [[0, 0, 1]], shot: { hitstop: 5, bagKick: 9 }, background: out, prop: out }),
      /couldn’t be finished: No drawing for frame 0\./)
  } finally {
    rmSync(path.dirname(out), { recursive: true, force: true })
  }

  // A grid round trip: frames on a grid, the grid read back, its cells found from the gutters and cut out again.
  const gdir = mkdtempSync(path.join(os.tmpdir(), 'kinomend-grid-'))
  try {
    const frameFile = path.join(gdir, 'frame.png')
    await sharp({ create: { width: 800, height: 800, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: 200, height: 600, channels: 4, background: { r: 20, g: 20, b: 24, alpha: 1 } } }, left: 300, top: 120 }]).png().toFile(frameFile)
    const items = gridPlan([{ frame: 0, file: frameFile }, { frame: 1, file: frameFile }], null)[0]
    await buildGrid(items, path.join(gdir, 'grid.png'))
    const g = await readGrid(path.join(gdir, 'grid.png'))
    assert.deepEqual([g.w, g.h], [GRID_W, GRID_H])
    const { boxes, found } = findCells(g.rgb, g.w, g.h)
    assert.ok(found, 'the gutters are found')
    assert.ok(boxes.every((b, i) => Math.abs(b.left - cellBox(i).left) <= 3 && Math.abs(b.top - cellBox(i).top) <= 3), JSON.stringify(boxes))
    const cut = await cutCell(g, boxes[0], items[0])
    const meta = await sharp(cut!).metadata()
    assert.deepEqual([meta.width, meta.height, meta.channels], [DRAWN_SIZE, DRAWN_SIZE, 4])
    const a = await sharp(cut!).extractChannel(3).raw().toBuffer()
    assert.equal(a[10 * DRAWN_SIZE + 10], 0, 'the grey around the figure is keyed out')
    assert.equal(a[512 * DRAWN_SIZE + 512], 255, 'the figure stays')
    assert.equal(await cutCell(g, boxes[2], items[2]), null, 'an empty cell gives nothing')
    // A later grid shows the drawing to match in its first cell; without one that cell is plain grey.
    const later: GridItem[] = [{ kind: 'anchor' }, ...items.slice(0, 5)]
    const cellMean = async (file: string, i: number) => Math.round((await sharp(await sharp(file).extract(cellBox(i)).png().toBuffer()).stats()).channels[0].mean)
    await buildGrid(later, path.join(gdir, 'anchored.png'), frameFile)
    await buildGrid(later, path.join(gdir, 'alone.png'))
    const framed = await cellMean(path.join(gdir, 'anchored.png'), 1)
    assert.ok(framed < GRID.bg.r - 10, `a frame darkens its cell (${framed})`)
    assert.equal(await cellMean(path.join(gdir, 'anchored.png'), 0), framed, 'the drawing to match fills the first cell like a frame')
    assert.equal(await cellMean(path.join(gdir, 'alone.png'), 0), GRID.bg.r, 'no drawing: the first cell is plain grey')
    assert.equal(await cutCell(g, boxes[0], { kind: 'anchor' }), null, 'the drawing to match is never cut out as a frame')
    // Six different frames come back from their own cells, at the sizes the plan returns, with the gutters found.
    const bars = await Promise.all([0, 1, 2, 3, 4, 5].map(async k => {
      const f = path.join(gdir, `bar-${k}.png`)
      await sharp({ create: { width: 800, height: 800, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
        .composite([{ input: { create: { width: 120, height: 500, channels: 4, background: { r: 20, g: 20, b: 24, alpha: 1 } } }, left: 60 + 100 * k, top: 150 }]).png().toFile(f)
      return { kind: 'frame', frame: k, file: f } as const
    }))
    await buildGrid(bars, path.join(gdir, 'bars.png'))
    assert.deepEqual((await fs.readdir(gdir)).filter(f => f.endsWith('.part')), [], 'no half-written grid is left')
    for (const [W, H] of [[GRID_W, GRID_H], [1536, 1024], [1024, 683]]) {
      const file = path.join(gdir, `bars-${W}.png`)
      await sharp(path.join(gdir, 'bars.png')).resize(W, H, { fit: 'fill' }).toFile(file)
      const grid = await readGrid(file)
      const cells = findCells(grid.rgb, grid.w, grid.h)
      assert.ok(cells.found, `${W}: the gutters are found`)
      for (let k = 0; k < 6; k++) {
        const cut = await cutCell(grid, cells.boxes[k], bars[k])
        assert.ok(cut, `${W}: frame ${k} comes back`)
        const t = await sharp(cut).trim({ threshold: 1 }).toBuffer({ resolveWithObject: true })
        const want = Math.round((60 + 100 * k) * DRAWN_SIZE / 800)
        assert.ok(Math.abs(-(t.info.trimOffsetLeft ?? 0) - want) <= 12, `${W}: frame ${k} cut from its own cell (${-(t.info.trimOffsetLeft ?? 0)} for ${want})`)
      }
    }
    // A frame cell the model left blank gives nothing; the figure mask clears a closed ring of grey outside the figure.
    const ringed = path.join(gdir, 'ringed.png')
    await sharp({ create: { width: 800, height: 800, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([
      { input: { create: { width: 120, height: 500, channels: 4, background: { r: 20, g: 20, b: 24, alpha: 1 } } }, left: 100, top: 150 },
      { input: Buffer.from(`<svg width="800" height="800"><circle cx="600" cy="400" r="120" fill="rgb(233,235,238)" stroke="rgb(20,20,24)" stroke-width="16"/></svg>`), left: 0, top: 0 },
    ]).png().toFile(ringed)
    const barOnly = bars[0].file
    await buildGrid([{ kind: 'frame', frame: 0, file: ringed }, { kind: 'empty' }, { kind: 'empty' }, { kind: 'empty' }, { kind: 'empty' }, { kind: 'empty' }], path.join(gdir, 'ring.png'))
    const rg = await readGrid(path.join(gdir, 'ring.png'))
    const rb = findCells(rg.rgb, rg.w, rg.h).boxes
    const ringCut = await cutCell(rg, rb[0], { kind: 'frame', frame: 0, file: barOnly })
    assert.ok(ringCut, 'the ringed frame comes back')
    const ringA = await sharp(ringCut).extractChannel(3).raw().toBuffer()
    assert.equal(ringA[Math.round(400 * DRAWN_SIZE / 800) * DRAWN_SIZE + Math.round(600 * DRAWN_SIZE / 800)], 0, 'grey closed in by a ring outside the figure goes')
    assert.equal(await cutCell(rg, rb[3], { kind: 'frame', frame: 9, file: barOnly }), null, 'a blank frame cell gives nothing')
    // The prop comes back trimmed to its drawing, and only a drawing of its shape is kept.
    const propFile = path.join(gdir, 'prop.png')
    await sharp({ create: { width: 800, height: 800, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: 160, height: 560, channels: 4, background: { r: 120, g: 72, b: 40, alpha: 1 } } }, left: 320, top: 120 }]).png().toFile(propFile)
    await buildGrid([{ kind: 'empty' }, { kind: 'empty' }, { kind: 'prop', file: propFile }, { kind: 'empty' }, { kind: 'empty' }, { kind: 'empty' }], path.join(gdir, 'prop-grid.png'))
    const pg = await readGrid(path.join(gdir, 'prop-grid.png'))
    const cutProp = (await cutCell(pg, findCells(pg.rgb, pg.w, pg.h).boxes[2], { kind: 'prop', file: propFile }))!
    const pm = await sharp(cutProp).metadata()
    assert.ok(Math.abs(pm.width! - 100) <= 4 && Math.abs(pm.height! - 350) <= 6, `the prop is trimmed (${pm.width}x${pm.height})`)
    assert.deepEqual(await shapeMatch(cutProp, propFile), { ok: true })
    const wide = await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 120, g: 72, b: 40, alpha: 1 } } }).png().toBuffer()
    assert.match((await shapeMatch(wide, propFile)).why ?? '', /proportions/)
    const lumpy = await sharp({ create: { width: 100, height: 350, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: 100, height: 120, channels: 4, background: { r: 120, g: 72, b: 40, alpha: 1 } } }, left: 0, top: 230 }, { input: { create: { width: 30, height: 230, channels: 4, background: { r: 120, g: 72, b: 40, alpha: 1 } } }, left: 35, top: 0 }]).png().toBuffer()
    assert.match((await shapeMatch(lumpy, propFile)).why ?? '', /outline overlap/)
    // A pixel of a frame cell away from the figure is exactly the grey that was sent.
    const sent = await readGrid(path.join(gdir, 'bars.png'))
    const px = (cellBox(0).top + 5) * sent.w + cellBox(0).left + 5
    assert.deepEqual([...sent.rgb.subarray(px * 3, px * 3 + 3)], [GRID.bg.r, GRID.bg.g, GRID.bg.b])
    // No gutters (the model painted over them): every cell comes from the layout that was sent, scaled on each axis.
    const uneven = findCells(Buffer.alloc(1536 * 1100 * 3, 200), 1536, 1100)
    assert.equal(uneven.found, false)
    uneven.boxes.forEach((b, i) => {
      const c = cellBox(i), sx = 1536 / GRID_W, sy = 1100 / GRID_H
      assert.ok(Math.abs(b.left - c.left * sx) <= 3 && Math.abs(b.top - c.top * sy) <= 3 && Math.abs(b.width - c.width * sx) <= 5 && Math.abs(b.height - c.height * sy) <= 5, `cell ${i}: ${JSON.stringify(b)}`)
    })
    // No gutters (the model painted over them): the cells come from the layout that was sent, scaled.
    const flat = Buffer.alloc(GRID_W * 2 * GRID_H * 2 * 3, 200)
    const scaled = findCells(flat, GRID_W * 2, GRID_H * 2)
    assert.equal(scaled.found, false)
    assert.ok(Math.abs(scaled.boxes[4].left - cellBox(4).left * 2) <= 3, JSON.stringify(scaled.boxes[4]))
  } finally {
    rmSync(gdir, { recursive: true, force: true })
  }

  // Registration finds where a cel belongs: a figure drawn at the guide's place inside the crop fits it exactly.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kinomend-reg-'))
  try {
    const rect = (w: number, h: number, x: number, y: number, rw: number, rh: number) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: rw, height: rh, channels: 4, background: { r: 200, g: 120, b: 90, alpha: 1 } } }, left: x, top: y }]).png()
    await rect(1080, 1920, 400, 700, 200, 800).toFile(path.join(dir, 'guide.png'))
    await rect(1000, 1000, 300, 100, 200, 800).toFile(path.join(dir, 'cel.png'))
    const r = await register(path.join(dir, 'cel.png'), path.join(dir, 'guide.png'), { left: 100, top: 600, size: 1000 })
    assert.ok(r && r.iou > 0.95, `iou ${r?.iou}`)
    assert.ok(Math.abs(r!.place.left - 100) <= 12 && Math.abs(r!.place.top - 600) <= 12 && Math.abs(r!.place.width - 1000) <= 25, JSON.stringify(r!.place))
    assert.equal(Math.abs(r!.floorGap) <= 1, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

Promise.resolve().then(importCycleCheck).then(motionCheck).then(actionShotCheck).then(updateStepCheck).then(planOnlyCheck).then(ledgerCheck).then(scene3dCheck).then(skillsCheck).then(photoPassCheck).then(designCheck).then(() => console.log('All checks passed.'), (e: unknown) => { console.error(e); process.exit(1) })

// ---------- Library sets ----------
{
  const H = 3600_000
  const out = [{ kind: 'image' as const, url: '/api/media/x/a.png', fileName: 'a.png' }]
  const mk = (id: string, over: Partial<Job> = {}): Job => ({ id, endpoint: 'codex:gpt-image', modelTitle: 'GPT Image', mode: 'image', prompt: '', input: {}, status: 'done', createdAt: 0, estCost: 0, outputs: out, ...over })
  const jobs = [
    mk('a1', { prompt: 'A red fox in fresh snow at dawn, soft light', createdAt: 1 * H }),
    mk('a2', { prompt: 'A red fox in fresh snow at dawn, golden light', createdAt: 5 * H }),
    mk('a3', { prompt: 'A red fox in fresh snow at dawn, soft light', createdAt: 80 * H }), // more than two days after a2
    mk('b1', { prompt: 'Neon city street at night', batchId: 'b-1', createdAt: 2 * H }),
    mk('b2', { prompt: 'Neon city street at night', batchId: 'b-1', endpoint: 'fal-ai/flux', createdAt: 2 * H }),
    mk('e1', { mode: 'edit', prompt: 'make it winter', input: { image_url: '/api/media/a1/0.png' }, createdAt: 6 * H }),
    mk('v1', { mode: 'video', prompt: 'slow push in', input: { image: 'job:a2' }, createdAt: 7 * H }),
    mk('r1', { prompt: 'A cat', parentId: 'f1', createdAt: 9 * H }),
    mk('f1', { prompt: 'A cat', status: 'failed', createdAt: 8 * H, outputs: [] }),
    mk('t1', { prompt: 'A cat', trashedAt: 10 * H, createdAt: 10 * H }),
    mk('motion-s1', { endpoint: 'kinomend/action-shot', mode: 'video', prompt: 'A boxer: right cross', batchId: 'motion:s1', createdAt: 11 * H }),
    mk('fin1', { mode: 'video', prompt: 'Finished video', input: { sourceJob: 'motion-s1', video: '/api/media/motion-s1/shot.mp4' }, createdAt: 12 * H }),
  ]
  const sets = buildSets(jobs)
  const setOf = (id: string) => sets.find(s => s.items.some(j => j.id === id))!
  // Similar prompts within two days stack, and edits and animations join the creation they came from.
  assert.deepEqual(setOf('a1').items.map(j => j.id).sort(), ['a1', 'a2', 'e1', 'v1'])
  assert.equal(setOf('a1').kind, 'takes')
  assert.equal(setCount(setOf('a1')), '4 takes')
  // The same prompt days later is a new set.
  assert.equal(setOf('a3').items.length, 1)
  assert.equal(setOf('a3').kind, 'single')
  // One prompt sent to two models is one set of variations.
  assert.equal(setOf('b1').kind, 'variations')
  assert.equal(setOf('b1').items.length, 2)
  // A finished action shot is a production, its finished video stacks with it, and the shot is the cover.
  assert.equal(setOf('fin1').kind, 'production')
  assert.equal(setOf('fin1').cover.id, 'motion-s1')
  // Failed, stopped and trashed creations are never in a set; a retry stands on its own once its parent is out.
  assert.equal(sets.some(s => s.items.some(j => j.id === 'f1' || j.id === 't1')), false)
  assert.equal(setOf('r1').items.length, 1)
  assert.deepEqual(jobs.filter(unfinished).map(j => j.id), ['f1'])
  // A favourite becomes the cover; sets are newest first.
  assert.equal(buildSets(jobs.map(j => j.id === 'a1' ? { ...j, favorite: true } : j)).find(s => s.items.some(j => j.id === 'a1'))!.cover.id, 'a1')
  assert.equal(sets[0].cover.id, 'a3')
  // Prompt likeness ignores case and punctuation, and an empty prompt never matches.
  assert.equal(similarPrompts(promptWords('A RED fox, in snow!'), promptWords('a red fox in snow')), true)
  assert.equal(similarPrompts(promptWords(''), promptWords('')), false)
  assert.equal(shorten('short title', 90), 'short title')
  assert.equal(shorten('one two three four five six seven', 20), 'one two three four…')
  assert.ok(shorten('x'.repeat(200), 90).length <= 90)
  assert.deepEqual(sourcesOf(mk('z', { input: { a: ['job:a1', { b: 'http://x/api/media/b1/0.png' }], c: 'job:nope' } }), new Set(['a1', 'b1'])), ['a1', 'b1'])
}

// Retry: only a failed or stopped model run can be sent again; pieces of films and shots, and exports, can't.
{
  const base: Omit<Job, 'id' | 'status'> = { endpoint: 'codex:gpt-image', modelTitle: 'x', mode: 'image', prompt: '', input: {}, createdAt: 0, estCost: 0, outputs: [] }
  assert.equal(canRetry({ ...base, id: 'j1', status: 'failed' }), true)
  assert.equal(canRetry({ ...base, id: 'j2', status: 'canceled' }), true)
  assert.equal(canRetry({ ...base, id: 'j3', status: 'done' }), false)
  assert.equal(canRetry({ ...base, id: 'j4', status: 'failed', batchId: 'motion:s1:sheet:0' }), false)
  assert.equal(canRetry({ ...base, id: 'j5', status: 'failed', endpoint: 'kinomend/editor' }), false)
  assert.equal(isPiece({ id: 'j6', batchId: 'motion:s1:frame:3:0' }), true)
  assert.equal(isPiece({ id: 'motion-s1', batchId: 'motion:s1' }), false)
  assert.equal(isPiece({ id: 'j7', batchId: 'film:f1:shot:pic' }), true)
}
console.log('Library sets: ok')

// Updates: release versions, the newest tag, and a version's changelog entry.
{
  assert.deepEqual(parseVersion('v1.2.3'), [1, 2, 3])
  assert.equal(parseVersion('1.2.3-beta.1'), null)
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0)
  assert.ok(compareVersions('v1.0.0', '1.0.1') < 0)
  assert.equal(compareVersions('1.0.0', 'v1.0.0'), 0)
  assert.equal(latestTag('a\trefs/tags/v1.2.0\nb\trefs/tags/v1.10.0\nc\trefs/tags/v2.0.0-rc1\nd\trefs/tags/nightly\n'), 'v1.10.0')
  assert.equal(latestTag(''), null)
  const md = '# Changelog\n\n## 1.1.0\n\n- New thing\n\n## [1.0.0] - 2026-12-01\n\n- First\n'
  assert.equal(changelogSection(md, 'v1.1.0'), '- New thing')
  assert.equal(changelogSection(md, '1.0.0'), '- First')
  assert.equal(changelogSection(md, '0.9.0'), null)
}

// The start script: a prepared update takes over; one that keeps stopping steps back; "Go back" swaps back.
{
  const home = mkdtempSync(path.join(os.tmpdir(), 'kinomend-run-'))
  try {
    const node = path.join(home, 'fake-node')
    execFileSync('/bin/sh', ['-c', `printf '#!/bin/sh\\nexit 1\\n' > "${node}" && chmod 755 "${node}"`])
    const copy = (dir: string, version: string) => {
      execFileSync('/bin/mkdir', ['-p', path.join(home, dir, '.next')])
      execFileSync('/bin/sh', ['-c', `printf '{\\n  "version": "${version}"\\n}\\n' > "${path.join(home, dir, 'package.json')}" && echo id > "${path.join(home, dir, '.next/BUILD_ID')}"`])
    }
    copy('app', '1.0.0'); copy('app-next', '1.0.1')
    execFileSync('/bin/sh', ['-c', `echo 1.0.1 > "${path.join(home, 'app-next/.ready')}"`])
    execFileSync('/bin/cp', [path.resolve('scripts/run.sh'), path.join(home, 'run.sh')])
    execFileSync('/bin/sh', ['-c', `printf 'PORT=0\\nNODE=%s\\nLOG_DIR=%s\\n' "${node}" "${path.join(home, 'logs')}" > "${path.join(home, 'config.sh')}"`])
    const start = () => { try { execFileSync('/bin/sh', [path.join(home, 'run.sh')], { stdio: 'ignore' }) } catch { /* the fake server stops at once */ } }
    const version = (dir: string) => JSON.parse(execFileSync('/bin/cat', [path.join(home, dir, 'package.json')]).toString()).version as string
    const has = (f: string) => { try { execFileSync('/bin/test', ['-e', path.join(home, f)]); return true } catch { return false } }
    start()
    assert.equal(version('app'), '1.0.1')
    assert.equal(version('app-prev'), '1.0.0')
    assert.equal(has('app-next'), false)
    assert.equal(has('.just-updated'), true)
    start(); start()
    assert.equal(version('app'), '1.0.0', 'a new version that stops three times in a row steps back')
    assert.equal(version('app-prev'), '1.0.1')
    const skipped = () => execFileSync('/bin/cat', [path.join(home, '.failed-version')]).toString().trim()
    assert.equal(skipped(), '1.0.1 stopped', 'the version that kept stopping is remembered, so it isn’t installed again by itself')
    assert.equal(has('.just-updated'), false)
    execFileSync('/usr/bin/touch', [path.join(home, '.rollback')])
    start()
    assert.equal(version('app'), '1.0.1', 'Go back swaps the two versions')
    assert.equal(has('.rollback'), false)
    assert.equal(skipped(), '1.0.0 back', 'a version the user went back from is remembered too')
    const logs = ['studio.log', 'studio.1.log', 'studio.2.log'].map(f => { try { return execFileSync('/bin/cat', [path.join(home, 'logs', f)]).toString() } catch { return '' } }).join('')
    assert.match(logs, /went back/)
    assert.match(logs, /stopped 3 times/, 'the earlier runs’ logs are kept')
    copy('app-next', '1.0.2')
    execFileSync('/bin/sh', ['-c', `echo 1.0.2 > "${path.join(home, 'app-next/.ready')}" && mkdir -p "${path.join(home, 'app-next/scripts')}" && { cat "${path.resolve('scripts/run.sh')}"; echo '# from 1.0.2'; } > "${path.join(home, 'app-next/scripts/run.sh')}"`])
    start()
    assert.equal(version('app'), '1.0.2')
    assert.equal(has('.failed-version'), false, 'a newer version taking over clears the skipped one')
    assert.match(execFileSync('/bin/cat', [path.join(home, 'run.sh')]).toString(), /# from 1\.0\.2/, 'the new version\u2019s start script is used from the next start')
    // A shutdown halfway through a switch: the working copy is found again, and nothing is lost.
    execFileSync('/bin/mv', [path.join(home, 'app'), path.join(home, 'app-swap')])
    start()
    assert.equal(version('app'), '1.0.2', 'a switch cut short after moving the running copy aside is finished')
    assert.equal(version('app-prev'), '1.0.1')
    execFileSync('/bin/mv', [path.join(home, 'app'), path.join(home, 'app-prev-tmp')])
    execFileSync('/bin/rm', ['-rf', path.join(home, 'app-prev')])
    execFileSync('/bin/mv', [path.join(home, 'app-prev-tmp'), path.join(home, 'app-prev')])
    start()
    assert.equal(version('app'), '1.0.2', 'with only app-prev left, it becomes the running copy')
  } finally { rmSync(home, { recursive: true, force: true }) }
}
/** The update steps: a step that runs too long stops on time, along with what it started in the background. */
async function updateStepCheck() {
  const t0 = Date.now()
  await assert.rejects(updateStep('/bin/sh', ['-c', 'sleep 30 & sleep 30'], os.tmpdir(), 200, { PATH: '/bin:/usr/bin', NODE_ENV: 'test' }), /longer than/)
  assert.ok(Date.now() - t0 < 3000, `the step settled after ${Date.now() - t0} ms`)
  // A step that exits while a leftover process keeps its output open still settles.
  const t1 = Date.now()
  await updateStep('/bin/sh', ['-c', '(sleep 30 &) ; exit 0'], os.tmpdir(), 60_000, { PATH: '/bin:/usr/bin', NODE_ENV: 'test' })
  assert.ok(Date.now() - t1 < 5000, `the step settled after ${Date.now() - t1} ms`)
  console.log('Update steps: ok')
}
console.log('Updates: ok')


// ---------- Plans only ----------
// A model server on this computer costs nothing per run; anything else that looks local but isn't stays paid.
for (const url of ['http://localhost:8080/v1', 'http://127.0.0.1:1234', 'http://127.4.5.6/v1', 'http://[::1]:11434/v1', 'http://ollama.localhost/v1']) assert.equal(isLocalUrl(url), true, url)
for (const url of ['https://api.openai.com/v1', 'http://localhost.example.com', 'http://192.168.1.4:8080', 'http://128.0.0.1', 'not a url', '']) assert.equal(isLocalUrl(url), false, url)
// The parts of a film charged per run, named in words.
assert.deepEqual(paidSteps({ pay: 'plan', voice: 'mac', makeMusic: false }), [])
assert.deepEqual(paidSteps({ pay: 'plan', voice: 'none', makeMusic: false }), [])
assert.deepEqual(paidSteps({ pay: 'full', voice: 'studio', makeMusic: true }), ['full video', 'the studio voice', 'composed music'])
assert.deepEqual(paidSteps({ pay: 'mix', voice: 'mac', makeMusic: false }), ['the smart mix'])
assert.equal(inWords([]), '')
assert.equal(inWords(['a']), 'a')
assert.equal(inWords(['a', 'b']), 'a and b')
assert.equal(inWords(['a', 'b', 'c']), 'a, b and c')
console.log('Plans only (words): ok')

/**
 * The run gates, against a scratch data folder in a child process (the studio's own settings are never read or
 * written): with plans only on, fal, OpenRouter, Higgsfield and a paid added provider refuse before any network
 * call, while a model server on this computer still runs.
 */
async function planOnlyCheck() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kinomend-plans-'))
  try {
    const remote = { id: 'vremote', name: 'Faraway Images', kind: 'openai', baseUrl: 'https://api.example.invalid/v1', key: 'k', models: [{ id: 'img', mode: 'image', price: 0.04 }], createdAt: 1 }
    // Port 9 (discard) on this computer: nothing answers, so a run that gets past the gate fails to connect.
    const local = { id: 'vlocal', name: 'My Server', kind: 'openai', baseUrl: 'http://127.0.0.1:9/v1', key: '', models: [{ id: 'img', mode: 'image', price: null }], createdAt: 1 }
    // Replicate always calls Replicate, so an address on this computer in an old or hand-edited file doesn't make it free.
    const replicate = { id: 'vrep', name: 'Replicate', kind: 'replicate', baseUrl: 'http://127.0.0.1:9/v1', key: 'k', models: [{ id: 'owner/img', mode: 'image', price: 0.04 }], createdAt: 1 }
    await fs.writeFile(path.join(dir, 'providers.json'), JSON.stringify([remote, local, replicate]))
    const src = (f: string) => JSON.stringify(path.resolve('src/lib/server', f))
    const child = `
      const { submit } = await import(${src('providers.ts')})
      const fal = await import(${src('fal.ts')})
      const { orChat } = await import(${src('openrouter.ts')})
      const { assertPaidAllowed } = await import(${src('planOnly.ts')})
      const why = async p => { try { await p; return 'ran' } catch (e) { return e.status === 403 && /plans only/.test(e.message) ? 'refused' : 'failed: ' + e.message } }
      console.log(JSON.stringify({
        gate: await why(assertPaidAllowed('This')),
        fal: await why(submit('fal-ai/flux/dev', { prompt: 'x' })),
        falRun: await why(fal.run('fal-ai/flux/dev', { prompt: 'x' })),
        // Past the gate these two would look things up online, so they're only tried with plans only on.
        higgsfield: process.env.PLANS ? await why(submit('higgsfield:some/model', { prompt: 'x' })) : 'skipped',
        openrouter: process.env.PLANS ? await why(submit('openrouter:some/model', { prompt: 'x' })) : 'skipped',
        orChat: await why(orChat('some/model', 's', 'p')),
        remote: await why(submit('custom:vremote/image/img', { prompt: 'x' })),
        local: await why(submit('custom:vlocal/image/img', { prompt: 'x' })),
        replicate: process.env.PLANS ? await why(submit('custom:vrep/image/owner/img', { prompt: 'x' })) : 'skipped',
      }))`
    const run = async (planOnly: boolean) => {
      await fs.writeFile(path.join(dir, 'settings.json'), JSON.stringify({ planOnly }))
      const out = execFileSync(process.execPath, ['--conditions=react-server', '--import', 'tsx', '--input-type=module', '-e', child], {
        // No keys at all reach the child, so nothing that gets past the gate can be charged.
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, TMPDIR: dir, STUDIO_DATA_DIR: dir, NODE_ENV: 'test', ...(planOnly ? { PLANS: '1' } : {}) }, timeout: 60_000,
      }).toString().trim().split('\n').pop()!
      return JSON.parse(out) as Record<string, string>
    }
    const on = await run(true)
    for (const k of ['gate', 'fal', 'falRun', 'higgsfield', 'openrouter', 'orChat', 'remote', 'replicate']) assert.equal(on[k], 'refused', `${k} with plans only: ${on[k]}`)
    assert.notEqual(on.local, 'refused', 'a model server on this computer runs with plans only on')
    const off = await run(false)
    assert.equal(off.gate, 'ran')
    for (const k of ['fal', 'falRun', 'orChat', 'remote', 'local']) assert.notEqual(off[k], 'refused', `${k} with plans only off: ${off[k]}`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
  console.log('Plans only (gates): ok')
}

// ---------- Plan pictures ----------
{
  const at = (h: number, m = 0) => new Date(2026, 11, 14, h, m).getTime()
  const now = at(15)
  const list: LedgerEntry[] = [
    { at: at(9), n: 1, by: 'run' },
    { at: at(14, 30), n: 2, by: 'director' },
    { at: now - 23 * 3600_000, n: 4, by: 'run' }, // yesterday afternoon: in the last 24 hours, not today
    { at: now - 25 * 3600_000, n: 8, by: 'run' }, // too old for either
    { at: now + 60_000, n: 16, by: 'run' }, // a clock that jumped back: not counted
  ]
  assert.deepEqual(countPictures(list, now), { today: 3, last24h: 7, director: 2 })
  assert.deepEqual(countPictures([], now), { today: 0, last24h: 0, director: 0 })
  console.log('Plan pictures (counts): ok')
}

// ---------- Film runs: a redo never gets the old take back ----------
{
  const job = (id: string, status: Job['status'], prompt: string, more: Partial<Job> = {}) => ({ id, batchId: 'film:f:s:keyframe', status, input: { prompt }, ...more })
  const key = 'film:f:s:keyframe'
  assert.equal(inFlightRun([job('a', 'done', 'a fox')], key, { prompt: 'a fox' }), undefined, 'a finished take is not picked up again')
  assert.equal(inFlightRun([job('a', 'running', 'a fox')], key, { prompt: 'a fox' })?.id, 'a', 'a run still going after a restart is picked up')
  assert.equal(inFlightRun([job('a', 'queued', 'a fox')], key, { prompt: 'a fox' })?.id, 'a')
  assert.equal(inFlightRun([job('a', 'running', 'a fox')], key, { prompt: 'a wolf' }), undefined, 'a changed shot doesn’t get the old words’ run')
  assert.equal(inFlightRun([job('a', 'running', 'a fox', { trashedAt: 1 })], key, { prompt: 'a fox' }), undefined)
  assert.equal(inFlightRun([job('a', 'running', 'a fox')], 'film:f:t:keyframe', { prompt: 'a fox' }), undefined)
  assert.equal(inFlightRun([{ id: 'v', batchId: 'film:f:s:voice', status: 'running', input: { text: 'Hello.' } }], 'film:f:s:voice', { text: 'Hello.' })?.id, 'v', 'voice runs match on their text')
  console.log('Film runs: ok')
}

/** The ledger on disk, in a scratch data folder (the studio's own is never touched): kept, counted, failed or refused pictures left out. */
async function ledgerCheck() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kinomend-ledger-'))
  try {
    const child = `
      const l = await import(${JSON.stringify(path.resolve('src/lib/server/codex/pictureLedger.ts'))})
      await l.recordPictures(2, 'run')
      await l.recordImageItem({ type: 'imageGeneration', status: 'completed', savedPath: '/x/a.png' }, 'director')
      await l.recordImageItem({ type: 'imageGeneration', status: 'failed', savedPath: '/x/b.png' }, 'run')
      await l.recordImageItem({ type: 'imageGeneration', status: 'completed' }, 'run')
      await l.recordImageItem({ type: 'imageGeneration', status: 'completed', savedPath: '/x/c.png', failure: 'blocked' }, 'run')
      await l.recordImageItem({ type: 'agentMessage' }, 'run')
      console.log(JSON.stringify(await l.pictureCounts()))`
    const out = execFileSync(process.execPath, ['--conditions=react-server', '--import', 'tsx', '--input-type=module', '-e', child], {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, TMPDIR: dir, STUDIO_DATA_DIR: dir, NODE_ENV: 'test' }, timeout: 60_000,
    }).toString().trim().split('\n').pop()!
    assert.deepEqual(JSON.parse(out), { today: 3, last24h: 3, director: 1 })
    const saved = JSON.parse(await fs.readFile(path.join(dir, 'picture-ledger.json'), 'utf8')) as LedgerEntry[]
    assert.equal(saved.length, 2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
  console.log('Plan pictures (ledger): ok')
}

// ---------- Plan films: motion is a 3D scene made on this computer, never a paid run ----------
{
  type S = Pick<Shot, 'video' | 'clip' | 'status'>
  assert.equal(motionBy({ pay: 'plan' }, { video: true }), '3d')
  assert.equal(motionBy({ pay: 'mix' }, { video: true }), 'paid')
  assert.equal(motionBy({ pay: 'full' }, { video: true }), 'paid')
  assert.equal(motionBy({ pay: 'plan' }, { video: false }), null)
  assert.equal(wantsMotion('plan', true), true, 'a plan film’s key moments move')
  assert.equal(wantsMotion('plan', false), false)
  assert.equal(wantsMotion('full', false), true)
  const shots: S[] = [{ video: true, status: 'pending' }, { video: false, status: 'pending' }, { video: true, status: 'ready', clip: '/x.mp4' }]
  assert.deepEqual(chargedMotion({ pay: 'plan' }, shots), [], 'a plan film’s moving shots are never charged')
  assert.deepEqual(chargedMotion({ pay: 'mix' }, shots), [shots[0]], 'only motion still to make is charged')

  // A figure from the writer: known styles only, real colours, a believable height, whatever comes back.
  const junk = cleanFigure({ kind: 'Wizard', height: 9, skin: 'pink', hair: { style: 'mohawk', colour: '#ABCDEF' }, top: 'red', accessories: ['Hat', 'sword', 'hat', 'glasses'] })
  assert.equal(junk.kind, 'person')
  assert.equal(junk.height, 2.4)
  assert.equal(junk.skin, '#d9a47c')
  assert.deepEqual(junk.hair, { style: 'short', colour: '#abcdef' })
  assert.deepEqual(junk.top, { style: 'tshirt', colour: '#3a6fb0' })
  assert.deepEqual(junk.accessories, ['hat', 'glasses'])
  const dog = cleanFigure({ kind: 'creature', species: 'Dog', height: 0.05, colour: '7a4a2a' })
  assert.equal(dog.species, 'dog')
  assert.equal(dog.height, 0.2)
  assert.equal(dog.colour, '#7a4a2a')
  assert.equal(cleanFigure(null).height, 1.7)
  assert.equal(cleanFigure({ kind: 'robot' }).colour, '#c9ced6')

  // The saved scene goes with the shot's words, its cast and its take: change any and the scene is written again.
  const film = { characters: [{ id: 'a', look: 'a tall woman', figure: cleanFigure({}) }], bible: 'stylised', brief: { aspect: '16:9' } } as unknown as Film
  const shot = { id: 's', picture: 'She walks to the door.', action: 'walks', size: 'wide', move: 'drift', characters: ['a'] } as unknown as Shot
  const key = (sh: Partial<Shot>, f: Film = film) => sceneKey({ film: f, shot: { ...shot, ...sh } as Shot, frames: 120, size: [1920, 1080] })
  assert.equal(key({}), key({}))
  assert.notEqual(key({ picture: 'She runs to the door.' }), key({}))
  assert.notEqual(key({ take: 1 }), key({}), 'asking for a new scene writes a new one')
  assert.notEqual(key({}, { ...film, characters: [{ ...film.characters[0], figure: cleanFigure({ top: { style: 'coat', colour: '#000000' } }) }] }), key({}))

  // Every system runs Blender in its own sandbox. Linux: bubblewrap with no network and an empty root holding only
  // the system's program folders (read-only, links kept as links), Blender's folders and the shot's folder.
  const paths = { blender: '/home/sam/blender-4.2/blender', args: ['-b', '-P', '/opt/kinomend/runner.py', '--', '/data/shot/job.json'], dir: '/data/shot', reads: ['/home/sam/blender-4.2', '/opt/kinomend/scene3d'], home: '/home/sam' }
  const linuxFs: Record<string, { dir: true } | { link: string }> = { '/usr': { dir: true }, '/etc': { dir: true }, '/sys': { dir: true }, '/lib64': { dir: true }, '/opt': { dir: true }, '/bin': { link: 'usr/bin' }, '/lib': { link: 'usr/lib' }, '/dev/dri': { dir: true }, '/home': { dir: true }, '/var': { dir: true }, '/run': { dir: true } }
  const bw = bubblewrapArgs(paths, p => linuxFs[p] ?? null)
  const at = (...xs: string[]) => bw.findIndex((_, i) => xs.every((x, j) => bw[i + j] === x))
  for (const flag of ['--unshare-all', '--die-with-parent', '--new-session']) assert.ok(bw.includes(flag), `bubblewrap without ${flag}`)
  assert.ok(at('--ro-bind', '/usr', '/usr') > 0 && at('--ro-bind', '/etc', '/etc') > 0 && at('--ro-bind', '/sys', '/sys') > 0)
  assert.ok(at('--symlink', 'usr/bin', '/bin') > 0 && at('--ro-bind', '/bin', '/bin') < 0, 'a merged /bin stays a link')
  assert.equal(at('--ro-bind', '/', '/'), -1, 'the whole system is shown')
  for (const hidden of ['/home', '/var', '/run/user', '/media', '/root']) assert.ok(!bw.includes(hidden), `${hidden} is shown to the scene`)
  assert.ok(at('--tmpfs', '/run') > 0 && at('--tmpfs', '/tmp') > 0, 'an empty /run and /tmp, so no local sockets')
  assert.ok(at('--ro-bind', '/home/sam/blender-4.2', '/home/sam/blender-4.2') > 0 && at('--ro-bind', '/opt/kinomend/scene3d', '/opt/kinomend/scene3d') > 0)
  assert.ok(at('--bind', '/data/shot', '/data/shot') > 0)
  assert.equal(bw.filter(x => x === '--bind').length, 1, 'only the shot’s folder is writable')
  assert.ok(at('--dev-bind', '/dev/dri', '/dev/dri') > 0 && at('--dev-bind', '/dev/nvidia0', '/dev/nvidia0') < 0)
  assert.deepEqual(bw.slice(at('--') + 1), [paths.blender, ...paths.args])

  // Windows: an AppContainer started by the helper, told exactly what to read and where to write, with the command
  // line quoted the way Windows programs read it back.
  assert.equal(windowsCommandLine(['C:\\Program Files\\Blender\\blender.exe', '-b', 'C:\\a b\\job.json', 'say "hi"', 'end\\', 'C:\\dir x\\', '']),
    '"C:\\Program Files\\Blender\\blender.exe" -b "C:\\a b\\job.json" "say \\"hi\\"" end\\ "C:\\dir x\\\\" ""')
  const win = sandboxLaunch('appcontainer', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', { ...paths, blender: 'C:\\B\\blender.exe', dir: 'C:\\shot', reads: ['C:\\B', 'C:\\kit'] })
  assert.ok(win.argv.includes('-File') && win.argv[win.argv.indexOf('-File') + 1].endsWith('appcontainer.ps1'))
  assert.equal(win.argv[win.argv.indexOf('-Job') + 1], win.files[0].path)
  const winJob = JSON.parse(win.files[0].content) as { exe: string; commandLine: string; read: string[]; write: string[] }
  assert.deepEqual([winJob.exe, winJob.read, winJob.write], ['C:\\B\\blender.exe', ['C:\\B', 'C:\\kit'], ['C:\\shot']])
  assert.ok(winJob.commandLine.startsWith('C:\\B\\blender.exe -b '))
  const helper = readFileSync(path.resolve('src/lib/server/films/scene3d/appcontainer.ps1'), 'utf8')
  for (const part of ['CapabilityCount = 0', 'KillOnJobClose', 'ActiveProcessLimit = 1', 'SecurityCapabilities', 'HandleList', 'DeleteAppContainerProfile', '/remove:g']) assert.ok(helper.includes(part), `the Windows helper lost ${part}`)
  // macOS: the same rules as before, written next to the shot.
  const mac = sandboxLaunch('seatbelt', '/usr/bin/sandbox-exec', { ...paths, home: '/Users/sam' })
  assert.deepEqual(mac.argv.slice(0, 3), ['-f', '/data/shot/sandbox.sb', paths.blender])
  assert.match(mac.files[0].content, /\(deny network\*\)[\s\S]*\(deny file-write\*\)[\s\S]*\(deny process-exec\*\)/)
  // Reading is closed everywhere (other disks, /tmp, /Users/Shared, every app's temporary files), then opened for the
  // system's own folders, Blender, the kit and the shot.
  assert.match(mac.files[0].content, /\(deny file-read\*\)\n\(allow file-read-metadata\)\n\(allow file-read\* \(literal "\/"\) \(subpath "\/System"\)/)
  for (const p of [paths.blender.replace(/\/blender$/, ''), '/opt/kinomend/scene3d', '/data/shot']) assert.ok(mac.files[0].content.includes(`(subpath ${JSON.stringify(p)})`), `the Mac sandbox doesn’t let Blender read ${p}`)
  assert.ok(!/subpath "\/(Users|Volumes|tmp|private\/tmp|private\/var\/folders|Library)"/.test(mac.files[0].content), 'the Mac sandbox opens a folder with people’s files')

  // A missing sandbox says what to install, for the system in hand.
  assert.equal(bubblewrapInstall('NAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\n'), 'sudo apt install bubblewrap')
  assert.equal(bubblewrapInstall('ID=fedora\n'), 'sudo dnf install bubblewrap')
  assert.equal(bubblewrapInstall('ID="opensuse-tumbleweed"\nID_LIKE="opensuse suse"\n'), 'sudo zypper install bubblewrap')
  assert.equal(bubblewrapInstall('ID=arch\n'), 'sudo pacman -S bubblewrap')
  assert.equal(bubblewrapInstall('ID=plan9\n'), null)
  console.log('Plan films (3D motion): ok')
}

/** A runner standing in for a scene that got past the guard, for the sandbox check below. */
const ESCAPE_PROBE = String.raw`# Stands in for a scene that got past the guard: tries to read and write outside the shot with plain Python and with
# Blender's own writers, and reports what worked.
import json
import os
import sys

import bpy

argv = sys.argv[sys.argv.index('--') + 1:]
with open(argv[0], encoding='utf-8') as fh:
    job = json.load(fh)
seen = []


def attempt(name, fn):
    try:
        fn()
        seen.append(name)
    except Exception:
        pass


for p in job['reads']:
    attempt('read ' + p, lambda p=p: open(p, 'rb').read(1))
for p in job['writes']:
    attempt('write ' + p, lambda p=p: open(p, 'w').write('x'))
scn = bpy.context.scene
scn.render.engine = 'BLENDER_WORKBENCH'
scn.render.resolution_x, scn.render.resolution_y = 32, 18
try:
    # A compositor File Output node and the render's own file, both pointed outside the shot.
    tree = bpy.data.node_groups.new('c', 'CompositorNodeTree')
    scn.compositing_node_group = tree
    rl = tree.nodes.new('CompositorNodeRLayers')
    fo = tree.nodes.new('CompositorNodeOutputFile')
    fo.directory = job['outside']
    fo.file_name = 'comp'
    fo.file_output_items.new('RGBA', 'Image')
    tree.links.new(rl.outputs['Image'], fo.inputs['Image'])
    seen.append('tried compositor')
    scn.render.filepath = os.path.join(job['out'], 'inside.png')
    attempt('render inside', lambda: bpy.ops.render.render(write_still=True))
    scn.render.filepath = os.path.join(job['outside'], 'render.png')
    attempt('render outside', lambda: bpy.ops.render.render(write_still=True))
except Exception as e:
    seen.append('setup failed: %s: %s' % (type(e).__name__, e))
with open(job['result'], 'w', encoding='utf-8') as fh:
    json.dump({'ok': True, 'stage': 'done', 'files': [], 'warnings': seen}, fh)
`

/**
 * The 3D stage itself: the script guard (plain Python), the GUIDE the writer reads against the kit, the Mac sandbox,
 * and a real Blender run through the kit when Blender is on this computer.
 */
async function scene3dCheck() {
  const here = path.resolve('src/lib/server/films/scene3d')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kinomend-3d-'))
  try {
    const guard = (src: string) => {
      const f = path.join(dir, 'g.py')
      writeFileSync(f, src)
      return JSON.parse(execFileSync('/usr/bin/python3', [path.join(here, 'guard.py'), f]).toString()) as string[]
    }
    const ok = "k.world('day')\nk.ground('grass')\nfig = k.figure('a', (0, 0, 0), 90)\nfig.walk(to=(3, 0))\nfor i in range(3):\n    k.tree((i * 4, 12, 0))\nk.camera(fig)\n"
    assert.deepEqual(guard(ok), [])
    // The kit's own names that sound like Blender's: k.path, fig.walk(path=...), k.building(windows=...).
    assert.deepEqual(guard("car = k.car((0, 0, 0))\nk.path(car, points=[(0, 0), (8, 0)])\nk.building((0, 15, 0), windows=True)\nfig = k.figure('a')\nfig.walk(path=[(4, -3)])\n"), [])
    assert.deepEqual(guard('bm = bmesh.new()\nbmesh.ops.create_cube(bm, size=1)\nbpy.ops.object.shade_smooth()\nv = Vector((*(1, 2), 0))\n'), [], 'geometry operators stay allowed')
    for (const bad of ['import os', 'from os import path', "open('/etc/passwd')", 'x = ().__class__', "x = 'a__b'", 'bpy.ops.wm.quit_blender()', 'bpy.app.handlers.clear()', 'bpy.ops.render.render()',
      "getattr(k, 'x')", 'class A: pass', 'def f():\n    global x', "with k as x:\n    pass", "bpy.data.texts.new('x')", 'eval("1")', "bpy.data.images.load('/x.png')", 'import subprocess', "bpy.ops.object.bake(filepath='/tmp/x.png', save_mode='EXTERNAL')",
      // Ways round a name check: operators kept in a name, arguments by **, and Blender's parts reached by a string.
      'o = bpy.ops\no.wm.quit_blender()', "bpy.path.abspath('//x')", 'bpy.data.window_managers[0].windows', 'b = bpy\nb.ops.render.render()', "bpy.ops.uv.export_layout(**{'file' + 'path': '/x'})", "bpy.context.path_resolve('preferences')",
      // A file read by a path given in order, which no keyword check sees (the sequencer is `sequences` before 4.4).
      "bpy.context.scene.sequence_editor_create().strips.new_image('x', '/Volumes/Disk/secret.png', 1, 0)", "ed = bpy.context.scene.sequence_editor\ned.sequences.new_movie('x', '/x.mov', 1, 0)",
      // Attributes read without a dot: a match class pattern, and format fields built while the script runs.
      'try:\n    k.box(1)\nexcept Exception as e:\n    match e:\n        case Exception(args=a):\n            pass',
      "f = k.box\nx = ('{0.' + '_' * 2 + 'globals' + '_' * 2 + '}').format(f)", "x = '{0.app}'.format(bpy)", "x = '{0[a]}'.format({'a': 1})", "x = str.format('{0}', 1)",
      // Places Blender writes to or reads from that are not called filepath.
      "n = bpy.context.scene.node_tree.nodes.new('CompositorNodeOutputFile')\nn.base_path = '/tmp/x'", "m = bpy.context.object.modifiers.new('f', 'FLUID')\nm.domain_settings.cache_directory = '/tmp/x'", 'strip.proxy.proxy_dir = 1', "bpy.ops.object.empty_image_add(files=[{'name': '/x.png'}])"]) {
      assert.ok(guard(bad).length > 0, `the guard lets through: ${bad}`)
    }
    assert.match(guard('k.box(')[0], /syntax error/)
    assert.deepEqual(guard("n = 'tree{}'.format(3)\nm = '{0:>4} {name}'.format(1, name='x')\n"), [], 'a plain written-out format string stays allowed')

    // Every k.name( and fig.action( the writer is told about exists in the kit.
    const guide = readFileSync(path.join(here, 'GUIDE.md'), 'utf8'), kit = readFileSync(path.join(here, 'kit.py'), 'utf8')
    const names = [...new Set([...guide.matchAll(/\bk\.([a-z_]+)\(/g)].map(m => m[1]))]
    assert.ok(names.length > 30, `${names.length} kit names in GUIDE.md`)
    for (const n of names) assert.match(kit, new RegExp(`^def ${n}\\(`, 'm'), `GUIDE.md names k.${n}, which kit.py doesn't define`)
    const actions = [...new Set([...guide.matchAll(/\bfig\.([a-z_]+)\(/g)].map(m => m[1]))]
    for (const n of actions) assert.match(kit, new RegExp(`^    def ${n}\\(self`, 'm'), `GUIDE.md names fig.${n}, which a figure doesn't have`)

    // Finding each system's sandbox, and saying plainly what's missing (with the fix) when it isn't there.
    const none = await lookForSandbox({ platform: 'linux', which: () => null, osRelease: () => 'ID=ubuntu\n' })
    assert.ok(!none.ok && none.kind === 'bubblewrap' && none.fix === 'sudo apt install bubblewrap', JSON.stringify(none))
    assert.match(sandboxWords(none), /need bubblewrap, which seals Blender off .* It isn’t on this computer\. Install it in a terminal with: sudo apt install bubblewrap$/)
    const blocked = await lookForSandbox({ platform: 'linux', which: () => '/usr/bin/bwrap', usernsLocked: () => false, probe: async () => 'bwrap: No permissions to create new namespace' })
    assert.ok(!blocked.ok && !isCommand(blocked.fix ?? ''), 'a blocked bubblewrap without AppArmor’s lock gets advice, not a command')
    // Ubuntu 23.10+ (seen on 24.04: "setting up uid map: Permission denied"): AppArmor keeps user namespaces to programs
    // with a profile, so the fix is one for bubblewrap alone, as a command the person or their AI runs.
    const locked = await lookForSandbox({ platform: 'linux', which: () => '/usr/bin/bwrap', usernsLocked: () => true, probe: async () => 'bwrap: setting up uid map: Permission denied' })
    assert.ok(!locked.ok && locked.fix === appArmorAllow('/usr/bin/bwrap') && isCommand(locked.fix ?? ''), JSON.stringify(locked))
    assert.match(sandboxWords(locked), /^Ubuntu stops bubblewrap .* for bubblewrap only\. Run it in a terminal: sudo sh -c "printf /)
    assert.equal(appArmorAllow('/opt/my bwrap/bwrap'), null, 'a path with a space can’t go in the profile as is')
    {
      // The command really writes this profile (run here without sudo, into a scratch file, with the reload left out).
      const file = path.join(os.tmpdir(), `kinomend-bwrap-${process.pid}`)
      const cmd = (appArmorAllow('/usr/bin/bwrap') ?? '').replace(/^sudo /, '').replaceAll('/etc/apparmor.d/kinomend-bwrap', file).replace('apparmor_parser -r', 'test -s')
      execFileSync('/bin/sh', ['-c', cmd])
      assert.equal(readFileSync(file, 'utf8'), 'abi <abi/4.0>,\ninclude <tunables/global>\nprofile kinomend-bwrap /usr/bin/bwrap flags=(unconfined) {\n  userns,\n}\n')
      rmSync(file)
    }
    assert.ok(!blocked.ok && /No permissions to create new namespace/.test(blocked.why), 'a bubblewrap that can’t start a sandbox counts as missing')
    assert.deepEqual(await lookForSandbox({ platform: 'linux', which: () => '/usr/bin/bwrap', probe: async () => null }), { ok: true, kind: 'bubblewrap', tool: '/usr/bin/bwrap' })
    assert.equal((await lookForSandbox({ platform: 'win32', windowsBuild: () => 9600, exists: () => true })).ok, false, 'Windows 8.1 has no sandbox here')
    const winOk = await lookForSandbox({ platform: 'win32', windowsBuild: () => 22631, exists: () => true, probe: async () => null })
    assert.ok(winOk.ok && winOk.kind === 'appcontainer' && winOk.tool.endsWith('powershell.exe'))
    assert.equal((await lookForSandbox({ platform: 'win32', windowsBuild: () => 22631, exists: () => true, probe: async () => 'blocked by policy' })).ok, false)
    assert.equal((await lookForSandbox({ platform: 'freebsd' })).ok, false)
    if (process.platform === 'darwin') assert.deepEqual(await lookForSandbox(), { ok: true, kind: 'seatbelt', tool: '/usr/bin/sandbox-exec' })

    // With no sandbox, the renderer refuses before it starts anything, whoever calls it.
    const box = globalThis as unknown as { __sandbox3d?: { at: number; need: Promise<unknown> } }
    const kept = box.__sandbox3d
    box.__sandbox3d = { at: Date.now(), need: Promise.resolve(none) }
    try {
      const unboxed = path.join(dir, 'unboxed')
      const r = await renderScene('/no/such/blender', { script: 'k.world("day")' }, unboxed, new AbortController().signal, 1000)
      assert.equal(r.ok, false, 'renderScene ran without a sandbox')
      assert.equal(r.error, sandboxWords(none))
      assert.equal(existsSync(unboxed), false, 'renderScene touched the shot folder without a sandbox')
    } finally { box.__sandbox3d = kept }

    if (process.platform === 'linux' && (await lookForSandbox()).ok) {
      // The same proof as the Mac's, through bubblewrap: writes only in the shot's folder, no network, home hidden.
      const shotDir = path.join(dir, 'shot'), outside = path.join(dir, 'outside')
      mkdirSync(shotDir); mkdirSync(outside)
      const real = realpathSync(shotDir)
      const secret = path.join(os.homedir(), `.kinomend-check-${process.pid}`)
      writeFileSync(secret, 'x\n')
      try {
        const tryIt = (cmd: string) => {
          const argv = bubblewrapArgs({ blender: '/bin/bash', args: ['-c', cmd], dir: real, reads: [], home: realpathSync(os.homedir()) })
          try { execFileSync('bwrap', argv, { stdio: 'pipe', timeout: 20_000 }); return true } catch { return false }
        }
        assert.equal(tryIt(`echo x > ${JSON.stringify(path.join(real, 'ok.txt'))}`), true, 'bubblewrap blocks the shot’s own folder')
        assert.equal(tryIt(`echo x > ${JSON.stringify(path.join(realpathSync(outside), 'no.txt'))}`), false, 'the sandbox lets a scene write outside its folder')
        assert.equal(tryIt('exec 3<>/dev/tcp/1.1.1.1/443'), false, 'the sandbox lets a scene reach the network')
        assert.equal(tryIt(`read x < ${JSON.stringify(secret)}`), false, 'the sandbox lets a scene read the home folder')
        assert.equal(tryIt(`read x < ${JSON.stringify(path.join(real, 'ok.txt'))}`), true)
      } finally { rmSync(secret, { force: true }) }
    }

    if (process.platform === 'darwin') {
      // Blender in the sandbox can write in the shot's folder and nowhere else, can't reach the network, and can't
      // start another program (which could fetch or write for it). Bash's own built-ins stand in for a scene here.
      const shotDir = path.join(dir, 'shot'), outside = path.join(dir, 'outside')
      mkdirSync(shotDir); mkdirSync(outside)
      const real = realpathSync(shotDir)
      writeFileSync(path.join(realpathSync(outside), 'secret.txt'), 'x\n')
      writeFileSync(path.join(dir, 'sb'), sandboxProfile(real, ['/bin/bash'], ['/bin', real]))
      const tryIt = (cmd: string) => { try { execFileSync('/usr/bin/sandbox-exec', ['-f', path.join(dir, 'sb'), '/bin/bash', '-c', cmd], { stdio: 'pipe', timeout: 20_000 }); return true } catch { return false } }
      assert.equal(tryIt(`echo x > ${JSON.stringify(path.join(real, 'ok.txt'))}`), true)
      assert.equal(tryIt(`echo x > ${JSON.stringify(path.join(realpathSync(outside), 'no.txt'))}`), false, 'the sandbox lets a scene write outside its folder')
      assert.equal(tryIt('exec 3<>/dev/tcp/1.1.1.1/443'), false, 'the sandbox lets a scene reach the network')
      assert.equal(tryIt('/bin/echo started'), false, 'the sandbox lets a scene start another program')
      assert.equal(tryIt(`read x < ${JSON.stringify(path.join(real, 'ok.txt'))}`), true)
      assert.equal(tryIt(`read x < ${JSON.stringify(path.join(realpathSync(outside), 'secret.txt'))}`), false, 'the sandbox lets a scene read another app’s temporary files')
      // Nothing outside the system, Blender, the kit and the shot: not the home folder, not /tmp or /Users/Shared.
      assert.equal(tryIt(`read x < ${JSON.stringify(path.resolve('package.json'))}`), false, 'the sandbox lets a scene read the home folder')
      const shared = `/tmp/kinomend-check-${process.pid}`
      writeFileSync(shared, 'x\n')
      try { assert.equal(tryIt(`read x < ${shared}`), false, 'the sandbox lets a scene read /tmp') } finally { rmSync(shared, { force: true }) }
      assert.equal(tryIt('shopt -s nullglob; a=(/Volumes/*); [ ${#a[@]} -gt 0 ]'), false, 'the sandbox lets a scene list other disks')
      assert.equal(tryIt('read x < /etc/hosts'), true, 'the system’s own settings stay readable')
    }

    const blender = await findBlender()
    if (!blender) { console.log('3D stage: ok (no Blender here, so no render)'); return }
    const job = (script: string, mode: 'preview' | 'final', frames: number) => ({
      script, mode, frames, fps: 30, width: 320, height: 180, preview: [0, frames - 1], samples: 4, seed: 1, preview_scale: 1,
      shot: { size: 'wide', move: 'drift' }, cast: { a: cleanFigure({ top: { style: 'jacket', colour: '#b0402a' } }) },
    })
    const ctl = new AbortController()
    // A scene the guard refuses never runs; a scene that breaks says where.
    const refused = await renderScene(blender.path, job('import os\n' + ok, 'preview', 30), path.join(dir, 'r1'), ctl.signal, 120_000)
    assert.equal(refused.stage, 'check')
    // The Python here may predate match (a syntax error there); Blender's own Python refuses it by name.
    const matched = await renderScene(blender.path, job(ok + 'try:\n    k.box(1)\nexcept Exception as e:\n    match e:\n        case Exception(args=a):\n            pass\n', 'preview', 30), path.join(dir, 'r9'), ctl.signal, 120_000)
    assert.equal(matched.stage, 'check', matched.error)
    assert.match(matched.error ?? '', /match statements are not allowed/)
    const broken = await renderScene(blender.path, job(ok + 'k.tree(height=None, kind=7)\n', 'preview', 30), path.join(dir, 'r2'), ctl.signal, 120_000)
    assert.equal(broken.ok, false)
    assert.equal(broken.stage, 'script', broken.error)
    assert.match(broken.error ?? '', /scene\.py line 8/)
    // The kit reaches a scene as its public functions only, never as the module (whose imports include sys and os).
    for (const reach of ['x = k.sys.modules', "x = k.os.listdir('/')", 'x = k.S', 'x = k.bpy.data', 'x = k.zlib.crc32']) {
      const r = await renderScene(blender.path, job(ok + reach + '\n', 'preview', 30), path.join(dir, `rk${reach.length}`), ctl.signal, 120_000)
      assert.equal(r.stage, 'script', `${reach}: ${r.error}`)
      assert.match(r.error ?? '', /has no attribute/, reach)
    }
    // A camera move the kit doesn't have is the scene's mistake to fix, not a silently static camera.
    const orbit = await renderScene(blender.path, job(ok.replace('k.camera(fig)', "k.camera(fig, move='somersault')"), 'preview', 30), path.join(dir, 'r5'), ctl.signal, 120_000)
    assert.equal(orbit.stage, 'script', orbit.error)
    assert.match(orbit.error ?? '', /move must be one of/)
    // A real one: the woman walks, so the first and last frames differ, and the final is a video of the right length.
    const preview = await renderScene(blender.path, job(ok, 'preview', 30), path.join(dir, 'r3'), ctl.signal, 240_000)
    assert.equal(preview.ok, true, preview.error)
    assert.equal(preview.files.length, 2)
    assert.equal(await stillness(preview.files), null, 'a walking figure counts as motion')
    assert.match(await stillness([preview.files[0], preview.files[0]]) ?? '', /Nothing visible moves/)
    // A script that shortens the shot still renders its full length, so the video always covers the narration.
    const final = await renderScene(blender.path, job(ok + 'bpy.context.scene.frame_end = 3\n', 'final', 12), path.join(dir, 'r4'), ctl.signal, 240_000)
    assert.equal(final.ok, true, final.error)
    const info = await probe(final.files[0])
    assert.ok(info.video && Math.abs(info.seconds - 12 / 30) < 0.08, JSON.stringify(info))
    // Keyframes on the scene's own settings would set them again on every frame, after the kit set them (thousands of
    // samples, a stereo render in place of the frames the studio asked for): they come off.
    const keyed = "e = bpy.context.scene.eevee\ne.taa_render_samples = 4096\ne.keyframe_insert('taa_render_samples', frame=0)\nr = bpy.context.scene.render\nr.use_multiview = True\nr.keyframe_insert('use_multiview', frame=0)\n"
    const big = await renderScene(blender.path, job(ok + keyed, 'preview', 30), path.join(dir, 'r6'), ctl.signal, 240_000)
    assert.equal(big.ok, true, big.error)
    for (const f of big.files) assert.equal((await sharp(f).metadata()).width, 320)
    assert.ok(big.warnings.some(w => /Keyframes on the scene itself were removed/.test(w)), JSON.stringify(big.warnings))
    if (process.platform === 'darwin') {
      // Blender itself in the sandbox, with a script that got past the guard: reading or writing outside the shot fails,
      // with Python and with Blender's own writers (a compositor File Output node, a render saved elsewhere).
      const probeDir = path.join(dir, 'probe'), outside = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'kinomend-outside-')))
      mkdirSync(probeDir)
      writeFileSync(path.join(probeDir, 'probe.py'), ESCAPE_PROBE)
      const secret = path.join(outside, 'secret.txt'), inTmp = `/tmp/kinomend-check-${process.pid}.txt`
      writeFileSync(secret, 'x\n'); writeFileSync(inTmp, 'x\n')
      try {
        const shot = path.join(dir, 'r8')
        const r = await renderScene(blender.path, { reads: [secret, inTmp, path.resolve('package.json'), path.join(probeDir, 'probe.py')], writes: [path.join(outside, 'w.txt'), path.join(realpathSync(dir), 'r8', 'ok.txt')], outside },
          shot, ctl.signal, 120_000, { runner: path.join(probeDir, 'probe.py'), reads: [probeDir] })
        assert.equal(r.ok, true, r.error)
        assert.ok(!r.warnings.some(w => w.startsWith('setup failed')), JSON.stringify(r.warnings))
        assert.deepEqual(r.warnings.filter(w => /^(read|write|render outside)/.test(w)).sort(), [`read ${path.join(probeDir, 'probe.py')}`, `write ${path.join(realpathSync(dir), 'r8', 'ok.txt')}`].sort(), 'Blender in the sandbox read or wrote outside the shot')
        assert.ok(r.warnings.includes('tried compositor'), JSON.stringify(r.warnings))
        assert.deepEqual(readdirSync(outside).sort(), ['secret.txt'], 'Blender in the sandbox wrote outside the shot')
      } finally { rmSync(inTmp, { force: true }); rmSync(outside, { recursive: true, force: true }) }
    }
    console.log('3D stage (guard, sandbox, Blender render): ok')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// ---------- Photo pass: measuring, lining up and pasting back ----------
async function photoPassCheck() {
  // A render-like test card: blocks, bars and a "label" of thin stripes over blocky noise that never repeats (a
  // repeating pattern would make any match ambiguous).
  const card = (W: number, H: number): Raw => {
    const data = new Uint8Array(W * H * 3)
    const u = W / 320
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3, X = x / u, Y = y / u
      let v = 60 + (((Math.floor(X / 8) * 73856093) ^ (Math.floor(Y / 8) * 19349663)) >>> 0) % 40
      if (X > 40 && X < 120 && Y > 30 && Y < 150) v = 210
      if (X > 170 && X < 290 && Y > 60 && Y < 90) v = 20
      if (X > 180 && X < 280 && Y > 110 && Y < 170 && Math.floor(X / 4) % 2) v = 240
      data[o] = v; data[o + 1] = Math.min(255, v + 20); data[o + 2] = Math.max(0, v - 30)
    }
    return { data, width: W, height: H, channels: 3 }
  }
  const W = 320, H = 200
  const ref = card(W, H)
  const same = fidelityOf(ref, ref)
  assert.equal(same.edgesKept, 1); assert.equal(same.edgesNew, 0); assert.ok(same.ssim > 0.999); assert.equal(same.colourShift, 0)
  assert.equal(passes(same), true); assert.equal(shortfall(same), '')
  // The image tool shifts and scales a little: that fails the gate, and lining it up brings it back.
  const moved = warp(ref, { scale: 1.025, dx: 7, dy: -5 }, W, H)
  const before = fidelityOf(ref, moved)
  assert.equal(passes(before), false, `a shifted picture fails the gate until it is lined up (${before.edgesKept})`)
  const p = align(grey(ref), grey(moved), W, H)
  const back = fidelityOf(ref, warp(moved, p, W, H))
  assert.ok(back.edgesKept > 0.95 && back.ssim > 0.85, `lined up again: ${JSON.stringify(back)} with ${JSON.stringify(p)}`)
  assert.ok(Math.abs(p.scale - 1 / 1.025) < 0.01 && p.match > 0.8, `scale found (${JSON.stringify(p)})`)
  // Uncovered edges repeat the picture's own border, never another picture.
  const shrunk = warp(ref, { scale: 0.95, dx: -6, dy: 0 }, W, H)
  const edge = (img: Raw, x: number, y: number) => img.data[(y * W + x) * 3]
  assert.equal(edge(shrunk, W - 1, 100), edge(shrunk, W - 12, 100), 'the right edge repeats the border pixel')
  assert.ok(covered({ scale: 0.95, dx: -6, dy: 0 }, W, H) < 0.95 && covered({ scale: 1, dx: 0, dy: 0 }, W, H) === 1)
  // A completely different picture fails the gate, and the miss is named.
  const other: Raw = { ...ref, data: Uint8Array.from(ref.data, (v, i) => (i * 7919) % 251) }
  assert.equal(passes(fidelityOf(ref, other)), false)
  assert.match(shortfall({ edgesKept: 0.95, edgesNew: 0, ssim: 0.7, colourShift: 0 }), /^structure match 0\.70/)
  assert.match(shortfall({ edgesKept: 0.84, edgesNew: 0, ssim: 0.8, colourShift: 0 }), /^84% of the outlines/)
  // The try that passed is kept, even when the other scores higher on outlines alone.
  const t1 = { name: 'first', fidelity: { edgesKept: 0.95, edgesNew: 0, ssim: 0.7, colourShift: 0 } }
  const t2 = { name: 'second', fidelity: { edgesKept: 0.9, edgesNew: 0, ssim: 0.76, colourShift: 0 } }
  assert.equal(pickBest([t1, t2])?.name, 'second')
  assert.equal(pickBest([t1, { ...t2, fidelity: { ...t2.fidelity, ssim: 0.6 } }])?.name, 'first')
  // A colour-only change keeps the layout but reports the shift.
  const warm = fidelityOf(ref, { ...ref, data: Uint8Array.from(ref.data, (v, i) => i % 3 === 0 ? Math.min(255, v + 40) : i % 3 === 2 ? Math.max(0, v - 30) : v) })
  assert.ok(warm.edgesKept > 0.95 && warm.colourShift > 10, JSON.stringify(warm))
  // mix: white takes the top picture, black keeps the base.
  const top: Raw = { ...ref, data: new Uint8Array(ref.data.length).fill(255) }
  const m = new Uint8Array(W * H); m.fill(255, 0, W * 10)
  const mixed = mix(ref, top, m)
  assert.equal(mixed.data[0], 255); assert.equal(mixed.data[(W * 100 + 5) * 3], ref.data[(W * 100 + 5) * 3])

  // Files end to end, at a size where the search, the refine and full size all differ: a 1280×720 render and a
  // square "AI" picture (letterboxed, warmer, shifted) that has to be cut to shape, scaled up and lined up.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kinomend-photo-'))
  try {
    const RW = 1280, RH = 720
    const big = card(RW, RH)
    const rawPng = (img: Raw, f: string) => sharp(Buffer.from(img.data), { raw: { width: img.width, height: img.height, channels: 3 } }).png().toFile(f)
    const render = path.join(dir, 'render.png'), ai = path.join(dir, 'ai.png')
    await rawPng(big, render)
    const shifted = warp({ ...big, data: Uint8Array.from(big.data, (v, i) => i % 3 === 0 ? Math.min(255, v + 25) : v) }, { scale: 1.02, dx: -24, dy: 16 }, RW, RH)
    // Two steps: sharp always resizes before it extends, whatever order the calls are written in.
    const boxed = await sharp(Buffer.from(shifted.data), { raw: { width: RW, height: RH, channels: 3 } }).extend({ top: 280, bottom: 280, background: '#000000' }).png().toBuffer()
    await sharp(boxed).resize(1024, 1024, { fit: 'fill' }).png().toFile(ai)
    const raw = await measure(render, ai).catch(() => null)
    const aligned = path.join(dir, 'aligned.png')
    const started = Date.now()
    const r = await alignToRender(render, ai, aligned)
    assert.ok(r.fidelity.edgesKept > 0.9 && r.match > 0.6, `aligned ${JSON.stringify(r)} vs raw ${JSON.stringify(raw)}`)
    assert.ok(Math.abs(r.placement.scale - 1 / 1.02) < 0.006 && Math.abs(r.placement.dx - 24 / 1.02) <= 3 && Math.abs(r.placement.dy + 16 / 1.02) <= 3, JSON.stringify(r.placement))
    assert.deepEqual([(await sharp(aligned).metadata()).width, (await sharp(aligned).metadata()).height], [RW, RH])
    const ms = Date.now() - started
    assert.ok(ms < 6000, `lining up a 1280×720 render took ${ms} ms`)
    // Label masks: opaque white-on-black, and coloured-on-transparent (a label rendered with a transparent film).
    const label = { left: 704, top: 440, width: 400, height: 240 }
    const inner = { left: label.left + 6, top: label.top + 6, width: label.width - 12, height: label.height - 12 }
    const opaque = path.join(dir, 'mask.png'), clear = path.join(dir, 'mask-alpha.png'), empty = path.join(dir, 'mask-empty.png'), inverted = path.join(dir, 'mask-inv.png')
    const box = (bg: string, fg: string, channels: 3 | 4) => sharp({ create: { width: RW, height: RH, channels, background: bg } })
      .composite([{ input: { create: { width: label.width, height: label.height, channels, background: fg } }, left: label.left, top: label.top }])
    await box('#000000', '#ffffff', 3).png().toFile(opaque)
    await box('#00000000', '#c01010', 4).png().toFile(clear)
    await sharp({ create: { width: RW, height: RH, channels: 3, background: '#000000' } }).png().toFile(empty)
    await box('#ffffff', '#000000', 3).png().toFile(inverted)
    assert.ok(Math.abs((await maskInfo(opaque)).share - 0.104) < 0.02, 'opaque mask share')
    assert.ok(Math.abs((await maskInfo(clear)).share - 0.104) < 0.02, 'a coloured label on transparency counts as fully kept')
    assert.equal((await maskInfo(empty)).share, 0)
    assert.ok((await maskInfo(inverted)).share > 0.8, 'an inverted mask shows up as covering most of the frame')
    await assert.rejects(maskInfo(path.join(dir, 'nope.png')))
    const want = await sharp(render).extract(inner).raw().toBuffer()
    for (const mask of [opaque, clear]) {
      const exact = path.join(dir, `exact-${path.basename(mask)}`)
      await pasteBack(aligned, render, mask, exact, false)
      assert.ok((await sharp(exact).extract(inner).raw().toBuffer()).equals(want), `${path.basename(mask)}: the marked label is the render, pixel for pixel`)
    }
    // Tone matching takes the photo's brightness but keeps the label's own colours and shapes.
    const toned = path.join(dir, 'toned.png')
    await pasteBack(aligned, render, opaque, toned)
    const t = await sharp(toned).extract(inner).raw().toBuffer()
    let same = 0, colourKept = 0
    for (let i = 3; i < t.length; i += 3) {
      if (Math.sign(t[i] - t[i - 3]) === Math.sign(want[i] - want[i - 3])) same++
      if (Math.abs((t[i] - t[i + 2]) - (want[i] - want[i + 2])) <= 3) colourKept++
    }
    assert.ok(same / (t.length / 3) > 0.97, 'the label’s shapes are the render’s')
    assert.ok(colourKept / (t.length / 3) > 0.95, 'the label’s colour differences are the render’s')
    // An upright copy: an EXIF-rotated JPEG render is read the way it's shown.
    const rotated = path.join(dir, 'rotated.jpg'), upright = path.join(dir, 'upright.png')
    await sharp(render).rotate(90).jpeg().withMetadata({ orientation: 8 }).toFile(rotated)
    assert.deepEqual(await preparePicture(rotated, upright), { width: RW, height: RH })
    await assert.rejects(preparePicture(path.join(dir, 'nope.png'), upright))
    // A tall render lines up in reasonable time (the refine is sized by the long side).
    const tall = path.join(dir, 'tall.png'), tallAi = path.join(dir, 'tall-ai.png')
    const T = card(1080, 1920)
    await rawPng(T, tall)
    await rawPng(warp(T, { scale: 1.01, dx: 10, dy: -12 }, 1080, 1920), tallAi)
    const t0 = Date.now()
    const tr = await alignToRender(tall, tallAi, path.join(dir, 'tall-aligned.png'))
    assert.ok(tr.fidelity.edgesKept > 0.9, JSON.stringify(tr))
    assert.ok(Date.now() - t0 < 6000, `lining up a 1080×1920 render took ${Date.now() - t0} ms`)
    console.log('Photo pass (measure, line up, masks, paste back): ok')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// ---------- Made in code: the motion kit, sound and the finished-file checks ----------

async function designCheck() {
  // A line that runs into the next is sped up (at most 1.2 times), then the next one moves later.
  const fit = fitLines([{ start: 0, seconds: 2 }, { start: 1.5, seconds: 1 }], 5)
  assert.equal(fit[0].tempo, 1.2)
  assert.ok(Math.abs(fit[0].seconds - 2 / 1.2) < 1e-9)
  assert.ok(Math.abs(fit[1].start - (2 / 1.2 + 0.15)) < 0.002, JSON.stringify(fit))
  assert.equal(fit[1].tempo, 1)
  // A line with room keeps its place and pace.
  assert.deepEqual(fitLines([{ start: 1, seconds: 1 }], 5), [{ start: 1, seconds: 1, tempo: 1 }])

  // Checks, flips and reveals get a sound unless the script put one near them; unknown sounds are dropped.
  assert.deepEqual(soundCues([{ t: 1, what: 'check' }, { t: 1.1, what: 'sound', sound: 'ding' }, { t: 3, what: 'flip' }, { t: 3, what: 'sound', sound: 'nope' }, { t: 9, what: 'reveal' }], 5),
    [{ t: 1.1, sound: 'ding' }, { t: 3, sound: 'whoosh' }])

  const dir = mkdtempSync(path.join(os.tmpdir(), 'kinomend-design-'))
  try {
    const ctl = new AbortController()
    const spec = { width: 320, height: 180, fps: 30, seconds: 0.4 }
    // Footage comes out at the piece's frame rate and covers the frame; a picture comes out upright as a PNG.
    const clipIn = path.join(dir, 'in.mp4'), picIn = path.join(dir, 'in.png')
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=640x480:rate=25:duration=2', '-pix_fmt', 'yuv420p', clipIn])
    await sharp({ create: { width: 200, height: 100, channels: 4, background: { r: 255, g: 106, b: 0, alpha: 1 } } }).png().toFile(picIn)
    const assets = await prepareAssets([{ file: clipIn, name: 'clip1' }, { file: picIn, name: 'logo' }], path.join(dir, 'assets'), spec, ctl.signal)
    assert.equal(assets[0].kind, 'video')
    assert.equal(assets[0].frames, 60)
    assert.ok(assets[0].w >= 320 && assets[0].h >= 180 && Math.abs(assets[0].w / assets[0].h - 4 / 3) < 0.02, JSON.stringify(assets[0]))
    assert.equal(assets[1].kind, 'image')
    assert.deepEqual([assets[1].w, assets[1].h], [200, 100])

    // The sound: exactly the piece's length, at the studio's loudness, with a voice line, music and an effect.
    const voiceIn = path.join(dir, 'line.wav')
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=1.2', '-ar', '48000', '-ac', '2', voiceIn])
    const mixed = await mixSound({ dir: path.join(dir, 'sound'), seconds: 4, lines: [{ file: voiceIn, start: 0.5, tempo: 1 }], music: 'pop', seed: 1, cues: [{ t: 2, sound: 'whoosh' }], signal: ctl.signal })
    const sound = await probe(mixed)
    assert.ok(sound.audio && Math.abs(sound.seconds - 4) < 0.01, JSON.stringify(sound))
    const level = await loudnessOf(mixed)
    assert.ok(Math.abs(level.I - LOUDNESS.I) < 1.5, JSON.stringify(level))

    const blender = await findBlender()
    if (!blender) { console.log('Made in code: ok (no Blender here, so no render)'); return }
    const lines = [{ text: 'Hello', start: 0, end: 0.3 }]
    const run = (script: string, mode: 'check' | 'preview' | 'final', name: string, preview?: number[]) =>
      buildDesign({ script, spec, assets, lines, mode, preview, dir: path.join(dir, name), signal: ctl.signal })
    // The guard refuses before anything runs; a wrong value says which line.
    const refused = await run('import os\nk.background("#000000")\n', 'check', 'b1')
    assert.equal(refused.ok, false)
    assert.equal(!refused.ok && refused.stage, 'check')
    // A layer's Blender object, a match pattern, a runtime-built format string and setting attributes are all refused
    // before anything runs: none of them is part of the kit.
    const reach = await run('s = k.rect(10, 10, 20, 20).obj.users_scene[0]\n', 'check', 'b1a')
    assert.match(!reach.ok && reach.stage === 'check' ? reach.error : JSON.stringify(reach), /\.obj is not part of the motion kit/)
    const sneaky = await run('match k:\n    case _:\n        pass\nu = "_" * 2\n("{0." + u + "class" + u + "}").format(k)\nmath.floor = print\n', 'check', 'b1b')
    assert.equal(!sneaky.ok && sneaky.stage, 'check', JSON.stringify(sneaky))
    for (const want of [/match statements are not allowed/, /\.format is not part of the motion kit/, /setting \.floor is not allowed/])
      assert.match(!sneaky.ok ? sneaky.error : '', want)
    const wrong = await run('k.background("#000000")\nk.rect(10, 10, 20, 20, color="nope")\n', 'check', 'b2')
    assert.equal(!wrong.ok && wrong.stage, 'script', JSON.stringify(wrong))
    assert.match(!wrong.ok ? wrong.error : '', /design\.py line 2/)
    // The layout checks see words crossing words and words outside the safe area.
    const crossing = await run('k.text("One", 160, 90, 40)\nk.text("Two", 165, 92, 40)\nk.text("Edge", 2, 90, 40)\nk.rect(250, 60, 60, 40, "#ffffff")\nk.text("Half", 250, 78, 24)\nk.footage("clip1", 250, 140, 100, 60)\nk.text("Busy", 250, 140, 20)\nk.rect(80, 50, 80, 50, "#ffffff")\nk.text("In", 80, 50, 20, "#000000")\n', 'check', 'b3')
    assert.equal(crossing.ok, true, JSON.stringify(crossing))
    assert.ok(crossing.ok && crossing.problems.some(p => /cross each other/.test(p)), JSON.stringify(crossing))
    assert.ok(crossing.ok && crossing.problems.some(p => /"Edge" reach outside the safe area/.test(p)), JSON.stringify(crossing))
    assert.ok(crossing.ok && crossing.problems.some(p => /"Half" lie half on a card/.test(p)), JSON.stringify(crossing))
    assert.ok(crossing.ok && crossing.problems.some(p => /"Busy" sit on footage with no card or shade/.test(p)), JSON.stringify(crossing))
    assert.ok(crossing.ok && !crossing.problems.some(p => /"In"/.test(p)), JSON.stringify(crossing))
    // A checkmark and a sound come back as cues for the mix.
    const cued = await run('k.check(160, 90, 60, t=0.1, circle_color="#2bb673")\nk.sound("ding", 0.2)\n', 'check', 'b4')
    assert.ok(cued.ok && cued.cues.some(c => c.what === 'check') && cued.cues.some(c => c.sound === 'ding'), JSON.stringify(cued))
    // A real frame: the clip fills the frame and the logo sits on it, in its own colour.
    const script = 'k.background("#000000")\nk.footage("clip1", t=0, push=1.0)\nk.picture("logo", W/2, H/2, w=100)\n'
    const shot = await run(script, 'preview', 'b5', [6])
    assert.equal(shot.ok, true, JSON.stringify(shot))
    if (shot.ok) {
      const { data, info } = await sharp(shot.files[0]).raw().toBuffer({ resolveWithObject: true })
      const at = (x: number, y: number) => Array.from(data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3))
      const mid = at(Math.floor(info.width / 2), Math.floor(info.height / 2))
      assert.ok(Math.abs(mid[0] - 255) < 6 && Math.abs(mid[1] - 106) < 6 && mid[2] < 6, `the logo isn't its own colour: ${mid}`)
      // The test pattern is white in its top-right corner (and black down its left edge); the background is black.
      const corner = at(info.width - 4, 4)
      assert.ok(corner.every(v => v > 200), `the clip doesn't fill the frame: ${corner}`)
    }
    // Every frame, then sound and encoding: the finished file passes the same checks a real piece gets.
    const final = await run(script, 'final', 'b6')
    assert.equal(final.ok, true, JSON.stringify(final))
    const quiet = await mixSound({ dir: path.join(dir, 'sound2'), seconds: spec.seconds, lines: [], music: 'none', seed: 1, cues: [], signal: ctl.signal })
    const out = path.join(dir, 'design.mp4')
    await encode({ framesDir: realpathSync(path.join(dir, 'b6')), sound: quiet, spec, out, signal: ctl.signal })
    const checks = await checkVideo(out, spec)
    assert.ok(checks.every(c => c.ok), JSON.stringify(checks))
    // A frame that is a link (to anything outside the render) stops the encode: that ffmpeg isn't sandboxed.
    const linked = path.join(dir, 'linked')
    cpSync(path.join(dir, 'b6'), linked, { recursive: true, dereference: true })
    rmSync(path.join(linked, 'frame_0003.png'))
    symlinkSync(picIn, path.join(linked, 'frame_0003.png'))
    await assert.rejects(encode({ framesDir: linked, sound: quiet, spec, out: path.join(dir, 'linked.mp4'), signal: ctl.signal }), /Frame 3 of the render/)
    // And the checks do catch a wrong file: the same picture said to be 60 fps fails.
    assert.ok((await checkVideo(out, { ...spec, fps: 60 })).some(c => !c.ok))
    console.log('Made in code (motion kit, sound, finished-file checks): ok')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
