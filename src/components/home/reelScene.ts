/**
 * Home's screening room (three.js, loaded on demand): your own creations hang as glossy screens on a
 * slowly turning ring over a polished black floor. Before you've made anything, each screen is a studio,
 * drawn live in code, and opens it. Videos play on their screens. Drag to spin the reel,
 * hover a screen to pull it forward, click it to open it. Scrolling away dollies the camera in.
 * Rendering pauses off-screen; with reduced motion nothing turns or plays by itself.
 */
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { drawStudio, type StudioId } from './studioArt'

export type ReelItem = { kind: 'image' | 'video'; url: string } | { kind: 'studio'; studio: StudioId }
type Options = {
  items: ReelItem[]
  animate: boolean
  progress?: () => number
  onOpen?: (index: number) => void
  onContextLost?: () => void
}
type Screen = { group: THREE.Group; media: THREE.Mesh; angle: number; lift: number; video?: HTMLVideoElement }
const show = (group: THREE.Group, tex: THREE.Texture) => {
  for (const o of group.children) { const m = (o as THREE.Mesh).material as THREE.MeshBasicMaterial; if (m && 'map' in m && o !== group.children[0]) { m.map = tex; m.color.set(0xffffff); m.needsUpdate = true } }
}

const STAGE = 0x0a0a0b
const W = 2.6
const H = 1.62
const MAX_VIDEOS = 4

export function mountReelScene(host: HTMLElement, options: Options): () => void {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5))
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.setClearColor(STAGE, 0)
  host.appendChild(renderer.domElement)
  const onLost = (e: Event) => { e.preventDefault(); options.onContextLost?.() }
  renderer.domElement.addEventListener('webglcontextlost', onLost)

  const scene = new THREE.Scene()
  scene.fog = new THREE.Fog(STAGE, 12, 30)
  const pmrem = new THREE.PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  const envTarget = pmrem.fromScene(room, 0.04)
  room.dispose()
  const env = envTarget.texture
  scene.environment = env
  scene.environmentIntensity = 0.5
  const key = new THREE.DirectionalLight(0xfff1e0, 1.6)
  key.position.set(-3, 8, 6)
  scene.add(key, new THREE.AmbientLight(0xffffff, 0.15))

  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100)

  // ---------- The reel ----------
  const n = Math.max(1, options.items.length)
  const R = Math.max(4.4, (n * (W + 0.95)) / (Math.PI * 2))
  const ring = new THREE.Group()
  scene.add(ring)
  const frameGeo = new RoundedBoxGeometry(W + 0.1, H + 0.1, 0.07, 3, 0.035)
  const frameMat = new THREE.MeshPhysicalMaterial({ color: 0x121214, roughness: 0.28, metalness: 0.3, clearcoat: 1, clearcoatRoughness: 0.1 })
  const mediaGeo = new THREE.PlaneGeometry(W, H)
  const textures: THREE.Texture[] = []
  const screens: Screen[] = []
  const fade = fadeTexture()
  textures.push(fade)
  let videos = 0
  // Studio screens are drawn in code and redrawn as time passes.
  const live: { g: CanvasRenderingContext2D; tex: THREE.CanvasTexture; id: StudioId }[] = []

  const fit = (tex: THREE.Texture, w: number, h: number) => {
    const ia = w > 0 && h > 0 ? w / h : W / H
    const sa = W / H
    if (ia > sa) { tex.repeat.set(sa / ia, 1); tex.offset.set((1 - sa / ia) / 2, 0) } else { tex.repeat.set(1, ia / sa); tex.offset.set(0, (1 - ia / sa) / 2) }
    tex.needsUpdate = true
  }

  options.items.slice(0, 14).forEach((item, i) => {
    const angle = (i / n) * Math.PI * 2
    const group = new THREE.Group()
    group.position.set(Math.sin(angle) * R, 1.5, Math.cos(angle) * R)
    group.rotation.y = angle
    const frame = new THREE.Mesh(frameGeo, frameMat)
    const mat = new THREE.MeshBasicMaterial({ color: 0x1c1c1f, toneMapped: false })
    const media = new THREE.Mesh(mediaGeo, mat)
    media.position.z = 0.037
    // Its reflection in the polished floor: the same picture upside down, fading away (cheap, no second render).
    const echo = new THREE.Mesh(mediaGeo, new THREE.MeshBasicMaterial({ color: 0x1c1c1f, transparent: true, opacity: 0.22, alphaMap: fade, depthWrite: false, toneMapped: false }))
    echo.scale.y = -1
    echo.position.set(0, -3.0 - 0.05, 0.037)
    group.add(frame, media, echo)
    ring.add(group)
    const screen: Screen = { group, media, angle, lift: 0 }
    screens.push(screen)

    if (item.kind === 'video' && videos < MAX_VIDEOS) {
      videos++
      const v = document.createElement('video')
      Object.assign(v, { muted: true, loop: true, playsInline: true, preload: 'auto', crossOrigin: 'anonymous' })
      v.src = item.url
      const tex = new THREE.VideoTexture(v)
      tex.colorSpace = THREE.SRGBColorSpace
      textures.push(tex)
      v.addEventListener('loadeddata', () => {
        fit(tex, v.videoWidth, v.videoHeight)
        show(group, tex)
        if (options.animate) v.play().catch(() => {}); else { v.currentTime = Math.min(0.5, v.duration / 2 || 0); draw() }
      }, { once: true })
      screen.video = v
    } else if (item.kind === 'studio') {
      const c = document.createElement('canvas'); c.width = 520; c.height = 324
      const g = c.getContext('2d')
      if (g) {
        drawStudio(g, item.studio, c.width, c.height, 2)
        const tex = new THREE.CanvasTexture(c)
        tex.colorSpace = THREE.SRGBColorSpace
        textures.push(tex)
        live.push({ g, tex, id: item.studio })
        show(group, tex)
      }
    } else if (item.kind === 'image') {
      new THREE.TextureLoader().load(item.url, tex => {
        if (disposed) { tex.dispose(); return }
        tex.colorSpace = THREE.SRGBColorSpace
        tex.anisotropy = 4
        const img = tex.image as { width?: number; height?: number }
        fit(tex, img.width ?? 0, img.height ?? 0)
        textures.push(tex)
        show(group, tex)
        wake()
      }, undefined, () => {})
    }
  })

  // ---------- A polished black floor ----------
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ color: STAGE, roughness: 0.55, metalness: 0.1, envMapIntensity: 0.15 }))
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -0.01
  scene.add(floor)

  // ---------- Pointer: drag to spin, hover to lift, click to open ----------
  const raycaster = new THREE.Raycaster()
  const ndc = new THREE.Vector2(), sway = new THREE.Vector2(), centre = new THREE.Vector2()
  let inside = false, hovered: Screen | null = null
  let rot = 0, target = 0, velocity = 0
  let drag: { x: number; y: number; at: number; moved: number; id: number } | null = null
  const pick = (e: PointerEvent) => {
    const r = host.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return null
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)
    raycaster.setFromCamera(ndc, camera)
    const hit = raycaster.intersectObjects(screens.map(s => s.media), false)[0]
    return hit ? screens.find(s => s.media === hit.object) ?? null : null
  }
  const onMove = (e: PointerEvent) => {
    inside = true
    if (drag && e.pointerId === drag.id) {
      const dx = e.clientX - drag.x
      drag.moved += Math.abs(dx) + Math.abs(e.clientY - drag.y)
      drag.y = e.clientY
      drag.x = e.clientX
      const now = performance.now()
      const step = dx * 0.0055
      velocity = step / Math.max(1, now - drag.at) * 16
      drag.at = now
      target += step
    } else hovered = pick(e)
    host.style.cursor = drag ? 'grabbing' : hovered ? 'pointer' : 'grab'
    wake()
  }
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    drag = { x: e.clientX, y: e.clientY, at: performance.now(), moved: 0, id: e.pointerId }
    velocity = 0
    host.setPointerCapture?.(e.pointerId)
  }
  const onUp = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    const click = drag.moved < 6
    drag = null
    host.releasePointerCapture?.(e.pointerId)
    host.style.cursor = hovered ? 'pointer' : 'grab'
    if (click) { const s = pick(e); if (s) options.onOpen?.(screens.indexOf(s)) }
    wake()
  }
  // The browser took the gesture over (a scroll): never treat that as a click.
  const onCancel = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    drag = null
    host.releasePointerCapture?.(e.pointerId)
    wake()
  }
  const onLeave = () => { inside = false; if (!drag) hovered = null; wake() }
  host.addEventListener('pointermove', onMove)
  host.addEventListener('pointerdown', onDown)
  host.addEventListener('pointerup', onUp)
  host.addEventListener('pointercancel', onCancel)
  host.addEventListener('pointerleave', onLeave)
  host.style.cursor = 'grab'
  host.style.touchAction = 'pan-y'

  // ---------- Loop ----------
  let raf = 0, frame = 0, visible = true, onScreen = true, disposed = false, last = performance.now(), dolly = 0, offsetX = 0, distance = 9
  function draw() { renderer.render(scene, camera) }
  function tick(now: number) {
    raf = 0
    const dt = Math.min((now - last) / 1000, 0.05); last = now
    // The reel turns by itself, slows under the pointer, and coasts after a fling.
    if (!drag) {
      target += velocity
      velocity *= Math.pow(0.02, dt)
      if (Math.abs(velocity) < 1e-5) velocity = 0
      if (options.animate && !hovered) target += dt * 0.07
    }
    rot += (target - rot) * (1 - Math.pow(0.0005, dt))
    ring.rotation.y = rot
    sway.lerp(inside ? ndc : centre, 1 - Math.pow(0.004, dt))
    const p = THREE.MathUtils.smoothstep(options.progress?.() ?? 0, 0, 1)
    dolly += (p - dolly) * (1 - Math.pow(0.003, dt))
    camera.position.set(sway.x * 0.6, 2.3 + sway.y * 0.35 - dolly * 0.5, R + distance - dolly * 2.6)
    camera.lookAt(0, 1.3 - dolly * 0.2, 0)
    let settling = Math.abs(target - rot) > 1e-4 || velocity !== 0
    for (const s of screens) {
      const want = s === hovered ? 1 : 0
      s.lift += (want - s.lift) * (1 - Math.pow(0.0006, dt))
      if (Math.abs(want - s.lift) > 1e-3) settling = true
      const r = R + s.lift * 0.55
      s.group.position.set(Math.sin(s.angle) * r, 1.5 + s.lift * 0.12, Math.cos(s.angle) * r)
      s.group.scale.setScalar(1 + s.lift * 0.07)
    }
    if (options.animate && live.length && (frame++ & 1) === 0) {
      const t = now / 1000
      for (const l of live) { drawStudio(l.g, l.id, 520, 324, t); l.tex.needsUpdate = true }
    }
    draw()
    const playing = options.animate && screens.some(s => s.video && !s.video.paused)
    if (visible && (options.animate || playing || settling || drag)) raf = requestAnimationFrame(tick)
  }
  function wake() { if (!raf && visible && !disposed) { last = performance.now(); raf = requestAnimationFrame(tick) } }

  const resize = () => {
    const { width, height } = host.getBoundingClientRect()
    if (width < 1 || height < 1) return
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    // Wide: the reel sits to the right of the words. Narrow: centred and further back.
    distance = camera.aspect < 0.8 ? 10.5 : camera.aspect < 1.3 ? 8.5 : 8
    // The front screen sits about 14° right of centre, clear of the words on the left.
    offsetX = camera.aspect > 1.3 ? distance * 0.25 : 0
    ring.position.x = offsetX
    camera.fov = camera.aspect < 0.8 ? 44 : 32
    camera.updateProjectionMatrix()
    wake()
  }
  const ro = new ResizeObserver(resize); ro.observe(host)
  const setPlaying = (on: boolean) => { for (const s of screens) if (s.video?.readyState) { if (on && options.animate) s.video.play().catch(() => {}); else s.video.pause() } }
  const io = new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; visible = onScreen && !document.hidden; setPlaying(visible); if (visible) wake() })
  io.observe(host)
  const onVisibility = () => { visible = onScreen && !document.hidden; setPlaying(visible); if (visible) wake() }
  document.addEventListener('visibilitychange', onVisibility)
  resize()
  wake()

  return () => {
    disposed = true
    cancelAnimationFrame(raf)
    ro.disconnect(); io.disconnect()
    document.removeEventListener('visibilitychange', onVisibility)
    host.removeEventListener('pointermove', onMove); host.removeEventListener('pointerdown', onDown); host.removeEventListener('pointerup', onUp)
    host.removeEventListener('pointercancel', onCancel); host.removeEventListener('pointerleave', onLeave)
    renderer.domElement.removeEventListener('webglcontextlost', onLost)
    for (const s of screens) if (s.video) { s.video.pause(); s.video.removeAttribute('src'); s.video.load() }
    scene.traverse(o => {
      const m = o as THREE.Mesh
      if (!m.isMesh) return
      m.geometry.dispose()
      for (const mat of [m.material].flat()) mat.dispose()
    })
    textures.forEach(t => t.dispose())
    envTarget.dispose(); pmrem.dispose(); renderer.dispose(); renderer.forceContextLoss()
    renderer.domElement.remove()
  }
}

/** Opaque at the top (where the reflection meets the screen), clear at the bottom. */
function fadeTexture() {
  const c = document.createElement('canvas'); c.width = 4; c.height = 128
  const g = c.getContext('2d')!
  const grad = g.createLinearGradient(0, 0, 0, 128)
  grad.addColorStop(0, '#000'); grad.addColorStop(0.55, '#000'); grad.addColorStop(1, '#fff')
  g.fillStyle = grad; g.fillRect(0, 0, 4, 128)
  return new THREE.CanvasTexture(c)
}
