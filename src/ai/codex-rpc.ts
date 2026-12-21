import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { platform } from "../platform";
import { userHome } from "../home";
import { findCli } from "./find-cli";
import { safeHome } from "./types";
import type { RateLimitEvent } from "./codex";

/*
 * Live Codex usage, asked of the Codex CLI itself: `codex app-server` (newline-delimited JSON-RPC 2.0 on stdio),
 * method `account/rateLimits/read`. Codex stopped writing `rate_limits` into rollout files once it moved its history to
 * SQLite, so the session files alone leave the quota frozen at the last value written before that move.
 * Nookdeck never reads auth.json or any token: the CLI uses its own sign-in, as it does when you run it.
 */

export const CODEX_RPC_TIMEOUT_MS = 15_000;

/** Where the Codex desktop app keeps its own CLI (a service's PATH rarely has an npm / nvm install). */
const APP_CLI = join("Contents", "Resources", "codex-cli", "bin", "codex");
const WIN_APP_REL = [
  join("app", "resources", "codex.exe"),
  join("resources", "codex.exe"),
  join("resources", "codex-cli", "bin", "codex.exe"),
  "codex.exe",
];

export interface CodexPathOptions {
  id?: string;
  home?: string;
  env?: Record<string, string | undefined>;
  exists?: (p: string) => boolean;
  readdir?: (p: string) => string[];
}

/** The codex binary: NOOKDECK_CODEX (authoritative, for tests), PATH and usual folders, macOS desktop app, or Windows MSIX/desktop app. */
export function codexPath(o: CodexPathOptions = {}): string | null {
  const env = o.env ?? process.env;
  const id = o.id ?? platform.id;
  const has = o.exists ?? existsSync;
  const listDir = o.readdir ?? ((p: string) => readdirSync(p));
  const forced = env.NOOKDECK_CODEX;
  if (forced) return has(forced) ? forced : null;
  const onPath = findCli("codex", [], { home: o.home, id, env });
  if (onPath) return onPath;
  const home = o.home ?? (safeHome() || userHome());
  if (id === "darwin") {
    for (const apps of ["/Applications", join(home, "Applications")]) {
      for (const app of ["ChatGPT.app", "Codex.app"]) {
        const f = join(apps, app, APP_CLI);
        if (has(f)) return f;
      }
    }
    return null;
  }
  if (id === "win32") {
    const localApp = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    const winAppsUser = join(localApp, "Microsoft", "WindowsApps");
    const alias = join(winAppsUser, "codex.exe");
    if (has(alias)) return alias;
    // MSIX package folders under %ProgramFiles%\WindowsApps (sorted descending so newest package version wins)
    const progFiles = env.ProgramFiles ?? "C:\\Program Files";
    for (const root of [join(progFiles, "WindowsApps"), winAppsUser]) {
      let entries: string[] = [];
      try { entries = listDir(root); } catch { continue; }
      const pkgs = entries.filter((e) => /^OpenAI\.Codex_/i.test(e)).sort().reverse();
      for (const pkg of pkgs) {
        for (const rel of WIN_APP_REL) {
          const f = join(root, pkg, rel);
          if (has(f)) return f;
        }
      }
    }
    for (const rel of WIN_APP_REL) {
      const f = join(localApp, "Programs", "Codex", rel);
      if (has(f)) return f;
    }
    return null;
  }
  return null;
}

export class CodexRpcError extends Error {
  constructor(message: string, readonly code?: number) { super(message); }
}

/**
 * Spawns `<codex> app-server` with CODEX_HOME = `codexHome`, sends `initialize`, the `initialized` notification and then
 * `account/rateLimits/read`, and returns its result. The child is ALWAYS killed, after at most `timeoutMs`.
 */
export async function codexRateLimitsRpc(bin: string, codexHome: string, timeoutMs = CODEX_RPC_TIMEOUT_MS, env: Record<string, string | undefined> = process.env): Promise<any> {
  // windowsHide: no console window flashes on Windows every few minutes (not in Bun's option types, hence the cast)
  const p = Bun.spawn([bin, "app-server"], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { ...env, CODEX_HOME: codexHome } as Record<string, string>, windowsHide: true } as any) as Bun.Subprocess<"pipe", "pipe", "ignore">;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = (o: unknown) => { try { p.stdin.write(JSON.stringify(o) + "\n"); p.stdin.flush(); } catch { /* closed: the timeout or EOF reports it */ } };
  const run = (async () => {
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "nookdeck", version: "1" } } });
    let buf = "";
    const dec = new TextDecoder();
    for await (const chunk of p.stdout as unknown as AsyncIterable<Uint8Array>) {
      buf += dec.decode(chunk, { stream: true });
      if (buf.length > 2_000_000) throw new CodexRpcError("the Codex CLI sent too much data");
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line.startsWith("{")) continue;
        let m: any; try { m = JSON.parse(line); } catch { continue; }
        if (m.id === undefined || m.id === null) continue; // notifications
        if (m.error) throw new CodexRpcError(String(m.error.message ?? "JSON-RPC error").slice(0, 120), typeof m.error.code === "number" ? m.error.code : undefined);
        if (m.id === 1) {
          send({ jsonrpc: "2.0", method: "initialized" });
          send({ jsonrpc: "2.0", id: 2, method: "account/rateLimits/read" });
        } else if (m.id === 2) return m.result;
      }
    }
    throw new CodexRpcError("the Codex CLI closed its output");
  })();
  const limit = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new CodexRpcError("the Codex CLI did not answer in time")), timeoutMs); });
  try { return await Promise.race([run, limit]); }
  finally { if (timer) clearTimeout(timer); try { p.stdin.end(); } catch { /* */ } try { p.kill("SIGKILL"); } catch { /* gone */ } run.catch(() => {}); }
}

const int = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/**
 * Reads the result of `account/rateLimits/read`: { rateLimits, rateLimitsByLimitId?: { codex?: snapshot } }, a snapshot
 * being { primary?: { usedPercent, windowDurationMins?, resetsAt? (unix s) }, secondary?, planType? }. Prefers the `codex`
 * bucket. Returns null when there is no window with a percentage.
 */
export function parseCodexRateLimits(result: any, now: number): RateLimitEvent | null {
  if (!result || typeof result !== "object") return null;
  const byId = result.rateLimitsByLimitId && typeof result.rateLimitsByLimitId === "object" ? result.rateLimitsByLimitId : null;
  const snap = (byId && byId.codex) || result.rateLimits;
  if (!snap || typeof snap !== "object") return null;
  const windows: RateLimitEvent["windows"] = [];
  for (const id of ["primary", "secondary"] as const) {
    const w = snap[id];
    const used = int(w?.usedPercent);
    if (used === undefined) continue;
    const mins = int(w.windowDurationMins), reset = int(w.resetsAt);
    windows.push({ id, usedPercent: used, ...(mins !== undefined ? { windowMinutes: mins } : {}), ...(reset !== undefined ? { resetsAt: reset * 1000 } : {}) });
  }
  if (!windows.length) return null;
  return { at: now, ...(typeof snap.planType === "string" && snap.planType ? { plan: snap.planType } : {}), windows };
}

/**
 * Live usage for the Codex home `dir`, or null when it cannot be had (no CLI, never signed in there, an old CLI without
 * the method, an error or a timeout). Only a home with an auth.json is asked, so a missing folder is never created.
 */
export async function readCodexLiveRateLimits(dir: string, now = Date.now(), bin: string | null = codexPath(), timeoutMs = CODEX_RPC_TIMEOUT_MS): Promise<RateLimitEvent | null> {
  if (!bin || !existsSync(join(dir, "auth.json"))) return null;
  try {
    return parseCodexRateLimits(await codexRateLimitsRpc(bin, dir, timeoutMs), now);
  } catch {
    return null;
  }
}
