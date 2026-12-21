// Pure viewport-based grid sizing and recommendation shared between manage and deck.
// Safari 12 safe: no optional chaining (?.) or nullish coalescing (??).

export type GridHeaderMode = "full" | "minimal" | "hidden";
export type GridDensity = "compact" | "balanced" | "spacious";

export interface GridMetricsOptions {
  gap?: number;
  header?: GridHeaderMode;
  dots?: boolean;
}

export interface RecommendGridOptions extends GridMetricsOptions {
  density?: GridDensity;
  maxCols?: number;
  maxRows?: number;
}

export interface GridCellSizeResult {
  cellW: number;
  cellH: number;
  cellPx: number;
  tight: boolean;
}

export interface GridRecommendation {
  columns: number;
  rows: number;
  cellPx: number;
  usableW: number;
  usableH: number;
  density: GridDensity;
}

export const GRID_HARD_FLOOR_PX = 72;
export const GRID_FULL_FEATURE_PX = 84;
export const GRID_SWEET_MIN_PX = 96;
export const GRID_SWEET_MAX_PX = 116;

const DEFAULT_GAP = 10;
const PAD_X = 24;
const PAD_Y = 20;
const DOTS_HEIGHT = 18;
const MIN_COLS = 2;
const MIN_ROWS = 2;
const LIMIT_COLS = 12;
const LIMIT_ROWS = 8;

function clampInt(n: number, lo: number, hi: number): number {
  const v = Math.floor(n);
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function resolveGap(opts?: GridMetricsOptions): number {
  if (!opts || typeof opts.gap !== "number" || !isFinite(opts.gap)) return DEFAULT_GAP;
  return clampInt(opts.gap, 0, 40);
}

function headerHeight(mode?: GridHeaderMode): number {
  if (mode === "hidden") return 0;
  if (mode === "minimal") return 32;
  return 44;
}

function usableArea(w: number, h: number, opts?: GridMetricsOptions): { usableW: number; usableH: number; gap: number } {
  const safeW = typeof w === "number" && isFinite(w) && w > 0 ? w : 844;
  const safeH = typeof h === "number" && isFinite(h) && h > 0 ? h : 390;
  const gap = resolveGap(opts);
  const hHead = headerHeight(opts ? opts.header : undefined);
  const hDots = opts && opts.dots === false ? 0 : DOTS_HEIGHT;
  const usableW = Math.max(1, Math.round(safeW - PAD_X));
  const usableH = Math.max(1, Math.round(safeH - PAD_Y - hHead - hDots));
  return { usableW, usableH, gap };
}

function densityOfCell(cellPx: number): GridDensity {
  if (cellPx < 90) return "compact";
  if (cellPx > GRID_SWEET_MAX_PX) return "spacious";
  return "balanced";
}

/**
 * Computes the square cell dimensions for a given viewport and grid size,
 * accounting for deck padding, header chrome, and page dots strip.
 */
export function gridCellSize(
  w: number,
  h: number,
  columns: number,
  rows: number,
  opts?: GridMetricsOptions,
): GridCellSizeResult {
  const area = usableArea(w, h, opts);
  const cols = Math.max(1, Math.floor(columns) || 1);
  const rowCount = Math.max(1, Math.floor(rows) || 1);
  const cellW = Math.max(16, Math.floor((area.usableW - area.gap * (cols - 1)) / cols));
  const cellH = Math.max(16, Math.floor((area.usableH - area.gap * (rowCount - 1)) / rowCount));
  const cellPx = Math.min(cellW, cellH);
  return {
    cellW,
    cellH,
    cellPx,
    tight: cellPx < GRID_HARD_FLOOR_PX,
  };
}

/**
 * Recommends an optimal columns x rows grid for a given phone or tablet viewport.
 * Balances target cell size (compact ~84px, balanced ~104px, spacious ~124px)
 * with screen area utilization while respecting Nookdeck's hard floor (72px)
 * and layout limits (2..12 columns, 2..8 rows).
 */
export function recommendGrid(w: number, h: number, opts?: RecommendGridOptions): GridRecommendation {
  const area = usableArea(w, h, opts);
  const density: GridDensity = opts && (opts.density === "compact" || opts.density === "spacious" || opts.density === "balanced")
    ? opts.density
    : "balanced";
  const maxCols = opts && typeof opts.maxCols === "number" && isFinite(opts.maxCols)
    ? clampInt(opts.maxCols, 1, LIMIT_COLS)
    : LIMIT_COLS;
  const maxRows = opts && typeof opts.maxRows === "number" && isFinite(opts.maxRows)
    ? clampInt(opts.maxRows, 1, LIMIT_ROWS)
    : LIMIT_ROWS;
  const minCols = Math.min(MIN_COLS, maxCols);
  const minRows = Math.min(MIN_ROWS, maxRows);

  const safeW = typeof w === "number" && isFinite(w) && w > 0 ? w : 844;
  const safeH = typeof h === "number" && isFinite(h) && h > 0 ? h : 390;
  const minSide = Math.min(safeW, safeH);

  const target = density === "compact" ? 84 : density === "spacious" ? 124 : 104;
  const primaryFloor = density === "compact"
    ? GRID_HARD_FLOOR_PX
    : density === "spacious"
      ? 112
      : (minSide < 360 ? GRID_HARD_FLOOR_PX : 76);

  const wasteWeight = 0.6;
  const usablePixels = area.usableW * area.usableH;

  let bestPrimary: { columns: number; rows: number; cellPx: number; score: number } | null = null;
  let bestFloor: { columns: number; rows: number; cellPx: number; score: number } | null = null;
  let bestFallback: { columns: number; rows: number; cellPx: number } | null = null;

  for (let c = minCols; c <= maxCols; c++) {
    const cellW = Math.floor((area.usableW - area.gap * (c - 1)) / c);
    for (let r = minRows; r <= maxRows; r++) {
      const cellH = Math.floor((area.usableH - area.gap * (r - 1)) / r);
      const cellPx = Math.min(cellW, cellH);

      if (!bestFallback || cellPx > bestFallback.cellPx) {
        bestFallback = { columns: c, rows: r, cellPx: Math.max(16, cellPx) };
      }

      if (cellPx < GRID_HARD_FLOOR_PX) continue;

      const gridW = c * cellPx + (c - 1) * area.gap;
      const gridH = r * cellPx + (r - 1) * area.gap;
      const fill = usablePixels > 0 ? (gridW * gridH) / usablePixels : 0;
      const dist = Math.abs(cellPx - target) / target;
      const score = dist + (1 - fill) * wasteWeight;

      if (cellPx >= primaryFloor) {
        if (!bestPrimary || score < bestPrimary.score || (score === bestPrimary.score && cellPx > bestPrimary.cellPx)) {
          bestPrimary = { columns: c, rows: r, cellPx, score };
        }
      }
      if (!bestFloor || score < bestFloor.score || (score === bestFloor.score && cellPx > bestFloor.cellPx)) {
        bestFloor = { columns: c, rows: r, cellPx, score };
      }
    }
  }

  const chosen = bestPrimary || bestFloor || bestFallback || { columns: minCols, rows: minRows, cellPx: 16 };
  return {
    columns: chosen.columns,
    rows: chosen.rows,
    cellPx: chosen.cellPx,
    usableW: area.usableW,
    usableH: area.usableH,
    density: densityOfCell(chosen.cellPx),
  };
}
