import { useRef } from 'preact/hooks'
import { DitherBarCanvas, DitherColBars, DitherPieRing } from './dither-charts'
import { BAYER } from './dither-logic'
import { LOOK, PAL } from './theme'
const f = (n: number) => Math.round(n * 100) / 100

/**
 * Extra metric charts in the Knowns UI chart style (chart.tsx bars with rounded tops, chart-radial.tsx rounded ends / donut look,
 * usage-meter.tsx limit tick). Window downsampling for the client side history (one sample every ~2 s, up to 450).
 */

export const SAMPLE_SEC = 2

/** The last `windowSec` seconds of a history, averaged down to at most `slots` points. */
export function windowSeries(a: number[], windowSec: number, slots: number): number[] {
  const n = Math.max(2, Math.min(a.length, Math.round(windowSec / SAMPLE_SEC)))
  const w = a.slice(-n)
  if (w.length <= slots) return w
  const out: number[] = []
  for (let i = 0; i < slots; i++) {
    const from = Math.floor((i * w.length) / slots)
    const to = Math.max(from + 1, Math.floor(((i + 1) * w.length) / slots))
    let sum = 0
    for (let j = from; j < to; j++) sum += w[j]
    out.push(sum / (to - from))
  }
  return out
}

/** Column history: rounded tops, a small gap, newest on the right. Missing slots stay empty on the left so bars keep their width. */
export function BarSpark(props: { values: number[]; color: string; height: number; slots: number; domain: [number, number]; inset?: number }) {
  if (LOOK.dither) {
    return <DitherColBars values={props.values} color={props.color} height={props.height} slots={props.slots} domain={props.domain} inset={props.inset} />
  }
  const lo = props.domain[0]
  const hi = props.domain[1] > lo ? props.domain[1] : lo + 1
  const vals = props.values.slice(-props.slots)
  const empty = props.slots - vals.length
  const cols = []
  for (let i = 0; i < props.slots; i++) {
    const v = i < empty ? null : vals[i - empty]
    const last = i === props.slots - 1
    const h = v === null ? 0 : Math.max(4, Math.min(100, ((v - lo) / (hi - lo)) * 100))
    cols.push(
      <div class="pd-bars__c" key={i}>
        {v === null ? null : <i style={{ height: h + '%', background: props.color, opacity: last ? 1 : 0.55 }} />}
      </div>
    )
  }
  const ins = props.inset || 0
  return (
    <div class="pd-bars" style={{ height: props.height + 'px', padding: '0 ' + ins + 'px' }} aria-hidden="true">
      {cols}
    </div>
  )
}

/** Donut: used share with rounded ends and a small gap to the free share (faint). */
export function Donut(props: { size: number; used: number; color: string; center?: string; centerSize?: number }) {
  if (LOOK.dither) {
    return <DitherPieRing size={props.size} rings={[{ value: props.used, goal: 100, color: props.color }]} center={props.center} centerSize={props.centerSize} />
  }
  const R = props.size / 2
  const stroke = Math.max(5, Math.min(18, Math.round(props.size * 0.15)))
  const rad = R - stroke / 2 - 1
  const len = 2 * Math.PI * rad
  const p = Math.min(1, Math.max(0, props.used / 100))
  const gap = 3
  const arcs: any[] = []
  const rot = (frac: number) => 'rotate(' + f(-90 + frac * 360) + ' ' + R + ' ' + R + ')'
  const seg = (k: string, from: number, span: number, color: string, op: number) => {
    const dash = len * span - gap - stroke
    if (dash < 0.5) return
    const off = (gap + stroke) / 2 / len
    arcs.push(<circle key={k} cx={R} cy={R} r={rad} fill="none" stroke={color} stroke-opacity={op} stroke-width={stroke} stroke-linecap="round" stroke-dasharray={f(dash) + ' ' + f(len)} transform={rot(from + off)} />)
  }
  if (p <= 0.005) arcs.push(<circle key="f" cx={R} cy={R} r={rad} fill="none" stroke={props.color} stroke-opacity="0.22" stroke-width={stroke} />)
  else if (p >= 0.995) arcs.push(<circle key="u" cx={R} cy={R} r={rad} fill="none" stroke={props.color} stroke-width={stroke} />)
  else {
    seg('f', p, 1 - p, props.color, 0.22)
    seg('u', 0, p, props.color, 1)
  }
  return (
    <div class="pd-ring" data-part="gauge" style={{ width: props.size + 'px', height: props.size + 'px' }}>
      <svg width={props.size} height={props.size} viewBox={'0 0 ' + props.size + ' ' + props.size} aria-hidden="true">
        {arcs}
      </svg>
      {props.center ? (
        <span class="pd-ring__t" data-part="num" style={{ fontSize: (props.centerSize || Math.max(10, Math.round(props.size * 0.22))) + 'px' }}>
          {props.center}
        </span>
      ) : null}
    </div>
  )
}

/** One horizontal meter with a limit tick (usage-meter.tsx look: round track, fill, hairline at the limit). */
export function MeterBar(props: { value: number; limit?: number; color: string; thick: number }) {
  const v = Math.min(100, Math.max(0, props.value))
  const over = typeof props.limit === 'number' && v >= props.limit
  if (LOOK.dither) {
    return <DitherBarCanvas value={v} color={over ? PAL.error : props.color} thick={Math.max(8, props.thick)} limit={props.limit} />
  }
  return (
    <div class="pd-mt" data-part="gauge" style={{ height: props.thick + 'px', borderRadius: props.thick + 'px' }} aria-hidden="true">
      <div class="pd-mt__fill" style={{ width: v + '%', background: over ? PAL.error : props.color, borderRadius: props.thick + 'px' }} />
      {typeof props.limit === 'number' ? <i class="pd-mt__tick" style={{ left: props.limit + '%', top: '-2px', bottom: '-2px' }} /> : null}
    </div>
  )
}

let ditherSeq = 0

/** Builds SVG <rect> dots for one 4x4 Bayer tile at density `threshold` (0..16), cell size `cell` px. */
function bayerPatternRects(threshold: number, cell: number, fill: string, opacity: number) {
  const rects: any[] = []
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      if (BAYER[r][c] < threshold) {
        rects.push(<rect key={r + '-' + c} x={c * cell} y={r * cell} width={cell} height={cell} fill={fill} fill-opacity={opacity} />)
      }
    }
  }
  return rects
}

/**
 * Safari-12-safe Bayer 4x4 ordered-dither halftone horizontal meter bar (inspired by Knowns UI dither-bar-chart).
 * Track uses a sparse Bayer dot field; fill uses a dense halftone plate with a stippled dithered leading edge.
 */
export function DitherBar(props: { value: number; color: string; thick: number; limit?: number; warn?: boolean }) {
  const idRef = useRef(0)
  if (!idRef.current) idRef.current = ++ditherSeq
  const v = Math.min(100, Math.max(0, props.value))
  const over = props.warn || (typeof props.limit === 'number' && v >= props.limit)
  const fill = over ? PAL.error : props.color
  if (typeof HTMLCanvasElement !== 'undefined') {
    return <DitherBarCanvas value={v} color={fill} thick={Math.max(8, props.thick)} limit={props.limit} warn={props.warn} />
  }
  const h = Math.max(8, Math.round(props.thick))
  const cell = h >= 18 ? 3 : 2
  const tile = cell * 4
  const pidTrack = 'pd-db-t-' + idRef.current
  const pidFill = 'pd-db-f-' + idRef.current
  const pidEdge = 'pd-db-e-' + idRef.current
  const edgeW = v > 3 && v < 99 ? Math.min(v, 7) : 0
  const bodyW = Math.max(0, v - edgeW)
  return (
    <div class="pd-dbar" data-part="gauge" style={{ height: h + 'px', borderRadius: Math.min(6, Math.round(h * 0.35)) + 'px' }} aria-hidden="true">
      <svg width="100%" height={h} preserveAspectRatio="none" class="pd-dbar__svg">
        <defs>
          <pattern id={pidTrack} width={tile} height={tile} patternUnits="userSpaceOnUse">
            {bayerPatternRects(3, cell, 'currentColor', 0.24)}
          </pattern>
          <pattern id={pidFill} width={tile} height={tile} patternUnits="userSpaceOnUse">
            {bayerPatternRects(13, cell, fill, 0.94)}
          </pattern>
          <pattern id={pidEdge} width={tile} height={tile} patternUnits="userSpaceOnUse">
            {bayerPatternRects(7, cell, fill, 0.85)}
          </pattern>
        </defs>
        <rect x="0" y="0" width="100%" height={h} fill={'url(#' + pidTrack + ')'} />
        {bodyW > 0 ? <rect x="0" y="0" width={f(bodyW) + '%'} height={h} fill={'url(#' + pidFill + ')'} /> : null}
        {edgeW > 0 ? <rect x={f(bodyW) + '%'} y="0" width={f(edgeW) + '%'} height={h} fill={'url(#' + pidEdge + ')'} /> : null}
      </svg>
      {typeof props.limit === 'number' ? <i class="pd-mt__tick" style={{ left: props.limit + '%', top: '-2px', bottom: '-2px' }} /> : null}
    </div>
  )
}
