import { useEffect, useRef } from 'preact/hooks'
import { BAYER8, areaCellDensity, barCellDensity, dialDotAngles, ditherGradientSpec, wedgeDensityAt, wedgeProjectionBounds } from './dither-charts-logic'
import { LOOK } from './theme'

/**
 * Safari-12-safe Preact + Canvas 2D port of Knowns UI Dither charts:
 *  - bayerMatrix8, ditherGradientSpec, barCellDensity, areaCellDensity
 *      <- registry/knowns/ui/knowns/blocks/analytics/dither-chart-utils.ts
 *  - DitherPieRing (two-tone directional Bayer 8x8 donut/pie + outer dotted dial + 4 cardinal `+` marks)
 *      <- registry/knowns/ui/knowns/blocks/analytics/dither-pie-chart.tsx
 *      <- registry/knowns/ui/knowns/blocks/analytics/dither-pie-chart-utils.ts
 *  - DitherAreaCanvas (monotone cubic curve + Bayer 8x8 halftone area + dotted gridlines)
 *      <- registry/knowns/ui/knowns/blocks/analytics/dither-chart-core.tsx
 *      <- registry/knowns/ui/knowns/blocks/analytics/dither-line-chart.tsx
 *  - DitherBarCanvas / DitherColBars (two-tone Bayer 8x8 halftone horizontal meter & column bars)
 *      <- registry/knowns/ui/knowns/blocks/analytics/dither-bar-chart.tsx
 *  - DitherGaugeCanvas (240-deg arc gauge rendered with Bayer 8x8 halftone + dotted outer dial)
 *
 * Safari 12 notes: no ResizeObserver (dimensions come from props), no color-mix(), no CSS Color 4
 * slash syntax (`rgb(r g b / a)`), no Path2D(string), no optional chaining or nullish coalescing.
 */

type Rgb = [number, number, number]

function cellSize(pitch: number, dpr: number): number {
  return Math.max(2, Math.round(Math.max(1, pitch) * Math.max(1, dpr)))
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)))
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    clampByte(a[0] + (b[0] - a[0]) * t),
    clampByte(a[1] + (b[1] - a[1]) * t),
    clampByte(a[2] + (b[2] - a[2]) * t),
  ]
}

function rgbaStr(c: Rgb, a: number): string {
  return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + Math.max(0, Math.min(1, a)).toFixed(3) + ')'
}

/** Parses hex / rgb() / rgba() directly in JS; falls back to a tiny DOM probe for var(--...) tokens. */
function parseRgb(css: string | undefined, el?: HTMLElement | null): Rgb {
  const s = (css || '').trim()
  if (!s) return [139, 139, 148]
  if (s.charAt(0) === '#') {
    const h = s.slice(1)
    if (h.length === 3 || h.length === 4) {
      return [parseInt(h[0] + h[0], 16) || 0, parseInt(h[1] + h[1], 16) || 0, parseInt(h[2] + h[2], 16) || 0]
    }
    if (h.length >= 6) {
      return [parseInt(h.slice(0, 2), 16) || 0, parseInt(h.slice(2, 4), 16) || 0, parseInt(h.slice(4, 6), 16) || 0]
    }
  }
  const m = /^rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)/i.exec(s)
  if (m) return [Number(m[1]) || 0, Number(m[2]) || 0, Number(m[3]) || 0]
  if (el && typeof document !== 'undefined' && typeof window !== 'undefined' && window.getComputedStyle) {
    try {
      const probe = document.createElement('span')
      probe.style.color = s
      probe.style.display = 'none'
      el.appendChild(probe)
      const comp = window.getComputedStyle(probe).color
      el.removeChild(probe)
      const pm = /^rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)/i.exec(comp || '')
      if (pm) return [Number(pm[1]) || 0, Number(pm[2]) || 0, Number(pm[3]) || 0]
    } catch {
      // ignore probe failure in non-DOM test envs
    }
  }
  return [139, 139, 148]
}

export interface DitherToneRgb {
  base: Rgb
  ink: Rgb
  stroke: Rgb
}

/**
 * Derives a Knowns UI two-tone Bayer halftone palette (base plate + darker Bayer ink + crisp stroke)
 * from any accent/series colour, calibrated for light Paper and dark Ink/Phosphor/Amber surfaces.
 */
function deriveTone(color: string, mode: 'dark' | 'light', el?: HTMLElement | null): DitherToneRgb {
  const c = parseRgb(color, el)
  if (mode === 'light') {
    return {
      base: mixRgb(c, [246, 240, 228], 0.34),
      ink: mixRgb(c, [23, 22, 20], 0.36),
      stroke: mixRgb(c, [23, 22, 20], 0.28),
    }
  }
  // Dark mode: vibrant plate base with deep contrasting Bayer ink carving halftone texture (mirrors Knowns UI .dark .kndp-*)
  const lum = (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255
  if (lum > 0.78) {
    // Near-white series (e.g. Codex #e5e7eb): lift base slightly and carve cool graphite Bayer cells
    return {
      base: c,
      ink: mixRgb(c, [24, 28, 38], 0.58),
      stroke: [255, 255, 255],
    }
  }
  return {
    base: mixRgb(c, [255, 255, 255], 0.12),
    ink: mixRgb(c, [10, 12, 18], 0.54),
    stroke: mixRgb(c, [255, 255, 255], 0.22),
  }
}

const DIAL_DOTS = dialDotAngles(72, 0.115)

function traceWedge(ctx: CanvasRenderingContext2D, cx: number, cy: number, rOuter: number, rInner: number, a0: number, a1: number) {
  const full = a1 - a0 >= Math.PI * 2 - 0.001
  ctx.beginPath()
  if (full) {
    ctx.arc(cx, cy, rOuter, 0, Math.PI * 2)
    if (rInner > 0.5) {
      ctx.moveTo(cx + rInner, cy)
      ctx.arc(cx, cy, rInner, Math.PI * 2, 0, true)
    }
    ctx.closePath()
    return
  }
  if (rInner <= 0.5) {
    ctx.moveTo(cx, cy)
    ctx.arc(cx, cy, rOuter, a0, a1)
    ctx.closePath()
    return
  }
  ctx.arc(cx, cy, rOuter, a0, a1)
  ctx.arc(cx, cy, rInner, a1, a0, true)
  ctx.closePath()
}

function drawDial(ctx: CanvasRenderingContext2D, cx: number, cy: number, rDial: number, accent: Rgb, mode: 'dark' | 'light') {
  const dotColor: Rgb = mode === 'light' ? [23, 22, 20] : [240, 239, 233]
  ctx.fillStyle = rgbaStr(dotColor, mode === 'light' ? 0.24 : 0.24)
  for (let i = 0; i < DIAL_DOTS.length; i++) {
    const rad = DIAL_DOTS[i] - Math.PI / 2
    const x = cx + Math.cos(rad) * rDial
    const y = cy + Math.sin(rad) * rDial
    ctx.beginPath()
    ctx.arc(x, y, 0.85, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.strokeStyle = rgbaStr(accent, mode === 'light' ? 0.68 : 0.78)
  ctx.lineWidth = 1.15
  ctx.lineCap = 'round'
  const arm = rDial >= 36 ? 2.8 : 2.1
  for (let k = 0; k < 4; k++) {
    const rad = (k * Math.PI) / 2 - Math.PI / 2
    const x = cx + Math.cos(rad) * rDial
    const y = cy + Math.sin(rad) * rDial
    ctx.beginPath()
    ctx.moveTo(x - arm, y)
    ctx.lineTo(x + arm, y)
    ctx.moveTo(x, y - arm)
    ctx.lineTo(x, y + arm)
    ctx.stroke()
  }
}

/* ---------- 1. DitherPieRing (port of Knowns UI DitherPieChart / DitherDonutChart) ---------- */

export interface DitherRingSpec {
  value: number
  goal: number
  color: string
}

export function DitherPieRing(props: {
  size: number
  rings: DitherRingSpec[]
  center?: string
  centerSize?: number
  dial?: boolean
  thickness?: number
}) {
  const cvRef = useRef<HTMLCanvasElement | null>(null)
  const size = Math.max(24, Math.round(props.size))
  const mode = LOOK.mode
  const variant = LOOK.variant
  const ringsKey = props.rings.map((r) => Math.round(r.value * 10) + ':' + r.goal + ':' + r.color).join('|')
  const showDial = props.dial !== false && size >= 48

  useEffect(() => {
    const cv = cvRef.current
    if (!cv) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? Math.min(2, window.devicePixelRatio) : 1
    const W = Math.max(1, Math.round(size * dpr))
    const H = W
    if (cv.width !== W || cv.height !== H) {
      cv.width = W
      cv.height = H
    }
    const pitch = size >= 96 ? 3 : 2
    const cs = cellSize(pitch, dpr)
    const cols = Math.max(1, Math.ceil(W / cs))
    const rows = Math.max(1, Math.ceil(H / cs))
    const cellCss = cs / dpr

    const cells = document.createElement('canvas')
    cells.width = cols
    cells.height = rows
    const cctx = cells.getContext('2d')
    const layer = document.createElement('canvas')
    layer.width = W
    layer.height = H
    const lctx = layer.getContext('2d')
    if (!cctx || !lctx) return

    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, W, H)

    const cx = size / 2
    const cy = size / 2
    const pad = showDial ? Math.max(8, Math.round(size * 0.115)) : 2
    const rMax = Math.max(8, size / 2 - pad)
    const rDial = rMax + Math.max(4.5, Math.min(9, pad * 0.58))

    const n = Math.max(1, props.rings.length)
    const firstRgb = parseRgb(props.rings[0] ? props.rings[0].color : '#22d3ee', cv)

    if (showDial) {
      ctx.save()
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      drawDial(ctx, cx, cy, rDial, firstRgb, mode)
      ctx.restore()
    }

    const paintBand = (rOut: number, rIn: number, from: number, to: number, baseRgb: Rgb, inkRgb: Rgb, specIdx: number, alpha: number) => {
      if (to - from <= 0.001 || rOut <= rIn) return
      const spec = ditherGradientSpec(specIdx)
      const ux = Math.cos(spec.angle)
      const uy = Math.sin(spec.angle)
      const innerRatio = rOut > 0 ? rIn / rOut : 0
      const bounds = wedgeProjectionBounds(from, to, ux, uy, innerRatio)
      const lo = bounds[0]
      const hi = bounds[1]

      const img = cctx.createImageData(cols, rows)
      const buf = img.data
      const minCol = Math.max(0, Math.floor((cx - rOut - cellCss) / cellCss))
      const maxCol = Math.min(cols - 1, Math.ceil((cx + rOut + cellCss) / cellCss))
      const minRow = Math.max(0, Math.floor((cy - rOut - cellCss) / cellCss))
      const maxRow = Math.min(rows - 1, Math.ceil((cy + rOut + cellCss) / cellCss))

      for (let r = minRow; r <= maxRow; r++) {
        const py = (r + 0.5) * cellCss
        const ny = (py - cy) / rOut
        const bayerRow = (r & 7) << 3
        const rowOff = r * cols
        for (let c = minCol; c <= maxCol; c++) {
          const px = (c + 0.5) * cellCss
          const nx = (px - cx) / rOut
          const density = wedgeDensityAt(nx, ny, ux, uy, lo, hi, spec.dense, spec.sparse)
          const threshold = BAYER8[bayerRow + (c & 7)]
          if (density > threshold) {
            const p = (rowOff + c) * 4
            buf[p] = inkRgb[0]
            buf[p + 1] = inkRgb[1]
            buf[p + 2] = inkRgb[2]
            buf[p + 3] = 255
          }
        }
      }
      cctx.putImageData(img, 0, 0)

      lctx.save()
      lctx.globalAlpha = alpha
      lctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      traceWedge(lctx, cx, cy, rOut, rIn, from - Math.PI / 2, to - Math.PI / 2)
      lctx.clip()
      lctx.fillStyle = rgbaStr(baseRgb, 1)
      lctx.fillRect(cx - rOut - 2, cy - rOut - 2, rOut * 2 + 4, rOut * 2 + 4)
      lctx.setTransform(1, 0, 0, 1, 0, 0)
      lctx.imageSmoothingEnabled = false
      lctx.drawImage(cells, 0, 0, cols * cs, rows * cs)
      lctx.restore()
    }

    const gap = n > 1 ? 2.5 : 0
    const thickness = props.thickness || (n === 1 ? 0.36 : 0.62)
    const bandW = Math.max(4, (rMax * thickness - gap * (n - 1)) / n)
    const trackBase: Rgb = mode === 'light' ? [220, 213, 200] : [42, 46, 58]
    const trackInk: Rgb = mode === 'light' ? [168, 160, 146] : [76, 82, 98]

    lctx.setTransform(1, 0, 0, 1, 0, 0)
    lctx.clearRect(0, 0, W, H)

    for (let k = 0; k < n; k++) {
      const r = props.rings[k]
      const rOut = rMax - k * (bandW + gap)
      const rIn = Math.max(2, rOut - bandW)
      if (rOut <= 3) continue
      const frac = r.goal > 0 ? Math.min(1, Math.max(0, r.value / r.goal)) : 0
      const tone = deriveTone(r.color, mode, cv)

      // Remaining track wedge in subtle Bayer stipple
      if (frac < 0.995) {
        paintBand(rOut, rIn, frac * Math.PI * 2, Math.PI * 2, trackBase, trackInk, k + 2, mode === 'light' ? 0.68 : 0.56)
      }
      // Active used wedge in crisp two-tone Bayer 8x8 halftone
      if (frac > 0.005) {
        paintBand(rOut, rIn, 0, frac * Math.PI * 2, tone.base, tone.ink, k, 1)
      }
      // Carve transparent radial seams between used & remaining wedges (Knowns UI DitherPieChart detail)
      if (frac > 0.01 && frac < 0.99) {
        lctx.save()
        lctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        lctx.globalCompositeOperation = 'destination-out'
        lctx.strokeStyle = '#000'
        lctx.lineWidth = Math.max(1.5, Math.min(2.6, size * 0.022))
        lctx.lineCap = 'butt'
        const angles = [0, frac * Math.PI * 2]
        for (let ai = 0; ai < 2; ai++) {
          const rad = angles[ai] - Math.PI / 2
          lctx.beginPath()
          lctx.moveTo(cx + Math.cos(rad) * Math.max(0, rIn - 1), cy + Math.sin(rad) * Math.max(0, rIn - 1))
          lctx.lineTo(cx + Math.cos(rad) * (rOut + 1.5), cy + Math.sin(rad) * (rOut + 1.5))
          lctx.stroke()
        }
        lctx.restore()
      }
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.drawImage(layer, 0, 0)
  }, [size, ringsKey, showDial, mode, variant, props.thickness])

  return (
    <div class="pd-ring pd-ring--dither" data-part="gauge" style={{ width: size + 'px', height: size + 'px' }}>
      <canvas ref={cvRef} style={{ width: size + 'px', height: size + 'px', display: 'block' }} aria-hidden="true" />
      {props.center ? (
        <span class="pd-ring__t" data-part="num" style={{ fontSize: (props.centerSize || Math.max(10, Math.round(size * 0.21))) + 'px' }}>
          {props.center}
        </span>
      ) : null}
    </div>
  )
}

/* ---------- 2. DitherAreaCanvas (port of Knowns UI DitherLineChart / HalftoneCartesianSurface) ---------- */

export interface DitherLineSeries {
  values: number[]
  color: string
  area?: number
  width?: number
  dot?: boolean
}

interface Pt {
  x: number
  y: number
}

/** Monotone cubic tangents matching charts.tsx monotone(), drawn directly onto Canvas 2D (no Path2D string). */
function traceMonotone(ctx: CanvasRenderingContext2D, pts: Pt[]) {
  const n = pts.length
  if (n === 0) return
  if (n === 1) {
    ctx.moveTo(pts[0].x, pts[0].y)
    return
  }
  const dx: number[] = []
  const m: number[] = []
  for (let i = 0; i < n - 1; i++) {
    const w = pts[i + 1].x - pts[i].x
    dx.push(w)
    m.push((pts[i + 1].y - pts[i].y) / (w || 1))
  }
  const t: number[] = [m[0] || 0]
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2)
  t.push(m[n - 2] || 0)
  for (let i = 0; i < n - 1; i++) {
    const mi = m[i] || 0
    if (mi === 0) {
      t[i] = 0
      t[i + 1] = 0
    } else {
      const a = t[i] / mi
      const b = t[i + 1] / mi
      const s = a * a + b * b
      if (s > 9) {
        const k = 3 / Math.sqrt(s)
        t[i] = k * a * mi
        t[i + 1] = k * b * mi
      }
    }
  }
  ctx.moveTo(pts[0].x, pts[0].y)
  for (let i = 0; i < n - 1; i++) {
    const h = (dx[i] || 0) / 3
    ctx.bezierCurveTo(
      pts[i].x + h,
      pts[i].y + t[i] * h,
      pts[i + 1].x - h,
      pts[i + 1].y - t[i + 1] * h,
      pts[i + 1].x,
      pts[i + 1].y
    )
  }
}

export function DitherAreaCanvas(props: {
  w: number
  h: number
  series: DitherLineSeries[]
  lo: number
  hi: number
  slots: number
  grid?: boolean
  inset?: number
  pitch?: number
}) {
  const cvRef = useRef<HTMLCanvasElement | null>(null)
  const w = Math.max(8, Math.round(props.w))
  const h = Math.max(8, Math.round(props.h))
  const inset = props.inset === undefined ? 3 : props.inset
  const mode = LOOK.mode
  const variant = LOOK.variant
  const sig =
    w +
    'x' +
    h +
    ':' +
    props.lo +
    ':' +
    props.hi +
    ':' +
    props.slots +
    ':' +
    (props.grid ? 1 : 0) +
    ':' +
    props.series
      .map((s) => s.color + ':' + s.values.length + ':' + (s.values.length ? Math.round(s.values[s.values.length - 1] * 10) : 0) + ':' + (s.values.length > 1 ? Math.round(s.values[0] * 10) : 0))
      .join('|')

  useEffect(() => {
    const cv = cvRef.current
    if (!cv) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? Math.min(2, window.devicePixelRatio) : 1
    const W = Math.max(1, Math.round(w * dpr))
    const H = Math.max(1, Math.round(h * dpr))
    if (cv.width !== W || cv.height !== H) {
      cv.width = W
      cv.height = H
    }
    const pitch = props.pitch || (h >= 60 ? 3 : 2)
    const cs = cellSize(pitch, dpr)
    const cols = Math.max(1, Math.ceil(W / cs))
    const rows = Math.max(1, Math.ceil(H / cs))
    const cellCss = cs / dpr

    const cells = document.createElement('canvas')
    cells.width = cols
    cells.height = rows
    const mask = document.createElement('canvas')
    mask.width = cols
    mask.height = rows
    const cctx = cells.getContext('2d')
    const mctx = mask.getContext('2d')
    if (!cctx || !mctx) return

    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, W, H)

    const base = h - inset
    const gridRgb: Rgb = mode === 'light' ? [23, 22, 20] : [240, 239, 233]

    // 1. Dotted axis gridlines + crisp baseline (Knowns UI DitherLineChart chrome)
    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (props.grid || h >= 34) {
      const steps = props.grid ? 3 : 2
      ctx.strokeStyle = rgbaStr(gridRgb, mode === 'light' ? 0.16 : 0.13)
      ctx.lineWidth = 1
      ctx.setLineDash([1.5, 4])
      for (let k = 1; k <= steps; k++) {
        const y = Math.round(inset + ((h - inset * 2) * k) / (steps + 1)) + 0.5
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.lineTo(w, y)
        ctx.stroke()
      }
      ctx.setLineDash([])
    }
    ctx.strokeStyle = rgbaStr(gridRgb, mode === 'light' ? 0.24 : 0.18)
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(0, Math.round(base) + 0.5)
    ctx.lineTo(w, Math.round(base) + 0.5)
    ctx.stroke()
    ctx.restore()

    const span = props.hi > props.lo ? props.hi - props.lo : 1
    const slots = Math.max(2, props.slots)
    const built: { pts: Pt[]; se: DitherLineSeries; idx: number; tone: DitherToneRgb; topY: number }[] = []
    for (let i = 0; i < props.series.length; i++) {
      const se = props.series[i]
      const vals = se.values.slice(-slots)
      if (!vals.length) continue
      const pts: Pt[] = []
      const off = slots - vals.length
      let topY = base
      for (let j = 0; j < vals.length; j++) {
        const x = inset + ((off + j) / Math.max(1, slots - 1)) * Math.max(1, w - inset * 2)
        const clamped = Math.min(props.hi, Math.max(props.lo, vals[j]))
        const y = h - inset - ((clamped - props.lo) / span) * Math.max(1, h - inset * 2)
        if (y < topY) topY = y
        pts.push({ x: x, y: y })
      }
      built.push({ pts: pts, se: se, idx: i, tone: deriveTone(se.color, mode, cv), topY: topY })
    }
    if (!built.length) return

    const out = cctx.createImageData(cols, rows)
    const buf = out.data
    const kScale = dpr / cs
    const baseRow = base / cellCss

    // 2. Feathered base fill + ordered Bayer 8x8 halftone area cells (back-to-front)
    for (let i = built.length - 1; i >= 0; i--) {
      const it = built[i]
      if (it.pts.length < 2) continue
      const wantArea = it.se.area === undefined ? i === 0 : it.se.area > 0
      if (!wantArea) continue

      const first = it.pts[0]
      const last = it.pts[it.pts.length - 1]
      const cRgb = parseRgb(it.se.color, cv)

      // Feathered translucent base wash under the Bayer cells
      ctx.save()
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.beginPath()
      traceMonotone(ctx, it.pts)
      ctx.lineTo(last.x, base)
      ctx.lineTo(first.x, base)
      ctx.closePath()
      const grad = ctx.createLinearGradient(0, it.topY, 0, base)
      const baseRgb = mode === 'light' ? it.tone.base : cRgb
      grad.addColorStop(0, rgbaStr(baseRgb, mode === 'light' ? 0.56 : 0.24))
      grad.addColorStop(0.65, rgbaStr(baseRgb, mode === 'light' ? 0.28 : 0.10))
      grad.addColorStop(1, rgbaStr(baseRgb, 0.02))
      ctx.fillStyle = grad
      ctx.fill()
      ctx.restore()

      // Rasterise curve area mask onto cell grid
      mctx.setTransform(1, 0, 0, 1, 0, 0)
      mctx.clearRect(0, 0, cols, rows)
      mctx.setTransform(kScale, 0, 0, kScale, 0, 0)
      mctx.fillStyle = '#fff'
      mctx.beginPath()
      traceMonotone(mctx, it.pts)
      mctx.lineTo(last.x, base)
      mctx.lineTo(first.x, base)
      mctx.closePath()
      mctx.fill()
      const mData = mctx.getImageData(0, 0, cols, rows).data

      // On dark cards, bright halftone ink dots pop crisply; on light Paper, deep print ink dots read like Risograph
      const inkRgb = mode === 'light' ? it.tone.ink : cRgb

      for (let c = 0; c < cols; c++) {
        let topRow = -1
        for (let r = 0; r < rows; r++) {
          if (mData[(r * cols + c) * 4 + 3] >= 128) {
            topRow = r
            break
          }
        }
        if (topRow < 0) continue
        const colSpan = Math.max(1, baseRow - topRow)
        for (let r = topRow; r < rows; r++) {
          const idx = r * cols + c
          if (mData[idx * 4 + 3] < 128) continue
          const p = idx * 4
          buf[p + 3] = 0
          const normY = (r + 0.5 - topRow) / colSpan
          const density = areaCellDensity(normY, it.idx)
          const threshold = BAYER8[((r & 7) << 3) + (c & 7)]
          if (density > threshold) {
            buf[p] = inkRgb[0]
            buf[p + 1] = inkRgb[1]
            buf[p + 2] = inkRgb[2]
            buf[p + 3] = mode === 'light' ? 235 : 210
          }
        }
      }
    }

    cctx.putImageData(out, 0, 0)

    // 3. Blit Bayer cells once clipped cleanly to the smooth curve area(s)
    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    let hasClip = false
    ctx.beginPath()
    for (let i = built.length - 1; i >= 0; i--) {
      const it = built[i]
      const wantArea = it.se.area === undefined ? i === 0 : it.se.area > 0
      if (!wantArea || it.pts.length < 2) continue
      traceMonotone(ctx, it.pts)
      ctx.lineTo(it.pts[it.pts.length - 1].x, base)
      ctx.lineTo(it.pts[0].x, base)
      ctx.closePath()
      hasClip = true
    }
    if (hasClip) {
      ctx.clip()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(cells, 0, 0, cols * cs, rows * cs)
    }
    ctx.restore()

    // 4. Stroke crisp antialiased ridge line(s) + square pixel end-marker
    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    for (let i = built.length - 1; i >= 0; i--) {
      const it = built[i]
      if (it.pts.length > 1) {
        ctx.beginPath()
        traceMonotone(ctx, it.pts)
        ctx.strokeStyle = rgbaStr(it.tone.stroke, 1)
        ctx.lineWidth = it.se.width || 1.8
        ctx.stroke()
      }
      if (it.se.dot) {
        const lp = it.pts[it.pts.length - 1]
        const s = Math.max(3, Math.round(cellCss * 1.5))
        ctx.fillStyle = rgbaStr(it.tone.stroke, 1)
        ctx.fillRect(Math.round(lp.x - s / 2), Math.round(lp.y - s / 2), s, s)
      }
    }
    ctx.restore()
  }, [sig, mode, variant, props.pitch])

  return <canvas ref={cvRef} style={{ width: w + 'px', height: h + 'px', display: 'block' }} aria-hidden="true" />
}

/* ---------- 3. DitherBarCanvas (horizontal two-tone Bayer 8x8 meter, Knowns UI DitherBarChart look) ---------- */

export function DitherBarCanvas(props: {
  value: number
  color: string
  thick: number
  limit?: number
  warn?: boolean
  slotIndex?: number
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const cvRef = useRef<HTMLCanvasElement | null>(null)
  const v = Math.min(100, Math.max(0, props.value))
  const h = Math.max(6, Math.round(props.thick))
  const mode = LOOK.mode
  const variant = LOOK.variant
  const slotIdx = props.slotIndex || 0

  useEffect(() => {
    const wrap = wrapRef.current
    const cv = cvRef.current
    if (!wrap || !cv) return
    const ctx = cv.getContext('2d')
    if (!ctx) return

    const draw = () => {
      const w = Math.max(24, wrap.clientWidth || 120)
      const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? Math.min(2, window.devicePixelRatio) : 1
      const W = Math.max(1, Math.round(w * dpr))
      const H = Math.max(1, Math.round(h * dpr))
      if (cv.width !== W || cv.height !== H) {
        cv.width = W
        cv.height = H
      }
      const pitch = h >= 14 ? 3 : 2
      const cs = cellSize(pitch, dpr)
      const cols = Math.max(1, Math.ceil(W / cs))
      const rows = Math.max(1, Math.ceil(H / cs))
      const cellCss = cs / dpr

      const cells = document.createElement('canvas')
      cells.width = cols
      cells.height = rows
      const cctx = cells.getContext('2d')
      if (!cctx) return

      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, W, H)

      const fillW = (v / 100) * w
      const tone = deriveTone(props.color, mode, wrap)
      const trackDot: Rgb = mode === 'light' ? [23, 22, 20] : [240, 239, 233]

      // 1. Paint solid warm/tinted base plate for the filled range
      if (fillW > 0.5) {
        ctx.save()
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.fillStyle = rgbaStr(tone.base, 1)
        ctx.fillRect(0, 0, fillW, h)
        ctx.restore()
      }

      // 2. Ordered Bayer 8x8 cells: sparse dotted track outside fillW, two-tone directional halftone inside fillW
      const img = cctx.createImageData(cols, rows)
      const buf = img.data
      const spanX = Math.max(cellCss, fillW)
      for (let r = 0; r < rows; r++) {
        const bayerRow = (r & 7) << 3
        const rowOff = r * cols
        for (let c = 0; c < cols; c++) {
          const px = (c + 0.5) * cellCss
          const threshold = BAYER8[bayerRow + (c & 7)]
          const p = (rowOff + c) * 4
          if (px <= fillW && fillW > 0.5) {
            // Dense Bayer ink toward the right leading crest, lighter print texture toward 0 (horizontal barCellDensity)
            const norm = 1 - Math.max(0, Math.min(1, px / spanX))
            const density = barCellDensity(norm, slotIdx)
            if (density > threshold) {
              buf[p] = tone.ink[0]
              buf[p + 1] = tone.ink[1]
              buf[p + 2] = tone.ink[2]
              buf[p + 3] = 255
            }
          } else {
            // Subtle dotted track
            if (0.16 > threshold) {
              buf[p] = trackDot[0]
              buf[p + 1] = trackDot[1]
              buf[p + 2] = trackDot[2]
              buf[p + 3] = mode === 'light' ? 58 : 48
            }
          }
        }
      }
      cctx.putImageData(img, 0, 0)

      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(cells, 0, 0, cols * cs, rows * cs)
    }

    draw()
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', draw)
      return () => window.removeEventListener('resize', draw)
    }
  }, [v, h, props.color, mode, variant, slotIdx])

  return (
    <div
      ref={wrapRef}
      class="pd-dbar pd-dbar--kn"
      data-part="gauge"
      style={{ height: h + 'px', borderRadius: Math.min(4, Math.round(h * 0.3)) + 'px' }}
      aria-hidden="true"
    >
      <canvas ref={cvRef} style={{ width: '100%', height: h + 'px', display: 'block' }} />
      {typeof props.limit === 'number' ? <i class="pd-mt__tick" style={{ left: props.limit + '%', top: '-2px', bottom: '-2px' }} /> : null}
    </div>
  )
}

/* ---------- 4. DitherColBars (vertical two-tone Bayer 8x8 columns, port of Knowns UI DitherBarChart) ---------- */

export function DitherColBars(props: {
  values: number[]
  color: string
  height: number
  slots: number
  domain: [number, number]
  inset?: number
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const cvRef = useRef<HTMLCanvasElement | null>(null)
  const h = Math.max(12, Math.round(props.height))
  const mode = LOOK.mode
  const variant = LOOK.variant
  const vals = props.values.slice(-props.slots)
  const sig = vals.length + ':' + (vals.length ? Math.round(vals[vals.length - 1] * 10) : 0) + ':' + props.slots + ':' + props.domain[0] + ':' + props.domain[1]

  useEffect(() => {
    const wrap = wrapRef.current
    const cv = cvRef.current
    if (!wrap || !cv) return
    const ctx = cv.getContext('2d')
    if (!ctx) return

    const draw = () => {
      const ins = props.inset || 0
      const w = Math.max(24, wrap.clientWidth || 160)
      const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? Math.min(2, window.devicePixelRatio) : 1
      const W = Math.max(1, Math.round(w * dpr))
      const H = Math.max(1, Math.round(h * dpr))
      if (cv.width !== W || cv.height !== H) {
        cv.width = W
        cv.height = H
      }
      const pitch = h >= 48 ? 3 : 2
      const cs = cellSize(pitch, dpr)
      const cols = Math.max(1, Math.ceil(W / cs))
      const rows = Math.max(1, Math.ceil(H / cs))
      const cellCss = cs / dpr

      const cells = document.createElement('canvas')
      cells.width = cols
      cells.height = rows
      const cctx = cells.getContext('2d')
      if (!cctx) return

      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, W, H)

      const lo = props.domain[0]
      const hi = props.domain[1] > lo ? props.domain[1] : lo + 1
      const empty = props.slots - vals.length
      const plotW = Math.max(1, w - ins * 2)
      const band = plotW / Math.max(1, props.slots)
      const bw = Math.max(2, band * 0.72)
      const tone = deriveTone(props.color, mode, wrap)

      const baseY = Math.max(4, h - 3)
      const plotH = Math.max(4, baseY - 2)
      const gridRgb: Rgb = mode === 'light' ? [23, 22, 20] : [240, 239, 233]
      // Crisp baseline rule aligned with DitherAreaCanvas
      ctx.save()
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.strokeStyle = rgbaStr(gridRgb, mode === 'light' ? 0.22 : 0.18)
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(ins, Math.round(baseY) + 0.5)
      ctx.lineTo(w - ins, Math.round(baseY) + 0.5)
      ctx.stroke()
      ctx.restore()

      const rects: { x0: number; y0: number; x1: number; y1: number; alpha: number }[] = []
      for (let i = 0; i < props.slots; i++) {
        const v = i < empty ? null : vals[i - empty]
        if (v === null) continue
        const frac = Math.max(0.06, Math.min(1, (v - lo) / (hi - lo)))
        const bh = frac * plotH
        const x0 = ins + i * band + (band - bw) / 2
        rects.push({ x0: x0, y0: baseY - bh, x1: x0 + bw, y1: baseY, alpha: i === props.slots - 1 ? 1 : 0.72 })
      }

      // 1. Solid base plates
      ctx.save()
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i]
        ctx.globalAlpha = r.alpha
        ctx.fillStyle = rgbaStr(tone.base, 1)
        ctx.fillRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0)
      }
      ctx.restore()

      // 2. Two-tone Bayer 8x8 vertical gradient cells (dense ink at crest -> lighter texture at base)
      const img = cctx.createImageData(cols, rows)
      const buf = img.data
      for (let i = 0; i < rects.length; i++) {
        const rect = rects[i]
        const aByte = Math.round(255 * rect.alpha)
        const minCol = Math.max(0, Math.floor(rect.x0 / cellCss))
        const maxCol = Math.min(cols - 1, Math.ceil(rect.x1 / cellCss) - 1)
        const minRow = Math.max(0, Math.floor(rect.y0 / cellCss))
        const maxRow = Math.min(rows - 1, Math.ceil(rect.y1 / cellCss) - 1)
        const spanY = Math.max(cellCss, rect.y1 - rect.y0)
        for (let r = minRow; r <= maxRow; r++) {
          const py = (r + 0.5) * cellCss
          const normY = (py - rect.y0) / spanY
          const density = barCellDensity(normY, 0)
          const bayerRow = (r & 7) << 3
          const rowOff = r * cols
          for (let c = minCol; c <= maxCol; c++) {
            const threshold = BAYER8[bayerRow + (c & 7)]
            if (density > threshold) {
              const p = (rowOff + c) * 4
              buf[p] = tone.ink[0]
              buf[p + 1] = tone.ink[1]
              buf[p + 2] = tone.ink[2]
              buf[p + 3] = aByte
            }
          }
        }
      }
      cctx.putImageData(img, 0, 0)

      ctx.save()
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.beginPath()
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i]
        ctx.rect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0)
      }
      ctx.clip()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(cells, 0, 0, cols * cs, rows * cs)
      ctx.restore()
    }

    draw()
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', draw)
      return () => window.removeEventListener('resize', draw)
    }
  }, [sig, h, props.color, props.inset, mode, variant])

  return (
    <div ref={wrapRef} class="pd-bars pd-bars--dither" style={{ height: h + 'px' }} aria-hidden="true">
      <canvas ref={cvRef} style={{ width: '100%', height: h + 'px', display: 'block' }} />
    </div>
  )
}

/* ---------- 5. DitherGaugeCanvas (240-deg Bayer 8x8 arc gauge + outer dotted dial) ---------- */

export function DitherGaugeCanvas(props: { value: number; size: number; color: string }) {
  const cvRef = useRef<HTMLCanvasElement | null>(null)
  const w = Math.max(36, Math.round(props.size))
  const h = Math.round(w * 0.7)
  const v = Math.min(100, Math.max(0, props.value))
  const mode = LOOK.mode
  const variant = LOOK.variant

  useEffect(() => {
    const cv = cvRef.current
    if (!cv) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? Math.min(2, window.devicePixelRatio) : 1
    const W = Math.max(1, Math.round(w * dpr))
    const H = Math.max(1, Math.round(h * dpr))
    if (cv.width !== W || cv.height !== H) {
      cv.width = W
      cv.height = H
    }
    const pitch = w >= 90 ? 3 : 2
    const cs = cellSize(pitch, dpr)
    const cols = Math.max(1, Math.ceil(W / cs))
    const rows = Math.max(1, Math.ceil(H / cs))
    const cellCss = cs / dpr

    const cells = document.createElement('canvas')
    cells.width = cols
    cells.height = rows
    const cctx = cells.getContext('2d')
    if (!cctx) return

    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, W, H)

    const cx = w / 2
    const cy = w * 0.48
    const rOut = w * 0.41
    const rIn = rOut * 0.72
    const startRad = (150 * Math.PI) / 180
    const sweepRad = (240 * Math.PI) / 180
    const endRad = startRad + sweepRad
    const activeEnd = startRad + (sweepRad * v) / 100

    const tone = deriveTone(props.color, mode, cv)
    const trackBase: Rgb = mode === 'light' ? [220, 213, 200] : [42, 46, 58]
    const trackInk: Rgb = mode === 'light' ? [168, 160, 146] : [76, 82, 98]

    // Dotted outer arc ticks
    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const rDial = rOut + Math.max(4, w * 0.045)
    const dotColor: Rgb = mode === 'light' ? [23, 22, 20] : [240, 239, 233]
    ctx.fillStyle = rgbaStr(dotColor, 0.28)
    for (let i = 0; i <= 24; i++) {
      const a = startRad + (sweepRad * i) / 24
      ctx.beginPath()
      ctx.arc(cx + Math.cos(a) * rDial, cy + Math.sin(a) * rDial, i % 6 === 0 ? 1.3 : 0.75, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()

    const paintArc = (a0: number, a1: number, baseRgb: Rgb, inkRgb: Rgb, specIdx: number, alpha: number) => {
      if (a1 - a0 <= 0.002) return
      const spec = ditherGradientSpec(specIdx)
      const ux = Math.cos(spec.angle)
      const uy = Math.sin(spec.angle)
      const img = cctx.createImageData(cols, rows)
      const buf = img.data
      for (let r = 0; r < rows; r++) {
        const py = (r + 0.5) * cellCss
        const ny = (py - cy) / rOut
        const bayerRow = (r & 7) << 3
        const rowOff = r * cols
        for (let c = 0; c < cols; c++) {
          const px = (c + 0.5) * cellCss
          const nx = (px - cx) / rOut
          const t = Math.max(0, Math.min(1, (nx * ux + ny * uy + 1.2) / 2.4))
          const density = spec.dense + (spec.sparse - spec.dense) * t
          if (density > BAYER8[bayerRow + (c & 7)]) {
            const p = (rowOff + c) * 4
            buf[p] = inkRgb[0]
            buf[p + 1] = inkRgb[1]
            buf[p + 2] = inkRgb[2]
            buf[p + 3] = 255
          }
        }
      }
      cctx.putImageData(img, 0, 0)

      ctx.save()
      ctx.globalAlpha = alpha
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      traceWedge(ctx, cx, cy, rOut, rIn, a0, a1)
      ctx.clip()
      ctx.fillStyle = rgbaStr(baseRgb, 1)
      ctx.fillRect(0, 0, w, h)
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(cells, 0, 0, cols * cs, rows * cs)
      ctx.restore()
    }

    paintArc(startRad, endRad, trackBase, trackInk, 2, mode === 'light' ? 0.65 : 0.52)
    if (v >= 0.5) paintArc(startRad, activeEnd, tone.base, tone.ink, 0, 1)
  }, [w, h, v, props.color, mode, variant])

  return <canvas ref={cvRef} class="pd-gauge" style={{ width: w + 'px', height: h + 'px', display: 'block' }} aria-hidden="true" />
}
