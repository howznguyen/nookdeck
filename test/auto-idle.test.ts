import "./_fetch";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.NOOKDECK_HOME = mkdtempSync(join(tmpdir(), "pd-autoidle-"));

const { startServer } = await import("../src/server");
const { defaultLayout } = await import("../src/config");
const { autoIdleCfg, standbyCfg, standbyStyleOf } = await import("../web/deck/src/screen-logic");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let idleValue: number | null = 0;
let idleCalls = 0;
let app: Awaited<ReturnType<typeof startServer>>;
let base: string;
let token: string;

function connect(tok: string, port = app.port) {
  const ws = new WebSocket(`ws://localhost:${port}/ws?token=${tok}`);
  const msgs: any[] = [];
  const waiters: Array<() => void> = [];
  ws.onmessage = (e) => {
    msgs.push(JSON.parse(String(e.data)));
    waiters.forEach((w) => w());
  };
  const next = (pred: (m: any) => boolean, ms = 3000) =>
    new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timeout")), ms);
      const check = () => {
        const i = msgs.findIndex(pred);
        if (i >= 0) {
          clearTimeout(t);
          resolve(msgs.splice(i, 1)[0]);
          return true;
        }
        return false;
      };
      if (check()) return;
      const w = () => {
        if (check()) waiters.splice(waiters.indexOf(w), 1);
      };
      waiters.push(w);
    });
  const closed = new Promise<number>((r) => { ws.onclose = (e) => r(e.code); });
  return { ws, next, closed, msgs };
}

async function putScreen(screen: Record<string, unknown>) {
  const lay = defaultLayout();
  lay.theme = { ...(lay.theme ?? {}), screen };
  const r = await fetch(`${base}/api/layout`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-nookdeck": "1" },
    body: JSON.stringify(lay),
  });
  expect(r.status).toBe(200);
}

beforeAll(async () => {
  app = await startServer({
    port: 0,
    pin: "222222",
    deps: {
      runAction: async () => {},
      startStats: () => () => {},
      setVolume: async () => {},
      readVolume: async () => null,
      readMedia: async () => null,
      fetchArtwork: async () => undefined,
      topProcesses: async () => [],
    },
    idleSeconds: async () => {
      idleCalls++;
      return idleValue;
    },
    autoIdlePollMs: 25,
    hostName: async () => "test-mac",
  });
  base = `http://localhost:${app.port}`;
  const r = await fetch(`${base}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pin: "222222", name: "phone" }),
  });
  ({ token } = (await r.json()) as any);
});

afterAll(() => app.stop());

describe("auto-idle server sync", () => {
  test("zero polling when autoIdle is disabled or no phones are connected", async () => {
    idleCalls = 0;
    idleValue = 0;
    await sleep(80);
    expect(idleCalls).toBe(0);

    // Connect a phone while autoIdle is still off: still zero polling
    const c1 = connect(token);
    await c1.next((m) => m.type === "hello");
    await sleep(80);
    expect(idleCalls).toBe(0);
    c1.ws.close();
    await c1.closed;

    // Enable autoIdle while 0 phones are connected: still zero polling
    await putScreen({ autoIdle: { enabled: true, afterMin: 1, mode: "standby" } });
    await sleep(80);
    expect(idleCalls).toBe(0);
  });

  test("broadcasts pc-idle true/false across threshold, syncs new phones, and stops when disabled or disconnected", async () => {
    idleValue = 10;
    idleCalls = 0;
    await putScreen({ autoIdle: { enabled: true, afterMin: 1, mode: "standby" } });

    const c1 = connect(token);
    await c1.next((m) => m.type === "hello");
    await sleep(60);
    expect(idleCalls).toBeGreaterThan(0);
    expect(c1.msgs.some((m) => m.type === "pc-idle")).toBe(false);

    // Cross threshold (>= 60s)
    idleValue = 60;
    const wentIdle = await c1.next((m) => m.type === "pc-idle" && m.idle === true);
    expect(wentIdle).toEqual({ type: "pc-idle", idle: true });

    // A second phone connecting while already idle receives pc-idle: true on open
    const c2 = connect(token);
    const openIdle = await c2.next((m) => m.type === "pc-idle" && m.idle === true);
    expect(openIdle).toEqual({ type: "pc-idle", idle: true });

    // Input resumes (< 60s) -> both phones wake up
    idleValue = 2;
    const woke1 = await c1.next((m) => m.type === "pc-idle" && m.idle === false);
    const woke2 = await c2.next((m) => m.type === "pc-idle" && m.idle === false);
    expect(woke1).toEqual({ type: "pc-idle", idle: false });
    expect(woke2).toEqual({ type: "pc-idle", idle: false });

    // Go idle again, then disable autoIdle in layout -> phones receive pc-idle: false and polling stops
    idleValue = 120;
    await c1.next((m) => m.type === "pc-idle" && m.idle === true);
    await c2.next((m) => m.type === "pc-idle" && m.idle === true);

    await putScreen({ autoIdle: { enabled: false, afterMin: 1, mode: "standby" } });
    const offWake1 = await c1.next((m) => m.type === "pc-idle" && m.idle === false);
    const offWake2 = await c2.next((m) => m.type === "pc-idle" && m.idle === false);
    expect(offWake1).toEqual({ type: "pc-idle", idle: false });
    expect(offWake2).toEqual({ type: "pc-idle", idle: false });

    await sleep(40);
    const countAfterDisable = idleCalls;
    await sleep(80);
    expect(idleCalls).toBe(countAfterDisable);

    // Re-enable, then disconnect all phones -> polling stops cleanly
    await putScreen({ autoIdle: { enabled: true, afterMin: 1, mode: "dim" } });
    await sleep(60);
    expect(idleCalls).toBeGreaterThan(countAfterDisable);

    c1.ws.close();
    c2.ws.close();
    await Promise.all([c1.closed, c2.closed]);
    await sleep(40);
    const countAfterClose = idleCalls;
    await sleep(80);
    expect(idleCalls).toBe(countAfterClose);
  });
});

describe("deck screen-logic autoIdle and dither standby", () => {
  test("standbyStyleOf and standbyCfg support dither", () => {
    expect(standbyStyleOf(undefined)).toBe("digital");
    expect(standbyStyleOf({ standby: { enabled: false, afterMin: 5, style: "dither" } })).toBe("dither");
    expect(standbyCfg({ standby: { enabled: true, afterMin: 8, style: "dither" } })).toEqual({
      afterMin: 8,
      style: "dither",
      showDate: true,
      showNext: true,
    });
  });

  test("autoIdleCfg normalizes mode and clamps afterMin", () => {
    expect(autoIdleCfg(undefined)).toBeNull();
    expect(autoIdleCfg({ autoIdle: { enabled: false, afterMin: 5, mode: "dim" } })).toBeNull();
    expect(autoIdleCfg({ autoIdle: { enabled: true, afterMin: 200, mode: "sleep" } })).toEqual({ afterMin: 120, mode: "sleep" });
    expect(autoIdleCfg({ autoIdle: { enabled: true, afterMin: 3, mode: "dim" } })).toEqual({ afterMin: 3, mode: "dim" });
  });
});
