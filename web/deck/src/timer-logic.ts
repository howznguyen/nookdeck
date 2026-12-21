/**
 * Pure Pomodoro and Quick Timer state machine, formatting, 7-day focus history, and Bayer halftone progress bar.
 * No Preact or DOM imports so Bun tests run directly. Safari 12 safe (no optional chaining, nullish coalescing, or lookbehind).
 */
import { RAMP, rampIndex } from './dither-logic'
import type { AlarmSoundId, TimerMode, TimerOptions, TimerStyle } from './types'

export const DEFAULT_WORK_MIN = 25
export const DEFAULT_BREAK_MIN = 5
export const DEFAULT_LONG_BREAK_MIN = 15
export const DEFAULT_PRESETS = [5, 15, 25]
export const LONG_BREAK_EVERY = 4
export const HISTORY_RETENTION_DAYS = 14

export type TimerPhase = 'work' | 'break' | 'longBreak' | 'quick'
export type TimerStatus = 'idle' | 'running' | 'paused' | 'ready'

export interface ResolvedTimerOptions {
  mode: TimerMode
  style: TimerStyle
  workMin: number
  breakMin: number
  longBreakMin: number
  presets: number[]
  waitForTap: boolean
  sound: AlarmSoundId
  showHistory: boolean
  label: string
}

export interface TimerState {
  mode: TimerMode
  phase: TimerPhase
  status: TimerStatus
  durationMs: number
  remainingMs: number
  deadline: number | null
  completedSessions: number
  quickMin: number
}

export interface TickResult {
  state: TimerState
  completedPhase?: 'work' | 'break' | 'quick'
  focusMinutesAdded?: number
}

export type FocusHistory = { [dayKey: string]: number }

export interface FocusDay {
  day: string
  minutes: number
}

function clampInt(v: unknown, fallback: number, min: number, max: number): number {
  if (typeof v !== 'number' || !isFinite(v)) return fallback
  const n = Math.round(v)
  if (n < min) return min
  if (n > max) return max
  return n
}

export function resolveTimerOptions(opts?: TimerOptions): ResolvedTimerOptions {
  const o = opts || {}
  const mode: TimerMode = o.mode === 'quick' ? 'quick' : 'pomodoro'
  const style: TimerStyle = o.style === 'dither' ? 'dither' : 'clean'
  const workMin = clampInt(o.workMin, DEFAULT_WORK_MIN, 1, 120)
  const breakMin = clampInt(o.breakMin, DEFAULT_BREAK_MIN, 1, 60)
  const longBreakMin = clampInt(o.longBreakMin, DEFAULT_LONG_BREAK_MIN, 1, 60)
  const rawPresets = Array.isArray(o.presets) && o.presets.length > 0 ? o.presets : DEFAULT_PRESETS
  const presets: number[] = []
  for (let i = 0; i < rawPresets.length && presets.length < 4; i++) {
    const m = clampInt(rawPresets[i], 0, 1, 180)
    if (m >= 1 && presets.indexOf(m) < 0) presets.push(m)
  }
  if (presets.length === 0) {
    for (let i = 0; i < DEFAULT_PRESETS.length; i++) presets.push(DEFAULT_PRESETS[i])
  }
  const sound: AlarmSoundId = o.sound === 'birds' || o.sound === 'soft' || o.sound === 'none' ? o.sound : 'chime'
  return {
    mode: mode,
    style: style,
    workMin: workMin,
    breakMin: breakMin,
    longBreakMin: longBreakMin,
    presets: presets,
    waitForTap: o.waitForTap !== false,
    sound: sound,
    showHistory: o.showHistory !== false,
    label: typeof o.label === 'string' ? o.label.trim().slice(0, 40) : '',
  }
}

export function phaseDurationMs(phase: TimerPhase, opts?: TimerOptions, quickMin?: number): number {
  const r = resolveTimerOptions(opts)
  if (phase === 'quick') return clampInt(quickMin, r.presets[0], 1, 180) * 60000
  if (phase === 'break') return r.breakMin * 60000
  if (phase === 'longBreak') return r.longBreakMin * 60000
  return r.workMin * 60000
}

export function createTimerState(opts?: TimerOptions, _now?: number): TimerState {
  const r = resolveTimerOptions(opts)
  const quickMin = r.presets[0]
  const phase: TimerPhase = r.mode === 'quick' ? 'quick' : 'work'
  const dur = phaseDurationMs(phase, r, quickMin)
  return {
    mode: r.mode,
    phase: phase,
    status: 'idle',
    durationMs: dur,
    remainingMs: dur,
    deadline: null,
    completedSessions: 0,
    quickMin: quickMin,
  }
}

/** Exact remaining milliseconds calculated from the wall-clock deadline when running, preventing timer drift. */
export function remainingMs(state: TimerState, now: number): number {
  if (state.status === 'running' && state.deadline !== null) {
    return Math.max(0, state.deadline - now)
  }
  return Math.max(0, state.remainingMs)
}

export function startTimer(state: TimerState, now: number): TimerState {
  if (state.status === 'running' && state.deadline !== null) return state
  const rem = state.remainingMs > 0 ? state.remainingMs : state.durationMs
  return {
    mode: state.mode,
    phase: state.phase,
    status: 'running',
    durationMs: state.durationMs,
    remainingMs: rem,
    deadline: now + rem,
    completedSessions: state.completedSessions,
    quickMin: state.quickMin,
  }
}

export function pauseTimer(state: TimerState, now: number): TimerState {
  if (state.status !== 'running') return state
  const rem = remainingMs(state, now)
  return {
    mode: state.mode,
    phase: state.phase,
    status: 'paused',
    durationMs: state.durationMs,
    remainingMs: rem,
    deadline: null,
    completedSessions: state.completedSessions,
    quickMin: state.quickMin,
  }
}

export function resetTimer(state: TimerState, opts?: TimerOptions): TimerState {
  const r = resolveTimerOptions(opts)
  const phase: TimerPhase = r.mode === 'quick' ? 'quick' : state.phase === 'quick' ? 'work' : state.phase
  const quickMin = r.presets.indexOf(state.quickMin) >= 0 ? state.quickMin : state.quickMin >= 1 ? state.quickMin : r.presets[0]
  const dur = phaseDurationMs(phase, r, quickMin)
  return {
    mode: r.mode,
    phase: phase,
    status: 'idle',
    durationMs: dur,
    remainingMs: dur,
    deadline: null,
    completedSessions: state.completedSessions,
    quickMin: quickMin,
  }
}

export function selectPreset(state: TimerState, minutes: number, _now?: number): TimerState {
  const m = clampInt(minutes, DEFAULT_PRESETS[0], 1, 180)
  const dur = m * 60000
  return {
    mode: 'quick',
    phase: 'quick',
    status: 'idle',
    durationMs: dur,
    remainingMs: dur,
    deadline: null,
    completedSessions: state.completedSessions,
    quickMin: m,
  }
}

export function advancePhase(state: TimerState, opts?: TimerOptions, _now?: number): TimerState {
  const r = resolveTimerOptions(opts)
  if (r.mode === 'quick' || state.phase === 'quick') {
    const dur = phaseDurationMs('quick', r, state.quickMin)
    return {
      mode: 'quick',
      phase: 'quick',
      status: 'ready',
      durationMs: dur,
      remainingMs: dur,
      deadline: null,
      completedSessions: state.completedSessions,
      quickMin: state.quickMin,
    }
  }
  let nextSessions = state.completedSessions
  let nextPhase: TimerPhase
  if (state.phase === 'work') {
    nextSessions = state.completedSessions + 1
    nextPhase = nextSessions % LONG_BREAK_EVERY === 0 ? 'longBreak' : 'break'
  } else {
    nextPhase = 'work'
  }
  const dur = phaseDurationMs(nextPhase, r, state.quickMin)
  return {
    mode: 'pomodoro',
    phase: nextPhase,
    status: 'ready',
    durationMs: dur,
    remainingMs: dur,
    deadline: null,
    completedSessions: nextSessions,
    quickMin: state.quickMin,
  }
}

/**
 * Advances the timer against wall clock `now`. When a running phase reaches zero:
 * - Quick mode resets to ready with completedPhase: 'quick'.
 * - Pomodoro mode advances to the next phase (recording focusMinutesAdded for work).
 *   If waitForTap is true (default), lands in 'ready' (paused) waiting for a tap.
 *   If waitForTap is false, immediately starts the next phase from `now`.
 */
export function tickTimer(state: TimerState, opts: TimerOptions | undefined, now: number): TickResult {
  if (state.status !== 'running' || state.deadline === null) {
    return { state: state }
  }
  if (now < state.deadline) {
    return { state: state }
  }
  const r = resolveTimerOptions(opts)
  if (state.mode === 'quick' || state.phase === 'quick') {
    const nextQuick = advancePhase(state, r, now)
    return {
      state: nextQuick,
      completedPhase: 'quick',
    }
  }
  const wasWork = state.phase === 'work'
  const completedPhase: 'work' | 'break' = wasWork ? 'work' : 'break'
  const focusMinutesAdded = wasWork ? Math.max(1, Math.round(state.durationMs / 60000)) : undefined
  let next = advancePhase(state, r, now)
  if (!r.waitForTap) {
    next = startTimer(next, now)
  }
  return {
    state: next,
    completedPhase: completedPhase,
    focusMinutesAdded: focusMinutesAdded,
  }
}

/** Reconciles persisted state when widget options change in the layout (mode switch or idle duration edits). */
export function syncTimerOptions(state: TimerState, opts?: TimerOptions): TimerState {
  const r = resolveTimerOptions(opts)
  if (state.mode !== r.mode) {
    return createTimerState(r)
  }
  if (state.status === 'idle' || state.status === 'ready') {
    const quickMin = r.mode === 'quick' ? (r.presets.indexOf(state.quickMin) >= 0 ? state.quickMin : r.presets[0]) : state.quickMin
    const dur = phaseDurationMs(state.phase, r, quickMin)
    if (dur !== state.durationMs || quickMin !== state.quickMin) {
      return {
        mode: state.mode,
        phase: state.phase,
        status: state.status,
        durationMs: dur,
        remainingMs: dur,
        deadline: null,
        completedSessions: state.completedSessions,
        quickMin: quickMin,
      }
    }
  }
  return state
}

/** Safely parses a localStorage JSON snapshot back into a valid TimerState. */
export function parseStoredTimerState(raw: unknown, opts?: TimerOptions): TimerState {
  const fallback = createTimerState(opts)
  if (!raw || typeof raw !== 'object') return fallback
  const o = raw as { [k: string]: unknown }
  const mode: TimerMode = o.mode === 'quick' ? 'quick' : 'pomodoro'
  const phase: TimerPhase = o.phase === 'work' || o.phase === 'break' || o.phase === 'longBreak' || o.phase === 'quick' ? o.phase : fallback.phase
  const status: TimerStatus = o.status === 'idle' || o.status === 'running' || o.status === 'paused' || o.status === 'ready' ? o.status : 'idle'
  const durationMs = typeof o.durationMs === 'number' && isFinite(o.durationMs) && o.durationMs > 0 ? o.durationMs : fallback.durationMs
  const rem = typeof o.remainingMs === 'number' && isFinite(o.remainingMs) && o.remainingMs >= 0 ? Math.min(o.remainingMs, durationMs) : durationMs
  const deadline = status === 'running' && typeof o.deadline === 'number' && isFinite(o.deadline) ? o.deadline : null
  const completedSessions = typeof o.completedSessions === 'number' && isFinite(o.completedSessions) && o.completedSessions >= 0 ? Math.floor(o.completedSessions) : 0
  const quickMin = clampInt(o.quickMin, fallback.quickMin, 1, 180)
  const parsed: TimerState = {
    mode: mode,
    phase: phase,
    status: deadline === null && status === 'running' ? 'paused' : status,
    durationMs: durationMs,
    remainingMs: rem,
    deadline: deadline,
    completedSessions: completedSessions,
    quickMin: quickMin,
  }
  return syncTimerOptions(parsed, opts)
}

export function parseStoredHistory(raw: unknown): FocusHistory {
  const out: FocusHistory = {}
  if (!raw || typeof raw !== 'object') return out
  const o = raw as { [k: string]: unknown }
  const keys = Object.keys(o)
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]
    const v = o[k]
    if (parseDayNum(k) !== null && typeof v === 'number' && isFinite(v) && v > 0) {
      out[k] = Math.round(v)
    }
  }
  return out
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : '' + n
}

/** Formats remaining ms as MM:SS using ceil(seconds) so 25:00 stays 25:00 until 1ms elapses and 00:01 stays visible for its last second. */
export function formatTimerMMSS(ms: number): { mm: string; ss: string; text: string } {
  const totalSec = Math.ceil(Math.max(0, ms) / 1000)
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  const mm = pad2(mins)
  const ss = pad2(secs)
  return { mm: mm, ss: ss, text: mm + ':' + ss }
}

/** Elapsed progress in [0, 1]. */
export function timerProgress(state: TimerState, now: number): number {
  if (state.durationMs <= 0) return 0
  const rem = remainingMs(state, now)
  return Math.max(0, Math.min(1, 1 - rem / state.durationMs))
}

/**
 * Builds a single-row Bayer ordered-dither ASCII progress bar of `cols` cells.
 * Kinds match dither-logic: '1' = solid filled stroke, '3' = Bayer halftone transition edge, '0' = subtle track.
 */
export function ditherProgressBar(cols: number, progress: number, row?: number): { chars: string; kinds: string } {
  const n = Math.max(4, Math.floor(cols))
  const p = Math.max(0, Math.min(1, progress))
  const r = row || 0
  const edge = p * n
  let chars = ''
  let kinds = ''
  for (let c = 0; c < n; c++) {
    if (p >= 1) {
      chars += RAMP.charAt(rampIndex(0.96, c, r))
      kinds += '1'
    } else if (p <= 0) {
      chars += c % 4 === 0 ? ':' : '.'
      kinds += '0'
    } else if (c + 1 < edge - 0.5) {
      chars += RAMP.charAt(rampIndex(0.95, c, r))
      kinds += '1'
    } else if (c < edge + 1.5) {
      // Bayer ordered-dither falloff across the leading edge of the progress bar
      const cov = Math.max(0.08, Math.min(0.92, (edge - c + 1) / 2.5))
      const idx = rampIndex(cov, c, r)
      if (idx <= 1) {
        chars += '.'
        kinds += '0'
      } else {
        chars += RAMP.charAt(idx)
        kinds += idx >= 8 ? '1' : '3'
      }
    } else {
      chars += c % 4 === 0 ? ':' : '.'
      kinds += '0'
    }
  }
  return { chars: chars, kinds: kinds }
}

/** Local calendar day key "YYYY-MM-DD" for a timestamp. */
export function dayKeyOf(now: number): string {
  const d = new Date(now)
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

const DAY_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function parseDayNum(dayKey: string): number | null {
  const m = DAY_KEY_RE.exec(dayKey)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
  return Math.floor(Date.UTC(y, mo - 1, d) / 86400000)
}

function dayNumToKey(dayNum: number): string {
  const d = new Date(dayNum * 86400000)
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate())
}

/** Prunes entries strictly older than HISTORY_RETENTION_DAYS (14 days) relative to `refDayKey`. */
export function pruneFocusHistory(history: FocusHistory, refDayKey: string): FocusHistory {
  const refNum = parseDayNum(refDayKey)
  const out: FocusHistory = {}
  const keys = Object.keys(history)
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]
    const v = history[k]
    if (typeof v !== 'number' || !isFinite(v) || v <= 0) continue
    const num = parseDayNum(k)
    if (num === null) continue
    if (refNum !== null && refNum - num > HISTORY_RETENTION_DAYS) continue
    out[k] = v
  }
  return out
}

/** Adds focused minutes for `dayKey` and prunes entries older than 14 days. */
export function recordFocusMinutes(history: FocusHistory, dayKey: string, minutes: number): FocusHistory {
  const out = pruneFocusHistory(history, dayKey)
  if (parseDayNum(dayKey) === null) return out
  if (typeof minutes === 'number' && isFinite(minutes) && minutes > 0) {
    out[dayKey] = (out[dayKey] || 0) + Math.round(minutes)
  }
  return out
}

/** Returns 7 ordered { day, minutes } buckets ending on `dayKeyOf(now)` (oldest first, today last). */
export function last7Days(history: FocusHistory, now: number): FocusDay[] {
  const todayKey = dayKeyOf(now)
  const pruned = pruneFocusHistory(history, todayKey)
  const todayNum = parseDayNum(todayKey)
  const out: FocusDay[] = []
  if (todayNum === null) return out
  for (let i = 6; i >= 0; i--) {
    const key = dayNumToKey(todayNum - i)
    out.push({ day: key, minutes: pruned[key] || 0 })
  }
  return out
}
