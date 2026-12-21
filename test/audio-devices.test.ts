import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.NOOKDECK_HOME ??= mkdtempSync(join(tmpdir(), "pd-audio-"));

const { defaultLayout, saveLayout, validateLayout } = await import("../src/config");
const { parsePactlDevices, parsePactlInfoDefaults, pactlSetDefaultCommand } = await import("../src/platform/linux-av");
const { createLinux } = await import("../src/platform/linux");
const { createWin32, inferWinAudioTransport } = await import("../src/platform/win32");
const { fcc, macTransportFromCode, listAudioDevices: macListAudioDevices } = await import("../src/platform/mac-native");
const { startServer } = await import("../src/server");

const SAMPLE_SINKS = `Sink #42
\tState: RUNNING
\tName: alsa_output.pci-0000_00_1f.3.analog-stereo
\tDescription: Built-in Audio Analog Stereo
\tProperties:
\t\tdevice.api = "alsa"
\t\tdevice.bus = "pci"
\t\tdevice.form_factor = "internal"

Sink #45
\tState: IDLE
\tName: bluez_output.AA_BB_CC_DD_EE_FF.1
\tDescription: AirPods Pro
\tProperties:
\t\tdevice.api = "bluez5"
\t\tdevice.bus = "bluetooth"

Sink #49
\tState: SUSPENDED
\tName: alsa_output.pci-0000_01_00.1.hdmi-stereo
\tDescription: LG UltraFine HDMI
\tProperties:
\t\tdevice.bus = "pci"
`;

const SAMPLE_SOURCES = `Source #42
\tState: IDLE
\tName: alsa_output.pci-0000_00_1f.3.analog-stereo.monitor
\tDescription: Monitor of Built-in Audio Analog Stereo
\tMonitor of Sink: alsa_output.pci-0000_00_1f.3.analog-stereo

Source #43
\tState: RUNNING
\tName: alsa_input.usb-Shure_MV7-00.mono-fallback
\tDescription: Shure MV7 Microphone
\tProperties:
\t\tdevice.api = "alsa"
\t\tdevice.bus = "usb"

Source #44
\tState: SUSPENDED
\tName: alsa_input.pci-0000_00_1f.3.analog-stereo
\tDescription: Built-in Microphone
\tProperties:
\t\tdevice.bus = "pci"
`;

describe("linux pactl audio parser", () => {
  test("parses sinks with default marker, descriptions, and transport hints", () => {
    const sinks = parsePactlDevices(SAMPLE_SINKS, "output", "bluez_output.AA_BB_CC_DD_EE_FF.1");
    expect(sinks).toHaveLength(3);
    expect(sinks[0]).toEqual({
      id: "alsa_output.pci-0000_00_1f.3.analog-stereo",
      name: "Built-in Audio Analog Stereo",
      kind: "output",
      isDefault: false,
      transport: "builtin",
    });
    expect(sinks[1]).toEqual({
      id: "bluez_output.AA_BB_CC_DD_EE_FF.1",
      name: "AirPods Pro",
      kind: "output",
      isDefault: true,
      transport: "bluetooth",
    });
    expect(sinks[2]?.transport).toBe("hdmi");
  });

  test("skips .monitor sources and marks default input", () => {
    const sources = parsePactlDevices(SAMPLE_SOURCES, "input", "alsa_input.usb-Shure_MV7-00.mono-fallback");
    expect(sources).toHaveLength(2);
    expect(sources.some((s) => s.id.endsWith(".monitor"))).toBe(false);
    expect(sources[0]).toEqual({
      id: "alsa_input.usb-Shure_MV7-00.mono-fallback",
      name: "Shure MV7 Microphone",
      kind: "input",
      isDefault: true,
      transport: "usb",
    });
    expect(sources[1]?.isDefault).toBe(false);
    expect(sources[1]?.transport).toBe("builtin");
  });

  test("parses pactl info fallback defaults and builds set-default commands", () => {
    const defs = parsePactlInfoDefaults("Server Name: PulseAudio\nDefault Sink: sink.a\nDefault Source: src.b\n");
    expect(defs).toEqual({ sink: "sink.a", source: "src.b" });
    expect(pactlSetDefaultCommand("output", "sink.a")).toEqual(["pactl", "set-default-sink", "sink.a"]);
    expect(pactlSetDefaultCommand("input", "src.b")).toEqual(["pactl", "set-default-source", "src.b"]);
  });

  test("createLinux listAudioDevices and setDefaultAudioDevice delegate to pactl", async () => {
    const calls: string[][] = [];
    const linux = createLinux(
      "linux",
      (n) => (n === "pactl" ? "/usr/bin/pactl" : null),
      {},
      {
        run: async (argv) => {
          calls.push(argv);
          if (argv[1] === "list" && argv[2] === "sinks") return SAMPLE_SINKS;
          if (argv[1] === "list" && argv[2] === "sources") return SAMPLE_SOURCES;
          if (argv[1] === "get-default-sink") return "alsa_output.pci-0000_00_1f.3.analog-stereo\n";
          if (argv[1] === "get-default-source") return "alsa_input.usb-Shure_MV7-00.mono-fallback\n";
          return "";
        },
      },
    );
    const list = await linux.listAudioDevices!();
    expect(list.filter((d) => d.kind === "output")).toHaveLength(3);
    expect(list.filter((d) => d.kind === "input")).toHaveLength(2);
    expect(list.find((d) => d.kind === "output" && d.isDefault)?.name).toBe("Built-in Audio Analog Stereo");
    await linux.setDefaultAudioDevice!("bluez_output.AA_BB_CC_DD_EE_FF.1", "output");
    expect(calls[calls.length - 1]).toEqual(["pactl", "set-default-sink", "bluez_output.AA_BB_CC_DD_EE_FF.1"]);
  });
});

describe("macos audio transport mapper and native read", () => {
  test("maps CoreAudio FourCC transport codes", () => {
    expect(macTransportFromCode(fcc("bltn"))).toBe("builtin");
    expect(macTransportFromCode(fcc("blue"))).toBe("bluetooth");
    expect(macTransportFromCode(fcc("blle"))).toBe("bluetooth");
    expect(macTransportFromCode(fcc("usb "))).toBe("usb");
    expect(macTransportFromCode(fcc("hdmi"))).toBe("hdmi");
    expect(macTransportFromCode(fcc("dprt"))).toBe("hdmi");
    expect(macTransportFromCode(fcc("virt"))).toBe("virtual");
    expect(macTransportFromCode(fcc("grup"))).toBe("virtual");
    expect(macTransportFromCode(0)).toBe("other");
  });

  test("native listAudioDevices returns valid shape without throwing on macOS", () => {
    if (process.platform !== "darwin") return;
    const devices = macListAudioDevices();
    expect(Array.isArray(devices)).toBe(true);
    for (const d of devices) {
      expect(typeof d.id).toBe("string");
      expect(d.id.length).toBeGreaterThan(0);
      expect(typeof d.name).toBe("string");
      expect(d.name.length).toBeGreaterThan(0);
      expect(d.kind === "output" || d.kind === "input").toBe(true);
      expect(typeof d.isDefault).toBe("boolean");
      expect(["builtin", "bluetooth", "usb", "hdmi", "virtual", "other"]).toContain(d.transport!);
    }
  });
});

describe("windows audio transport and helper wiring", () => {
  test("infers transport hints from Windows device names", () => {
    expect(inferWinAudioTransport("AirPods Pro Hands-Free")).toBe("bluetooth");
    expect(inferWinAudioTransport("Shure MV7 (USB Audio)")).toBe("usb");
    expect(inferWinAudioTransport("LG Monitor (NVIDIA High Definition Audio)")).toBe("hdmi");
    expect(inferWinAudioTransport("CABLE Input (VB-Audio Virtual Cable)")).toBe("virtual");
    expect(inferWinAudioTransport("Speakers (Realtek High Definition Audio)")).toBe("builtin");
  });

  test("createWin32 delegates audio-list and audio-set to WinHelper", async () => {
    const calls: Array<{ cmd: string; args: any }> = [];
    const fakeHelper = {
      call: async (cmd: string, args: any) => {
        calls.push({ cmd, args });
        if (cmd === "audio-list") {
          return [
            { id: "{out-1}", name: "Speakers (Realtek High Definition Audio)", kind: "output", isDefault: true },
            { id: "{in-1}", name: "Blue Yeti USB Microphone", kind: "input", isDefault: true },
          ];
        }
        return true;
      },
      dispose: () => {},
    } as any;
    const win = createWin32({ helper: fakeHelper });
    const devices = await win.listAudioDevices!();
    expect(devices).toHaveLength(2);
    expect(devices[0]).toEqual({ id: "{out-1}", name: "Speakers (Realtek High Definition Audio)", kind: "output", isDefault: true, transport: "builtin" });
    expect(devices[1]?.transport).toBe("usb");
    await win.setDefaultAudioDevice!("{in-1}", "input");
    expect(calls[calls.length - 1]).toEqual({ cmd: "audio-set", args: { id: "{in-1}", kind: "input" } });
  });
});

describe("config validation for audio widget", () => {
  const basePage = (item: any) => ({
    version: 1,
    pages: [{ id: "p1", name: "Main", columns: 4, rows: 3, items: [item] }],
  });

  test("accepts widget audio with default and explicit show modes", () => {
    const l1 = validateLayout(basePage({ id: "w1", kind: "widget", widget: "audio", w: 2, h: 2 }));
    expect(l1.pages[0]?.items[0]).toMatchObject({ id: "w1", kind: "widget", widget: "audio", w: 2, h: 2 });

    for (const show of ["both", "output", "input"] as const) {
      const l = validateLayout(basePage({ id: "w1", kind: "widget", widget: "audio", audio: { show }, w: 2, h: 1 }));
      const it = l.pages[0]?.items[0] as any;
      expect(it.audio).toEqual({ show });
    }
  });

  test("rejects invalid audio options", () => {
    expect(() => validateLayout(basePage({ id: "w1", kind: "widget", widget: "audio", audio: { show: "speakers" } }))).toThrow(/audio\.show/);
    expect(() => validateLayout(basePage({ id: "w1", kind: "widget", widget: "audio", audio: "output" }))).toThrow(/audio must be an object/);
  });
});

describe("server audio-devices endpoint, WS switching, and demand-driven polling", () => {
  function connect(port: number, tok: string) {
    const ws = new WebSocket(`ws://localhost:${port}/ws?token=${tok}`);
    const msgs: any[] = [];
    const waiters: Array<() => void> = [];
    ws.onmessage = (e) => {
      msgs.push(JSON.parse(String(e.data)));
      waiters.forEach((w) => w());
    };
    const next = (pred: (m: any) => boolean, ms = 2500) =>
      new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timeout waiting for ws message")), ms);
        const check = () => {
          const i = msgs.findIndex(pred);
          if (i >= 0) {
            clearTimeout(timer);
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
    return { ws, next };
  }

  test("polls only when sockets are connected and layout has an audio widget, and switches via WS", async () => {
    let listCalls = 0;
    const setCalls: Array<{ id: string; kind: "output" | "input" }> = [];
    let devices = [
      { id: "out-1", name: "Speakers", kind: "output" as const, isDefault: true, transport: "builtin" as const },
      { id: "out-2", name: "AirPods Pro", kind: "output" as const, isDefault: false, transport: "bluetooth" as const },
      { id: "in-1", name: "Built-in Mic", kind: "input" as const, isDefault: true, transport: "builtin" as const },
    ];

    const app = await startServer({
      port: 0,
      pin: "222222",
      audioPollMs: 80,
      mediaPollMs: 5000,
      deps: {
        runAction: async () => {},
        startStats: () => () => {},
        setVolume: async () => {},
        readVolume: async () => ({ level: 50, muted: false }),
        readMedia: async () => null,
        fetchArtwork: async () => undefined,
        topProcesses: async () => [],
        listAudioDevices: async () => {
          listCalls++;
          return devices.map((d) => ({ ...d }));
        },
        setDefaultAudioDevice: async (id, kind) => {
          setCalls.push({ id, kind });
          devices = devices.map((d) => (d.kind === kind ? { ...d, isDefault: d.id === id } : d));
        },
      },
    });

    try {
      const base = `http://localhost:${app.port}`;
      const pairRes = await fetch(`${base}/api/pair`, { method: "POST", body: JSON.stringify({ pin: "222222", name: "phone" }) });
      const { token } = (await pairRes.json()) as { token: string };

      // 1. Default layout has no audio widget -> connecting WS must NOT poll audio devices
      const c1 = connect(app.port, token);
      await c1.next((m) => m.type === "layout");
      await new Promise((r) => setTimeout(r, 150));
      expect(listCalls).toBe(0);

      // 2. GET /api/audio/devices works on demand
      const apiRes = await fetch(`${base}/api/audio/devices`);
      expect(apiRes.status).toBe(200);
      const apiBody = (await apiRes.json()) as { devices: typeof devices };
      expect(apiBody.devices).toHaveLength(3);
      expect(listCalls).toBe(1);

      // 3. Updating layout to include an audio widget triggers polling and pushes snapshot over WS
      const layoutWithAudio = {
        version: 1,
        pages: [{ id: "main", name: "Main", columns: 4, rows: 3, items: [{ id: "w-aud", kind: "widget", widget: "audio", x: 0, y: 0, w: 2, h: 2 }] }],
      };
      const putRes = await fetch(`${base}/api/layout`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-nookdeck": "1" },
        body: JSON.stringify(layoutWithAudio),
      });
      expect(putRes.status).toBe(200);
      const snap = await c1.next((m) => m.type === "audio-devices");
      expect(snap.devices).toHaveLength(3);
      expect(listCalls).toBeGreaterThanOrEqual(2);

      // 4. WS audio-device switches output and broadcasts updated list
      c1.ws.send(JSON.stringify({ type: "audio-device", kind: "output", id: "out-2", reqId: "r-aud-1" }));
      const resMsg = await c1.next((m) => m.type === "result" && m.reqId === "r-aud-1");
      expect(resMsg.ok).toBe(true);
      expect(setCalls).toEqual([{ id: "out-2", kind: "output" }]);
      const updated = await c1.next((m) => m.type === "audio-devices" && m.devices.some((d: any) => d.id === "out-2" && d.isDefault));
      expect(updated.devices.find((d: any) => d.id === "out-2").isDefault).toBe(true);
      expect(updated.devices.find((d: any) => d.id === "out-1").isDefault).toBe(false);

      // 5. Invalid WS request returns ok: false
      c1.ws.send(JSON.stringify({ type: "audio-device", kind: "bogus", id: "", reqId: "r-aud-bad" }));
      const badRes = await c1.next((m) => m.type === "result" && m.reqId === "r-aud-bad");
      expect(badRes.ok).toBe(false);

      // 6. Disconnecting all sockets stops polling
      c1.ws.close();
      await new Promise((r) => setTimeout(r, 80));
      const countAfterClose = listCalls;
      await new Promise((r) => setTimeout(r, 200));
      expect(listCalls).toBe(countAfterClose);
    } finally {
      app.stop();
      await saveLayout(defaultLayout());
    }
  });
});
