import { hostname, homedir } from "node:os";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { buildCommand, buildVolumeCommand, parsePactlVolume } from "../actions";
import { clampBrightness, cleanDisplays, parseDdcutilDetect, parseDdcutilVcp, parseLinuxBacklight, scaleBacklightValue } from "../brightness";
import { parsePlayerctl, type RawMedia } from "../media";

const US = "\u001f"; // not imported from ../media: that module imports this one, and a const read during the cycle is still in its TDZ
import { parseLinuxBattery, parseProcNetDev } from "../stats";
import { parsePs, topProcessesFrom } from "../processes";
import { t } from "../i18n";
import { runCapture, runCode } from "./exec";
import type { DisplayInfo, Platform, SecretStore } from "./types";
import { linuxInputBackend, linuxSession, ydotoolGeneration } from "./linux-input";
import type { LinuxInputTool } from "./linux-keys";
import { createLinuxApps } from "./linux-apps";
import { activateX11App } from "./linux-activate";
import { NVIDIA_SMI_ARGS, fileUrlPath, imageMime, parseMeminfo, parseMeminfoDetail, parseNvidiaSmi, parseXprintidle } from "./linux-sys";
import { shrinkPng } from "./png";
import { PACTL_GET_DEFAULT_SINK, PACTL_GET_DEFAULT_SOURCE, PACTL_GET_SOURCE_MUTE, PACTL_GET_SOURCE_VOLUME, PACTL_INFO, PACTL_LIST_SINKS, PACTL_LIST_SOURCES, PACTL_SHORT_SOURCES, PACTL_SOURCE_OUTPUTS, cameraApps, micApps, pactlSetDefaultCommand, pactlSourceMuteCommand, parsePactlDevices, parsePactlInfoDefaults, parseShortSources, parseSourceMute, parseSourceOutputs, type ProcFs } from "./linux-av";
import { createLinuxDrmGpuReader, type DrmFs } from "./linux-gpu";

const LINUX_FORMAT = ["{{playerName}}", "{{status}}", "{{title}}", "{{artist}}", "{{album}}", "{{position}}", "{{mpris:length}}", "{{mpris:artUrl}}"].join(US);
const ART_MAX_BYTES = 1024 * 1024;

/** Builds the `playerctl position` seek argv (e.g. ["playerctl", "position", "30+"] or ["playerctl", "position", "10-"]). */
export function linuxSeekCommand(deltaSec: number): string[] {
  const abs = Math.round(Math.abs(deltaSec) * 100) / 100;
  return ["playerctl", "position", `${abs}${deltaSec >= 0 ? "+" : "-"}`];
}

async function readLinux(): Promise<RawMedia | null> {
  if (!Bun.which("playerctl")) return null;
  try {
    return parsePlayerctl(await runCapture(["playerctl", "metadata", "--format", LINUX_FORMAT], 3000));
  } catch {
    return null; // "No players found" exits non-zero
  }
}

type Run = (argv: string[], timeoutMs?: number, stdin?: string) => Promise<string>;
type Code = (argv: string[], timeoutMs?: number) => Promise<{ code: number; out: string }>;

/**
 * The key and typing tool for this session, or an error that names the package to install. ydotool's line (1.x event
 * codes or 0.1.x key names) is asked once through `ydotool help` and cached by the caller.
 */
export async function inputTool(env: Record<string, string | undefined>, which: (n: string) => string | null, ydotoolLine: () => Promise<"1" | "0.1">): Promise<LinuxInputTool> {
  const b = linuxInputBackend(env, which);
  if (b.kind === "ydotool") return (await ydotoolLine()) === "0.1" ? "ydotool-0.1" : "ydotool";
  if (b.kind) return b.kind;
  if (b.session === "unknown") throw new Error(t("No desktop session to send keys to (DISPLAY and WAYLAND_DISPLAY are not set)"));
  if (b.missing === "ydotool") throw new Error(t("Keys and typing on Wayland need ydotool: install the ydotool package"));
  throw new Error(t("Keys and typing need {pkg}: install the {pkg} package", { pkg: b.missing || "xdotool" }));
}

/** ydotool errors a person can act on: no access to /dev/uinput, or (1.x) no ydotoold. */
export function explainInputError(tool: LinuxInputTool, err: unknown): Error {
  const msg = String((err as any)?.message ?? err);
  if (tool.startsWith("ydotool") && /uinput/i.test(msg)) return new Error(t("ydotool cannot open /dev/uinput: run nookdeck doctor for the fix"));
  if (tool === "ydotool" && /ydotoold|socket/i.test(msg)) return new Error(t("ydotool needs ydotoold running: run nookdeck doctor for the fix"));
  return err instanceof Error ? err : new Error(msg);
}

/** secret-tool (libsecret) with the attributes service and account. */
export function secretToolStore(run: Run): SecretStore {
  return {
    async get(service, account) {
      try { return (await run(["secret-tool", "lookup", "service", service, "account", account], 5000)) || undefined; } catch { return undefined; }
    },
    async set(service, account, value) {
      try { await run(["secret-tool", "store", `--label=Nookdeck ${service}`, "service", service, "account", account], 5000, value); return true; } catch { return false; }
    },
    async remove(service, account) {
      try { await run(["secret-tool", "clear", "service", service, "account", account], 5000); } catch { /* none stored */ }
    },
  };
}

/** A file:// cover as a data URL (PNG shrunk to 300 px; JPEG as is up to 1 MB); http(s) URLs pass through. */
export async function linuxArtwork(url: string | undefined, read: (p: string) => Promise<Uint8Array> = async (p) => new Uint8Array(await readFile(p))): Promise<string | undefined> {
  if (url && /^https?:/i.test(url)) return url;
  const path = fileUrlPath(url);
  if (!path) return undefined;
  try {
    const s = await stat(path).catch(() => null);
    if (s && (!s.isFile() || s.size > 8 * ART_MAX_BYTES)) return undefined;
    let bytes = await read(path);
    const mime = imageMime(bytes);
    if (mime === "image/png") bytes = shrinkPng(bytes, 300) ?? new Uint8Array(0);
    if (!mime || !bytes.length || bytes.length > ART_MAX_BYTES) return undefined;
    return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
  } catch { return undefined; }
}

export interface LinuxDeps {
  run?: Run;
  code?: Code;
  readText?: (path: string) => Promise<string>;
  writeText?: (path: string, content: string) => Promise<void>;
  readDir?: (path: string) => Promise<string[]>;
  home?: string;
  host?: () => string;
  /** /proc access for the camera check (tests). */
  procFs?: ProcFs;
  drmFs?: DrmFs;
}

/** Linux (experimental): X11 and Wayland input, PulseAudio/PipeWire, MPRIS, and the readings in L5 of specs/linux-support. */
export function createLinux(
  id: NodeJS.Platform = "linux",
  which: (n: string) => string | null = (n) => Bun.which(n),
  env: Record<string, string | undefined> = process.env,
  deps: LinuxDeps = {},
): Platform {
  const run: Run = deps.run ?? ((argv, ms, stdin) => runCapture(argv, ms, stdin));
  const code: Code = deps.code ?? ((argv, ms) => runCode(argv, ms));
  const readText = deps.readText ?? ((p: string) => Bun.file(p).text());
  const writeText = deps.writeText ?? ((p: string, content: string) => writeFile(p, content, "utf8"));
  const readDir = deps.readDir ?? ((p: string) => readdir(p));
  const home = deps.home ?? homedir();
  const readDrmGpu = createLinuxDrmGpuReader({ fs: deps.drmFs ?? { readdir: (p) => readDir(p), readText } });

  let line: Promise<"1" | "0.1"> | undefined;
  // `ydotool help` exits 1 on 0.1.x and prints to stderr: runCode keeps both
  const ydotoolLine = () => (line ??= code(["ydotool", "help"], 3000).then((r) => ydotoolGeneration(r.out), () => "1" as const));

  return {
    id,
    label: "Linux",
    keyNames: { cmd: "Super", alt: "Alt", ctrl: "Ctrl" },

    async runAction(a) {
      if (a.type === "hotkey" || a.type === "type") {
        const tool = await inputTool(env, which, ydotoolLine);
        try { await runCapture(buildCommand(a, "linux", tool)); } catch (err) { throw explainInputError(tool, err); }
        return;
      }
      if (a.type === "open" && a.target.trim().startsWith("bundle:")) return this.apps!.open(a.target.trim().slice(7));
      await runCapture(buildCommand(a, "linux"), undefined, undefined, a.type === "shell" ? a.env : undefined);
    },

    async readVolume() {
      try {
        const [v, m] = await Promise.all([
          runCapture(["pactl", "get-sink-volume", "@DEFAULT_SINK@"], 3000),
          runCapture(["pactl", "get-sink-mute", "@DEFAULT_SINK@"], 3000),
        ]);
        return parsePactlVolume(v, m);
      } catch { return null; }
    },
    async setVolume(v) { await runCapture(buildVolumeCommand(v, "linux")); },

    readMedia: readLinux,
    async fetchArtwork(raw) { return linuxArtwork(raw.artworkUrl); },
    async resumeMedia() {
      if (which("playerctl")) { await runCapture(["playerctl", "play"], 3000); return; }
      throw new Error(t("Playing music is not supported on this operating system"));
    },
    async openMediaApp() { throw new Error(t("Opening the music app is not supported on this operating system")); },
    async seekMedia(deltaSec) {
      if (!which("playerctl") || !Number.isFinite(deltaSec) || deltaSec === 0) return;
      try { await run(linuxSeekCommand(deltaSec), 3000); } catch { /* player may not support seeking */ }
    },

    async netCounters() {
      try { return parseProcNetDev(await readText("/proc/net/dev")); } catch { return undefined; }
    },
    async memUsed() {
      try { return parseMeminfo(await readText("/proc/meminfo")); } catch { return undefined; }
    },
    async memDetail() {
      try { return parseMeminfoDetail(await readText("/proc/meminfo")); } catch { return undefined; }
    },
    async nowPlayingStatus() { return { ok: false, why: "macOS only" }; },
    async gpu() {
      if (which("nvidia-smi")) {
        try {
          const nvidia = parseNvidiaSmi(await run(["nvidia-smi", ...NVIDIA_SMI_ARGS], 4000));
          if (nvidia) return nvidia;
        } catch {}
      }
      return readDrmGpu();
    },
    async battery() {
      try {
        const entries = (await readDir("/sys/class/power_supply")).sort();
        const bat = entries.find((e) => /^BAT\d*/i.test(e));
        if (!bat) return undefined;
        const opt = (p: string) => readText(p).catch(() => undefined);
        const base = `/sys/class/power_supply/${bat}`;
        const acEntries = entries.filter((e) => /^(AC|ADP|ACAD)/i.test(e));
        const acChecks = await Promise.all(acEntries.map((e) => opt(`/sys/class/power_supply/${e}/online`)));
        const acOnline = acChecks.some((v) => v?.trim() === "1");
        const [capacity, status, energyNow, energyFull, powerNow, chargeNow, chargeFull, currentNow] = await Promise.all([
          opt(`${base}/capacity`),
          opt(`${base}/status`),
          opt(`${base}/energy_now`),
          opt(`${base}/energy_full`),
          opt(`${base}/power_now`),
          opt(`${base}/charge_now`),
          opt(`${base}/charge_full`),
          opt(`${base}/current_now`),
        ]);
        return parseLinuxBattery({ capacity, status, energyNow, energyFull, powerNow, chargeNow, chargeFull, currentNow, acOnline });
      } catch { return undefined; }
    },
    async listDisplays() {
      const out: DisplayInfo[] = [];
      try {
        const entries = (await readDir("/sys/class/backlight")).sort();
        for (const name of entries) {
          const base = `/sys/class/backlight/${name}`;
          try {
            const [cur, max] = await Promise.all([readText(`${base}/brightness`), readText(`${base}/max_brightness`)]);
            const d = parseLinuxBacklight(name, cur, max);
            if (d) out.push(d);
          } catch { /* skip unreadable backlight */ }
        }
      } catch { /* no sysfs backlight */ }
      if (which("ddcutil")) {
        try {
          const detected = parseDdcutilDetect(await run(["ddcutil", "detect"], 5000));
          for (const d of detected) {
            try {
              const v = parseDdcutilVcp(await run(["ddcutil", "--display", String(d.displayNum), "getvcp", "10"], 4000));
              if (v !== undefined) out.push({ id: d.id, name: d.name, brightness: v, kind: "ddc" });
            } catch { /* display may not support VCP 10 */ }
          }
        } catch { /* ddcutil failed */ }
      }
      return cleanDisplays(out);
    },
    async setDisplayBrightness(id, level) {
      const clamped = clampBrightness(level);
      if (clamped === null) throw new Error("brightness level must be 0-100");
      if (id.startsWith("backlight:")) {
        const name = id.slice("backlight:".length);
        if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error("invalid backlight id");
        const base = `/sys/class/backlight/${name}`;
        const max = Number((await readText(`${base}/max_brightness`)).trim());
        if (!Number.isFinite(max) || max <= 0) throw new Error("cannot read backlight max_brightness");
        const scaled = scaleBacklightValue(clamped, max);
        try {
          await writeText(`${base}/brightness`, `${scaled}\n`);
          return;
        } catch (err) {
          if (which("brightnessctl")) {
            await run(["brightnessctl", "-d", name, "set", `${clamped}%`], 3000);
            return;
          }
          throw err;
        }
      }
      if (id.startsWith("ddc:")) {
        const num = Number(id.slice("ddc:".length));
        if (!Number.isInteger(num) || num < 1) throw new Error("invalid display id");
        if (!which("ddcutil")) throw new Error("ddcutil is not installed");
        await run(["ddcutil", "--display", String(num), "setvcp", "10", String(clamped)], 5000);
        return;
      }
      throw new Error(`unknown display "${id}"`);
    },
    async topProcesses(sort, limit) {
      return topProcessesFrom(parsePs(await runCapture(["ps", "-Ao", "pid,pcpu,rss,comm"], 5000)), sort, limit);
    },
    async lanName() {
      // the name Avahi announces as <name>.local is the host name's first label
      const name = (deps.host ?? hostname)().split(".")[0]!.trim();
      return name || undefined;
    },

    apps: createLinuxApps({ env, home, which, run }),
    soundCommand(path, volume) {
      if (which("paplay")) return ["paplay", `--volume=${Math.round((volume / 100) * 65536)}`, path];
      if (which("aplay")) return ["aplay", "-q", path];
      throw new Error("paplay or aplay is not installed");
    },
    async soundDuration() { return undefined; },

    secrets: which("secret-tool") ? secretToolStore(run) : null,
    async claudeCredentials() { return null; },
    loadKind: "loadavg",
    async idleSeconds() {
      if (linuxSession(env) !== "x11" || !which("xprintidle")) return null; // Wayland has no common idle query
      try { return parseXprintidle(await run(["xprintidle"], 2000)); } catch { return null; }
    },

    openExternal: async (url) => void (await runCapture(["xdg-open", url], 5000)),
    hookPath: (p) => p,
    dispose: () => {},

    async avUsage(ignorePid) {
      let mic: string[] = [];
      if (which("pactl")) {
        try {
          const [outs, srcs] = await Promise.all([run(PACTL_SOURCE_OUTPUTS, 3000), run(PACTL_SHORT_SOURCES, 3000)]);
          mic = micApps(parseSourceOutputs(outs), parseShortSources(srcs), ignorePid);
        } catch { /* no sound server: not in use */ }
      }
      const camera = await cameraApps(deps.procFs, ignorePid);
      return { mic: { inUse: mic.length > 0, apps: mic }, camera: { inUse: camera.length > 0, apps: camera } };
    },
    async readMic() {
      if (!which("pactl")) return null;
      try {
        const muted = parseSourceMute(await run(PACTL_GET_SOURCE_MUTE, 3000));
        const pct = /(\d+)%/.exec(await run(PACTL_GET_SOURCE_VOLUME, 3000).catch(() => ""))?.[1];
        return { muted, canMute: muted !== null, volume: pct === undefined ? null : Math.min(1, Number(pct) / 100) };
      } catch { return null; }
    },
    async setMicMuted(muted) {
      if (!which("pactl")) throw new Error(t("pactl is not installed"));
      await run(pactlSourceMuteCommand(muted), 3000);
    },
    setMicVolume: async () => { throw new Error("not used on Linux: the source is muted instead"); },
    async frontApp() {
      // X11 with xdotool only; Wayland has no common way to ask
      if (linuxSession(env) !== "x11" || !which("xdotool")) return null;
      try {
        const [cls, title] = await Promise.all([run(["xdotool", "getactivewindow", "getwindowclassname"], 2000), run(["xdotool", "getactivewindow", "getwindowname"], 2000)]);
        return cls.trim() ? { id: cls.trim().toLowerCase(), title: title.trim() } : null;
      } catch { return null; }
    },
    // X11 with xdotool; Wayland has no common way to raise another program's window
    activateApp: async (id) => (linuxSession(env) === "x11" ? activateX11App(id, run, which).catch(() => false) : false),
    runningApps: async () => [],
    async listAudioDevices() {
      if (!which("pactl")) return [];
      try {
        const [sinksText, sourcesText, defSinkRaw, defSourceRaw] = await Promise.all([
          run(PACTL_LIST_SINKS, 4000).catch(() => ""),
          run(PACTL_LIST_SOURCES, 4000).catch(() => ""),
          run(PACTL_GET_DEFAULT_SINK, 3000).catch(() => ""),
          run(PACTL_GET_DEFAULT_SOURCE, 3000).catch(() => ""),
        ]);
        let defSink = defSinkRaw.trim();
        let defSource = defSourceRaw.trim();
        if (!defSink || !defSource) {
          const info = parsePactlInfoDefaults(await run(PACTL_INFO, 3000).catch(() => ""));
          if (!defSink) defSink = info.sink;
          if (!defSource) defSource = info.source;
        }
        return [
          ...parsePactlDevices(sinksText, "output", defSink),
          ...parsePactlDevices(sourcesText, "input", defSource),
        ];
      } catch { return []; }
    },
    async setDefaultAudioDevice(id, kind) {
      const target = String(id ?? "").trim();
      if (!target) throw new Error("audio device id is required");
      if (!which("pactl")) throw new Error(t("pactl is not installed"));
      await run(pactlSetDefaultCommand(kind, target), 4000);
    },
  };
}
