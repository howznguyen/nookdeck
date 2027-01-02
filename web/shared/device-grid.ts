// Per-device columns x rows (issue #28): a page may override its grid for one paired device. Pure, shared by the agent (which
// sends each device its own resolved copy) and the manage page (which previews the same copy).
import { reflowPage, type TileLike } from "./reflow";

export interface GridSize { columns: number; rows: number }
export type DeviceGrids = Record<string, GridSize>;
export interface DevicePage<T extends TileLike = TileLike> { id: string; columns: number; rows: number; items: T[]; devices?: DeviceGrids }
export interface DeviceLayout<P extends DevicePage = DevicePage> { pages: P[] }

export function deviceGrid(page: DevicePage, deviceId: string | undefined): GridSize | undefined {
  return deviceId && page.devices && Object.prototype.hasOwnProperty.call(page.devices, deviceId) ? page.devices[deviceId] : undefined;
}

const inside = (it: TileLike, g: GridSize) => (it.x ?? 0) + (it.w ?? 1) <= g.columns && (it.y ?? 0) + (it.h ?? 1) <= g.rows;

function firstFree(items: TileLike[], g: GridSize, w = 1, h = 1): { x: number; y: number } | undefined {
  for (let y = 0; y + h <= g.rows; y++) for (let x = 0; x + w <= g.columns; x++) {
    if (!items.some((o) => x < (o.x ?? 0) + (o.w ?? 1) && (o.x ?? 0) < x + w && y < (o.y ?? 0) + (o.h ?? 1) && (o.y ?? 0) < y + h)) return { x, y };
  }
  return undefined;
}

const readingOrder = (a: TileLike, b: TileLike) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0);

/** Every tile packed again in reading order, the largest one getting smaller until all have room (or all are 1x1). */
function packSmaller<T extends TileLike>(items: T[], grid: GridSize): { placed: T[]; hidden: T[] } {
  const sized = [...items].sort(readingOrder).map((i) => ({ ...i, w: Math.min(i.w ?? 1, grid.columns), h: Math.min(i.h ?? 1, grid.rows) }));
  for (;;) {
    const placed: T[] = [], hidden: T[] = [];
    for (const it of sized) {
      const cell = firstFree(placed, grid, it.w, it.h);
      if (cell) placed.push({ ...it, ...cell });
      else hidden.push(it);
    }
    let big = sized[0]!;
    for (const it of sized) if (it.w * it.h >= big.w * big.h) big = it;
    if (!hidden.length || big.w * big.h === 1) return { placed, hidden };
    if (big.w >= big.h) big.w--;
    else big.h--;
  }
}

/**
 * Tiles on a grid that may be smaller than the one they were laid out on. Tiles already inside stay put; each of the others is cut
 * down to the grid and placed near its old spot with the reflowPage rule. When one finds no room that way, the whole page is packed
 * again with its large tiles made smaller. Tiles are `hidden` only when there are more of them than cells.
 */
export function fitItems<T extends TileLike>(items: T[], grid: GridSize): { items: T[]; hidden: T[] } {
  const outside = items.filter((i) => !inside(i, grid)).sort(readingOrder);
  if (!outside.length) return { items, hidden: [] };
  let placed = items.filter((i) => inside(i, grid));
  let hidden: T[] = [];
  for (const it of outside) {
    const w = Math.min(it.w ?? 1, grid.columns), h = Math.min(it.h ?? 1, grid.rows);
    const near = { ...it, w, h, x: Math.min(it.x ?? 0, grid.columns - w), y: Math.min(it.y ?? 0, grid.rows - h) };
    const r = reflowPage({ id: "", ...grid, items: placed }, near);
    if (!r.ok) {
      ({ placed, hidden } = packSmaller(items, grid));
      break;
    }
    placed = r.items;
  }
  const byId = new Map(placed.map((i) => [i.id, i]));
  return { items: items.flatMap((i) => byId.get(i.id) ?? []), hidden };
}

/** The page as one device shows it: its grid, tiles fitted to it, and no `devices` map (a phone never learns other device ids). */
export function resolvePage<P extends DevicePage>(page: P, deviceId: string | undefined): P {
  if (!page.devices) return page;
  const grid = deviceGrid(page, deviceId);
  const { devices: _devices, ...rest } = page;
  if (!grid) return rest as P;
  return { ...rest, columns: grid.columns, rows: grid.rows, items: fitItems(page.items, grid).items } as P;
}

/** The layout for one device. The same object when no page has overrides; the input is never changed. */
export function resolveLayout<L extends DeviceLayout>(layout: L, deviceId: string | undefined): L {
  if (!layout.pages.some((p) => p.devices)) return layout;
  return { ...layout, pages: layout.pages.map((p) => resolvePage(p, deviceId)) };
}

function withGrids<P extends DevicePage>(page: P, devices: DeviceGrids): P {
  const { devices: _devices, ...rest } = page;
  return (Object.keys(devices).length ? { ...rest, devices } : rest) as P;
}

/** Sets one device's grid on a page; null removes it. */
export function setDeviceGrid<P extends DevicePage>(page: P, deviceId: string, grid: GridSize | null): P {
  const { [deviceId]: _old, ...others } = page.devices ?? {};
  return withGrids(page, grid ? { ...others, [deviceId]: { columns: grid.columns, rows: grid.rows } } : others);
}

/** Removes the overrides of these devices from every page. The same object when there were none. */
export function dropDeviceGrids<L extends DeviceLayout>(layout: L, deviceIds: Iterable<string>): L {
  const ids = [...deviceIds];
  let changed = false;
  const pages = layout.pages.map((p) => {
    const hit = ids.filter((id) => deviceGrid(p, id));
    if (!hit.length) return p;
    changed = true;
    return hit.reduce((cur, id) => setDeviceGrid(cur, id, null), p);
  });
  return changed ? { ...layout, pages } : layout;
}

/** Hands one device's overrides to another id (the same phone set up again). The same object when there were none. */
export function moveDeviceGrids<L extends DeviceLayout>(layout: L, from: string, to: string): L {
  let changed = false;
  const pages = layout.pages.map((p) => {
    const grid = deviceGrid(p, from);
    if (!grid) return p;
    changed = true;
    return setDeviceGrid(setDeviceGrid(p, from, null), to, grid);
  });
  return changed ? { ...layout, pages } : layout;
}

/** What fitting does to a page on this device: tiles moved or resized, and tiles with no room at all. */
export function deviceFit(page: DevicePage, deviceId: string | undefined): { moved: number; hidden: number } {
  const grid = deviceGrid(page, deviceId);
  if (!grid) return { moved: 0, hidden: 0 };
  const { items, hidden } = fitItems(page.items, grid);
  const before = new Map(page.items.map((i) => [i.id, i]));
  const moved = items.filter((i) => {
    const b = before.get(i.id)!;
    return (i.x ?? 0) !== (b.x ?? 0) || (i.y ?? 0) !== (b.y ?? 0) || (i.w ?? 1) !== (b.w ?? 1) || (i.h ?? 1) !== (b.h ?? 1);
  }).length;
  return { moved, hidden: hidden.length };
}
