/** Pure logic for page swiping, page visibility, and the page dots. No DOM, ES5-safe for Safari 12. */

/** Returns non-hidden pages for the horizontal swipe strip and page rail, falling back to all pages if every page is hidden. */
export function visiblePages<T extends { id: string; hidden?: boolean }>(pages: T[]): T[] {
  const out: T[] = []
  for (let i = 0; i < pages.length; i++) {
    if (!pages[i].hidden) out.push(pages[i])
  }
  return out.length > 0 ? out : pages
}

/** True when pageId exists in pages and is marked hidden (a sub-page opened by a page action or rule). */
export function isHiddenPage<T extends { id: string; hidden?: boolean }>(pages: T[], pageId: string): boolean {
  for (let i = 0; i < pages.length; i++) {
    if (pages[i].id === pageId) return !!pages[i].hidden
  }
  return false
}

export type SwipeThreshold = 'normal' | 'firm'

export interface SwipeMetrics {
  dist: number
  fastDist: number
  vel: number
}

/** Horizontal swipe distance (px) and flick velocity (px/ms) thresholds for normal vs firm sensitivity. */
export function swipeMetrics(threshold?: SwipeThreshold): SwipeMetrics {
  if (threshold === 'firm') return { dist: 95, fastDist: 50, vel: 0.7 }
  return { dist: 50, fastDist: 20, vel: 0.4 }
}

/** True when a horizontal drag (dx px, v px/ms) meets the configured swipe threshold. */
export function meetsSwipeThreshold(dx: number, v: number, threshold?: SwipeThreshold): boolean {
  const m = swipeMetrics(threshold)
  const adx = Math.abs(dx)
  return adx > m.dist || (adx > m.fastDist && Math.abs(v) > m.vel)
}

/**
 * True when a touch event started inside a slider or explicit no-swipe control, so page swipes must not hijack the drag.
 * Walks up parentElement/parentNode without using Element.closest() so text nodes and Safari 12 never throw.
 */
export function isNoSwipeTarget(target: EventTarget | null): boolean {
  let node = target as any
  while (node) {
    if (typeof node.tagName === 'string') {
      const tag = node.tagName.toUpperCase()
      if (tag === 'INPUT') {
        const type = typeof node.type === 'string'
          ? node.type.toLowerCase()
          : (typeof node.getAttribute === 'function' ? String(node.getAttribute('type') || '').toLowerCase() : '')
        if (type === 'range') return true
      }
      if (typeof node.hasAttribute === 'function') {
        if (node.hasAttribute('data-no-swipe') || node.hasAttribute('data-noswipe')) return true
      }
      if (typeof node.getAttribute === 'function') {
        const noSwipe = node.getAttribute('data-no-swipe')
        if (noSwipe !== null && noSwipe !== undefined) return true
        const legacyNoSwipe = node.getAttribute('data-noswipe')
        if (legacyNoSwipe !== null && legacyNoSwipe !== undefined) return true
        if (node.getAttribute('role') === 'slider') return true
      }
    }
    node = node.parentElement || (node.parentNode && node.parentNode !== node ? node.parentNode : null)
  }
  return false
}

/**
 * The page a swipe lands on. dir +1 = next page (swipe left), -1 = previous (swipe right). With wrap, next from the last page is the first
 * and previous from the first is the last; without it the ends stay put. One page (or none): always 0.
 */
export function swipeTarget(i: number, dir: number, n: number, wrap: boolean): number {
  if (n <= 1) return 0
  const cur = Math.max(0, Math.min(n - 1, i))
  const next = cur + (dir > 0 ? 1 : dir < 0 ? -1 : 0)
  if (next < 0) return wrap ? n - 1 : 0
  if (next > n - 1) return wrap ? 0 : n - 1
  return next
}

/**
 * A swipe past the first or last page of the native (non-rotated) strip, where the browser cannot scroll further: the jump to make, or -1.
 * dx = finger movement in px (negative = left), dy = vertical, v = speed px/ms. Only a mostly horizontal drag counts.
 */
export function edgeWrap(i: number, n: number, dx: number, dy: number, v: number, wrap: boolean, threshold?: SwipeThreshold): number {
  if (!wrap || n <= 1) return -1
  if (Math.abs(dx) < Math.abs(dy) * 1.5) return -1
  if (!meetsSwipeThreshold(dx, v, threshold)) return -1
  if (i >= n - 1 && dx < 0) return 0
  if (i <= 0 && dx > 0) return n - 1
  return -1
}

/** How long the hidden page dots stay visible after the page changes or a swipe starts (ms). */
export const DOTS_FLASH_MS = 1500
/** Page dots: always shown, or only for a moment while swiping (theme.screen.hideDots). */
export function dotsVisible(hide: boolean | undefined, flashUntil: number, now: number): boolean {
  return !hide || flashUntil > now
}

/** Delay (ms) after the last scroll event before checking whether a single swipe overshot by more than one page. */
export const SWIPE_SETTLE_MS = 150

/**
 * True when the browser natively supports CSS `scroll-snap-stop: always` (Safari 15+, Chrome 75+, Firefox 103+).
 * On iOS 15+ Safari, native UIScrollView enforces the one-page-per-swipe stop itself and suppresses JS `touchstart`
 * during momentum deceleration, so the JS overshoot fallback must stay off there (only old browsers like iOS 12-14 need it).
 */
export function supportsNativeSnapStop(): boolean {
  try {
    return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('scroll-snap-stop', 'always')
  } catch (e) {
    return false
  }
}

export interface SwipeSettleEnv {
  setTimer: (fn: () => void, ms: number) => number
  clearTimer: (id: number) => void
  /** Current strip page index; ready is false when the strip is unmounted or zero-width. */
  readPage: () => { index: number; ready: boolean }
  pageCount: () => number
  clampTo: (index: number) => void
  /** When true, native CSS `scroll-snap-stop: always` handles the one-page stop; only `isTouching()` is tracked. */
  nativeSnapStop?: boolean
}

export interface SwipeSettle {
  touchStart: (touchCount?: number) => void
  touchEnd: (remainingTouches?: number) => void
  scroll: () => void
  reset: () => void
  isTouching: () => boolean
}

/**
 * One-page-per-swipe guard for the native horizontal strip (fallback for browsers without CSS scroll-snap-stop: always).
 * When `nativeSnapStop` is false, each new touch from rest cancels any pending settle check from the previous swipe and
 * captures a fresh starting page from the strip's live scroll position, so rapid consecutive swipes advance one page per
 * swipe while a single long fling still clamps to start +/- 1.
 */
export function createSwipeSettle(env: SwipeSettleEnv): SwipeSettle {
  let touching = false
  let startIdx = -1
  let timer = 0

  const cancel = () => {
    if (timer) {
      env.clearTimer(timer)
      timer = 0
    }
  }

  const settle = () => {
    timer = 0
    if (touching || env.nativeSnapStop) return
    const cur = env.readPage()
    if (!cur.ready) return
    const st = startIdx
    startIdx = -1
    if (st < 0) return
    if (Math.abs(cur.index - st) > 1) {
      const n = env.pageCount()
      if (n <= 0) return
      const to = Math.max(0, Math.min(n - 1, st + (cur.index > st ? 1 : -1)))
      env.clampTo(to)
    }
  }

  const schedule = () => {
    cancel()
    if (!env.nativeSnapStop && startIdx >= 0) timer = env.setTimer(settle, SWIPE_SETTLE_MS)
  }

  return {
    touchStart: (touchCount) => {
      cancel()
      if (!env.nativeSnapStop && !touching) {
        startIdx = env.readPage().index
      }
      if (touchCount === undefined || touchCount > 0) touching = true
    },
    touchEnd: (remainingTouches) => {
      const rem = remainingTouches === undefined ? 0 : remainingTouches
      if (rem > 0) return
      touching = false
      if (!env.nativeSnapStop && startIdx >= 0 && !timer) schedule()
    },
    scroll: () => {
      if (!env.nativeSnapStop && startIdx >= 0) schedule()
    },
    reset: () => {
      cancel()
      startIdx = -1
    },
    isTouching: () => touching,
  }
}
