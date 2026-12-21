import { useEffect, useRef, useState } from 'preact/hooks'
import { t } from './i18n'
import { Icon } from './icon'
import { DitherBar } from './metric-charts'
import type { BrightnessOptions, DisplayInfo } from './types'

/**
 * Display brightness widget (Safari 12 safe: no ?. / ??).
 * Lists controllable displays from the agent and adjusts brightness 0..100 with 250ms debounce and optimistic state
 * so sliders never jump back while the OS/DDC bus applies the change.
 */

export interface BrightnessTileProps {
  displays?: DisplayInfo[]
  opts?: BrightnessOptions
  tw: number
  th: number
  scale: number
  showLabel: boolean
  color?: string
  textColor?: string
  preview: boolean
  onBrightness?: (id: string, level: number) => Promise<unknown> | void
}

const DEBOUNCE_MS = 250
const OPTIMISTIC_HOLD_MS = 900
const STEP = 10

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)))

export function BrightnessTile(props: BrightnessTileProps) {
  const list = props.displays
  const opts = props.opts || {}
  const pinnedId = opts.displayId || ''
  const target: DisplayInfo | null =
    list && list.length
      ? pinnedId
        ? list.filter((d) => d.id === pinnedId)[0] || list[0]
        : list[0]
      : null

  const [optimistic, setOptimistic] = useState<number | null>(null)
  const holdUntil = useRef(0)
  const debounceTimer = useRef(0)
  const holdTimer = useRef(0)
  const pendingLevel = useRef<number | null>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)

  const latest = useRef({ target, onBrightness: props.onBrightness, preview: props.preview })
  latest.current = { target, onBrightness: props.onBrightness, preview: props.preview }

  // Clear timers on unmount
  useEffect(() => {
    return () => {
      if (debounceTimer.current) window.clearTimeout(debounceTimer.current)
      if (holdTimer.current) window.clearTimeout(holdTimer.current)
    }
  }, [])

  // Reset optimistic state when target display changes
  const targetId = target ? target.id : ''
  useEffect(() => {
    setOptimistic(null)
    holdUntil.current = 0
  }, [targetId])

  // Sync from server only after the optimistic hold window expires and user is not dragging
  const serverLevel = target ? clamp(target.brightness) : 0
  useEffect(() => {
    if (dragging.current) return
    if (Date.now() < holdUntil.current) return
    setOptimistic(null)
  }, [serverLevel])

  const commitNow = (lvl: number) => {
    const cur = latest.current
    if (!cur.target || cur.preview || !cur.onBrightness) return
    pendingLevel.current = null
    if (debounceTimer.current) {
      window.clearTimeout(debounceTimer.current)
      debounceTimer.current = 0
    }
    cur.onBrightness(cur.target.id, lvl)
  }

  const scheduleCommit = (lvl: number, immediate: boolean) => {
    const c = clamp(lvl)
    setOptimistic(c)
    holdUntil.current = Date.now() + OPTIMISTIC_HOLD_MS
    if (holdTimer.current) window.clearTimeout(holdTimer.current)
    holdTimer.current = window.setTimeout(() => {
      holdTimer.current = 0
      if (!dragging.current && Date.now() >= holdUntil.current) setOptimistic(null)
    }, OPTIMISTIC_HOLD_MS + 40)

    if (latest.current.preview) return
    pendingLevel.current = c
    if (immediate) {
      commitNow(c)
      return
    }
    if (debounceTimer.current) window.clearTimeout(debounceTimer.current)
    debounceTimer.current = window.setTimeout(() => {
      debounceTimer.current = 0
      if (pendingLevel.current !== null) commitNow(pendingLevel.current)
    }, DEBOUNCE_MS)
  }

  // Touch + mouse drag on the horizontal slider track (Safari 12 safe, blocks deck swipe via data-no-swipe="1")
  useEffect(() => {
    const el = trackRef.current
    if (!el) return
    let lastVal = serverLevel
    const pctAt = (clientX: number) => {
      const r = el.getBoundingClientRect()
      if (!r || r.width <= 0) return lastVal
      return clamp(((clientX - r.left) / r.width) * 100)
    }
    const update = (clientX: number) => {
      const v = pctAt(clientX)
      if (v === lastVal && dragging.current) return
      lastVal = v
      scheduleCommit(v, false)
    }
    const end = () => {
      if (!dragging.current) return
      dragging.current = false
      if (pendingLevel.current !== null) {
        scheduleCommit(pendingLevel.current, true)
      }
    }
    const ts = (e: TouchEvent) => {
      if (!latest.current.target || !e.touches.length) return
      e.preventDefault()
      e.stopPropagation()
      dragging.current = true
      update(e.touches[0].clientX)
    }
    const tm = (e: TouchEvent) => {
      if (!dragging.current || !e.touches.length) return
      e.preventDefault()
      e.stopPropagation()
      update(e.touches[0].clientX)
    }
    const te = (e: TouchEvent) => {
      e.stopPropagation()
      end()
    }
    const mm = (e: MouseEvent) => {
      if (dragging.current) update(e.clientX)
    }
    const mu = () => {
      window.removeEventListener('mousemove', mm)
      window.removeEventListener('mouseup', mu)
      end()
    }
    const md = (e: MouseEvent) => {
      if (!latest.current.target) return
      e.stopPropagation()
      dragging.current = true
      update(e.clientX)
      window.addEventListener('mousemove', mm)
      window.addEventListener('mouseup', mu)
    }
    const nopass = { passive: false } as AddEventListenerOptions
    el.addEventListener('touchstart', ts, nopass)
    el.addEventListener('touchmove', tm, nopass)
    el.addEventListener('touchend', te)
    el.addEventListener('touchcancel', te)
    el.addEventListener('mousedown', md)
    return () => {
      el.removeEventListener('touchstart', ts)
      el.removeEventListener('touchmove', tm)
      el.removeEventListener('touchend', te)
      el.removeEventListener('touchcancel', te)
      el.removeEventListener('mousedown', md)
      window.removeEventListener('mousemove', mm)
      window.removeEventListener('mouseup', mu)
    }
  }, [targetId])

  const accent = props.color || '#f5b841'
  const textColor = props.textColor || undefined
  const styleKind = opts.style === 'dither' ? 'dither' : 'bar'
  const mini = props.tw < 120 && props.th < 120
  const tall = props.th >= 130
  const pad = mini ? 8 : props.tw >= 170 ? 14 : 10

  // Loading state (before first displays message arrives)
  if (!list && !props.preview) {
    return (
      <div class="pd-br pd-br--empty" style={{ padding: pad + 'px' }}>
        <div class="pd-br__head">
          <Icon name="brightness" size={mini ? 14 : 16} />
          {props.showLabel ? (
            <span class="pd-br__name" data-part="tile-label" style={{ color: textColor }}>
              {opts.label || t('Brightness')}
            </span>
          ) : null}
        </div>
        <div class="pd-br__msg" data-part="tile-sub" style={{ color: textColor }}>
          {t('Checking displays...')}
        </div>
      </div>
    )
  }

  // Unsupported / no controllable display state
  if (!target) {
    return (
      <div class="pd-br pd-br--empty" style={{ padding: pad + 'px' }}>
        <div class="pd-br__head">
          <Icon name="brightness" size={mini ? 14 : 16} />
          {props.showLabel ? (
            <span class="pd-br__name" data-part="tile-label" style={{ color: textColor }}>
              {opts.label || t('Brightness')}
            </span>
          ) : null}
        </div>
        <div class="pd-br__msg" data-part="tile-sub" style={{ color: textColor }}>
          {t('No controllable display')}
        </div>
        {!mini ? (
          <div class="pd-br__hint" data-part="tile-sub">
            {t('Needs built-in display, m1ddc, or ddcutil')}
          </div>
        ) : null}
      </div>
    )
  }

  const level = optimistic !== null ? optimistic : serverLevel
  const title = opts.label || target.name || t('Brightness')
  const showButtons = props.tw >= 145
  const stepBy = (delta: number) => {
    scheduleCommit(clamp(level + delta), false)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const k = e.key
    if (k !== 'ArrowLeft' && k !== 'ArrowRight' && k !== 'ArrowUp' && k !== 'ArrowDown') return
    e.preventDefault()
    scheduleCommit(clamp(level + (k === 'ArrowLeft' || k === 'ArrowDown' ? -5 : 5)), true)
  }

  const trackH = styleKind === 'dither' ? (tall ? 18 : mini ? 10 : 14) : tall ? 12 : mini ? 8 : 10
  const valSize = mini ? 22 : tall ? Math.min(34, Math.round(props.th * 0.24)) : 16

  return (
    <div class={'pd-br' + (mini ? ' pd-br--mini' : tall ? ' pd-br--tall' : ' pd-br--strip')} style={{ padding: pad + 'px' }} data-no-swipe="1" onClick={(e) => e.stopPropagation()}>
      <div class="pd-br__head">
        <span class="pd-br__ic" style={{ color: accent }}>
          <Icon name="sun" size={mini ? 13 : 15} />
        </span>
        {props.showLabel ? (
          <span class="pd-br__name" data-part="tile-label" style={{ color: textColor }}>
            {title}
          </span>
        ) : null}
        {!tall && !mini ? (
          <span class="pd-br__pct" data-part="tile-value" style={{ fontSize: valSize + 'px', color: textColor }}>
            {level}%
          </span>
        ) : null}
      </div>

      {tall || mini ? (
        <div class="pd-br__big" data-part="tile-value" style={{ fontSize: valSize + 'px', color: textColor }}>
          {level}
          <span class="pd-br__u">%</span>
        </div>
      ) : null}

      <div class="pd-br__ctrl" data-no-swipe="1">
        {showButtons ? (
          <button
            type="button"
            class="pd-br__btn"
            data-no-swipe="1"
            aria-label={t('Brightness down')}
            onClick={(e) => {
              e.stopPropagation()
              stepBy(-STEP)
            }}
          >
            <Icon name="minus" size={14} />
          </button>
        ) : null}

        <div
          ref={trackRef}
          class={'pd-br__sl' + (styleKind === 'dither' ? ' pd-br__sl--dither' : '')}
          data-no-swipe="1"
          role="slider"
          tabIndex={0}
          aria-label={title}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={level}
          aria-valuetext={level + '%'}
          onKeyDown={onKeyDown as any}
        >
          {styleKind === 'dither' ? (
            <DitherBar value={level} color={accent} thick={trackH} />
          ) : (
            <div class="pd-br__track" style={{ height: trackH + 'px', borderRadius: trackH + 'px' }}>
              <div class="pd-br__fill" style={{ width: level + '%', background: accent, borderRadius: trackH + 'px' }} />
            </div>
          )}
          <span class="pd-br__thumb" style={{ left: 'calc(7px + (100% - 14px) * ' + level / 100 + ')', borderColor: accent }} />
        </div>

        {showButtons ? (
          <button
            type="button"
            class="pd-br__btn"
            data-no-swipe="1"
            aria-label={t('Brightness up')}
            onClick={(e) => {
              e.stopPropagation()
              stepBy(STEP)
            }}
          >
            <Icon name="plus" size={14} />
          </button>
        ) : null}
      </div>
    </div>
  )
}
