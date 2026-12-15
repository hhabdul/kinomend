import 'server-only'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { clipLength, laneLength, projectLength, type Project } from '../editor/model'
import { backdropBlur, contentRect, BACKDROP_DIM, type Key, type Piece } from '../editor/pieces'
import { trackEnd, trackLength } from '../editor/sound'
import { mediaFile } from './store'

/**
 * Builds the ffmpeg command that renders a project: the main lane (clips back to back, on the
 * background colour), then every piece from the back to the front, each drawn exactly as the preview
 * draws it: the picture placed in its box, the shape and soft edges, the border, the motion, and how it
 * mixes with what's behind it. Sound from the main lane and from pieces is mixed together at the
 * project's level, then the music lane goes under it: trimmed, faded, placed, and (for tracks that duck)
 * pressed down while the video's own sound plays.
 */
const run = promisify(execFile)
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status })
const n6 = (n: number) => (Math.round(n * 1e6) / 1e6).toString()

async function fileOf(url: string, title: string) {
  const file = await mediaFile(url.replace(/^\/api\/media\//, '').split('/').map(decodeURIComponent))
  if (!file) throw fail(`“${title}” isn’t in the library any more. Remove it from the project first.`, 404)
  return file
}

/** ffmpeg colour from #rrggbb. */
const col = (hex: string | undefined) => `0x${(hex ?? '#000000').replace('#', '')}`

export async function renderGraph(p: Project, dir: string): Promise<{ args: string[]; graph: string[] }> {
  const total = projectLength(p)
  const lane = laneLength(p)
  const { width: W, height: H, fps } = p.canvas
  const bg = col(p.background)
  const T = n6(total)
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-nostats', '-progress', 'pipe:1']
  const graph: string[] = []
  let input = 0
  const work = path.join(dir, 'work')
  await fs.mkdir(work, { recursive: true })

  // ---- The main lane, padded with the background to the full length ----
  if (p.clips.length) {
    const labels: string[] = []
    for (const [i, c] of p.clips.entries()) {
      const file = await fileOf(c.source.url, c.source.title)
      const len = n6(clipLength(c))
      if (c.source.kind === 'image') args.push('-loop', '1', '-framerate', String(fps), '-t', len, '-i', file)
      // A quarter frame early, so the frame exactly at `in` is kept and the one before isn't.
      else args.push('-ss', n6(Math.max(0, c.in - 0.25 / c.source.fps)), '-t', len, '-i', file)
      graph.push(`[${input}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:${bg},setsar=1,fps=${fps},format=yuv420p,trim=duration=${len},setpts=PTS-STARTPTS[cv${i}]`)
      graph.push(c.source.hasAudio
        ? `[${input}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=${len},atrim=0:${len},asetpts=PTS-STARTPTS[ca${i}]`
        : `anullsrc=r=48000:cl=stereo,atrim=0:${len},aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[ca${i}]`)
      labels.push(`[cv${i}][ca${i}]`)
      input++
    }
    graph.push(`${labels.join('')}concat=n=${p.clips.length}:v=1:a=1[lv][la]`)
    const rest = total - lane
    graph.push(rest > 1e-3 ? `[lv]tpad=stop_mode=add:stop_duration=${n6(rest)}:color=${bg}[b0]` : '[lv]null[b0]')
    graph.push(`[la]apad=whole_dur=${T},atrim=0:${T}[a0]`)
  } else {
    graph.push(`color=c=${bg}:s=${W}x${H}:r=${fps}:d=${T},format=yuv420p,setsar=1[b0]`)
    graph.push(`anullsrc=r=48000:cl=stereo,atrim=0:${T},aformat=sample_fmts=fltp:channel_layouts=stereo[a0]`)
  }

  // ---- Pieces, back to front ----
  let base = 'b0'
  const sounds = ['a0']
  for (const [i, k] of (p.pieces ?? []).entries()) {
    if (k.hidden || k.start >= total) continue
    const file = await fileOf(k.source.url, k.source.title)
    const len = n6(k.length)
    const video = k.source.kind === 'video'
    if (!video) args.push('-loop', '1', '-framerate', String(fps), '-t', len, '-i', file)
    else if (!k.loop) args.push('-ss', n6(Math.max(0, k.in - 0.25 / k.source.fps)), '-t', len, '-i', file)
    else {
      // A loop of the whole file loops the file itself; a loop of part of it is cut out first.
      const whole = k.in < 0.01 && k.out > k.source.duration - 0.01
      const loopFile = whole ? file : await cutSpan(file, k.in, k.out, path.join(work, `loop-${i}.mp4`))
      args.push('-stream_loop', '-1', '-t', len, '-i', loopFile)
    }
    const src = input++
    const { w, h } = k.box
    const c = contentRect(k)
    const cw = Math.max(2, Math.round(c.w))
    const ch = Math.max(2, Math.round(c.h))
    const L = `p${i}`
    // The picture in its box: scaled, then placed on a clear box (anything outside the box is cut off).
    if (k.backdrop && k.fit === 'fit') {
      // Shown whole over a blurred, darker copy of itself that covers the box (a little larger, so the blur has no soft rim).
      const sig = backdropBlur(k.box)
      graph.push(`[${src}:v]fps=${fps},trim=duration=${len},setpts=PTS-STARTPTS,format=rgba,setsar=1,split[${L}s1][${L}s2]`,
        `[${L}s1]scale=${cw}:${ch}:flags=lanczos[${L}c]`,
        `[${L}s2]scale=${Math.round(w * 1.1)}:${Math.round(h * 1.1)}:force_original_aspect_ratio=increase:flags=bicubic,crop=${w}:${h},gblur=sigma=${sig},colorchannelmixer=rr=${BACKDROP_DIM}:gg=${BACKDROP_DIM}:bb=${BACKDROP_DIM}[${L}e]`)
    } else {
      graph.push(`[${src}:v]fps=${fps},trim=duration=${len},setpts=PTS-STARTPTS,format=rgba,scale=${cw}:${ch}:flags=lanczos,setsar=1[${L}c]`)
      graph.push(`color=c=black@0:s=${w}x${h}:r=${fps}:d=${len},format=rgba[${L}e]`)
    }
    graph.push(`[${L}e][${L}c]overlay=x=${Math.round(c.x)}:y=${Math.round(c.y)}:format=auto:shortest=1[${L}b]`)
    let cur = `${L}b`
    // The border, drawn inside the box, before the shape so its corners are rounded and softened too.
    if (k.border.width > 0) {
      const ring = await shapeImage(k, path.join(work, `ring-${i}.png`), 'ring')
      args.push('-loop', '1', '-framerate', String(fps), '-t', len, '-i', ring)
      graph.push(`[${input}:v]format=rgba,setpts=PTS-STARTPTS[${L}rg]`, `[${cur}][${L}rg]overlay=format=auto:shortest=1[${L}r]`)
      input++
      cur = `${L}r`
    }
    // Shape and soft edges: the piece's own transparency times the mask.
    if (needsMask(k)) {
      const mask = await shapeImage(k, path.join(work, `mask-${i}.png`), 'mask')
      args.push('-loop', '1', '-framerate', String(fps), '-t', len, '-i', mask)
      graph.push(`[${input}:v]format=gray,setpts=PTS-STARTPTS[${L}mk]`, `[${cur}]split[${L}s1][${L}s2]`, `[${L}s2]alphaextract[${L}al]`,
        `[${L}al][${L}mk]blend=all_mode=multiply:shortest=1[${L}am]`, `[${L}s1][${L}am]alphamerge[${L}m]`)
      input++
      cur = `${L}m`
    }
    // A soft shadow under the shape: the piece's own outline, coloured, blurred and offset (CSS drop-shadow).
    let bw = w
    let bh = h
    const sh = k.shadow
    if (sh && sh.opacity > 0) {
      const m = Math.ceil(sh.blur * 1.5 + Math.max(Math.abs(sh.x), Math.abs(sh.y))) + 2
      bw = w + 2 * m
      bh = h + 2 * m
      const [r, g, b] = [1, 3, 5].map(n => parseInt(sh.color.slice(n, n + 2), 16))
      graph.push(`[${cur}]pad=${bw}:${bh}:${m}:${m}:color=black@0,split[${L}h1][${L}h2]`,
        `[${L}h2]lutrgb=r=${r}:g=${g}:b=${b},colorchannelmixer=aa=${sh.opacity}${sh.blur > 0 ? `,gblur=sigma=${n6(sh.blur / 2)}` : ''}[${L}hs]`,
        `color=c=black@0:s=${bw}x${bh}:r=${fps}:d=${len},format=rgba[${L}hc]`,
        `[${L}hc][${L}hs]overlay=x=${Math.round(sh.x)}:y=${Math.round(sh.y)}:format=auto:shortest=1[${L}hb]`,
        `[${L}hb][${L}h1]overlay=format=auto:shortest=1[${L}hd]`)
      cur = `${L}hd`
    }
    // Into timeline time.
    const start = n6(k.start)
    graph.push(`[${cur}]setpts=PTS-STARTPTS+${start}/TB[${L}t]`)
    cur = `${L}t`

    // Motion: size, turn and fade (fixed values when it doesn't move), then where it goes.
    const keys = k.keys?.length ? k.keys : null
    const at = (prop: Exclude<keyof Key, 't' | 'ease'>, v: string, fixed: number) => keys ? expr(keys, prop, `(${v}-${start})`) : String(fixed)
    const scales = keys ? keys.map(x => x.scale) : [1]
    const rots = keys ? keys.map(x => x.rotation) : [k.rotation]
    const ops = keys ? keys.map(x => x.opacity) : [k.opacity]
    const sizeMoves = scales.some(x => Math.abs(x - 1) > 1e-6)
    const turns = rots.some(x => Math.abs(x) > 1e-6)
    const fades = ops.some(x => x < 1 - 1e-6)
    let D = { w: bw, h: bh }
    if (sizeMoves || turns) {
      const maxS = Math.max(...scales, 1)
      const side = Math.ceil(Math.hypot(bw, bh) * maxS) + 4
      D = { w: side, h: side }
      const chain: string[] = []
      if (sizeMoves) chain.push(`scale=w='max(2,round(${bw}*(${at('scale', 't', 1)})))':h='max(2,round(${bh}*(${at('scale', 't', 1)})))':eval=frame:flags=bicubic`)
      chain.push(`pad=w=${side}:h=${side}:x='(ow-iw)/2':y='(oh-ih)/2':color=black@0:eval=frame`)
      if (turns) chain.push(`rotate=a='(${at('rotation', 't', k.rotation)})*PI/180':ow=${side}:oh=${side}:c=none`)
      graph.push(`[${cur}]${chain.join(',')}[${L}x]`)
      cur = `${L}x`
    }
    if (fades) {
      graph.push(keys && new Set(ops).size > 1
        ? `[${cur}]geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${at('opacity', 'T', k.opacity)})'[${L}o]`
        : `[${cur}]colorchannelmixer=aa=${ops[0]}[${L}o]`)
      cur = `${L}o`
    }
    const x = `${k.box.x + w / 2}+(${at('dx', 't', 0)})-${D.w / 2}`
    const y = `${k.box.y + h / 2}+(${at('dy', 't', 0)})-${D.h / 2}`
    const when = `between(t,${start},${n6(k.start + k.length - 1e-4)})`
    const next = `b${i + 1}`
    if (k.blend === 'normal') {
      graph.push(`[${base}][${cur}]overlay=x='${x}':y='${y}':eval=frame:eof_action=pass:format=auto:enable='${when}'[${next}]`)
    } else {
      // Mixed: the piece on a clear frame, blended with what's behind, kept only where the piece is.
      const mode = k.blend === 'add' ? 'addition' : k.blend
      graph.push(`color=c=black@0:s=${W}x${H}:r=${fps}:d=${T},format=rgba[${L}cl]`,
        `[${L}cl][${cur}]overlay=x='${x}':y='${y}':eval=frame:eof_action=pass:format=auto:enable='${when}'[${L}ly]`,
        `[${base}]format=gbrp,split[${L}b1][${L}b2]`, `[${L}ly]split[${L}l1][${L}l2]`, `[${L}l1]format=gbrp[${L}lg]`, `[${L}l2]alphaextract[${L}la]`,
        `[${L}b1][${L}lg]blend=all_mode=${mode}[${L}bl]`, `[${L}bl]format=rgba[${L}br]`, `[${L}br][${L}la]alphamerge[${L}ba]`,
        `[${L}b2][${L}ba]overlay=format=gbrp,format=yuv420p[${next}]`)
    }
    base = next
    // Its sound, from when it appears.
    if (video && k.source.hasAudio && k.volume > 0) {
      graph.push(`[${src}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${len},asetpts=PTS-STARTPTS,volume=${k.volume},adelay=${Math.round(k.start * 1000)}:all=1[${L}a]`)
      sounds.push(`${L}a`)
    }
  }
  graph.push(`[${base}]format=yuv420p,trim=duration=${T}[v]`)

  // ---- Sound: the video's own sound at its level, the music lane under it ----
  const own = sounds.length > 1 ? `${sounds.map(x => `[${x}]`).join('')}amix=inputs=${sounds.length}:duration=first:normalize=0,atrim=0:${T}` : '[a0]anull'
  const clipVolume = p.sound?.clipVolume ?? 1
  const tracks = (p.sound?.tracks ?? []).filter(t => t.volume > 0 && t.start < total - 1e-3)
  if (!tracks.length) {
    graph.push(`${own}${clipVolume !== 1 ? `,volume=${n6(clipVolume)}` : ''}[a]`)
    return { args, graph }
  }
  graph.push(`${own},volume=${n6(clipVolume)}[own]`)
  const ducked: string[] = []
  const plain: string[] = []
  const voices: string[] = []
  for (const [i, t] of tracks.entries()) {
    const file = await fileOf(t.source.url, t.source.title)
    const len = Math.min(trackLength(t), total - t.start)
    // Music cut off by the end of the video fades out rather than stopping dead.
    const cut = trackEnd(t) > total + 1e-3
    const fadeIn = Math.min(t.fadeIn, len / 2)
    const fadeOut = Math.min(len / 2, cut ? Math.max(t.fadeOut, 1) : t.fadeOut)
    args.push('-ss', n6(t.in), '-t', n6(len), '-i', file)
    const chain = [`[${input}:a]aresample=48000`, 'aformat=sample_fmts=fltp:channel_layouts=stereo', `atrim=0:${n6(len)}`, 'asetpts=PTS-STARTPTS', `volume=${n6(t.volume)}`]
    if (fadeIn > 0) chain.push(`afade=t=in:st=0:d=${n6(fadeIn)}`)
    if (fadeOut > 0) chain.push(`afade=t=out:st=${n6(len - fadeOut)}:d=${n6(fadeOut)}`)
    chain.push(`adelay=${Math.round(t.start * 1000)}:all=1`, `apad=whole_dur=${T}`, `atrim=0:${T}`)
    graph.push(`${chain.join(',')}[m${i}]`)
    ;(t.voice ? voices : t.duck ? ducked : plain).push(`m${i}`)
    input++
  }
  const mix = ['own']
  if (ducked.length) {
    // The video's own sound and the voice tracks are the key: while they play, the ducking music drops by up to about 15 dB.
    graph.push('[own]asplit=2[own1][ownkey]')
    mix[0] = 'own1'
    const keys = ['ownkey']
    for (const v of voices) { graph.push(`[${v}]asplit=2[${v}a][${v}k]`); mix.push(`${v}a`); keys.push(`${v}k`) }
    graph.push(keys.length > 1 ? `${keys.map(x => `[${x}]`).join('')}amix=inputs=${keys.length}:duration=first:normalize=0[key]` : '[ownkey]anull[key]')
    graph.push(ducked.length > 1 ? `${ducked.map(x => `[${x}]`).join('')}amix=inputs=${ducked.length}:duration=first:normalize=0[bed]` : `[${ducked[0]}]anull[bed]`)
    graph.push('[bed][key]sidechaincompress=threshold=0.03:ratio=4:attack=15:release=350[ducked]')
    mix.push('ducked')
  } else {
    mix.push(...voices)
  }
  mix.push(...plain)
  graph.push(`${mix.map(x => `[${x}]`).join('')}amix=inputs=${mix.length}:duration=first:normalize=0,alimiter=limit=0.95:level=0[a]`)
  return { args, graph }
}

const needsMask = (k: Piece) => k.shape === 'circle' || k.radius > 0 || k.feather.l > 0 || k.feather.r > 0 || k.feather.t > 0 || k.feather.b > 0

/**
 * A piece's value over time as an ffmpeg expression in `v` (seconds into the piece): held before the
 * first key and after the last, eased in between, exactly like poseAt().
 */
export function expr(keys: Key[], prop: Exclude<keyof Key, 't' | 'ease'>, v: string): string {
  const val = (k: Key) => n6(k[prop])
  if (keys.every(k => k[prop] === keys[0][prop])) return val(keys[0])
  let out = val(keys[keys.length - 1])
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i]
    const b = keys[i + 1]
    const q = `clip((${v}-${n6(a.t)})/${n6(Math.max(1e-6, b.t - a.t))},0,1)`
    const e = a.ease === 'linear' ? q : a.ease === 'in' ? `pow(${q},2)` : a.ease === 'out' ? `(1-pow(1-${q},2))` : `(pow(${q},2)*(3-2*${q}))`
    out = `if(lt(${v},${n6(b.t)}),${val(a)}+(${n6(b[prop] - a[prop])})*${e},${out})`
  }
  return `if(lte(${v},${n6(keys[0].t)}),${val(keys[0])},${out})`
}

/** The piece's shape as an image the size of its box: the mask (white is kept), or its border ring. */
async function shapeImage(k: Piece, out: string, kind: 'mask' | 'ring'): Promise<string> {
  const { w, h } = k.box
  const px = '(X+0.5)'
  const py = '(Y+0.5)'
  // Inside a rounded rectangle or an ellipse, softened over one pixel at the edge (signed distance).
  const inside = (hw: number, hh: number, r: number) => {
    if (hw <= 0 || hh <= 0) return '0'
    if (k.shape === 'circle') return `clip(0.5-(hypot((${px}-${w / 2})/${hw},(${py}-${h / 2})/${hh})-1)*${Math.min(hw, hh)},0,1)`
    const rr = Math.max(0, Math.min(r, hw, hh))
    const qx = `(abs(${px}-${w / 2})-${hw - rr})`
    const qy = `(abs(${py}-${h / 2})-${hh - rr})`
    return `clip(0.5-(hypot(max(${qx},0),max(${qy},0))+min(max(${qx},${qy}),0)-${rr}),0,1)`
  }
  const f = k.feather
  const soft = [f.l && `clip(${px}/${f.l},0,1)`, f.r && `clip((${w}-${px})/${f.r},0,1)`, f.t && `clip(${py}/${f.t},0,1)`, f.b && `clip((${h}-${py})/${f.b},0,1)`].filter(Boolean)
  const B = k.border.width
  const radius = k.radius
  if (kind === 'mask') {
    const a = [inside(w / 2, h / 2, radius), ...soft].join('*')
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=white:s=${w}x${h}:d=1`, '-vf', `format=gray,geq=lum='255*${a}'`, '-frames:v', '1', out], { timeout: 60_000 })
  } else {
    const a = `(1-${inside(w / 2 - B, h / 2 - B, Math.max(0, radius - B))})`
    const [r, g, b] = [1, 3, 5].map(n => parseInt(k.border.color.slice(n, n + 2), 16))
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=black:s=${w}x${h}:d=1`, '-vf', `format=rgba,geq=r=${r}:g=${g}:b=${b}:a='255*${a}'`, '-frames:v', '1', out], { timeout: 60_000 })
  }
  return out
}

/** Cuts in–out of a video into its own file, so it can loop exactly that span. */
async function cutSpan(file: string, a: number, b: number, out: string): Promise<string> {
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', n6(a), '-t', n6(b - a), '-i', file, '-c:v', 'libx264', '-crf', '12', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', out], { timeout: 10 * 60_000 })
  return out
}
