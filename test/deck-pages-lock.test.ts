// 0.7 deck ideas from PhoneBox: wrap-around page swiping (#651/#487), hidden page dots (#475), lock sleeps the phone (#520) and the
// now-playing title that shrinks to fit (#643). The pure logic, the screen settings validation and the agent's {type:"sleep"} message.
import "./_fetch";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSwipeSettle, dotsVisible, edgeWrap, isHiddenPage, isNoSwipeTarget, meetsSwipeThreshold, swipeMetrics, swipeTarget, visiblePages, DOTS_FLASH_MS, SWIPE_SETTLE_MS } from "../web/deck/src/page-logic";
import { fitTextSize, textEm } from "../web/deck/src/now-playing-utils";
import { isLockAction, isLockKeys, sleepTargets } from "../web/shared/lock";

process.env.NOOKDECK_HOME ??= mkdtempSync(join(tmpdir(), "pd-pages-lock-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("swipeTarget: the page a swipe lands on", () => {
  test("without wrap the ends stay put", () => {
    expect(swipeTarget(0, 1, 3, false)).toBe(1);
    expect(swipeTarget(2, 1, 3, false)).toBe(2);
    expect(swipeTarget(0, -1, 3, false)).toBe(0);
    expect(swipeTarget(1, -1, 3, false)).toBe(0);
  });
  test("with wrap: next from the last is the first, previous from the first is the last", () => {
    expect(swipeTarget(2, 1, 3, true)).toBe(0);
    expect(swipeTarget(0, -1, 3, true)).toBe(2);
    expect(swipeTarget(1, 1, 3, true)).toBe(2);
  });
  test("one page or none: always 0; an index out of range is clamped first", () => {
    expect(swipeTarget(0, 1, 1, true)).toBe(0);
    expect(swipeTarget(0, -1, 0, true)).toBe(0);
    expect(swipeTarget(9, 1, 3, true)).toBe(0);
    expect(swipeTarget(-4, -1, 3, true)).toBe(2);
  });
});

describe("edgeWrap: a swipe past the end of the native strip", () => {
  test("left on the last page goes to the first, right on the first goes to the last", () => {
    expect(edgeWrap(2, 3, -80, 5, -0.2, true)).toBe(0);
    expect(edgeWrap(0, 3, 80, -5, 0.2, true)).toBe(2);
  });
  test("a short fast flick counts, a short slow drag does not", () => {
    expect(edgeWrap(2, 3, -30, 0, -0.8, true)).toBe(0);
    expect(edgeWrap(2, 3, -30, 0, -0.1, true)).toBe(-1);
  });
  test("nothing in the middle pages, the wrong direction, a vertical drag, one page, or with wrap off", () => {
    expect(edgeWrap(1, 3, -80, 0, -1, true)).toBe(-1);
    expect(edgeWrap(2, 3, 80, 0, 1, true)).toBe(-1);
    expect(edgeWrap(2, 3, -80, 90, -1, true)).toBe(-1);
    expect(edgeWrap(0, 1, -80, 0, -1, true)).toBe(-1);
    expect(edgeWrap(2, 3, -80, 0, -1, false)).toBe(-1);
  });
  test("normal vs firm swipeThreshold metrics and edgeWrap behavior", () => {
    expect(swipeMetrics()).toEqual({ dist: 50, fastDist: 20, vel: 0.4 });
    expect(swipeMetrics("normal")).toEqual({ dist: 50, fastDist: 20, vel: 0.4 });
    expect(swipeMetrics("firm")).toEqual({ dist: 95, fastDist: 50, vel: 0.7 });

    // A medium drag (80px, slow) wraps on normal but not on firm
    expect(edgeWrap(2, 3, -80, 0, -0.2, true, "normal")).toBe(0);
    expect(edgeWrap(2, 3, -80, 0, -0.2, true, "firm")).toBe(-1);
    // A long firm drag (>95px) wraps on firm in both directions
    expect(edgeWrap(2, 3, -100, 0, -0.2, true, "firm")).toBe(0);
    expect(edgeWrap(0, 3, 100, 0, 0.2, true, "firm")).toBe(2);

    // A short fast flick (30px, 0.8px/ms) wraps on normal but not on firm
    expect(edgeWrap(2, 3, -30, 0, -0.8, true, "normal")).toBe(0);
    expect(edgeWrap(2, 3, -30, 0, -0.8, true, "firm")).toBe(-1);
    // A medium fast flick (>50px, >0.7px/ms) wraps on firm
    expect(edgeWrap(2, 3, -60, 0, -0.8, true, "firm")).toBe(0);
    expect(edgeWrap(2, 3, -60, 0, -0.5, true, "firm")).toBe(-1);

    // meetsSwipeThreshold mirrors the same normal vs firm boundary
    expect(meetsSwipeThreshold(-80, -0.2, "normal")).toBe(true);
    expect(meetsSwipeThreshold(-80, -0.2, "firm")).toBe(false);
    expect(meetsSwipeThreshold(-100, -0.2, "firm")).toBe(true);
    expect(meetsSwipeThreshold(60, 0.8, "firm")).toBe(true);
  });
});

describe("isNoSwipeTarget: guard sliders and [data-no-swipe] controls from page swipes", () => {
  const el = (tagName: string, attrs: Record<string, string> = {}, parentElement: any = null, extra: Record<string, unknown> = {}) => ({
    tagName,
    parentElement,
    hasAttribute: (k: string) => Object.prototype.hasOwnProperty.call(attrs, k),
    getAttribute: (k: string) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
    ...extra,
  });

  test("matches input[type=range], [role=slider], and [data-no-swipe]", () => {
    expect(isNoSwipeTarget(el("INPUT", { type: "range" }, null, { type: "range" }) as any)).toBe(true);
    expect(isNoSwipeTarget(el("input", { type: "range" }) as any)).toBe(true);
    expect(isNoSwipeTarget(el("DIV", { role: "slider" }) as any)).toBe(true);
    expect(isNoSwipeTarget(el("DIV", { "data-no-swipe": "1" }) as any)).toBe(true);
    expect(isNoSwipeTarget(el("DIV", { "data-no-swipe": "" }) as any)).toBe(true);
    expect(isNoSwipeTarget(el("DIV", { "data-noswipe": "1" }) as any)).toBe(true);
  });

  test("walks up parentElement for nested child elements and text nodes without crashing", () => {
    const slider = el("DIV", { role: "slider" });
    const track = el("DIV", { class: "pd-npl__track" }, slider);
    const thumb = el("SPAN", { class: "pd-npl__thumb" }, track);
    expect(isNoSwipeTarget(thumb as any)).toBe(true);

    const wrapper = el("DIV", { "data-no-swipe": "1" });
    const label = el("SPAN", {}, wrapper);
    // Text node has no tagName, getAttribute, or closest()
    const textNode = { nodeType: 3, parentElement: label };
    expect(isNoSwipeTarget(textNode as any)).toBe(true);
  });

  test("returns false for null, normal buttons, tiles, and non-range inputs", () => {
    expect(isNoSwipeTarget(null)).toBe(false);
    const grid = el("DIV", { class: "pd-grid" });
    const tile = el("BUTTON", { class: "pd-tile" }, grid);
    const icon = el("SPAN", { class: "pd-ios__sq" }, tile);
    expect(isNoSwipeTarget(icon as any)).toBe(false);
    expect(isNoSwipeTarget(tile as any)).toBe(false);
    expect(isNoSwipeTarget(el("INPUT", { type: "text" }, grid, { type: "text" }) as any)).toBe(false);
    expect(isNoSwipeTarget({ nodeType: 3, parentElement: tile } as any)).toBe(false);
  });
});

test("dotsVisible: always when not hidden; hidden dots only during the flash", () => {
  expect(dotsVisible(undefined, 0, 1000)).toBe(true);
  expect(dotsVisible(false, 0, 1000)).toBe(true);
  expect(dotsVisible(true, 0, 1000)).toBe(false);
  expect(dotsVisible(true, 1000 + DOTS_FLASH_MS, 1000)).toBe(true);
  expect(dotsVisible(true, 999, 1000)).toBe(false);
});

describe("visiblePages and isHiddenPage: sub-pages excluded from horizontal strip", () => {
  const sample = [
    { id: "home", name: "Home" },
    { id: "figma", name: "Figma", hidden: true },
    { id: "tools", name: "Tools", hidden: false },
    { id: "obs", name: "OBS", hidden: true },
  ];

  test("visiblePages filters out hidden pages while preserving order", () => {
    expect(visiblePages(sample).map((p) => p.id)).toEqual(["home", "tools"]);
  });

  test("visiblePages falls back to all pages when every page is hidden", () => {
    const allHidden = [
      { id: "a", hidden: true },
      { id: "b", hidden: true },
    ];
    expect(visiblePages(allHidden)).toEqual(allHidden);
    expect(visiblePages([])).toEqual([]);
  });

  test("isHiddenPage reports true only for existing pages marked hidden", () => {
    expect(isHiddenPage(sample, "figma")).toBe(true);
    expect(isHiddenPage(sample, "obs")).toBe(true);
    expect(isHiddenPage(sample, "home")).toBe(false);
    expect(isHiddenPage(sample, "tools")).toBe(false);
    expect(isHiddenPage(sample, "missing")).toBe(false);
  });
});

describe("createSwipeSettle: rapid consecutive swipes vs single long fling (#30)", () => {
  const harness = (pages = 7, start = 0, nativeSnapStop = false) => {
    let now = 0;
    let nextId = 1;
    const timers = new Map<number, { at: number; fn: () => void }>();
    let cleared = 0;
    let scrollPage = start;
    const clamped: number[] = [];
    const guard = createSwipeSettle({
      setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
      clearTimer: (id) => { if (timers.delete(id)) cleared++; },
      readPage: () => ({ index: Math.round(scrollPage), ready: true }),
      pageCount: () => pages,
      clampTo: (to) => { clamped.push(to); scrollPage = to; },
      nativeSnapStop,
    });
    const advance = (ms: number) => {
      const target = now + ms;
      while (true) {
        let soonest: [number, { at: number; fn: () => void }] | null = null;
        for (const entry of timers) if (entry[1].at <= target && (!soonest || entry[1].at < soonest[1].at)) soonest = entry;
        if (!soonest) break;
        timers.delete(soonest[0]);
        now = soonest[1].at;
        soonest[1].fn();
      }
      now = target;
    };
    const scrollTo = (p: number) => { scrollPage = p; guard.scroll(); };
    return { guard, advance, scrollTo, page: () => Math.round(scrollPage), clamped, cleared: () => cleared, pending: () => timers.size };
  };

  test("three rapid consecutive swipes before settle advance three pages and stay there", () => {
    const h = harness(7, 0);
    // swipe 1: page 0 -> 1, lift, scroll settles past halfway (0.8 -> 1)
    h.guard.touchStart(1);
    h.scrollTo(0.8);
    h.guard.touchEnd(0);
    h.advance(60); // still well inside SWIPE_SETTLE_MS (150ms)
    expect(h.pending()).toBe(1);

    // swipe 2 starts before swipe 1's settle timer fires: cancels old timer and starts fresh from page 1
    h.guard.touchStart(1);
    expect(h.pending()).toBe(0);
    h.scrollTo(1.9);
    h.guard.touchEnd(0);
    h.advance(60);

    // swipe 3 starts before swipe 2's settle timer fires: starts fresh from page 2 -> lands on page 3 (page 4 in 1-based)
    h.guard.touchStart(1);
    h.scrollTo(3);
    h.guard.touchEnd(0);

    // let the strip come to rest
    h.advance(SWIPE_SETTLE_MS + 50);
    expect(h.clamped).toEqual([]);
    expect(h.page()).toBe(3);
  });

  test("a single long fling across multiple pages still advances only one page (both directions)", () => {
    const fwd = harness(7, 0);
    fwd.guard.touchStart(1);
    fwd.scrollTo(1);
    fwd.guard.touchEnd(0);
    fwd.advance(40); fwd.scrollTo(2);
    fwd.advance(40); fwd.scrollTo(3);
    fwd.advance(SWIPE_SETTLE_MS + 10);
    expect(fwd.clamped).toEqual([1]);
    expect(fwd.page()).toBe(1);

    const back = harness(7, 5);
    back.guard.touchStart(1);
    back.scrollTo(4);
    back.guard.touchEnd(0);
    back.advance(40); back.scrollTo(2);
    back.advance(SWIPE_SETTLE_MS + 10);
    expect(back.clamped).toEqual([4]);
    expect(back.page()).toBe(4);
  });

  test("a second finger touching mid-fling does not reset the starting page", () => {
    const h = harness(7, 0);
    h.guard.touchStart(1);
    h.scrollTo(2);
    h.guard.touchStart(2); // 2nd finger down while 1st is still touching
    h.scrollTo(3);
    h.guard.touchEnd(1); // 1 finger still down
    expect(h.guard.isTouching()).toBe(true);
    h.guard.touchEnd(0);
    h.advance(SWIPE_SETTLE_MS + 10);
    expect(h.clamped).toEqual([1]);
    expect(h.page()).toBe(1);
  });

  test("dragging past one page and holding still past settle time still clamps on release", () => {
    const h = harness(7, 0);
    h.guard.touchStart(1);
    h.scrollTo(2);
    h.advance(SWIPE_SETTLE_MS + 50); // settle fires while still touching: ignored
    expect(h.clamped).toEqual([]);
    h.guard.touchEnd(0); // lift without further scroll
    h.advance(SWIPE_SETTLE_MS + 10);
    expect(h.clamped).toEqual([1]);
  });

  test("programmatic reset cancels a pending swipe settle", () => {
    const h = harness(7, 0);
    h.guard.touchStart(1);
    h.scrollTo(1);
    h.guard.touchEnd(0);
    h.advance(50);
    h.guard.reset(); // e.g. user tapped page dot 5 or wrap jump
    h.scrollTo(4);
    h.advance(SWIPE_SETTLE_MS + 50);
    expect(h.clamped).toEqual([]);
    expect(h.page()).toBe(4);
  });

  test("native scroll-snap-stop: always skips JS clamping even if WebKit suppresses touchstart during deceleration", () => {
    // iOS 15+ Safari suppresses touchstart on the scroll container during deceleration:
    // page 1 -> 6 (0 -> 5) and page 7 -> 2 (6 -> 1) must stay where native snap-stop landed them.
    const fwd = harness(7, 0, true);
    fwd.guard.touchStart(1);
    expect(fwd.guard.isTouching()).toBe(true);
    fwd.scrollTo(1);
    fwd.guard.touchEnd(0);
    expect(fwd.guard.isTouching()).toBe(false);
    fwd.advance(40); fwd.scrollTo(3);
    fwd.advance(40); fwd.scrollTo(5);
    fwd.advance(SWIPE_SETTLE_MS + 50);
    expect(fwd.clamped).toEqual([]);
    expect(fwd.page()).toBe(5);
    expect(fwd.pending()).toBe(0);

    const back = harness(7, 6, true);
    back.guard.touchStart(1);
    back.scrollTo(5);
    back.guard.touchEnd(0);
    back.advance(40); back.scrollTo(1);
    back.advance(SWIPE_SETTLE_MS + 50);
    expect(back.clamped).toEqual([]);
    expect(back.page()).toBe(1);
  });
});

describe("fitTextSize: the now-playing title shrinks to fit", () => {
  test("a short title keeps the full size; a long one shrinks; a very long one stops at the minimum", () => {
    expect(fitTextSize("Hello", 200, 1, 14, 10)).toBe(14);
    const s = fitTextSize("A Fairly Long Song Title Here", 150, 1, 14, 10);
    expect(s).toBeLessThan(14);
    expect(s).toBeGreaterThanOrEqual(10);
    expect(s * textEm("A Fairly Long Song Title Here")).toBeLessThanOrEqual(150);
    expect(fitTextSize("x".repeat(200), 150, 1, 14, 10)).toBe(10);
  });
  test("two lines give more room than one", () => {
    const t = "Something Just Like This (Remix)";
    expect(fitTextSize(t, 120, 2, 13, 9)).toBeGreaterThan(fitTextSize(t, 120, 1, 13, 9));
  });
  test("not measured yet or empty: the full size; half-pixel steps", () => {
    expect(fitTextSize("Song", 0, 1, 18, 12)).toBe(18);
    expect(fitTextSize("", 100, 1, 18, 12)).toBe(18);
    expect((fitTextSize("A Long Title For A Song", 140, 1, 18, 9) * 2) % 1).toBe(0);
  });
  test("CJK counts wider than Latin; an emoji counts once", () => {
    expect(textEm("你好")).toBe(2);
    expect(textEm("ab")).toBeLessThan(textEm("你好"));
    expect(textEm("😀")).toBe(1);
  });
});

describe("lock sleeps the phone", () => {
  test("the lock shortcut in any order and case", () => {
    expect(isLockKeys("ctrl+cmd+q")).toBe(true);
    expect(isLockKeys("Cmd + Ctrl + Q")).toBe(true);
    expect(isLockKeys("cmd+q")).toBe(false);
    expect(isLockKeys("ctrl+cmd+shift+q")).toBe(false);
    expect(isLockKeys(undefined)).toBe(false);
  });
  test("a lock hotkey, or a macro with a lock step; nothing else", () => {
    expect(isLockAction({ type: "hotkey", keys: "ctrl+cmd+q" })).toBe(true);
    expect(isLockAction({ type: "macro", steps: [{ kind: "delay", ms: 100 }, { kind: "hotkey", keys: "cmd+ctrl+q" }] })).toBe(true);
    expect(isLockAction({ type: "macro", steps: [{ kind: "hotkey", keys: "cmd+c" }] })).toBe(false);
    expect(isLockAction({ type: "hotkey", keys: "cmd+c" })).toBe(false);
    expect(isLockAction({ type: "onair" })).toBe(false);
    expect(isLockAction(null)).toBe(false);
  });
  test("targets: the presser by default, every phone, or none", () => {
    expect(sleepTargets(undefined)).toBe("presser");
    expect(sleepTargets("phone")).toBe("presser");
    expect(sleepTargets("all")).toBe("all");
    expect(sleepTargets("off")).toBe(null);
    expect(sleepTargets("weird")).toBe("presser");
  });
});

describe("theme.screen: wrap, hideDots, lockSleep, swipeThreshold", async () => {
  const { validateLayout } = await import("../src/config");
  const lay = (screen: any) => ({ version: 1, theme: { screen }, pages: [{ id: "p", name: "P", columns: 4, rows: 3, items: [] }] });
  test("kept when valid", () => {
    expect(validateLayout(lay({ wrap: true, hideDots: true, lockSleep: "all", swipeThreshold: "firm" })).theme!.screen).toMatchObject({ wrap: true, hideDots: true, lockSleep: "all", swipeThreshold: "firm" });
  });
  test("swipeThreshold omits default normal and strips invalid values", () => {
    expect(validateLayout(lay({ swipeThreshold: "normal" })).theme!.screen!.swipeThreshold).toBeUndefined();
    expect(validateLayout(lay({ swipeThreshold: "firm" })).theme!.screen!.swipeThreshold).toBe("firm");
    expect(validateLayout(lay({ swipeThreshold: "ultra" })).theme!.screen!.swipeThreshold).toBeUndefined();
    expect(validateLayout(lay({ swipeThreshold: 123 })).theme!.screen!.swipeThreshold).toBeUndefined();
  });
  test("refused when the type is wrong", () => {
    expect(() => validateLayout(lay({ wrap: "yes" }))).toThrow(/wrap/);
    expect(() => validateLayout(lay({ hideDots: 1 }))).toThrow(/hideDots/);
    expect(() => validateLayout(lay({ lockSleep: "everyone" }))).toThrow(/phone, all, off/);
  });
});

describe("agent: {type:'sleep'} after a lock button", () => {
  const ran: any[] = [];
  let app: any, base: string, token: string, token2: string;
  beforeAll(async () => {
    const { startServer } = await import("../src/server");
    app = await startServer({
      port: 0, pin: "565656", hostName: async () => "my-mac",
      layoutHistoryDir: mkdtempSync(join(tmpdir(), "pd-lock-hist-")),
      onairFile: join(mkdtempSync(join(tmpdir(), "pd-lock-s-")), "onair.json"),
      micSavedFile: join(mkdtempSync(join(tmpdir(), "pd-lock-m-")), "mic.json"),
      deps: { runAction: async (a: any) => void ran.push(a), startStats: () => () => {}, setVolume: async () => {}, readVolume: async () => null, readMedia: async () => null, fetchArtwork: async () => undefined, topProcesses: async () => [] } as any,
      aiSources: { claude: async () => ({ id: "claude", name: "c", windows: [], updatedAt: 1 }), codex: async () => ({ id: "codex", name: "c", windows: [], updatedAt: 1 }), antigravity: async () => ({ id: "antigravity", name: "a", windows: [], updatedAt: 1 }), sessions: async () => [] } as any,
    } as any);
    base = `http://localhost:${app.port}`;
    const pair = async (name: string) => ((await (await fetch(`${base}/api/pair`, { method: "POST", body: JSON.stringify({ pin: app.pin, name }) })).json()) as any).token;
    token = await pair("a");
    token2 = await pair("b"); // a second phone: one socket per paired device
  });
  afterAll(async () => {
    // the layout file is shared by every test file in this run: put the default back, like test/onair.test.ts
    const { defaultLayout } = await import("../src/config");
    await fetch(`${base}/api/layout`, { method: "PUT", body: JSON.stringify(defaultLayout()) });
    app?.stop();
  });

  function connect(tk = token) {
    const ws = new WebSocket(`ws://localhost:${app.port}/ws?token=${tk}`);
    const msgs: any[] = [];
    ws.onmessage = (e) => { msgs.push(JSON.parse(String(e.data))); };
    const has = (pred: (m: any) => boolean) => msgs.some(pred);
    const next = async (pred: (m: any) => boolean, ms = 2000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) { const i = msgs.findIndex(pred); if (i >= 0) return msgs.splice(i, 1)[0]; await sleep(10); }
      throw new Error("timeout");
    };
    return { ws, msgs, has, next, open: new Promise((r) => (ws.onopen = r)) };
  }
  const putLayout = async (screen: any) => {
    const layout = { version: 1, theme: { screen }, pages: [{ id: "p", name: "P", columns: 4, rows: 3, items: [
      { id: "lock", kind: "button", label: "Lock", action: { type: "hotkey", keys: "ctrl+cmd+q" } },
      { id: "copy", kind: "button", label: "Copy", action: { type: "hotkey", keys: "cmd+c" } },
      { id: "lockact", kind: "button", label: "Lock", action: { type: "lock" } },
    ] }] };
    expect((await fetch(`${base}/api/layout`, { method: "PUT", body: JSON.stringify(layout) })).status).toBe(200);
  };

  test("default: only the phone that pressed it; a non-lock button sends nothing", async () => {
    await putLayout({});
    const a = connect(), b = connect(token2);
    await Promise.all([a.open, b.open]);
    await Promise.all([a.next((m) => m.type === "onair"), b.next((m) => m.type === "onair")]); // both joined (the last hello message)
    a.ws.send(JSON.stringify({ type: "press", pageId: "p", itemId: "copy", reqId: "c" }));
    await a.next((m) => m.type === "result" && m.reqId === "c");
    a.ws.send(JSON.stringify({ type: "press", pageId: "p", itemId: "lock", reqId: "l" }));
    await a.next((m) => m.type === "result" && m.reqId === "l" && m.ok);
    await a.next((m) => m.type === "sleep");
    await sleep(100);
    expect(a.has((m) => m.type === "sleep")).toBe(false); // exactly one, the copy press sent none
    expect(b.has((m) => m.type === "sleep")).toBe(false);
    expect(ran.at(-1)).toEqual({ type: "hotkey", keys: "ctrl+cmd+q" });
    a.ws.send(JSON.stringify({ type: "press", pageId: "p", itemId: "lockact", reqId: "la" })); // the lock action sleeps the phone too
    await a.next((m) => m.type === "sleep");
    expect(ran.at(-1)).toEqual({ type: "lock" });
    a.ws.close(); b.ws.close();
  });

  test("lockSleep all: every phone; off: none", async () => {
    await putLayout({ lockSleep: "all" });
    const a = connect(), b = connect(token2);
    await Promise.all([a.open, b.open]);
    await Promise.all([a.next((m) => m.type === "onair"), b.next((m) => m.type === "onair")]); // both joined (the last hello message)
    a.ws.send(JSON.stringify({ type: "press", pageId: "p", itemId: "lock", reqId: "l" }));
    await a.next((m) => m.type === "sleep");
    await b.next((m) => m.type === "sleep");
    await putLayout({ lockSleep: "off" });
    a.ws.send(JSON.stringify({ type: "press", pageId: "p", itemId: "lock", reqId: "l2" }));
    await a.next((m) => m.type === "result" && m.reqId === "l2");
    await sleep(100);
    expect(a.has((m) => m.type === "sleep") || b.has((m) => m.type === "sleep")).toBe(false);
    a.ws.close(); b.ws.close();
  });
});
