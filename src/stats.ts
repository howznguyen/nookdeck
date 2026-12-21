import { cpus, freemem, hostname, loadavg, totalmem, uptime } from "node:os";
import { getVolumeCached, type VolumeState } from "./actions";
import { platform } from "./platform";

/** GPU figures; the whole object is omitted from Stats when the OS cannot tell. */
export interface GpuStats {
  util: number; // 0-100
  memUsed?: number; // bytes
  memTotal?: number; // bytes
  temp?: number; // degrees Celsius
  name?: string;
}

/** Pure: cleans whatever a platform returned into a GpuStats (util clamped to 0-100, bad optional fields dropped), or undefined. */
export function cleanGpu(raw: any): GpuStats | undefined {
  const util = Number(raw?.util);
  if (raw?.util === null || raw?.util === undefined || !Number.isFinite(util)) return undefined;
  const out: GpuStats = { util: Math.round(Math.min(100, Math.max(0, util)) * 10) / 10 };
  const bytes = (v: unknown) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : undefined);
  const memUsed = bytes(raw.memUsed);
  const memTotal = bytes(raw.memTotal);
  if (memUsed !== undefined) out.memUsed = memUsed;
  if (memTotal !== undefined && memTotal > 0) out.memTotal = memTotal;
  if (out.memUsed !== undefined && out.memTotal !== undefined) out.memUsed = Math.min(out.memUsed, out.memTotal);
  const temp = Number(raw.temp);
  if (raw.temp !== null && raw.temp !== undefined && raw.temp !== "" && Number.isFinite(temp) && temp > 0 && temp < 150) out.temp = Math.round(temp);
  if (typeof raw.name === "string" && raw.name.trim()) out.name = raw.name.trim().slice(0, 80);
  return out;
}

/** Battery figures; omitted from Stats when no battery is present or no battery widget is in use. */
export interface BatteryStats {
  percent: number; // 0-100
  charging: boolean;
  plugged: boolean;
  minutesLeft?: number;
}

/** Pure: cleans whatever a platform returned into a BatteryStats, or undefined. */
export function cleanBattery(raw: any): BatteryStats | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const pct = Number(raw.percent);
  if (raw.percent === null || raw.percent === undefined || raw.percent === "" || !Number.isFinite(pct) || pct < 0 || pct > 100) return undefined;
  const out: BatteryStats = {
    percent: Math.round(pct),
    charging: !!raw.charging,
    plugged: !!(raw.plugged || raw.charging),
  };
  const mins = Number(raw.minutesLeft);
  if (raw.minutesLeft !== null && raw.minutesLeft !== undefined && raw.minutesLeft !== "" && Number.isFinite(mins) && mins > 0 && mins < 100 * 60) {
    out.minutesLeft = Math.round(mins);
  }
  return out;
}

/**
 * Pure: parses macOS `pmset -g batt` output. Returns undefined on desktop Macs without a battery.
 * Example:
 *   Now drawing from 'Battery Power'
 *    -InternalBattery-0 (id=1234567)	78%; discharging; 4:23 remaining present: true
 */
export function parsePmsetBattery(output: string): BatteryStats | undefined {
  if (!output) return undefined;
  const lines = output.split(/\r?\n/);
  const battLine = lines.find((l) => /InternalBattery/i.test(l) && /\d+%/.test(l))
    ?? lines.find((l) => /^\s*-\S/.test(l) && /\d+%/.test(l));
  if (!battLine) return undefined;
  const pctMatch = /(\d+)%/.exec(battLine);
  if (!pctMatch) return undefined;
  const percent = Number(pctMatch[1]);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return undefined;
  const lower = battLine.toLowerCase();
  const acHeader = /drawing from\s+'AC Power'/i.test(output);
  const discharging = /\bdischarging\b/.test(lower);
  const notCharging = /\bnot charging\b/.test(lower);
  const charging = !discharging && !notCharging && (/\bcharging\b/.test(lower) || /\bfinishing charge\b/.test(lower));
  const charged = /\bcharged\b/.test(lower);
  const plugged = acHeader || charging || charged || notCharging || /\bac attached\b/.test(lower);
  let minutesLeft: number | undefined;
  const timeMatch = /\b(\d+):(\d{2})\s+remaining\b/i.exec(battLine);
  if (timeMatch && !charged) {
    const mins = Number(timeMatch[1]) * 60 + Number(timeMatch[2]);
    if (mins > 0) minutesLeft = mins;
  }
  return cleanBattery({ percent, charging, plugged, ...(minutesLeft !== undefined ? { minutesLeft } : {}) });
}

export interface LinuxBatteryFiles {
  capacity?: string;
  status?: string;
  energyNow?: string;
  energyFull?: string;
  powerNow?: string;
  chargeNow?: string;
  chargeFull?: string;
  currentNow?: string;
  acOnline?: boolean;
}

/** Pure: parses Linux /sys/class/power_supply/BAT* files into BatteryStats, or undefined when capacity is missing/invalid. */
export function parseLinuxBattery(files: LinuxBatteryFiles): BatteryStats | undefined {
  const capText = (files.capacity ?? "").trim();
  if (!capText || !/^\d+(\.\d+)?$/.test(capText)) return undefined;
  const percent = Number(capText);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return undefined;
  const status = (files.status ?? "").trim().toLowerCase();
  const charging = status === "charging";
  const plugged = charging || status === "full" || status === "not charging" || !!files.acOnline;
  const num = (s?: string) => {
    const t = (s ?? "").trim();
    if (!t || !/^-?\d+(\.\d+)?$/.test(t)) return undefined;
    const n = Math.abs(Number(t));
    return Number.isFinite(n) ? n : undefined;
  };
  let minutesLeft: number | undefined;
  const eNow = num(files.energyNow);
  const eFull = num(files.energyFull);
  const pNow = num(files.powerNow);
  const cNow = num(files.chargeNow);
  const cFull = num(files.chargeFull);
  const iNow = num(files.currentNow);
  if (status === "discharging") {
    if (eNow !== undefined && pNow && pNow > 0) minutesLeft = (eNow / pNow) * 60;
    else if (cNow !== undefined && iNow && iNow > 0) minutesLeft = (cNow / iNow) * 60;
  } else if (charging) {
    if (eNow !== undefined && eFull !== undefined && eFull > eNow && pNow && pNow > 0) minutesLeft = ((eFull - eNow) / pNow) * 60;
    else if (cNow !== undefined && cFull !== undefined && cFull > cNow && iNow && iNow > 0) minutesLeft = ((cFull - cNow) / iNow) * 60;
  }
  return cleanBattery({ percent, charging, plugged, ...(minutesLeft !== undefined && minutesLeft > 0 ? { minutesLeft } : {}) });
}

export interface WinPowerStatusFields {
  acLineStatus: number;
  batteryFlag: number;
  batteryLifePercent: number;
  batteryLifeTime?: number;
}

/**
 * Pure: parses a Windows SYSTEM_POWER_STATUS (12-byte buffer or struct fields).
 * Returns undefined on desktops without a battery (batteryLifePercent === 255 or batteryFlag & 128).
 */
export function parseWinPowerStatus(input: Uint8Array | WinPowerStatusFields): BatteryStats | undefined {
  let acLineStatus: number;
  let batteryFlag: number;
  let batteryLifePercent: number;
  let batteryLifeTime: number;
  if (input instanceof Uint8Array) {
    if (input.byteLength < 8) return undefined;
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    acLineStatus = view.getUint8(0);
    batteryFlag = view.getUint8(1);
    batteryLifePercent = view.getUint8(2);
    batteryLifeTime = view.getUint32(4, true);
  } else {
    acLineStatus = input.acLineStatus;
    batteryFlag = input.batteryFlag;
    batteryLifePercent = input.batteryLifePercent;
    batteryLifeTime = input.batteryLifeTime ?? 0xffffffff;
  }
  if (batteryLifePercent === 255 || batteryLifePercent < 0 || batteryLifePercent > 100) return undefined;
  if (batteryFlag !== 255 && (batteryFlag & 128) !== 0) return undefined; // 128 = no system battery
  const charging = batteryFlag !== 255 && (batteryFlag & 8) !== 0; // 8 = charging
  const plugged = acLineStatus === 1 || charging;
  const hasTime = Number.isFinite(batteryLifeTime) && batteryLifeTime > 0 && batteryLifeTime < 0xffffffff;
  const minutesLeft = hasTime ? Math.round(batteryLifeTime / 60) : undefined;
  return cleanBattery({ percent: batteryLifePercent, charging, plugged, ...(minutesLeft && minutesLeft > 0 ? { minutesLeft } : {}) });
}

export interface Stats {
  cpu: number; // 0-100
  memUsed: number; // bytes
  memTotal: number; // bytes
  uptime: number; // seconds
  load: [number, number, number];
  /** "loadavg": the OS load average; "estimate": exponentially averaged busy cores (Windows has no load average). */
  loadKind: "loadavg" | "estimate";
  time: number; // ms since epoch
  host: string; // computer name without ".local"
  net: { rx: number; tx: number }; // bytes/s over non-loopback interfaces
  volume: VolumeState | null; // output volume, null when unknown
  /** Omitted when unknown (unsupported GPU, no GPU, a failed read). */
  gpu?: GpuStats;
  /** Omitted when no battery is present or no battery widget is on the layout. */
  battery?: BatteryStats;
  /** Logical CPU count (load per core). */
  ncpu: number;
  /** Per-core busy percent (whole numbers), same order as os.cpus(); omitted when the core count changed between samples. */
  cores?: number[];
  /** Memory beyond used/total when the OS tells: file cache (reclaimable) and swap, in bytes. */
  mem?: MemDetail;
}

/** File cache and swap in bytes; every field optional (Windows gives none). */
export interface MemDetail {
  cached?: number;
  swapUsed?: number;
  swapTotal?: number;
}

/** Pure: per-core busy percent between two os.cpus() samples, or undefined when the core count differs. */
export function coreDeltas(prev: ReturnType<typeof cpus>, cur: ReturnType<typeof cpus>): number[] | undefined {
  if (!prev.length || prev.length !== cur.length) return undefined;
  return cur.map((c, i) => Math.round(cpuDelta(readCpuTimes([prev[i]!]), readCpuTimes([c]))));
}

/** Pure: file-backed (cached) bytes from `vm_stat`: "File-backed pages", else inactive + speculative + purgeable. */
export function parseVmStatCached(output: string): number | undefined {
  const pageSize = Number(/page size of (\d+) bytes/i.exec(output)?.[1]);
  if (!pageSize) return undefined;
  const pages = (label: RegExp) => { const m = label.exec(output); return m ? Number(m[1]) : undefined; };
  const file = pages(/^File-backed pages:\s+(\d+)/m);
  if (file !== undefined) return file * pageSize;
  const inactive = pages(/^Pages inactive:\s+(\d+)/m);
  if (inactive === undefined) return undefined;
  return (inactive + (pages(/^Pages speculative:\s+(\d+)/m) ?? 0) + (pages(/^Pages purgeable:\s+(\d+)/m) ?? 0)) * pageSize;
}

/** Pure: `sysctl vm.swapusage` ("total = 8192.00M  used = 6711.44M ...") -> bytes, or undefined. */
export function parseSwapUsage(output: string): { swapUsed: number; swapTotal: number } | undefined {
  const unit = (n: string, u: string) => Number(n) * (u === "G" ? 1024 * 1024 * 1024 : u === "K" ? 1024 : 1024 * 1024);
  const t = /total\s*=\s*([\d.]+)([KMG])/.exec(output);
  const u = /used\s*=\s*([\d.]+)([KMG])/.exec(output);
  if (!t || !u) return undefined;
  const swapTotal = Math.round(unit(t[1]!, t[2]!));
  const swapUsed = Math.round(unit(u[1]!, u[2]!));
  if (!Number.isFinite(swapTotal) || !Number.isFinite(swapUsed)) return undefined;
  return { swapTotal, swapUsed: Math.min(swapUsed, swapTotal) };
}

/** Pure: keeps only sane fields (finite, >= 0, cached at most `free` = total - used, swap used at most swap total). */
export function cleanMemDetail(raw: any, free: number): MemDetail | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const ok = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
  const out: MemDetail = {};
  if (ok(raw.cached)) out.cached = Math.round(Math.min(raw.cached, Math.max(0, free)));
  if (ok(raw.swapTotal) && raw.swapTotal > 0) {
    out.swapTotal = Math.round(raw.swapTotal);
    out.swapUsed = ok(raw.swapUsed) ? Math.round(Math.min(raw.swapUsed, raw.swapTotal)) : 0;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Memory detail never holds up a tick either: read in the background at most every MEM_REFRESH_MS. */
const MEM_REFRESH_MS = 10000;
let memLast: MemDetail | undefined;
let memAt = 0;
let memBusy = false;
function readMemDetail(): MemDetail | undefined {
  const now = Date.now();
  const read = platform.memDetail;
  if (read && !memBusy && now - memAt >= MEM_REFRESH_MS) {
    memBusy = true;
    memAt = now;
    Promise.resolve()
      .then(() => read.call(platform))
      .then((raw) => { memLast = raw || undefined; }, () => { memLast = undefined; })
      .finally(() => { memBusy = false; });
  }
  return memLast;
}

export type NetCounters = Record<string, { rx: number; tx: number }>;

const VIRTUAL_IFACE = /^(lo|gif|stf|utun|awdl|llw|ap|bridge|anpi|docker|veth|br-|virbr|vEthernet|VMware|VirtualBox|Loopback|isatap|Teredo|Bluetooth)/i;

/** Pure: per-interface cumulative byte counters from `netstat -ibn` (macOS), counting only the <Link#> rows. */
export function parseNetstat(output: string): NetCounters {
  const result: NetCounters = {};
  const lines = output.split("\n");
  const header = lines.find((l) => /^Name\s+Mtu/.test(l))?.trim().split(/\s+/);
  if (!header) return result;
  const fromEnd = (name: string) => header.length - header.indexOf(name);
  const ib = fromEnd("Ibytes");
  const ob = fromEnd("Obytes");
  if (ib > header.length || ob > header.length) return result;
  for (const line of lines) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 7 || !/^<Link#\d+>$/.test(cols[2] ?? "")) continue;
    const name = cols[0]!.replace(/\*$/, "");
    const rx = Number(cols[cols.length - ib]);
    const tx = Number(cols[cols.length - ob]);
    if (!Number.isFinite(rx) || !Number.isFinite(tx)) continue;
    result[name] = { rx, tx };
  }
  return result;
}

/** Pure: per-interface counters from Linux /proc/net/dev. */
export function parseProcNetDev(output: string): NetCounters {
  const result: NetCounters = {};
  for (const line of output.split("\n")) {
    const m = /^\s*([^:\s]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const f = m[2]!.trim().split(/\s+/).map(Number);
    if (f.length < 9 || f.some((n) => !Number.isFinite(n))) continue;
    result[m[1]!] = { rx: f[0]!, tx: f[8]! };
  }
  return result;
}

/** Pure: bytes/s between two samples, summed over physical (non-loopback, non-virtual) interfaces present in both. */
export function netRate(prev: NetCounters, cur: NetCounters, seconds: number): { rx: number; tx: number } {
  let rx = 0;
  let tx = 0;
  if (seconds <= 0) return { rx, tx };
  for (const [name, c] of Object.entries(cur)) {
    const p = prev[name];
    if (!p || VIRTUAL_IFACE.test(name)) continue;
    rx += Math.max(0, c.rx - p.rx); // a counter reset counts as 0
    tx += Math.max(0, c.tx - p.tx);
  }
  return { rx: Math.round(rx / seconds), tx: Math.round(tx / seconds) };
}

async function readNet(): Promise<NetCounters | undefined> {
  try {
    return await platform.netCounters();
  } catch {
    return undefined; // unsupported or failed: report zero traffic
  }
}

/**
 * The GPU figure never holds up a stats tick: a Windows perf-counter sample can take a second or more. Each tick returns the last
 * value and starts at most one refresh in the background, no more often than GPU_REFRESH_MS.
 */
const GPU_REFRESH_MS = 2000;
const BATTERY_REFRESH_MS = 15000;

export interface StartStatsOptions {
  /** Only poll GPU stats when this returns true (avoids waking laptop dGPUs via nvidia-smi when no GPU tile is used). */
  gpu?: () => boolean;
  /** Override GPU reader (tests). */
  readGpu?: () => Promise<unknown>;
  /** Only poll battery stats when this returns true (avoids pmset/sysfs work when no battery tile is used). */
  battery?: () => boolean;
  /** Override battery reader (tests). */
  readBattery?: () => Promise<unknown>;
}

export function computerName(): string {
  return hostname().replace(/\.local$/i, "");
}

export interface CpuTimes {
  idle: number;
  total: number;
}

export function readCpuTimes(list: ReturnType<typeof cpus> = cpus()): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const { times } of list) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

/** CPU usage in percent (0-100, one decimal) between two samples. */
export function cpuDelta(prev: CpuTimes, cur: CpuTimes): number {
  const total = cur.total - prev.total;
  const idle = cur.idle - prev.idle;
  if (total <= 0) return 0;
  const pct = (1 - idle / total) * 100;
  return Math.round(Math.min(100, Math.max(0, pct)) * 10) / 10;
}

/**
 * Parses `vm_stat` output into used bytes (active + wired + compressor pages).
 * Returns undefined when the output does not have the expected fields.
 */
export function parseVmStat(output: string): number | undefined {
  const pageSize = Number(/page size of (\d+) bytes/i.exec(output)?.[1]);
  if (!pageSize) return undefined;
  const pages = (label: RegExp): number | undefined => {
    const m = label.exec(output);
    return m ? Number(m[1]) : undefined;
  };
  const active = pages(/^Pages active:\s+(\d+)/m);
  const wired = pages(/^Pages wired down:\s+(\d+)/m);
  const compressed = pages(/^Pages occupied by compressor:\s+(\d+)/m) ?? 0;
  if (active === undefined || wired === undefined) return undefined;
  return (active + wired + compressed) * pageSize;
}

async function memUsed(): Promise<number> {
  const total = totalmem();
  const used = await platform.memUsed().catch(() => undefined);
  if (used !== undefined) return Math.min(used, total);
  return total - freemem();
}

/**
 * Load average for systems that have none: the number of busy cores, averaged over 1, 5 and 15 minutes the way Unix
 * does (exponential decay). The first sample seeds all three, so the figure is meaningful at once instead of climbing
 * from zero for a quarter of an hour.
 */
export class LoadEstimator {
  private v: [number, number, number] | undefined;
  update(busyCores: number, dtSec: number): [number, number, number] {
    if (!this.v) return (this.v = [busyCores, busyCores, busyCores]);
    const dt = Math.max(0, dtSec);
    const k = (w: number) => Math.exp(-dt / w);
    const [a, b, c] = this.v;
    return (this.v = [busyCores + (a - busyCores) * k(60), busyCores + (b - busyCores) * k(300), busyCores + (c - busyCores) * k(900)]);
  }
}

/** Emits stats shortly after start, then every `intervalMs`. Returns a stop function. */
export function startStats(onTick: (s: Stats) => void, intervalMs = 2000, opts: StartStatsOptions = {}): () => void {
  let stopped = false;
  let busy = false;
  let prev = readCpuTimes();
  let prevCores = cpus();
  let prevNet: NetCounters | undefined;
  let prevNetAt = 0;
  const estimator = new LoadEstimator();
  let prevLoadAt = 0;
  const host = computerName();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const wantGpu = opts.gpu ?? (() => true);
  const fetchGpu = opts.readGpu ?? (() => platform.gpu());
  let gpuLast: GpuStats | undefined;
  let gpuAt = 0;
  let gpuBusy = false;
  const readGpu = (): GpuStats | undefined => {
    if (!wantGpu()) {
      gpuLast = undefined;
      gpuAt = 0;
      return undefined;
    }
    const now = Date.now();
    if (!gpuBusy && now - gpuAt >= GPU_REFRESH_MS) {
      gpuBusy = true;
      gpuAt = now;
      Promise.resolve()
        .then(() => fetchGpu())
        .then((raw) => { if (!stopped && wantGpu()) gpuLast = cleanGpu(raw); }, () => { gpuLast = undefined; }) // unsupported or failed: no gpu figure
        .finally(() => { gpuBusy = false; });
    }
    return gpuLast;
  };

  const wantBattery = opts.battery ?? (() => false);
  const fetchBattery = opts.readBattery ?? (() => (platform.battery ? platform.battery() : Promise.resolve(undefined)));
  let battLast: BatteryStats | undefined;
  let battAt = 0;
  let battBusy = false;
  const readBattery = (): BatteryStats | undefined => {
    if (!wantBattery()) {
      battLast = undefined;
      battAt = 0;
      return undefined;
    }
    const now = Date.now();
    if (!battBusy && now - battAt >= BATTERY_REFRESH_MS) {
      battBusy = true;
      battAt = now;
      Promise.resolve()
        .then(() => fetchBattery())
        .then((raw) => { if (!stopped && wantBattery()) battLast = cleanBattery(raw); }, () => { battLast = undefined; })
        .finally(() => { battBusy = false; });
    }
    return battLast;
  };

  const tick = async () => {
    if (stopped || busy) return;
    busy = true;
    try {
      const curCores = cpus();
      const cur = readCpuTimes(curCores);
      const cpu = cpuDelta(prev, cur);
      const cores = coreDeltas(prevCores, curCores);
      prev = cur;
      prevCores = curCores;
      const [used, netNow] = await Promise.all([memUsed(), readNet()]);
      const gpu = readGpu();
      const battery = readBattery();
      const total = totalmem();
      const mem = cleanMemDetail(readMemDetail(), total - used);
      if (stopped) return;
      const at = Date.now();
      const net = prevNet && netNow ? netRate(prevNet, netNow, (at - prevNetAt) / 1000) : { rx: 0, tx: 0 };
      if (netNow) {
        prevNet = netNow;
        prevNetAt = at;
      }
      const kind = platform.loadKind;
      let load: [number, number, number];
      if (kind === "estimate") { load = estimator.update((cpu / 100) * cpus().length, prevLoadAt ? (at - prevLoadAt) / 1000 : 0); prevLoadAt = at; }
      else { const [l1 = 0, l5 = 0, l15 = 0] = loadavg(); load = [l1, l5, l15]; }
      onTick({ cpu, memUsed: used, memTotal: total, uptime: uptime(), load, loadKind: kind, time: at, host, net, volume: getVolumeCached(), ncpu: curCores.length || 1, ...(cores ? { cores } : {}), ...(mem ? { mem } : {}), ...(gpu ? { gpu } : {}), ...(battery ? { battery } : {}) });
    } catch {
      // a failed sample must not kill the loop
    } finally {
      busy = false;
    }
  };

  const schedule = (delay: number) => {
    timer = setTimeout(async () => {
      await tick();
      if (!stopped) schedule(intervalMs);
    }, delay);
  };
  schedule(Math.min(500, intervalMs));

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
