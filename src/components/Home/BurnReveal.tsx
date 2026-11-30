import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import * as THREE from 'three'

/**
 * BurnReveal (torn-paper edition)
 * -------------------------------
 * A full-size WebGL overlay for a hero section. Where the cursor is, the page
 * is torn away and a background video shows through. The hole is opaque, so
 * the hero text underneath is fully hidden there.
 *
 * What changed from the "bubble" version
 *  - The hole outline is now an organic, lumpy shape: large swells, medium
 *    lumps, and a few small shoulders / notches / tiny tethers on the edge.
 *  - A thin band of off-white paper (with fine grain) wraps the hole, like the
 *    exposed core of torn paper. Its edges follow the same smooth contour.
 *  - A very soft shadow sits just outside the paper so the sheet looks lifted.
 *  - Edges stay smooth and connected: the noise is bounded, so there are no
 *    strings, specks or tethers.
 *
 * Tweak the look with the constants at the top of FRAG (WOBBLE, STEPS, RIM, PAPER_*, SHADOW).
 */

type Props = {
    /** The hero <section>. Pointer events are listened to here. */
    containerRef: RefObject<HTMLElement | null>
    /** Background video shown through the hole. */
    videoSrc?: string
    /** Hole radius in CSS px on desktop (scaled down on small screens). */
    radius?: number
    /** How fast the hole cools, in heat units per second. Lower = the hole lingers longer. */
    decay?: number
}

const CELL = 6 // heat-grid cell size in CSS px

// Spring tuning: higher K = snappier, lower C = bouncier.
const POS_K = 110 // position stiffness
const POS_C = 13 // position damping
const RAD_K = 150 // radius stiffness
const RAD_C = 9 // radius damping (lower = more elastic pop)

// The hole only exists while the mouse is actually moving.
const IDLE_MS = 140 // no real movement for this long = idle, the hole closes
const MOVE_EPS = 1.5 // px of travel that counts as movement (ignores tiny jitter)

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

const FRAG = /* glsl */ `
  uniform sampler2D uHeat;
  uniform sampler2D uVideo;
  uniform vec2  uRes;
  uniform float uTime;
  uniform vec2  uVidScale;
  uniform vec2  uVidOffset;
  uniform float uHasVideo;
  varying vec2 vUv;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
      v += a * noise(p);
      p = p * 2.03 + vec2(17.3, 9.1);
      a *= 0.5;
    }
    return v;
  }

  // ---- look controls ----
  const float WOBBLE = 0.36;  // overall lumpiness (0 = circle). ~0.26 = very smooth, ~0.45 = very rough
  const float STEPS  = 0.12;  // share of that lumpiness that is small shoulders/notches/tethers (0 = none)
  const float RIM    = 0.040; // paper band thickness (heat units, ~ RIM * radius px). 0 = no paper
  const float SHADOW = 0.20;  // strength of the soft shadow outside the paper (0 = none)
  const vec3  PAPER_OUTER = vec3(0.80, 0.77, 0.70); // paper colour at its outer edge
  const vec3  PAPER_INNER = vec3(0.96, 0.94, 0.90); // paper colour next to the video

  void main() {
    vec2 px = vUv * uRes;
    float heat = texture2D(uHeat, vec2(vUv.x, 1.0 - vUv.y)).r;

    // Three layers, big to small:
    //   swell : long, slow undulations of the whole outline
    //   lump  : medium bumps riding on the swells
    //   step  : contrast-sharpened small noise. It adds quick shoulders and notches
    //           and, where it pushes against the heat falloff, the odd tiny tether
    //           (a thin neck or a small detached nub) like a torn, stretched edge.
    float swell = noise(px / 300.0 + vec2(0.0, uTime * 0.04));
    float lump  = noise(px / 120.0 + vec2(uTime * 0.03, 5.0));
    float step_ = smoothstep(0.40, 0.60, noise(px / 58.0 + vec2(3.0, 11.0)));
    float broad = swell * (0.55 - STEPS * 0.5) + lump * (0.45 - STEPS * 0.5) + step_ * STEPS * 1.0;
    float tBase = heat + (broad - 0.5) * WOBBLE;

    const float THR = 0.5;
    float tIn  = tBase;        // where the video starts
    float tOut = tBase - RIM;  // where the paper band starts

    float aaIn  = max(fwidth(tIn),  0.0008);
    float aaOut = max(fwidth(tOut), 0.0008);
    float hole  = smoothstep(THR - aaIn,  THR + aaIn,  tIn);   // 1 = video
    float cut   = smoothstep(THR - aaOut, THR + aaOut, tOut);  // 1 = hole or paper

    // neutral dark stand-in until the video has loaded
    vec3 idle = vec3(0.08) + 0.12 * fbm(px / 220.0 + vec2(0.0, -uTime * 0.2));
    vec3 vid = texture2D(uVideo, vUv * uVidScale + uVidOffset).rgb;
    vid = mix(idle, vid, uHasVideo);

    // paper band: darker at the outer edge, bright white core next to the video,
    // with fine grain so it reads as paper, not a flat stroke
    float rimPos = clamp((tBase - (THR - RIM)) / max(RIM, 0.0001), 0.0, 1.0);
    float grain  = noise(px / 1.6) * 0.5 + noise(px / 5.0) * 0.5;
    vec3 paper = mix(PAPER_OUTER, PAPER_INNER, smoothstep(0.0, 1.0, rimPos));
    paper *= 0.90 + 0.20 * grain;

    vec3 surface = mix(paper, vid, hole);

    // soft lift shadow just outside the paper (black, partly transparent)
    float sh = SHADOW * smoothstep(THR - RIM - 0.20, THR - RIM, tBase);

    gl_FragColor = vec4(mix(vec3(0.0), surface, cut), max(cut, sh));
  }
`

function BurnReveal({ containerRef, videoSrc = '/videos/hero-burn.mp4', radius = 240, decay = 0.6 }: Props) {
    const mountRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
        const section = containerRef.current
        const mount = mountRef.current
        if (!section || !mount) return

        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        const noHover = window.matchMedia('(hover: none)').matches

        // ---------- renderer / scene ----------
        const renderer = new THREE.WebGLRenderer({
            alpha: true,
            premultipliedAlpha: false,
            antialias: false,
            powerPreference: 'high-performance',
        })
        renderer.setClearColor(0x000000, 0)
        renderer.domElement.style.cssText = 'display:block;width:100%;height:100%'
        mount.appendChild(renderer.domElement)

        const scene = new THREE.Scene()
        const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)

        // ---------- video ----------
        const video = document.createElement('video')
        video.crossOrigin = 'anonymous'
        video.loop = true
        video.muted = true
        video.playsInline = true
        video.autoplay = true
        video.preload = 'auto'
        video.src = videoSrc

        const videoTex = new THREE.VideoTexture(video)
        videoTex.colorSpace = THREE.NoColorSpace // raw sRGB in, raw sRGB out
        videoTex.minFilter = THREE.LinearFilter
        videoTex.generateMipmaps = false

        // ---------- uniforms / material ----------
        const uniforms = {
            uHeat: { value: null as THREE.Texture | null },
            uVideo: { value: videoTex as THREE.Texture },
            uRes: { value: new THREE.Vector2(1, 1) },
            uTime: { value: 0 },
            uVidScale: { value: new THREE.Vector2(1, 1) },
            uVidOffset: { value: new THREE.Vector2(0, 0) },
            uHasVideo: { value: 0 },
        }

        const material = new THREE.ShaderMaterial({
            uniforms,
            vertexShader: VERT,
            fragmentShader: FRAG,
            depthTest: false,
            depthWrite: false,
            blending: THREE.NoBlending, // write RGBA exactly as the shader outputs it
        })
        const geometry = new THREE.PlaneGeometry(2, 2)
        const quad = new THREE.Mesh(geometry, material)
        quad.frustumCulled = false
        scene.add(quad)

        // ---------- sizing + heat grid ----------
        let w = 1
        let h = 1
        let cols = 1
        let rows = 1
        let cw = CELL
        let ch = CELL
        let heat = new Float32Array(1)
        let heat8 = new Uint8Array(1)
        let heatTex: THREE.DataTexture | null = null

        const fitVideo = () => {
            const vw = video.videoWidth
            const vh = video.videoHeight
            if (!vw || !vh) return
            const ca = w / h
            const va = vw / vh
            const sx = va > ca ? ca / va : 1
            const sy = va > ca ? 1 : va / ca
            uniforms.uVidScale.value.set(sx, sy)
            uniforms.uVidOffset.value.set((1 - sx) / 2, (1 - sy) / 2)
        }

        const layout = () => {
            const nw = section.clientWidth
            const nh = section.clientHeight
            if (!nw || !nh) return
            w = nw
            h = nh
            const dpr = Math.min(window.devicePixelRatio || 1, 2)
            renderer.setPixelRatio(dpr)
            renderer.setSize(w, h, false)
            uniforms.uRes.value.set(w, h)

            cols = Math.max(2, Math.ceil(w / CELL))
            rows = Math.max(2, Math.ceil(h / CELL))
            cw = w / cols
            ch = h / rows
            heat = new Float32Array(cols * rows)
            heat8 = new Uint8Array(cols * rows)
            heatTex?.dispose()
            heatTex = new THREE.DataTexture(heat8, cols, rows, THREE.RedFormat, THREE.UnsignedByteType)
            heatTex.minFilter = THREE.LinearFilter
            heatTex.magFilter = THREE.LinearFilter
            heatTex.unpackAlignment = 1 // rows aren't 4-byte aligned for R8
            heatTex.needsUpdate = true
            uniforms.uHeat.value = heatTex

            fitVideo()
        }

        // ---------- video events ----------
        const onVideoReady = () => {
            uniforms.uHasVideo.value = 1
            fitVideo()
        }
        const onVideoError = () => {
            uniforms.uHasVideo.value = 0
        }
        video.addEventListener('loadeddata', onVideoReady)
        video.addEventListener('loadedmetadata', fitVideo)
        video.addEventListener('error', onVideoError)
        video.play().catch(() => {
            /* autoplay blocked: the neutral stand-in stays */
        })

        // ---------- pointer ----------
        const pointer = { x: 0, y: 0, active: false, t: -1e9 }
        const flame = { x: 0, y: 0, vx: 0, vy: 0, r: 0, vr: 0, lx: 0, ly: 0, lr: 0, live: false, hasLast: false }

        const onMove = (e: PointerEvent) => {
            const r = section.getBoundingClientRect()
            const nx = e.clientX - r.left
            const ny = e.clientY - r.top
            if (!pointer.active || Math.hypot(nx - pointer.x, ny - pointer.y) > MOVE_EPS) {
                pointer.t = performance.now() // real movement: keep the hole open
            }
            pointer.x = nx
            pointer.y = ny
            pointer.active = true
        }
        const onLeave = () => {
            pointer.active = false
        }
        section.addEventListener('pointermove', onMove)
        section.addEventListener('pointerdown', onMove)
        section.addEventListener('pointerleave', onLeave)
        section.addEventListener('pointercancel', onLeave)

        // ---------- heat stamping ----------
        // One continuous "capsule" per frame, from the last position/radius to the new one.
        // The radius is interpolated along the segment, so a growing flame leaves a smooth
        // taper instead of a string of separate circles (the old "beads" look).
        const stampSegment = (x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) => {
            const dx = x1 - x0
            const dy = y1 - y0
            const len2 = dx * dx + dy * dy
            const rMax = Math.max(r0, r1)
            const i0 = Math.max(0, Math.floor((Math.min(x0, x1) - rMax) / cw))
            const i1 = Math.min(cols - 1, Math.ceil((Math.max(x0, x1) + rMax) / cw))
            const j0 = Math.max(0, Math.floor((Math.min(y0, y1) - rMax) / ch))
            const j1 = Math.min(rows - 1, Math.ceil((Math.max(y0, y1) + rMax) / ch))
            for (let j = j0; j <= j1; j++) {
                const py = (j + 0.5) * ch
                for (let i = i0; i <= i1; i++) {
                    const px = (i + 0.5) * cw
                    let t = len2 > 1e-6 ? ((px - x0) * dx + (py - y0) * dy) / len2 : 0
                    t = t < 0 ? 0 : t > 1 ? 1 : t
                    const R = r0 + (r1 - r0) * t
                    if (R <= 0.5) continue
                    const ex = px - (x0 + dx * t)
                    const ey = py - (y0 + dy * t)
                    const d = Math.sqrt(ex * ex + ey * ey) / R
                    if (d >= 1) continue
                    const idx = j * cols + i
                    const f = 1 - d
                    if (f > heat[idx]) heat[idx] = f
                }
            }
        }

        // ---------- loop ----------
        let raf = 0
        let last = performance.now()
        let visible = true

        const tick = (now: number) => {
            raf = requestAnimationFrame(tick)
            if (!visible) {
                last = now
                return
            }
            const dt = Math.min((now - last) / 1000, 0.05)
            last = now
            uniforms.uTime.value += dt
            const time = uniforms.uTime.value

            // Where does the flame want to be? Real pointer, or (touch) a slow wanderer.
            let tx = pointer.x
            let ty = pointer.y
            let on = pointer.active && now - pointer.t < IDLE_MS // only while the mouse is moving
            if (!pointer.active && noHover && !reduceMotion) {
                tx = w * (0.5 + 0.32 * Math.sin(time * 0.6))
                ty = h * (0.5 + 0.28 * Math.sin(time * 0.9 + 1.0))
                on = true
            }

            if (on && !flame.live) {
                // first contact: appear under the cursor instead of flying in
                flame.x = tx
                flame.y = ty
                flame.vx = 0
                flame.vy = 0
                flame.live = true
                flame.hasLast = false
            }

            if (flame.live) {
                // position spring: trails the cursor, overshoots slightly, settles
                if (!on) {
                    tx = flame.x
                    ty = flame.y
                }
                flame.vx += (tx - flame.x) * POS_K * dt
                flame.vy += (ty - flame.y) * POS_K * dt
                const damp = Math.exp(-POS_C * dt)
                flame.vx *= damp
                flame.vy *= damp
                flame.x += flame.vx * dt
                flame.y += flame.vy * dt

                // radius spring: elastic pop-in, stretches a touch with speed, shrinks on leave
                const base = radius * (w < 768 ? 0.65 : 1)
                const speed = Math.hypot(flame.vx, flame.vy)
                const targetR = on ? base * (1 + Math.min(speed / 2500, 0.25)) : 0
                flame.vr += (targetR - flame.r) * RAD_K * dt
                flame.vr *= Math.exp(-RAD_C * dt)
                flame.r = Math.max(0, flame.r + flame.vr * dt)

                if (flame.r > 2) {
                    const fromX = flame.hasLast ? flame.lx : flame.x
                    const fromY = flame.hasLast ? flame.ly : flame.y
                    const fromR = flame.hasLast ? flame.lr : flame.r
                    stampSegment(fromX, fromY, fromR, flame.x, flame.y, flame.r)
                    flame.lx = flame.x
                    flame.ly = flame.y
                    flame.lr = flame.r
                    flame.hasLast = true
                } else if (!on) {
                    flame.live = false
                    flame.r = 0
                    flame.vr = 0
                }
            }

            // cool down + quantise for upload
            const dec = decay * dt
            for (let i = 0; i < heat.length; i++) {
                const v = heat[i] - dec
                heat[i] = v > 0 ? v : 0
                heat8[i] = v > 0 ? (v >= 1 ? 255 : (v * 255) | 0) : 0
            }
            if (heatTex) heatTex.needsUpdate = true

            renderer.render(scene, camera)
        }

        // ---------- observers ----------
        const ro = new ResizeObserver(() => layout())
        ro.observe(section)

        const io = new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting
            if (visible) video.play().catch(() => {})
            else video.pause()
        })
        io.observe(section)

        layout()
        raf = requestAnimationFrame(tick)

        return () => {
            cancelAnimationFrame(raf)
            ro.disconnect()
            io.disconnect()
            section.removeEventListener('pointermove', onMove)
            section.removeEventListener('pointerdown', onMove)
            section.removeEventListener('pointerleave', onLeave)
            section.removeEventListener('pointercancel', onLeave)
            video.removeEventListener('loadeddata', onVideoReady)
            video.removeEventListener('loadedmetadata', fitVideo)
            video.removeEventListener('error', onVideoError)
            video.pause()
            video.removeAttribute('src')
            video.load()
            heatTex?.dispose()
            videoTex.dispose()
            geometry.dispose()
            material.dispose()
            renderer.dispose()
            renderer.domElement.remove()
        }
    }, [containerRef, videoSrc, radius, decay])

    return <div ref={mountRef} aria-hidden="true" className="pointer-events-none absolute inset-0 z-20" />
}

export default BurnReveal