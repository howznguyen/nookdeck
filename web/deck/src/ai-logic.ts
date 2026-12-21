import type { AiSession, AiSubagent, AiWindow } from './types'

/** The ring beside the 2x2 list only repeats the first row, so several windows take its room unless the tile asked for a ring or gauge. */
export const quotaFigure = (chart: string, count: number): boolean => chart !== 'auto' || count < 2

/** The rows of the 2x2 list that get a "resets in" line, first ones first: a row is about 27px and the line adds 18px. */
export function resetRows(wins: AiWindow[], height: number): AiWindow[] {
  const fit = Math.max(0, Math.floor((height - Math.min(wins.length, 4) * 27) / 18))
  return wins.slice(0, 4).filter((w) => !!w.resetsAt).slice(0, fit)
}

/** "Gemini · 5 hours" -> "Gemini 5h". Only a "<number> <unit>" part is a window length; any other name stays. */
export function compactLabel(w: AiWindow): string {
  const min = w.windowMinutes
  if (!min) return w.label
  // rounded like windowLabel (src/ai/types.ts), which wrote the long name. Unit symbols, not translated words:
  // "Claude/GPT 7 ngày" does not fit a 172px card
  const span = min < 60 ? min + 'm' : min < 2880 ? Math.round(min / 60) + 'h' : Math.round(min / 1440) + 'd'
  return w.label.split(' · ').map((s) => (/^\d+ \S+$/.test(s) ? span : s)).join(' ')
}

/** Height of a quota card's error row: 2 lines of 11px text (line-height 1.25) and its 8px margin. */
export const ERR_ROW_H = 36

/** Height of the roomy meter on a quota card: the big number, the bar and the status line. */
export const METER_H = 68

/**
 * Whether a quota card shows its extras line ("Credits: 12.4 USD") under the chart. It takes 18px; the meter does not
 * shrink, so on a short card (a 2x1 tile on an iPad) the line would be drawn over the meter's status line. Then it is left out.
 */
export function showExtras(count: number, roomy: boolean, meter: boolean, bodyRoom: number): boolean {
  if (!count || !roomy) return false
  return !meter || bodyRoom - 18 >= METER_H
}

/** Compact live elapsed duration for subagent chips: "42s", "1m 24s", "12m", "1h 5m". Safari 12 safe. */
export function formatSubagentElapsed(sec: number): string {
  const s0 = Math.max(0, Math.floor(sec))
  if (s0 < 60) return s0 + 's'
  const h = Math.floor(s0 / 3600)
  const m = Math.floor((s0 % 3600) / 60)
  const s = s0 % 60
  if (h > 0) return h + 'h' + (m > 0 ? ' ' + m + 'm' : '')
  if (m >= 10 || s === 0) return m + 'm'
  return m + 'm ' + s + 's'
}

const subRank = (state: string): number => (state === 'working' ? 0 : state === 'waiting' ? 1 : 2)

/** Sorts subagents (working > waiting > idle, then newest first) and picks up to maxCount for inline display. */
export function visibleSubagents(subagents: AiSubagent[] | undefined, maxCount: number): { items: AiSubagent[]; activeCount: number; overflow: number } {
  if (!subagents || !subagents.length) return { items: [], activeCount: 0, overflow: 0 }
  const sorted = subagents.slice().sort((a, b) => {
    const r = subRank(a.state) - subRank(b.state)
    return r !== 0 ? r : (b.updatedAt || 0) - (a.updatedAt || 0)
  })
  let activeCount = 0
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].state === 'working' || sorted[i].state === 'waiting') activeCount++
  }
  const cap = Math.max(1, maxCount)
  const items = sorted.slice(0, cap)
  return { items: items, activeCount: activeCount, overflow: Math.max(0, sorted.length - items.length) }
}

/** Picks the sessions that fit vertically in availH, accounting for rows that render a nested subagent strip. */
export function fitSessionRows(sessions: AiSession[], availH: number, baseRowH: number, subRowH: number, rowGap: number, showSubagents: boolean): AiSession[] {
  if (!sessions.length) return []
  const out: AiSession[] = []
  let used = 0
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i]
    const hasSub = showSubagents && !!(s.subagents && s.subagents.length > 0)
    const h = baseRowH + (hasSub ? subRowH : 0)
    const next = used + (out.length > 0 ? rowGap : 0) + h
    if (out.length > 0 && next > availH) break
    out.push(s)
    used = next
  }
  return out
}
