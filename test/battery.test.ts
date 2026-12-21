import { describe, expect, test } from "bun:test";
import { validateLayout } from "../src/config";
import { createLinux } from "../src/platform/linux";
import { cleanBattery, parseLinuxBattery, parsePmsetBattery, parseWinPowerStatus, startStats, type Stats } from "../src/stats";

describe("parsePmsetBattery", () => {
  test("parses discharging MacBook battery with remaining time", () => {
    const out = [
      "Now drawing from 'Battery Power'",
      " -InternalBattery-0 (id=1234567)\t78%; discharging; 4:23 remaining present: true",
    ].join("\n");
    expect(parsePmsetBattery(out)).toEqual({
      percent: 78,
      charging: false,
      plugged: false,
      minutesLeft: 263,
    });
  });

  test("parses charging MacBook battery with remaining time", () => {
    const out = [
      "Now drawing from 'AC Power'",
      " -InternalBattery-0 (id=9876543)\t64%; charging; 1:15 remaining present: true",
    ].join("\n");
    expect(parsePmsetBattery(out)).toEqual({
      percent: 64,
      charging: true,
      plugged: true,
      minutesLeft: 75,
    });
  });

  test("parses charged MacBook battery without 0:00 remaining", () => {
    const out = [
      "Now drawing from 'AC Power'",
      " -InternalBattery-0 (id=9876543)\t100%; charged; 0:00 remaining present: true",
    ].join("\n");
    expect(parsePmsetBattery(out)).toEqual({
      percent: 100,
      charging: false,
      plugged: true,
    });
  });

  test("parses AC attached not charging with (no estimate)", () => {
    const out = [
      "Now drawing from 'AC Power'",
      " -InternalBattery-0 (id=9876543)\t80%; AC attached; not charging present: true",
    ].join("\n");
    expect(parsePmsetBattery(out)).toEqual({
      percent: 80,
      charging: false,
      plugged: true,
    });
  });

  test("returns undefined on desktop Mac without battery", () => {
    expect(parsePmsetBattery("Now drawing from 'AC Power'\n")).toBeUndefined();
    expect(parsePmsetBattery("")).toBeUndefined();
    expect(parsePmsetBattery("unexpected output")).toBeUndefined();
  });
});

describe("parseLinuxBattery", () => {
  test("parses discharging battery with energy_now and power_now", () => {
    expect(parseLinuxBattery({
      capacity: "52\n",
      status: "Discharging\n",
      energyNow: "24000000\n",
      powerNow: "12000000\n",
    })).toEqual({
      percent: 52,
      charging: false,
      plugged: false,
      minutesLeft: 120,
    });
  });

  test("parses charging battery with charge_now, charge_full and current_now", () => {
    expect(parseLinuxBattery({
      capacity: "40",
      status: "Charging",
      chargeNow: "2000000",
      chargeFull: "5000000",
      currentNow: "2000000",
    })).toEqual({
      percent: 40,
      charging: true,
      plugged: true,
      minutesLeft: 90,
    });
  });

  test("parses Full and Not charging states as plugged", () => {
    expect(parseLinuxBattery({ capacity: "100", status: "Full" })).toEqual({
      percent: 100,
      charging: false,
      plugged: true,
    });
    expect(parseLinuxBattery({ capacity: "80", status: "Not charging" })).toEqual({
      percent: 80,
      charging: false,
      plugged: true,
    });
  });

  test("returns undefined when capacity is missing or invalid", () => {
    expect(parseLinuxBattery({})).toBeUndefined();
    expect(parseLinuxBattery({ capacity: "unknown", status: "Discharging" })).toBeUndefined();
    expect(parseLinuxBattery({ capacity: "150", status: "Charging" })).toBeUndefined();
  });

  test("createLinux.battery reads sysfs power_supply entries", async () => {
    const files: Record<string, string> = {
      "/sys/class/power_supply/AC0/online": "1\n",
      "/sys/class/power_supply/BAT0/capacity": "73\n",
      "/sys/class/power_supply/BAT0/status": "Charging\n",
      "/sys/class/power_supply/BAT0/energy_now": "36500000\n",
      "/sys/class/power_supply/BAT0/energy_full": "50000000\n",
      "/sys/class/power_supply/BAT0/power_now": "27000000\n",
    };
    const linux = createLinux("linux", () => null, {}, {
      readDir: async (p) => (p === "/sys/class/power_supply" ? ["AC0", "BAT0"] : []),
      readText: async (p) => {
        if (!(p in files)) throw new Error("ENOENT");
        return files[p]!;
      },
    });
    expect(await linux.battery!()).toEqual({
      percent: 73,
      charging: true,
      plugged: true,
      minutesLeft: 30,
    });
  });
});

describe("parseWinPowerStatus", () => {
  test("returns undefined on desktop (255 percent or no-battery flag 128)", () => {
    expect(parseWinPowerStatus({ acLineStatus: 1, batteryFlag: 128, batteryLifePercent: 255, batteryLifeTime: 0xffffffff })).toBeUndefined();
    expect(parseWinPowerStatus({ acLineStatus: 1, batteryFlag: 128, batteryLifePercent: 100, batteryLifeTime: 0xffffffff })).toBeUndefined();
    expect(parseWinPowerStatus({ acLineStatus: 0, batteryFlag: 1, batteryLifePercent: 255, batteryLifeTime: 0xffffffff })).toBeUndefined();
  });

  test("parses charging bitmask and plugged state from fields", () => {
    expect(parseWinPowerStatus({ acLineStatus: 1, batteryFlag: 9, batteryLifePercent: 67, batteryLifeTime: 0xffffffff })).toEqual({
      percent: 67,
      charging: true,
      plugged: true,
    });
  });

  test("parses discharging 12-byte SYSTEM_POWER_STATUS buffer with remaining seconds", () => {
    const buf = Buffer.alloc(12);
    buf.writeUInt8(0, 0); // ACLineStatus = offline
    buf.writeUInt8(2, 1); // BatteryFlag = low (not charging)
    buf.writeUInt8(18, 2); // BatteryLifePercent = 18
    buf.writeUInt8(0, 3);
    buf.writeUInt32LE(5400, 4); // BatteryLifeTime = 5400 seconds = 90 min
    buf.writeUInt32LE(0xffffffff, 8);
    expect(parseWinPowerStatus(buf)).toEqual({
      percent: 18,
      charging: false,
      plugged: false,
      minutesLeft: 90,
    });
  });
});

describe("cleanBattery and demand-driven startStats polling", () => {
  test("cleanBattery validates and clamps fields", () => {
    expect(cleanBattery(null)).toBeUndefined();
    expect(cleanBattery({ percent: "bad" })).toBeUndefined();
    expect(cleanBattery({ percent: -5 })).toBeUndefined();
    expect(cleanBattery({ percent: 88.6, charging: true, plugged: false, minutesLeft: 0 })).toEqual({
      percent: 89,
      charging: true,
      plugged: true,
    });
  });

  test("startStats skips battery polling while battery() returns false and starts when true", async () => {
    const waitMs = process.platform === "win32" ? 12000 : 1500;
    const waitUntil = async (pred: () => boolean) => {
      const deadline = Date.now() + waitMs;
      while (!pred() && Date.now() < deadline) await Bun.sleep(25);
    };
    let battWanted = false;
    let battReads = 0;
    const seen: Stats[] = [];
    const stop = startStats((s) => seen.push(s), 40, {
      gpu: () => false,
      battery: () => battWanted,
      readBattery: async () => {
        battReads++;
        return { percent: 81, charging: false, plugged: false, minutesLeft: 195 };
      },
    });
    try {
      await waitUntil(() => seen.length >= 2);
      expect(seen.length).toBeGreaterThanOrEqual(2);
      expect(battReads).toBe(0);
      expect(seen.every((s) => s.battery === undefined)).toBe(true);

      battWanted = true;
      await waitUntil(() => battReads >= 1 && seen.some((s) => s.battery?.percent === 81 && s.battery?.minutesLeft === 195));
      expect(battReads).toBeGreaterThanOrEqual(1);
      expect(seen.some((s) => s.battery?.percent === 81 && s.battery?.minutesLeft === 195)).toBe(true);

      battWanted = false;
      await waitUntil(() => seen[seen.length - 1]!.battery === undefined);
      const before = battReads;
      const countBefore = seen.length;
      await waitUntil(() => seen.length >= countBefore + 2);
      expect(battReads).toBe(before);
      expect(seen[seen.length - 1]!.battery).toBeUndefined();
    } finally {
      stop();
    }
  }, 20000);
});

describe("validateLayout for battery and dither metric chart", () => {
  test("accepts battery widget with supported charts and dither chart on cpu/gpu/memory/battery", () => {
    const layout = validateLayout({
      version: 1,
      pages: [
        {
          id: "p1",
          name: "Main",
          columns: 8,
          rows: 3,
          items: [
            { id: "w-batt", kind: "widget", widget: "battery", metric: { chart: "dither" }, x: 0, y: 0, w: 2, h: 1 },
            { id: "w-cpu", kind: "widget", widget: "cpu", metric: { chart: "dither" }, x: 2, y: 0, w: 2, h: 1 },
            { id: "w-gpu", kind: "widget", widget: "gpu", metric: { chart: "dither" }, x: 4, y: 0, w: 2, h: 1 },
            { id: "w-mem", kind: "widget", widget: "memory", metric: { chart: "dither" }, x: 6, y: 0, w: 2, h: 1 },
          ],
        },
      ],
    });
    expect(layout.pages[0]!.items).toHaveLength(4);
    expect((layout.pages[0]!.items[0] as any).widget).toBe("battery");
    expect((layout.pages[0]!.items[0] as any).metric.chart).toBe("dither");
  });

  test("rejects unsupported chart for battery widget", () => {
    expect(() =>
      validateLayout({
        version: 1,
        pages: [
          {
            id: "p1",
            name: "Main",
            columns: 4,
            items: [{ id: "w-batt", kind: "widget", widget: "battery", metric: { chart: "donut" } }],
          },
        ],
      })
    ).toThrow(/battery/);
  });
});
