import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { previewSound, unlockAudio } from './alarm-sound'
import { ditherLayout, fillNoise, glyphCells, glyphLayer, runsOf, scramble, type DitherLayout } from './dither-logic'
import { t } from './i18n'
import { AnimatedNumber, reducedMotion } from './knowns'
import { PAL, readableOn, tint } from './theme'
import {
  advancePhase,
  createTimerState,
  dayKeyOf,
  ditherProgressBar,
  formatTimerMMSS,
  last7Days,
  LONG_BREAK_EVERY,
  parseStoredHistory,
  parseStoredTimerState,
  pauseTimer,
  recordFocusMinutes,
  remainingMs,
  resetTimer,
  resolveTimerOptions,
  selectPreset,
  startTimer,
  syncTimerOptions,
  tickTimer,
  timerProgress,
  type FocusDay,
  type FocusHistory,
  type TimerPhase,
  type TimerState,
} from './timer-logic'
import type { TimerOptions } from './types'

const STATE_PREFIX = 'pd.timer.state.'
const HIST_PREFIX = 'pd.timer.hist.'
const SCRAMBLE_MS = 420
const SCRAMBLE_STEP = 70
const HOLD_RESET_MS = 500
const DONE_PULSE_MS = 2600

interface Settle {
  box: { c0: number; r0: number; c1: number; r1: number }
  start: number
}

function loadJson(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch (e) {
    return null
  }
}

function saveJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch (e) {
    /* ignore quota / private mode */
  }
}

function buildPreviewState(opts?: TimerOptions): TimerState {
  const base = createTimerState(opts)
  // Show a lively mid-session preview (~32% elapsed) so progress ring and Bayer dither bar are visible in Manage.
  const rem = Math.round(base.durationMs * 0.68)
  return {
    mode: base.mode,
    phase: base.phase,
    status: 'paused',
    durationMs: base.durationMs,
    remainingMs: rem,
    deadline: null,
    completedSessions: base.mode === 'pomodoro' ? 1 : 0,
    quickMin: base.quickMin,
  }
}

function buildPreviewHistory(now: number): FocusHistory {
  const sample = [25, 50, 0, 75, 50, 25, 50]
  let h: FocusHistory = {}
  for (let i = 0; i < sample.length; i++) {
    const ts = now - (sample.length - 1 - i) * 86400000
    h = recordFocusMinutes(h, dayKeyOf(ts), sample[i])
  }
  return h
}

function phaseLabel(phase: TimerPhase): string {
  if (phase === 'work') return t('Focus')
  if (phase === 'break') return t('Break')
  if (phase === 'longBreak') return t('Long break')
  return t('Timer')
}

function formatTotalMinutes(mins: number): string {
  if (mins >= 60) {
    const h = Math.floor(mins / 60)
    const m = mins % 60
    return m > 0 ? h + 'h ' + m + 'm' : h + 'h'
  }
  return mins + 'm'
}

function PlayIcon(props: { size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={props.size} height={props.size} fill="currentColor" aria-hidden="true">
      <path d="M7.5 5.25a.75.75 0 0 1 1.13-.65l11 6.75a.75.75 0 0 1 0 1.3l-11 6.75a.75.75 0 0 1-1.13-.65V5.25z" />
    </svg>
  )
}

function PauseIcon(props: { size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={props.size} height={props.size} fill="currentColor" aria-hidden="true">
      <rect x="6" y="5" width="4.2" height="14" rx="1.4" />
      <rect x="13.8" y="5" width="4.2" height="14" rx="1.4" />
    </svg>
  )
}

function ResetIcon(props: { size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={props.size} height={props.size} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  )
}

function SkipIcon(props: { size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={props.size} height={props.size} fill="currentColor" aria-hidden="true">
      <path d="M5.5 5.6a.75.75 0 0 1 1.14-.64l8.36 5.4a.75.75 0 0 1 0 1.28l-8.36 5.4a.75.75 0 0 1-1.14-.64V5.6z" />
      <rect x="16.8" y="5" width="2.4" height="14" rx="1" />
    </svg>
  )
}

/**
 * Ordered-dither ASCII countdown display reusing Nookdeck's dither-logic engine:
 * - Bayer 4x4 halftone glyph strokes and 1-cell falloff
 * - Subtle background shimmer while running
 * - Scramble settle transition whenever the minute value (or phase/preset) changes
 * - Crisp Bayer ordered-dither progress bar beneath the digits
 */
function DitherDisplay(props: {
  mm: string
  ss: string
  width: number
  height: number
  progress: number
  running: boolean
  accent?: string
  showBar: boolean
  seedKey: string
}) {
  const W = Math.max(40, Math.floor(props.width))
  const barH = props.showBar ? 14 : 0
  const H = Math.max(24, Math.floor(props.height - barH))
  const inp = { hh: props.mm, mm: props.ss, ss: '', ap: '', label: '', date: '' }
  const layoutKey = W + 'x' + H + '|' + props.mm + ':' + props.ss
  const L = useMemo(() => ditherLayout(W, H, inp), [layoutKey])
  const layer = useMemo(() => glyphLayer(L), [L])
  const still = reducedMotion()
  const seed = 19 + W * 131 + H * 17
  const [shimmerTick, setShimmerTick] = useState(0)

  useEffect(() => {
    if (!props.running || still) return
    const id = window.setInterval(() => setShimmerTick((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [props.running, still])

  const tick = still || !props.running ? 0 : shimmerTick
  const grid = useMemo(() => fillNoise(layer, seed, tick), [layer, seed, tick])

  // Trigger scramble settle on minute change or phase/preset change (not every second tick).
  const prevLayout = useRef<DitherLayout | null>(null)
  const prevMinuteKey = useRef<string>(props.seedKey + '|' + props.mm)
  const settles = useRef<Settle[]>([])

  const minuteKey = props.seedKey + '|' + props.mm
  if (prevLayout.current !== L) {
    const old = prevLayout.current
    const hidden = typeof document !== 'undefined' && !!document.hidden
    const minuteChanged = prevMinuteKey.current !== minuteKey
    if (old && minuteChanged && !still && !hidden && old.mode === L.mode && old.cols === L.cols && old.rows === L.rows) {
      const now = Date.now()
      L.glyphs.forEach((g) => {
        if (g.part !== 'main') return
        let was = ''
        old.glyphs.forEach((o) => {
          if (o.part === 'main' && o.idx === g.idx) was = o.ch
        })
        if (was && was !== g.ch) {
          settles.current.push({ box: glyphCells(L, g), start: now })
        }
      })
    } else if (!old || old.cols !== L.cols || old.rows !== L.rows) {
      settles.current = []
    }
    prevLayout.current = L
    prevMinuteKey.current = minuteKey
  }

  const [frame, setFrame] = useState(0)
  const now = Date.now()
  settles.current = settles.current.filter((x) => now - x.start < SCRAMBLE_MS)
  const scrambling = settles.current.length > 0

  useEffect(() => {
    if (!scrambling) return
    const id = window.setTimeout(() => setFrame((f) => f + 1), SCRAMBLE_STEP)
    return () => clearTimeout(id)
  })

  let shown = grid
  settles.current.forEach((x) => {
    shown = scramble(shown, x.box, (now - x.start) / SCRAMBLE_MS, frame, seed)
  })

  const barCols = Math.max(8, Math.min(48, Math.floor((W - 8) / 6.6)))
  const bar = useMemo(() => ditherProgressBar(barCols, props.progress, tick & 3), [barCols, Math.round(props.progress * 200), tick & 3])

  return (
    <div class="pd-tmr__dither" style={{ width: W + 'px', height: props.height + 'px' }}>
      <div class="pd-tmr__dbox" style={{ width: W + 'px', height: H + 'px' }}>
        <pre
          class="pd-dt__g pd-tmr__dg"
          role="img"
          aria-label={props.mm + ':' + props.ss}
          style={{
            fontSize: L.f + 'px',
            lineHeight: L.cellH + 'px',
            left: L.offX + 'px',
            top: L.offY + 'px',
            width: L.cols * L.cellW + 'px',
            height: L.rows * L.cellH + 'px',
          }}
        >
          {shown.chars.map((row, r) => (
            <div key={r} class="pd-dt__r">
              {runsOf(row, shown.kinds[r]).map((run, i) => (
                <span key={i} class={'pd-dt__k' + run.k} style={(run.k === '1' || run.k === '3') && props.accent ? { color: props.accent } : undefined}>
                  {run.t}
                </span>
              ))}
            </div>
          ))}
        </pre>
      </div>
      {props.showBar ? (
        <pre class="pd-tmr__dbar" aria-hidden="true">
          {runsOf(bar.chars, bar.kinds).map((run, i) => (
            <span key={i} class={'pd-dt__k' + run.k} style={(run.k === '1' || run.k === '3') && props.accent ? { color: props.accent } : undefined}>
              {run.t}
            </span>
          ))}
        </pre>
      ) : null}
    </div>
  )
}

function FocusHistoryChart(props: { days: FocusDay[]; accent: string }) {
  let maxMin = 25
  let total = 0
  for (let i = 0; i < props.days.length; i++) {
    total += props.days[i].minutes
    if (props.days[i].minutes > maxMin) maxMin = props.days[i].minutes
  }
  const mutedBar = tint(props.accent, 0.38) || 'var(--pd-border-strong)'
  return (
    <div class="pd-tmr__hist" aria-label={t('7-day focus')}>
      <div class="pd-tmr__hmeta">
        <span class="pd-tmr__hlbl">{t('7d focus')}</span>
        <span class="pd-tmr__htot">{formatTotalMinutes(total)}</span>
      </div>
      <div class="pd-tmr__hbars" aria-hidden="true">
        {props.days.map((d, i) => {
          const isToday = i === props.days.length - 1
          const pct = d.minutes > 0 ? Math.max(18, Math.round((d.minutes / maxMin) * 100)) : 10
          return (
            <div key={d.day} class="pd-tmr__hcol" title={d.day + ': ' + d.minutes + 'm'}>
              <span
                class={'pd-tmr__hbar' + (d.minutes === 0 ? ' pd-tmr__hbar--zero' : '') + (isToday ? ' pd-tmr__hbar--today' : '')}
                style={{
                  height: pct + '%',
                  background: d.minutes > 0 ? (isToday ? props.accent : mutedBar) : undefined,
                }}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}

function SessionDots(props: { completed: number; isLongBreak: boolean; accent: string }) {
  const filled = props.isLongBreak ? LONG_BREAK_EVERY : props.completed % LONG_BREAK_EVERY
  const dots = [0, 1, 2, 3]
  return (
    <span class="pd-tmr__dots" aria-hidden="true">
      {dots.map((i) => (
        <i key={i} class={'pd-tmr__dot' + (i < filled ? ' pd-tmr__dot--on' : '')} style={i < filled ? { background: props.accent } : undefined} />
      ))}
    </span>
  )
}

export interface TimerTileProps {
  id: string
  opts?: TimerOptions
  tw: number
  th: number
  cw?: number
  ch?: number
  scale: number
  showLabel: boolean
  color?: string
  textColor?: string
  label?: string
  preview: boolean
}

export function TimerTile(props: TimerTileProps) {
  const resolved = useMemo(() => resolveTimerOptions(props.opts), [props.opts])
  const stateKey = STATE_PREFIX + props.id
  const histKey = HIST_PREFIX + props.id
  const stopSoundRef = useRef<(() => void) | null>(null)
  const holdRef = useRef<number>(0)
  const heldRef = useRef<boolean>(false)

  const [state, setState] = useState<TimerState>(() => {
    if (props.preview) return buildPreviewState(props.opts)
    const loaded = parseStoredTimerState(loadJson(stateKey), props.opts)
    return loaded
  })

  const [history, setHistory] = useState<FocusHistory>(() => {
    if (props.preview) return buildPreviewHistory(Date.now())
    return parseStoredHistory(loadJson(histKey))
  })

  const [now, setNow] = useState<number>(() => Date.now())
  const [doneUntil, setDoneUntil] = useState<number>(0)

  // Keep preview state synchronized when editing options in Manage.
  useEffect(() => {
    if (props.preview) {
      setState(buildPreviewState(props.opts))
      return
    }
    setState((prev) => {
      const synced = syncTimerOptions(prev, props.opts)
      if (synced !== prev) saveJson(stateKey, synced)
      return synced
    })
  }, [props.preview, props.id, resolved.mode, resolved.workMin, resolved.breakMin, resolved.longBreakMin, resolved.presets.join(',')])

  // Cleanup any active sound or hold timer on unmount.
  useEffect(() => {
    return () => {
      if (holdRef.current) clearTimeout(holdRef.current)
      if (stopSoundRef.current) {
        stopSoundRef.current()
        stopSoundRef.current = null
      }
    }
  }, [])

  const triggerComplete = (focusAdded?: number, ts?: number) => {
    const at = ts || Date.now()
    setDoneUntil(at + DONE_PULSE_MS)
    if (focusAdded && focusAdded > 0) {
      setHistory((prev) => {
        const next = recordFocusMinutes(prev, dayKeyOf(at), focusAdded)
        if (!props.preview) saveJson(histKey, next)
        return next
      })
    }
    if (!props.preview && resolved.sound !== 'none') {
      if (stopSoundRef.current) stopSoundRef.current()
      stopSoundRef.current = previewSound(resolved.sound)
    }
  }

  // Catch up on mount if a running timer finished while the deck was closed, and tick every 250ms while running.
  useEffect(() => {
    if (props.preview) return
    const check = () => {
      const tNow = Date.now()
      setNow(tNow)
      setState((prev) => {
        if (prev.status !== 'running') return prev
        const res = tickTimer(prev, props.opts, tNow)
        if (res.completedPhase) {
          saveJson(stateKey, res.state)
          triggerComplete(res.focusMinutesAdded, tNow)
          return res.state
        }
        return prev
      })
    }
    if (state.status === 'running') {
      check()
      const id = window.setInterval(check, 250)
      return () => clearInterval(id)
    }
  }, [props.preview, state.status, state.deadline, resolved.waitForTap, resolved.sound, resolved.workMin, resolved.breakMin, resolved.longBreakMin, stateKey])

  // Clear completion pulse after DONE_PULSE_MS.
  useEffect(() => {
    if (!doneUntil) return
    const left = doneUntil - Date.now()
    if (left <= 0) {
      setDoneUntil(0)
      return
    }
    const id = window.setTimeout(() => setDoneUntil(0), left)
    return () => clearTimeout(id)
  }, [doneUntil])

  const commitState = (next: TimerState) => {
    setState(next)
    if (!props.preview) saveJson(stateKey, next)
  }

  const stopAudio = () => {
    if (stopSoundRef.current) {
      stopSoundRef.current()
      stopSoundRef.current = null
    }
  }

  const onToggle = (ev?: Event) => {
    if (ev) ev.stopPropagation()
    if (props.preview) return
    unlockAudio()
    stopAudio()
    const tNow = Date.now()
    setNow(tNow)
    if (state.status === 'running') {
      commitState(pauseTimer(state, tNow))
    } else {
      commitState(startTimer(state, tNow))
    }
  }

  const onReset = (ev?: Event) => {
    if (ev) ev.stopPropagation()
    if (props.preview) return
    unlockAudio()
    stopAudio()
    setNow(Date.now())
    commitState(resetTimer(state, props.opts))
  }

  const onSkip = (ev?: Event) => {
    if (ev) ev.stopPropagation()
    if (props.preview) return
    unlockAudio()
    stopAudio()
    const tNow = Date.now()
    setNow(tNow)
    commitState(advancePhase(state, props.opts, tNow))
  }

  const onSelectPreset = (minutes: number, ev?: Event) => {
    if (ev) ev.stopPropagation()
    if (props.preview) return
    unlockAudio()
    stopAudio()
    const tNow = Date.now()
    setNow(tNow)
    commitState(selectPreset(state, minutes, tNow))
  }

  const rem = remainingMs(state, now)
  const fmt = formatTimerMMSS(rem)
  const totalSec = Math.ceil(Math.max(0, rem) / 1000)
  const prog = timerProgress(state, now)
  const isRunning = state.status === 'running'
  const isBreak = state.phase === 'break' || state.phase === 'longBreak'
  const isReady = state.status === 'ready'
  const isDone = doneUntil > now

  const accent = isBreak ? PAL.ok : props.color || '#f97316'
  const btnInk = readableOn(accent) || '#0b0b0d'
  const inkColor = props.textColor || undefined
  const caption = resolved.label || (props.label || '')
  const badgeText = isReady ? t('Tap to start') : phaseLabel(state.phase)

  const cw = props.cw || 1
  const ch = props.ch || 1
  const isWideStrip = props.tw > props.th * 1.6 && (ch === 1 || props.th < 150)
  const isCompact = !isWideStrip && ((cw === 1 && ch === 1) || props.tw < 155 || props.th < 145)
  const isDither = resolved.style === 'dither'

  const days7 = useMemo(() => last7Days(history, now), [history, dayKeyOf(now)])
  const showHist = !isCompact && !isWideStrip && resolved.mode === 'pomodoro' && resolved.showHistory && props.th >= 185

  const rootCls =
    'pd-tmr' +
    (isDither ? ' pd-tmr--dither' : ' pd-tmr--clean') +
    (isCompact ? ' pd-tmr--sm' : isWideStrip ? ' pd-tmr--wide' : ' pd-tmr--lg') +
    (isRunning ? ' pd-tmr--run' : '') +
    (isBreak ? ' pd-tmr--break' : '') +
    (isReady ? ' pd-tmr--ready' : '') +
    (isDone ? ' pd-tmr--done' : '')

  // ----- 1x1 compact layout: tap tile to toggle play/pause, long-press or corner icon to reset -----
  if (isCompact) {
    const startHold = () => {
      if (props.preview) return
      if (holdRef.current) clearTimeout(holdRef.current)
      heldRef.current = false
      holdRef.current = window.setTimeout(() => {
        heldRef.current = true
        onReset()
      }, HOLD_RESET_MS)
    }
    const endHold = () => {
      if (holdRef.current) {
        clearTimeout(holdRef.current)
        holdRef.current = 0
      }
    }
    const onCompactClick = (ev: Event) => {
      if (heldRef.current) {
        heldRef.current = false
        ev.stopPropagation()
        return
      }
      onToggle(ev)
    }

    const pad = 8
    const innerW = Math.max(48, props.tw - pad * 2)
    const innerH = Math.max(48, props.th - pad * 2)
    const canReset = state.status !== 'idle' || rem < state.durationMs
    const ringSize = Math.max(44, Math.min(innerW, innerH - (props.showLabel ? 14 : 0), 116))
    const r = 42
    const circ = 2 * Math.PI * r
    const dash = Math.round(circ * prog * 100) / 100
    const digitPx = Math.max(13, Math.min(26, Math.round(ringSize * 0.25)))

    return (
      <div
        class={rootCls}
        style={{ padding: pad + 'px', color: inkColor }}
        onClick={onCompactClick}
        onTouchStart={startHold}
        onTouchEnd={endHold}
        onTouchMove={endHold}
        onTouchCancel={endHold}
        onMouseDown={startHold}
        onMouseUp={endHold}
        onMouseLeave={endHold}
        onContextMenu={(ev: Event) => ev.preventDefault()}
        role="button"
        aria-label={badgeText + ' ' + fmt.text}
      >
        {canReset && !props.preview ? (
          <button
            type="button"
            class="pd-tmr__mini-reset"
            aria-label={t('Reset')}
            onClick={onReset}
            onMouseDown={(ev: Event) => ev.stopPropagation()}
            onTouchStart={(ev: Event) => ev.stopPropagation()}
          >
            <ResetIcon size={12} />
          </button>
        ) : null}
        {isDither ? (
          <div class="pd-tmr__sm-dwrap">
            <DitherDisplay
              mm={fmt.mm}
              ss={fmt.ss}
              width={innerW}
              height={Math.max(36, innerH - 14)}
              progress={prog}
              running={isRunning}
              accent={inkColor || accent}
              showBar={true}
              seedKey={state.phase + ':' + state.quickMin}
            />
            <div class="pd-tmr__sm-foot">
              <span class="pd-tmr__sdot" style={{ background: accent }} />
              <span class="pd-tmr__sm-lbl">{isRunning ? t('Pause') : isReady ? t('Start') : badgeText}</span>
            </div>
          </div>
        ) : (
          <div class="pd-tmr__sm-cwrap">
            <div class="pd-tmr__ring" style={{ width: ringSize + 'px', height: ringSize + 'px' }}>
              <svg viewBox="0 0 100 100" width={ringSize} height={ringSize} aria-hidden="true">
                <circle cx="50" cy="50" r={r} fill="none" stroke="var(--pd-border-strong)" stroke-width="5.5" />
                {prog > 0.005 ? (
                  <circle
                    cx="50"
                    cy="50"
                    r={r}
                    fill="none"
                    stroke={accent}
                    stroke-width="5.5"
                    stroke-linecap="round"
                    stroke-dasharray={dash + ' ' + (Math.round(circ * 100) / 100 + 2)}
                    transform="rotate(-90 50 50)"
                  />
                ) : null}
              </svg>
              <div class="pd-tmr__ring-in">
                <AnimatedNumber value={totalSec} format={(n) => formatTimerMMSS(n * 1000).text} class="pd-tmr__num" style={{ fontSize: digitPx + 'px' }} />
                <span class="pd-tmr__sm-state" style={{ color: accent }}>
                  {isRunning ? <PauseIcon size={10} /> : <PlayIcon size={10} />}
                </span>
              </div>
            </div>
            {props.showLabel ? <div class="pd-tmr__sm-lbl">{caption || badgeText}</div> : null}
          </div>
        )}
      </div>
    )
  }

  // ----- Wide strip layout (w >= 2, h === 1): countdown left, controls/presets right -----
  if (isWideStrip) {
    const pad = props.th < 96 ? 10 : 12
    const showSkip = resolved.mode === 'pomodoro' && props.tw >= 215
    const showPresets = resolved.mode === 'quick' && props.tw >= 265
    const ctrlW = (showPresets ? 132 : showSkip ? 106 : 74)
    const leftW = Math.max(88, props.tw - pad * 2 - ctrlW - 10)
    const digitPx = Math.max(20, Math.min(36 * props.scale, Math.floor((props.th - pad * 2 - 22) * 0.72), Math.floor(leftW / 3.4)))

    return (
      <div class={rootCls} style={{ padding: pad + 'px', color: inkColor }}>
        <div class="pd-tmr__wleft" style={{ width: leftW + 'px' }}>
          <div class="pd-tmr__whead">
            <span class="pd-tmr__pill" style={{ color: accent, borderColor: tint(accent, 0.36) || accent, background: tint(accent, 0.14) || 'transparent' }}>
              <i class="pd-tmr__pdot" style={{ background: accent }} />
              {badgeText}
            </span>
            {caption && props.tw >= 240 ? <span class="pd-tmr__cap">{caption}</span> : null}
          </div>
          {isDither ? (
            <DitherDisplay
              mm={fmt.mm}
              ss={fmt.ss}
              width={leftW}
              height={Math.max(36, props.th - pad * 2 - 22)}
              progress={prog}
              running={isRunning}
              accent={inkColor || accent}
              showBar={true}
              seedKey={state.phase + ':' + state.quickMin}
            />
          ) : (
            <div class="pd-tmr__wclean">
              <AnimatedNumber value={totalSec} format={(n) => formatTimerMMSS(n * 1000).text} class="pd-tmr__num" style={{ fontSize: digitPx + 'px' }} />
              <div class="pd-tmr__track" aria-hidden="true">
                <div class="pd-tmr__fill" style={{ width: Math.round(prog * 1000) / 10 + '%', background: accent }} />
              </div>
            </div>
          )}
        </div>
        <div class="pd-tmr__wright">
          <div class="pd-tmr__wbtns">
            <button
              type="button"
              class={'pd-tmr__btn pd-tmr__btn--primary' + (isRunning ? ' pd-tmr__btn--run' : '')}
              style={{ background: isRunning ? tint(accent, 0.2) || accent : accent, color: isRunning ? accent : btnInk, borderColor: accent }}
              aria-label={isRunning ? t('Pause') : t('Start')}
              onClick={onToggle}
            >
              {isRunning ? <PauseIcon size={15} /> : <PlayIcon size={15} />}
            </button>
            <button type="button" class="pd-tmr__btn" aria-label={t('Reset')} onClick={onReset}>
              <ResetIcon size={14} />
            </button>
            {showSkip ? (
              <button type="button" class="pd-tmr__btn" aria-label={t('Skip')} onClick={onSkip}>
                <SkipIcon size={14} />
              </button>
            ) : null}
          </div>
          {showPresets ? (
            <div class="pd-tmr__presets pd-tmr__presets--sm">
              {resolved.presets.slice(0, 3).map((m) => (
                <button
                  key={m}
                  type="button"
                  class={'pd-tmr__chip' + (state.quickMin === m ? ' pd-tmr__chip--on' : '')}
                  style={state.quickMin === m ? { borderColor: accent, color: accent, background: tint(accent, 0.14) || 'transparent' } : undefined}
                  onClick={(ev: Event) => onSelectPreset(m, ev)}
                >
                  {m}m
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    )
  }

  // ----- Large layout (w >= 2, h >= 2) -----
  const pad = props.tw >= 240 && props.th >= 200 ? 14 : 11
  const innerW = Math.max(110, props.tw - pad * 2)
  const headH = 24
  const ctrlH = resolved.mode === 'quick' ? 62 : 34
  const histH = showHist ? 40 : 0
  const heroH = Math.max(54, props.th - pad * 2 - headH - ctrlH - histH - 12)
  const useRing = !isDither && innerW <= heroH * 1.65 && heroH >= 74
  const ringDia = useRing ? Math.max(66, Math.min(innerW, heroH, 168)) : 0
  const ringR = 43
  const ringCirc = 2 * Math.PI * ringR
  const ringDash = Math.round(ringCirc * prog * 100) / 100
  const cleanDigitPx = useRing
    ? Math.max(18, Math.min(40 * props.scale, Math.round(ringDia * 0.25)))
    : Math.max(24, Math.min(54 * props.scale, Math.floor(heroH * 0.62), Math.floor(innerW / 3.4)))
  const showBtnText = props.tw >= 210

  return (
    <div class={rootCls} style={{ padding: pad + 'px', color: inkColor }}>
      <div class="pd-tmr__head">
        <span class="pd-tmr__pill" style={{ color: accent, borderColor: tint(accent, 0.36) || accent, background: tint(accent, 0.14) || 'transparent' }}>
          <i class="pd-tmr__pdot" style={{ background: accent }} />
          {badgeText}
        </span>
        {caption ? <span class="pd-tmr__cap">{caption}</span> : null}
        <span class="pd-tmr__spacer" />
        {resolved.mode === 'pomodoro' ? <SessionDots completed={state.completedSessions} isLongBreak={state.phase === 'longBreak'} accent={accent} /> : null}
      </div>

      <div class="pd-tmr__hero" style={{ height: heroH + 'px' }}>
        {isDither ? (
          <DitherDisplay
            mm={fmt.mm}
            ss={fmt.ss}
            width={innerW}
            height={heroH}
            progress={prog}
            running={isRunning}
            accent={inkColor || accent}
            showBar={true}
            seedKey={state.phase + ':' + state.quickMin}
          />
        ) : useRing ? (
          <div class="pd-tmr__ring" style={{ width: ringDia + 'px', height: ringDia + 'px' }}>
            <svg viewBox="0 0 100 100" width={ringDia} height={ringDia} aria-hidden="true">
              <circle cx="50" cy="50" r={ringR} fill="none" stroke="var(--pd-border-strong)" stroke-width="5" />
              {prog > 0.005 ? (
                <circle
                  cx="50"
                  cy="50"
                  r={ringR}
                  fill="none"
                  stroke={accent}
                  stroke-width="5"
                  stroke-linecap="round"
                  stroke-dasharray={ringDash + ' ' + (Math.round(ringCirc * 100) / 100 + 2)}
                  transform="rotate(-90 50 50)"
                />
              ) : null}
            </svg>
            <div class="pd-tmr__ring-in">
              <AnimatedNumber value={totalSec} format={(n) => formatTimerMMSS(n * 1000).text} class="pd-tmr__num" style={{ fontSize: cleanDigitPx + 'px' }} />
            </div>
          </div>
        ) : (
          <div class="pd-tmr__barhero">
            <AnimatedNumber value={totalSec} format={(n) => formatTimerMMSS(n * 1000).text} class="pd-tmr__num" style={{ fontSize: cleanDigitPx + 'px' }} />
            <div class="pd-tmr__track pd-tmr__track--lg" aria-hidden="true">
              <div class="pd-tmr__fill" style={{ width: Math.round(prog * 1000) / 10 + '%', background: accent }} />
            </div>
          </div>
        )}
      </div>

      <div class="pd-tmr__ctrls">
        {resolved.mode === 'quick' ? (
          <div class="pd-tmr__presets">
            {resolved.presets.map((m) => (
              <button
                key={m}
                type="button"
                class={'pd-tmr__chip' + (state.quickMin === m ? ' pd-tmr__chip--on' : '')}
                style={state.quickMin === m ? { borderColor: accent, color: accent, background: tint(accent, 0.14) || 'transparent' } : undefined}
                onClick={(ev: Event) => onSelectPreset(m, ev)}
              >
                {m}m
              </button>
            ))}
          </div>
        ) : null}
        <div class="pd-tmr__actions">
          <button
            type="button"
            class={'pd-tmr__btn pd-tmr__btn--primary' + (showBtnText ? ' pd-tmr__btn--wide' : '') + (isRunning ? ' pd-tmr__btn--run' : '')}
            style={{ background: isRunning ? tint(accent, 0.2) || accent : accent, color: isRunning ? accent : '#0b0b0d', borderColor: accent }}
            aria-label={isRunning ? t('Pause') : t('Start')}
            onClick={onToggle}
          >
            {isRunning ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
            {showBtnText ? <span class="pd-tmr__btntxt">{isRunning ? t('Pause') : isReady ? t('Start') : state.status === 'paused' ? t('Resume') : t('Start')}</span> : null}
          </button>
          <button type="button" class="pd-tmr__btn" aria-label={t('Reset')} onClick={onReset}>
            <ResetIcon size={14} />
          </button>
          {resolved.mode === 'pomodoro' ? (
            <button type="button" class="pd-tmr__btn" aria-label={t('Skip')} onClick={onSkip}>
              <SkipIcon size={14} />
            </button>
          ) : null}
        </div>
      </div>

      {showHist ? <FocusHistoryChart days={days7} accent={accent} /> : null}
    </div>
  )
}
