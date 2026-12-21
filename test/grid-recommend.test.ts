import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  GRID_FULL_FEATURE_PX,
  GRID_HARD_FLOOR_PX,
  gridCellSize,
  recommendGrid,
} from "../web/shared/grid";
import { AUTO, DEVICE_PREFIX, pairedPhones, resolveScreen } from "../web/manage/src/lib/screen-size";

describe("recommendGrid", () => {
  test("iPhone SE 1st landscape (568x320) recommends comfortable cells above hard floor", () => {
    const r = recommendGrid(568, 320);
    expect(r.columns).toBeGreaterThanOrEqual(4);
    expect(r.columns).toBeLessThanOrEqual(5);
    expect(r.rows).toBe(2);
    expect(r.cellPx).toBeGreaterThanOrEqual(GRID_HARD_FLOOR_PX);
    expect(r.cellPx).toBeGreaterThanOrEqual(GRID_FULL_FEATURE_PX);
    expect(r.density).toBe("balanced");
  });

  test("iPhone 14/15 landscape (844x390) recommends 3 rows with full-feature cell size", () => {
    const r = recommendGrid(844, 390);
    expect(r.columns).toBeGreaterThanOrEqual(6);
    expect(r.columns).toBeLessThanOrEqual(8);
    expect(r.rows).toBe(3);
    expect(r.cellPx).toBeGreaterThanOrEqual(GRID_FULL_FEATURE_PX);
    expect(r.density).toBe("balanced");
  });

  test("iPhone Pro Max landscape (932x430) lands in sweet spot", () => {
    const r = recommendGrid(932, 430);
    expect(r.columns).toBeGreaterThanOrEqual(7);
    expect(r.columns).toBeLessThanOrEqual(8);
    expect(r.rows).toBe(3);
    expect(r.cellPx).toBeGreaterThanOrEqual(96);
    expect(r.cellPx).toBeLessThanOrEqual(116);
    expect(r.density).toBe("balanced");
  });

  test("iPad mini (1133x744) and iPad (1180x820) utilize tablet space cleanly", () => {
    const mini = recommendGrid(1133, 744);
    expect(mini.columns).toBeGreaterThanOrEqual(9);
    expect(mini.columns).toBeLessThanOrEqual(12);
    expect(mini.rows).toBeGreaterThanOrEqual(5);
    expect(mini.rows).toBeLessThanOrEqual(8);
    expect(mini.cellPx).toBeGreaterThanOrEqual(96);

    const ipad = recommendGrid(1180, 820);
    expect(ipad.columns).toBeGreaterThanOrEqual(9);
    expect(ipad.columns).toBeLessThanOrEqual(12);
    expect(ipad.rows).toBeGreaterThanOrEqual(6);
    expect(ipad.rows).toBeLessThanOrEqual(8);
    expect(ipad.cellPx).toBeGreaterThanOrEqual(96);
  });

  test("portrait phone (390x844) flips aspect to taller grid with comfortable cells", () => {
    const r = recommendGrid(390, 844);
    expect(r.columns).toBeLessThan(r.rows);
    expect(r.columns).toBeGreaterThanOrEqual(3);
    expect(r.columns).toBeLessThanOrEqual(4);
    expect(r.rows).toBeGreaterThanOrEqual(6);
    expect(r.rows).toBeLessThanOrEqual(8);
    expect(r.cellPx).toBeGreaterThanOrEqual(GRID_FULL_FEATURE_PX);
  });

  test("density presets scale cell size monotonically: compact <= balanced <= spacious", () => {
    for (const [w, h] of [[568, 320], [844, 390], [932, 430], [1133, 744], [390, 844]] as const) {
      const compact = recommendGrid(w, h, { density: "compact" });
      const balanced = recommendGrid(w, h, { density: "balanced" });
      const spacious = recommendGrid(w, h, { density: "spacious" });
      expect(compact.cellPx).toBeGreaterThanOrEqual(GRID_HARD_FLOOR_PX);
      expect(compact.cellPx).toBeLessThanOrEqual(balanced.cellPx);
      expect(balanced.cellPx).toBeLessThanOrEqual(spacious.cellPx);
    }
  });

  test("header mode and dots strip affect usable height", () => {
    const full = recommendGrid(844, 390, { header: "full" });
    const minimal = recommendGrid(844, 390, { header: "minimal" });
    const hidden = recommendGrid(844, 390, { header: "hidden" });
    const noDots = recommendGrid(844, 390, { header: "hidden", dots: false });
    expect(minimal.usableH).toBe(full.usableH + 12);
    expect(hidden.usableH).toBe(full.usableH + 44);
    expect(noDots.usableH).toBe(hidden.usableH + 18);
  });

  test("clamps columns and rows to Nookdeck limits and custom maxCols/maxRows", () => {
    const huge = recommendGrid(3840, 2160);
    expect(huge.columns).toBeLessThanOrEqual(12);
    expect(huge.rows).toBeLessThanOrEqual(8);

    const tiny = recommendGrid(220, 220);
    expect(tiny.columns).toBe(2);
    expect(tiny.rows).toBe(2);

    const capped = recommendGrid(1180, 820, { maxCols: 6, maxRows: 4 });
    expect(capped.columns).toBeLessThanOrEqual(6);
    expect(capped.rows).toBeLessThanOrEqual(4);
  });

  test("gridCellSize flags tight grids below 72px hard floor", () => {
    const cramped = gridCellSize(568, 320, 8, 3);
    expect(cramped.cellPx).toBeLessThan(GRID_HARD_FLOOR_PX);
    expect(cramped.tight).toBe(true);

    const comfy = gridCellSize(568, 320, 5, 2);
    expect(comfy.cellPx).toBeGreaterThanOrEqual(GRID_HARD_FLOOR_PX);
    expect(comfy.tight).toBe(false);

    const portraitCramped = gridCellSize(390, 844, 8, 3);
    expect(portraitCramped.tight).toBe(true);
  });

  test("web/shared/grid.ts stays Safari 12 safe (no ?. or ?? syntax)", () => {
    const src = readFileSync(join(import.meta.dir, "..", "web", "shared", "grid.ts"), "utf8");
    const code = src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code.includes("?.")).toBe(false);
    expect(code.includes("??")).toBe(false);
    expect(src.includes("\u2014")).toBe(false);
  });
});

describe("pairedPhones offline viewport support", () => {
  const devices = [
    { id: "off-new", name: "iPad Desk", online: false, lastSeen: "2026-12-20T10:00:00Z", viewport: { w: 1180, h: 820 } },
    { id: "on-old", name: "iPhone 15", online: true, lastSeen: "2026-12-19T08:00:00Z", viewport: { w: 844, h: 390 } },
    { id: "off-bad", name: "Bad Size", online: false, lastSeen: "2026-12-21T10:00:00Z", viewport: { w: 10, h: 10 } },
    { id: "off-none", name: "Never Seen", online: false },
  ];

  test("includes offline devices with persisted viewports and prioritizes online devices", () => {
    const list = pairedPhones(devices);
    expect(list.map((p) => [p.id, p.online, p.w, p.h])).toEqual([
      ["on-old", true, 844, 390],
      ["off-new", false, 1180, 820],
    ]);
  });

  test("AUTO prioritizes online phone, falls back to offline paired phone, then default", () => {
    const mixed = pairedPhones(devices);
    expect(resolveScreen({ preset: AUTO, w: 844, h: 390 }, mixed)).toMatchObject({ w: 844, h: 390, from: { id: "on-old", online: true } });

    const offlineOnly = pairedPhones(devices.filter((d) => !d.online));
    expect(resolveScreen({ preset: AUTO, w: 844, h: 390 }, offlineOnly)).toMatchObject({ w: 1180, h: 820, from: { id: "off-new", online: false } });

    expect(resolveScreen({ preset: DEVICE_PREFIX + "off-new", w: 667, h: 375 }, mixed)).toMatchObject({ w: 1180, h: 820, from: { id: "off-new" } });
  });
});
