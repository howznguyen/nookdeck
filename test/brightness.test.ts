import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clampBrightness,
  cleanDisplays,
  parseDdcutilDetect,
  parseDdcutilVcp,
  parseLinuxBacklight,
  parseM1ddcDisplays,
  parseM1ddcValue,
  scaleBacklightValue,
} from "../src/brightness";
import { validateLayout } from "../src/config";
import { createLinux } from "../src/platform/linux";
import type { DisplayInfo } from "../src/platform/types";

describe("brightness parsers and clamping", () => {
  test("clampBrightness clamps to integer 0..100 and rejects invalid values", () => {
    expect(clampBrightness(0)).toBe(0);
    expect(clampBrightness(100)).toBe(100);
    expect(clampBrightness(52.6)).toBe(53);
    expect(clampBrightness(-15)).toBe(0);
    expect(clampBrightness(180)).toBe(100);
    expect(clampBrightness("75")).toBe(75);
    expect(clampBrightness(NaN)).toBeNull();
    expect(clampBrightness(Infinity)).toBeNull();
    expect(clampBrightness("")).toBeNull();
    expect(clampBrightness(null)).toBeNull();
    expect(clampBrightness(undefined)).toBeNull();
    expect(clampBrightness(true)).toBeNull();
  });

  test("parseM1ddcDisplays and parseM1ddcValue parse Apple Silicon DDC output", () => {
    const out = [
      "[1] LG ULTRAGEAR (37D8832A-2D66-02CA-B9F7-8F30A301B230)",
      "[2] (null) (8B5C1F20-1122-3344-5566-778899AABBCC)",
    ].join("\n");
    expect(parseM1ddcDisplays(out)).toEqual([
      { id: "m1ddc:1", index: 1, name: "LG ULTRAGEAR" },
      { id: "m1ddc:2", index: 2, name: "Display 2" },
    ]);
    expect(parseM1ddcValue("72\n")).toBe(72);
    expect(parseM1ddcValue("0")).toBe(0);
    expect(parseM1ddcValue("100")).toBe(100);
    expect(parseM1ddcValue("not supported")).toBeUndefined();
    expect(parseM1ddcValue("150")).toBeUndefined();
  });

  test("parseDdcutilDetect and parseDdcutilVcp parse Linux DDC/CI output", () => {
    const detect = [
      "Display 1",
      "   I2C bus:  /dev/i2c-4",
      "   EDID synopsis:",
      "      Mfg id:               DEL - Dell Inc.",
      "      Model:                DELL U2723QE",
      "   VCP version:         2.1",
      "",
      "Invalid display",
      "   I2C bus:  /dev/i2c-5",
      "   DDC communication failed",
      "",
      "Display 2",
      "   I2C bus:  /dev/i2c-6",
      "   Monitor:  GSM:LG HDR 4K:12345",
    ].join("\n");
    expect(parseDdcutilDetect(detect)).toEqual([
      { id: "ddc:1", displayNum: 1, name: "DELL U2723QE" },
      { id: "ddc:2", displayNum: 2, name: "LG HDR 4K" },
    ]);

    expect(parseDdcutilVcp("VCP code 0x10 (Brightness                    ): current value =    72, max value =   100")).toBe(72);
    expect(parseDdcutilVcp("VCP code 0x10 (Brightness): current value = 50, max value = 200")).toBe(25);
    expect(parseDdcutilVcp("VCP 10 C 64 100")).toBe(64);
    expect(parseDdcutilVcp("Display not found")).toBeUndefined();
  });

  test("parseLinuxBacklight and scaleBacklightValue", () => {
    expect(parseLinuxBacklight("intel_backlight", "450\n", "900\n")).toEqual({
      id: "backlight:intel_backlight",
      name: "Built-in Display",
      brightness: 50,
      kind: "builtin",
    });
    expect(parseLinuxBacklight("intel_backlight", "100", "0")).toBeUndefined();
    expect(scaleBacklightValue(50, 900)).toBe(450);
    expect(scaleBacklightValue(120, 900)).toBe(900);
    expect(scaleBacklightValue(-5, 900)).toBe(0);
  });

  test("cleanDisplays deduplicates and sanitizes entries", () => {
    expect(cleanDisplays([
      { id: "builtin:1", name: " Built-in Display ", brightness: 64.4, kind: "builtin" },
      { id: "builtin:1", name: "Duplicate", brightness: 10, kind: "builtin" },
      { id: "", name: "Bad", brightness: 50, kind: "ddc" },
      { id: "ddc:1", name: "Studio", brightness: 130, kind: "ddc" },
    ])).toEqual([
      { id: "builtin:1", name: "Built-in Display", brightness: 64, kind: "builtin" },
      { id: "ddc:1", name: "Studio", brightness: 100, kind: "ddc" },
    ]);
  });

  test("createLinux listDisplays and setDisplayBrightness combine sysfs backlight and ddcutil", async () => {
    const writes: Array<[string, string]> = [];
    const cmds: string[][] = [];
    const files: Record<string, string> = {
      "/sys/class/backlight/intel_backlight/brightness": "300\n",
      "/sys/class/backlight/intel_backlight/max_brightness": "600\n",
    };
    const linux = createLinux(
      "linux",
      (bin) => (bin === "ddcutil" ? "/usr/bin/ddcutil" : null),
      {},
      {
        readDir: async (p) => (p === "/sys/class/backlight" ? ["intel_backlight"] : []),
        readText: async (p) => {
          if (!(p in files)) throw new Error("ENOENT");
          return files[p]!;
        },
        writeText: async (p, c) => {
          writes.push([p, c]);
          files[p] = c;
        },
        run: async (argv) => {
          cmds.push(argv);
          if (argv[1] === "detect") return "Display 1\n   Model: DELL U2723QE\n";
          if (argv[3] === "getvcp") return "VCP code 0x10 (Brightness): current value = 80, max value = 100";
          return "";
        },
      },
    );
    expect(await linux.listDisplays!()).toEqual([
      { id: "backlight:intel_backlight", name: "Built-in Display", brightness: 50, kind: "builtin" },
      { id: "ddc:1", name: "DELL U2723QE", brightness: 80, kind: "ddc" },
    ]);

    await linux.setDisplayBrightness!("backlight:intel_backlight", 75);
    expect(writes).toEqual([["/sys/class/backlight/intel_backlight/brightness", "450\n"]]);

    await linux.setDisplayBrightness!("ddc:1", 120);
    expect(cmds[cmds.length - 1]).toEqual(["ddcutil", "--display", "1", "setvcp", "10", "100"]);
  });
});

describe("validateLayout for brightness widget", () => {
  test("accepts valid brightness options and rejects invalid style", () => {
    const layout = validateLayout({
      version: 1,
      pages: [
        {
          id: "p1",
          name: "Main",
          columns: 4,
          items: [
            {
              id: "w-bright",
              kind: "widget",
              widget: "brightness",
              brightness: { displayId: "builtin:1", label: "Desk Display", style: "dither" },
              x: 0,
              y: 0,
              w: 2,
              h: 1,
            },
          ],
        },
      ],
    });
    expect((layout.pages[0]!.items[0] as any).brightness).toEqual({
      displayId: "builtin:1",
      label: "Desk Display",
      style: "dither",
    });

    expect(() =>
      validateLayout({
        version: 1,
        pages: [
          {
            id: "p1",
            name: "Main",
            columns: 4,
            items: [{ id: "w-bright", kind: "widget", widget: "brightness", brightness: { style: "glow" } }],
          },
        ],
      })
    ).toThrow(/brightness\.style/);
  });
});

describe("server brightness API, demand-driven polling, and WS handler", () => {
  let prevHome: string | undefined;
  let originalLayout: any;
  let app: Awaited<ReturnType<(typeof import("../src/server"))["startServer"]>>;
  let base: string;
  let token: string;
  let listCalls = 0;
  let displays: DisplayInfo[] = [
    { id: "builtin:1", name: "Built-in Display", brightness: 70, kind: "builtin" },
    { id: "m1ddc:1", name: "LG ULTRAGEAR", brightness: 45, kind: "ddc" },
  ];
  const setCalls: Array<{ id: string; level: number }> = [];

  function connect(tok: string) {
    const ws = new WebSocket(`ws://localhost:${app.port}/ws?token=${tok}`);
    const msgs: any[] = [];
    const waiters: Array<() => void> = [];
    ws.onmessage = (e) => {
      msgs.push(JSON.parse(String(e.data)));
      waiters.forEach((w) => w());
    };
    const next = (pred: (m: any) => boolean, ms = 3000) =>
      new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timeout waiting for ws message")), ms);
        const check = () => {
          const idx = msgs.findIndex(pred);
          if (idx >= 0) {
            clearTimeout(timer);
            resolve(msgs.splice(idx, 1)[0]);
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
    return { ws, next };
  }

  beforeAll(async () => {
    prevHome = process.env.NOOKDECK_HOME;
    process.env.NOOKDECK_HOME = mkdtempSync(join(tmpdir(), "pd-bright-"));
    const { startServer } = await import("../src/server");
    app = await startServer({
      port: 0,
      pin: "222222",
      displaysPollMs: 5000,
      deps: {
        runAction: async () => {},
        startStats: () => () => {},
        setVolume: async () => {},
        readVolume: async () => ({ level: 50, muted: false }),
        readMedia: async () => null,
        fetchArtwork: async () => undefined,
        resumeMedia: async () => {},
        openMediaApp: async () => {},
        seekMedia: async () => {},
        topProcesses: async () => [],
        listDisplays: async () => {
          listCalls++;
          return displays.map((d) => ({ ...d }));
        },
        setDisplayBrightness: async (id, level) => {
          setCalls.push({ id, level });
          displays = displays.map((d) => (d.id === id ? { ...d, brightness: level } : d));
        },
      },
    });
    base = `http://localhost:${app.port}`;
    const pair = await fetch(`${base}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pin: "222222", name: "Phone" }),
    });
    const body = (await pair.json()) as { token: string };
    token = body.token;
    originalLayout = await (await fetch(`${base}/api/layout`)).json();
  });

  afterAll(async () => {
    if (originalLayout) {
      await fetch(`${base}/api/layout`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-nookdeck": "1" },
        body: JSON.stringify(originalLayout),
      }).catch(() => {});
    }
    app?.stop();
    if (prevHome === undefined) delete process.env.NOOKDECK_HOME;
    else process.env.NOOKDECK_HOME = prevHome;
  });

  test("does not poll displays without a brightness widget, serves GET /api/displays, and handles WS brightness", async () => {
    // Default layout has no brightness widget: connecting a socket must NOT trigger display polling.
    const c = connect(token);
    await c.next((m) => m.type === "hello");
    await Bun.sleep(100);
    expect(listCalls).toBe(0);

    // Localhost GET /api/displays returns the list.
    const res = await fetch(`${base}/api/displays`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(displays);
    expect(listCalls).toBe(1);

    // Adding a brightness widget to layout triggers demand-driven polling and pushes { type: "displays" }.
    const put = await fetch(`${base}/api/layout`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-nookdeck": "1" },
      body: JSON.stringify({
        version: 1,
        pages: [
          {
            id: "main",
            name: "Main",
            columns: 4,
            rows: 2,
            items: [{ id: "w-bright", kind: "widget", widget: "brightness", brightness: { style: "dither" }, x: 0, y: 0, w: 2, h: 1 }],
          },
        ],
      }),
    });
    expect(put.status).toBe(200);
    const pushed = await c.next((m) => m.type === "displays");
    expect(pushed.displays).toEqual(displays);
    expect(listCalls).toBeGreaterThanOrEqual(2);

    // WS { type: "brightness", id, level } clamps level to 0..100, calls setDisplayBrightness, returns ok, and broadcasts updated list.
    c.ws.send(JSON.stringify({ type: "brightness", id: "builtin:1", level: 135, reqId: "b1" }));
    const r1 = await c.next((m) => m.type === "result" && m.reqId === "b1");
    expect(r1.ok).toBe(true);
    expect(setCalls[0]).toEqual({ id: "builtin:1", level: 100 });
    const updated = await c.next((m) => m.type === "displays" && m.displays[0]?.brightness === 100);
    expect(updated.displays[0].brightness).toBe(100);

    // Invalid brightness message returns ok: false.
    c.ws.send(JSON.stringify({ type: "brightness", id: "", level: 50, reqId: "b2" }));
    const r2 = await c.next((m) => m.type === "result" && m.reqId === "b2");
    expect(r2.ok).toBe(false);

    c.ws.close();
  });
});
