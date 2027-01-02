import "./_fetch";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deviceFit, dropDeviceGrids, fitItems, moveDeviceGrids, resolveLayout, setDeviceGrid } from "../web/shared/device-grid";

process.env.NOOKDECK_HOME ??= mkdtempSync(join(tmpdir(), "pd-devgrid-"));
const { validateLayout, loadLayout, saveLayout, HOME } = await import("../src/config");
const { LayoutHistory } = await import("../src/layout-history");
const { startServer } = await import("../src/server");

const btn = (id: string, x: number, y: number, w = 1, h = 1) => ({ id, kind: "button" as const, label: id, x, y, w, h });
const page = (devices?: any) => ({ id: "p", name: "P", columns: 8, rows: 3, items: [btn("a", 0, 0), btn("far", 7, 2), btn("wide", 2, 1, 6, 1)], ...(devices ? { devices } : {}) });
const layout = (devices?: any) => ({ version: 1 as const, pages: [page(devices)] });
const cells = (items: any[]) => items.map((i) => [i.id, i.x, i.y, i.w, i.h]);
const inGrid = (items: any[], columns: number, rows: number) => {
  const used = new Set<string>();
  for (const i of items) for (let y = i.y; y < i.y + (i.h ?? 1); y++) for (let x = i.x; x < i.x + (i.w ?? 1); x++) {
    expect(x < columns && y < rows && !used.has(`${x},${y}`)).toBe(true);
    used.add(`${x},${y}`);
  }
};

describe("validateLayout page.devices", () => {
  test("keeps valid overrides, drops an empty map, leaves pages without one alone", () => {
    expect(validateLayout(layout({ d1: { columns: 4, rows: 2, extra: 1 } })).pages[0]!.devices).toEqual({ d1: { columns: 4, rows: 2 } });
    for (const d of [{}, null, undefined]) expect("devices" in validateLayout(layout(d)).pages[0]!).toBe(false);
  });
  test("rejects bad values with a readable message", () => {
    const bad: [any, string][] = [
      [[], "pages[0].devices must be an object"],
      [{ "": { columns: 4, rows: 2 } }, "keys must be device ids"],
      [{ d: 3 }, "pages[0].devices.d must be an object"],
      [{ d: { columns: 0, rows: 2 } }, "devices.d.columns must be an integer between 1 and 12"],
      [{ d: { columns: 13, rows: 2 } }, "devices.d.columns"],
      [{ d: { columns: 4, rows: 9 } }, "devices.d.rows must be an integer between 1 and 8"],
      [{ d: { columns: 4 } }, "devices.d.rows"],
      [{ d: { columns: 2.5, rows: 2 } }, "devices.d.columns"],
    ];
    for (const [devices, message] of bad) expect(() => validateLayout(layout(devices))).toThrow(message);
  });
  test("survives saveLayout/loadLayout and history undo", async () => {
    const before = await loadLayout();
    const l = validateLayout(layout({ d1: { columns: 4, rows: 2 } }));
    await saveLayout(l);
    expect((await loadLayout()).pages[0]!.devices).toEqual({ d1: { columns: 4, rows: 2 } });
    const h = new LayoutHistory(mkdtempSync(join(tmpdir(), "pd-devgrid-h-")));
    await h.push(l);
    await h.push(validateLayout(layout()));
    expect((await h.undo())!.pages[0]!.devices).toEqual({ d1: { columns: 4, rows: 2 } });
    await saveLayout(before);
  });
});

describe("device resolution", () => {
  test("applies the override, falls back to the page grid, strips devices, never changes the input", () => {
    const l = validateLayout(layout({ d1: { columns: 10, rows: 4 }, d2: { columns: 4, rows: 2 } }));
    const copy = JSON.stringify(l);
    const one = resolveLayout(l, "d1").pages[0]!;
    expect([one.columns, one.rows]).toEqual([10, 4]);
    expect(one.items).toBe(l.pages[0]!.items);
    for (const id of ["nobody", undefined]) {
      const p = resolveLayout(l, id).pages[0]!;
      expect([p.columns, p.rows, p.items.length]).toEqual([8, 3, 3]);
      expect("devices" in p).toBe(false);
    }
    expect("devices" in one).toBe(false);
    resolveLayout(l, "d2");
    expect(JSON.stringify(l)).toBe(copy);
    const plain = validateLayout(layout());
    expect(resolveLayout(plain, "d1")).toBe(plain);
  });
  test("a smaller grid keeps the tiles that fit and reflows the others inside it", () => {
    const p = resolveLayout(validateLayout(layout({ d: { columns: 4, rows: 2 } })), "d").pages[0]!;
    expect(p.items.map((i) => i.id)).toEqual(["a", "far", "wide"]);
    expect(cells(p.items)[0]).toEqual(["a", 0, 0, 1, 1]);
    inGrid(p.items, 4, 2);
    expect(deviceFit(page({ d: { columns: 4, rows: 2 } }), "d")).toEqual({ moved: 2, hidden: 0 });
    expect(deviceFit(page({ d: { columns: 10, rows: 4 } }), "d")).toEqual({ moved: 0, hidden: 0 });
  });
  test("large tiles shrink before anything is hidden; tiles are hidden only when there are more than cells", () => {
    const tiny = fitItems(page().items, { columns: 1, rows: 1 });
    expect(tiny.items.map((i) => i.id)).toEqual(["a"]);
    expect(tiny.hidden.length).toBe(2);
    const cramped = fitItems([btn("a", 0, 0), btn("b", 2, 0, 2, 1)], { columns: 2, rows: 1 });
    expect(cells(cramped.items)).toEqual([["a", 0, 0, 1, 1], ["b", 1, 0, 1, 1]]);
    // the default Overview screen on a small phone
    const overview = fitItems([btn("clock", 0, 0, 4, 2), btn("media", 4, 0, 4, 2), btn("cpu", 0, 2, 2), btn("mem", 2, 2, 2), btn("net", 4, 2, 2), btn("load", 6, 2, 2)], { columns: 5, rows: 2 });
    expect(overview.hidden).toEqual([]);
    expect(overview.items.length).toBe(6);
    inGrid(overview.items, 5, 2);
  });
  test("set, clear, drop and move helpers", () => {
    const set = setDeviceGrid(page(), "d", { columns: 4, rows: 2 });
    expect(set.devices).toEqual({ d: { columns: 4, rows: 2 } });
    expect("devices" in setDeviceGrid(set, "d", null)).toBe(false);
    const l = layout({ d: { columns: 4, rows: 2 }, e: { columns: 5, rows: 2 } });
    expect(dropDeviceGrids(l, ["d"]).pages[0]!.devices).toEqual({ e: { columns: 5, rows: 2 } });
    expect("devices" in dropDeviceGrids(l, ["d", "e"]).pages[0]!).toBe(false);
    expect(dropDeviceGrids(l, ["x"])).toBe(l);
    expect(moveDeviceGrids(l, "d", "z").pages[0]!.devices).toEqual({ e: { columns: 5, rows: 2 }, z: { columns: 4, rows: 2 } });
    expect(moveDeviceGrids(l, "x", "z")).toBe(l);
  });
});

describe("server", () => {
  let app: Awaited<ReturnType<typeof startServer>>;
  let base: string;
  let original: Awaited<ReturnType<typeof loadLayout>>;
  const pair = async (name: string) => (await (await fetch(`${base}/api/pair`, { method: "POST", body: JSON.stringify({ pin: app.pin, name }) })).json()) as { token: string; deviceId: string };
  const put = async (body: unknown) => expect((await fetch(`${base}/api/layout`, { method: "PUT", body: JSON.stringify(body) })).status).toBe(200);
  const get = async () => (await (await fetch(`${base}/api/layout`)).json()) as any;
  function connect(token: string) {
    const ws = new WebSocket(`ws://localhost:${app.port}/ws?token=${token}`);
    const layouts: any[] = [];
    let wake = () => {};
    ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.type === "layout") { layouts.push(m.layout); wake(); } };
    const next = async () => {
      if (!layouts.length) await new Promise<void>((r, j) => { const t = setTimeout(() => j(new Error("no layout")), 3000); wake = () => { clearTimeout(t); r(); }; });
      return layouts.shift();
    };
    return { ws, next };
  }

  const quota = (id: any) => ({ id, name: id, windows: [], updatedAt: 1 });

  beforeAll(async () => {
    original = await loadLayout();
    app = await startServer({
      port: 0,
      pin: "111111",
      deps: {
        runAction: async () => {},
        startStats: () => () => {},
        readVolume: async () => ({ level: 1, muted: false }),
        readMedia: async () => null,
      },
      aiSources: { claude: async () => quota("claude"), codex: async () => quota("codex"), antigravity: async () => quota("antigravity"), sessions: async () => [] },
      hookSecret: "s",
    });
    base = `http://localhost:${app.port}`;
  });
  afterAll(async () => {
    app.stop();
    await saveLayout(original);
  });

  test("each socket gets its own grid, on connect and on broadcast; Manage keeps the full layout; forgetting cleans up", async () => {
    const one = await pair("one"), two = await pair("two");
    const devices = { [one.deviceId]: { columns: 4, rows: 2 }, [two.deviceId]: { columns: 10, rows: 4 } };
    await put(layout(devices));
    const a = connect(one.token), b = connect(two.token);
    const check = (got: any, columns: number, rows: number) => {
      expect([got.pages[0].columns, got.pages[0].rows]).toEqual([columns, rows]);
      for (const id of [one.deviceId, two.deviceId]) expect(JSON.stringify(got)).not.toContain(id);
    };
    check(await a.next(), 4, 2);
    check(await b.next(), 10, 4);
    await put({ ...layout(devices), theme: { gap: 4 } });
    check(await a.next(), 4, 2);
    check(await b.next(), 10, 4);
    expect((await get()).pages[0].devices).toEqual(devices);

    expect((await fetch(`${base}/api/devices/${one.deviceId}`, { method: "DELETE" })).status).toBe(200);
    check(await b.next(), 10, 4);
    const left = { [two.deviceId]: devices[two.deviceId] };
    expect((await get()).pages[0].devices).toEqual(left);
    expect(JSON.parse(readFileSync(join(HOME, "layout.json"), "utf8")).pages[0].devices).toEqual(left);

    // a stale tab saving its old copy, then an undo, must not bring the forgotten device's grid back
    await put(layout(devices));
    expect((await get()).pages[0].devices).toEqual(left);
    expect((await fetch(`${base}/api/layout/undo`, { method: "POST", headers: { "content-type": "application/json" } })).status).toBe(200);
    expect((await get()).pages[0].devices?.[one.deviceId]).toBeUndefined();

    expect((await fetch(`${base}/api/devices/${two.deviceId}`, { method: "DELETE" })).status).toBe(200);
    expect("devices" in (await get()).pages[0]).toBe(false);
    a.ws.close();
    b.ws.close();
  });
});
