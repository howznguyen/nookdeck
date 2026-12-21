/**
 * Pure Safari-12-safe Bayer 8x8 ordered-dither math ported from Knowns UI:
 *  - dither-chart-utils.ts: bayerMatrix(8), ditherGradientSpec, barCellDensity, areaCellDensity
 *  - dither-pie-chart-utils.ts: dialDotAngles, wedgeProjectionBounds, wedgeDensityAt
 * Zero DOM, zero JSX, safe to unit-test directly in Bun.
 */

export interface DitherGradientSpec {
  angle: number
  dense: number
  sparse: number
}

const GRADIENT_SPECS: DitherGradientSpec[] = [
  { angle: Math.PI * 0.22, dense: 0.86, sparse: 0.08 },
  { angle: Math.PI * 0.14, dense: 0.78, sparse: 0.42 },
  { angle: Math.PI * 0.18, dense: 0.68, sparse: 0.30 },
  { angle: Math.PI * 0.28, dense: 0.74, sparse: 0.22 },
  { angle: Math.PI * 0.34, dense: 0.72, sparse: 0.20 },
  { angle: Math.PI * 0.12, dense: 0.76, sparse: 0.28 },
]

/** Builds the normalised 8x8 Bayer ordered-dither threshold matrix (64 levels in (0, 1)). */
function buildBayer8(): Float32Array {
  let m: number[][] = [
    [0, 2],
    [3, 1],
  ]
  for (let s = 2; s < 8; s *= 2) {
    const next: number[][] = []
    for (let y = 0; y < s * 2; y++) next.push(new Array(s * 2))
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const v = m[y][x] * 4
        next[y][x] = v
        next[y][x + s] = v + 2
        next[y + s][x] = v + 3
        next[y + s][x + s] = v + 1
      }
    }
    m = next
  }
  const out = new Float32Array(64)
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) out[y * 8 + x] = (m[y][x] + 0.5) / 64
  }
  return out
}

export const BAYER8 = buildBayer8()

export function ditherGradientSpec(index: number): DitherGradientSpec {
  return GRADIENT_SPECS[Math.abs(index) % GRADIENT_SPECS.length] || GRADIENT_SPECS[0]
}

/** Two-tone Bayer ink density (0..1) inside a bar at normalised position `norm` (0 = dense crest, 1 = sparse base). */
export function barCellDensity(norm: number, seriesIndex: number): number {
  const t = Math.max(0, Math.min(1, norm))
  const spec = ditherGradientSpec(seriesIndex)
  const dense = Math.min(0.92, Math.max(0.68, spec.dense))
  const sparse = Math.min(0.32, Math.max(0.08, spec.sparse * 0.75))
  return dense + (sparse - dense) * t
}

/** Two-tone Bayer ink density (0..1) under an area curve (0 = curve ridge, 1 = baseline). */
export function areaCellDensity(normY: number, seriesIndex: number): number {
  const t = Math.max(0, Math.min(1, normY))
  const spec = ditherGradientSpec(seriesIndex)
  const dense = Math.min(0.86, Math.max(0.66, spec.dense))
  const sparse = 0.03
  return sparse + (dense - sparse) * Math.pow(1 - t, 1.15)
}

/** Outer dial dot angles around 0..2PI (0 = 12 o'clock), skipping a small clearing around the 4 cardinal crosshairs. */
export function dialDotAngles(count: number, cardinalClearance: number): number[] {
  const tau = Math.PI * 2
  const cardinals = [0, Math.PI / 2, Math.PI, Math.PI * 1.5]
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    const a = (i / count) * tau
    let near = false
    for (let k = 0; k < 4; k++) {
      const diff = Math.abs(a - cardinals[k])
      if (Math.min(diff, tau - diff) < cardinalClearance) {
        near = true
        break
      }
    }
    if (!near) out.push(a)
  }
  return out
}

export function wedgeProjectionBounds(from: number, to: number, ux: number, uy: number, innerRatio: number): [number, number] {
  const span = to - from
  if (span <= 0.0001) return [-1, 1]
  let lo = Infinity
  let hi = -Infinity
  const include = (x: number, y: number) => {
    const p = x * ux + y * uy
    if (p < lo) lo = p
    if (p > hi) hi = p
  }
  if (innerRatio <= 0.001) include(0, 0)
  const steps = Math.max(6, Math.ceil((span / (Math.PI * 2)) * 24))
  for (let s = 0; s <= steps; s++) {
    const a = from + (span * s) / steps - Math.PI / 2
    const ca = Math.cos(a)
    const sa = Math.sin(a)
    include(ca, sa)
    if (innerRatio > 0.001) include(ca * innerRatio, sa * innerRatio)
  }
  if (!isFinite(lo) || !isFinite(hi) || hi - lo < 1e-4) return [-1, 1]
  return [lo, hi]
}

export function wedgeDensityAt(nx: number, ny: number, ux: number, uy: number, lo: number, hi: number, dense: number, sparse: number): number {
  const span = Math.max(1e-4, hi - lo)
  const t = Math.max(0, Math.min(1, (nx * ux + ny * uy - lo) / span))
  return dense + (sparse - dense) * t
}
