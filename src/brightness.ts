import type { DisplayInfo } from "./platform/types";

/** Clamps a finite numeric brightness level to an integer 0..100, or null when invalid. */
export function clampBrightness(v: unknown): number | null {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/** Cleans an untrusted display list into valid DisplayInfo entries (deduplicated by id). */
export function cleanDisplays(raw: unknown): DisplayInfo[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: DisplayInfo[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id.trim().slice(0, 128) : "";
    if (!id || seen.has(id)) continue;
    const brightness = clampBrightness(r.brightness);
    if (brightness === null) continue;
    const kind = r.kind === "ddc" ? "ddc" : "builtin";
    const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 80) : kind === "builtin" ? "Built-in Display" : id;
    seen.add(id);
    out.push({ id, name, brightness, kind });
  }
  return out;
}

/**
 * Pure: parses `m1ddc display list` output on macOS (Apple Silicon external DDC/CI displays).
 * Example lines:
 *   [1] LG ULTRAGEAR (37D8832A-2D66-02CA-B9F7-8F30A301B230)
 *   [2] DELL U2723QE (8B5C1F20-1122-3344-5566-778899AABBCC)
 *   [3] (null) (AABBCCDD-0000-0000-0000-000000000000)
 */
export function parseM1ddcDisplays(output: string): { id: string; index: number; name: string }[] {
  const out: { id: string; index: number; name: string }[] = [];
  const seen = new Set<number>();
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = /^\[(\d+)\]\s+(.+)$/.exec(line);
    if (!m) continue;
    const index = Number(m[1]);
    if (!Number.isInteger(index) || index < 1 || seen.has(index)) continue;
    let rest = m[2]!.trim();
    // Strip trailing UUID in parentheses: "LG ULTRAGEAR (37D8832A-...)"
    rest = rest.replace(/\s*\([0-9A-Fa-f-]{8,}\)\s*$/, "").trim();
    if (!rest || rest.toLowerCase() === "(null)" || rest.toLowerCase() === "null") {
      rest = `Display ${index}`;
    }
    seen.add(index);
    out.push({ id: `m1ddc:${index}`, index, name: rest.slice(0, 80) });
  }
  return out;
}

/** Pure: parses integer brightness (0..100) from `m1ddc display <n> get luminance`. */
export function parseM1ddcValue(output: string): number | undefined {
  const m = /-?\d+/.exec(output.trim());
  if (!m) return undefined;
  const n = Number(m[0]);
  if (!Number.isFinite(n) || n < 0 || n > 100) return undefined;
  return Math.round(n);
}

/**
 * Pure: parses `ddcutil detect` output on Linux.
 * Example:
 *   Display 1
 *      I2C bus:  /dev/i2c-4
 *      Monitor:  DEL:DELL U2723QE:ABC123
 */
export function parseDdcutilDetect(output: string): { id: string; displayNum: number; name: string }[] {
  const out: { id: string; displayNum: number; name: string }[] = [];
  let current: { displayNum: number; name?: string } | null = null;
  const flush = () => {
    if (!current) return;
    out.push({
      id: `ddc:${current.displayNum}`,
      displayNum: current.displayNum,
      name: (current.name && current.name.trim() ? current.name.trim() : `Display ${current.displayNum}`).slice(0, 80),
    });
    current = null;
  };
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    const dm = /^Display\s+(\d+)\b/i.exec(line);
    if (dm) {
      flush();
      const num = Number(dm[1]);
      if (Number.isInteger(num) && num >= 1) current = { displayNum: num };
      continue;
    }
    if (/^Invalid display\b/i.test(line)) {
      flush();
      continue;
    }
    if (!current) continue;
    const modelMatch = /^Model:\s*(.+)$/i.exec(line);
    if (modelMatch && modelMatch[1]!.trim()) {
      current.name = modelMatch[1]!.trim();
      continue;
    }
    const monMatch = /^Monitor:\s*(.+)$/i.exec(line);
    if (monMatch && !current.name) {
      const parts = monMatch[1]!.split(":").map((s) => s.trim()).filter(Boolean);
      current.name = parts.length >= 2 ? parts[1]! : parts[0];
    }
  }
  flush();
  return out;
}

/**
 * Pure: parses `ddcutil getvcp 10` output.
 * Example: "VCP code 0x10 (Brightness                    ): current value =    72, max value =   100"
 * Also handles terse output: "VCP 10 C 72 100"
 */
export function parseDdcutilVcp(output: string): number | undefined {
  const std = /current value\s*=\s*(\d+)\s*,\s*max value\s*=\s*(\d+)/i.exec(output);
  if (std) {
    const cur = Number(std[1]);
    const max = Number(std[2]);
    if (!Number.isFinite(cur) || !Number.isFinite(max) || max <= 0) return undefined;
    return clampBrightness((cur / max) * 100) ?? undefined;
  }
  const terse = /\bVCP\s+10\s+\w+\s+(\d+)\s+(\d+)\b/i.exec(output);
  if (terse) {
    const cur = Number(terse[1]);
    const max = Number(terse[2]);
    if (!Number.isFinite(cur) || !Number.isFinite(max) || max <= 0) return undefined;
    return clampBrightness((cur / max) * 100) ?? undefined;
  }
  return undefined;
}

/** Pure: parses a Linux /sys/class/backlight/<name> entry into DisplayInfo. */
export function parseLinuxBacklight(name: string, brightnessText: string, maxText: string): DisplayInfo | undefined {
  const cur = Number(brightnessText.trim());
  const max = Number(maxText.trim());
  if (!name.trim() || !Number.isFinite(cur) || !Number.isFinite(max) || max <= 0 || cur < 0) return undefined;
  const pct = clampBrightness((cur / max) * 100);
  if (pct === null) return undefined;
  return {
    id: `backlight:${name.trim()}`,
    name: "Built-in Display",
    brightness: pct,
    kind: "builtin",
  };
}

/** Scales 0..100 percent to an integer in 0..maxBrightness. */
export function scaleBacklightValue(level: number, maxBrightness: number): number {
  const clamped = clampBrightness(level) ?? 0;
  return Math.max(0, Math.min(maxBrightness, Math.round((clamped / 100) * maxBrightness)));
}
