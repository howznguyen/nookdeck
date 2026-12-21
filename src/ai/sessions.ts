import { basename, join } from "node:path";
import { readdir, readFile, stat } from "node:fs/promises";
import { claudeDir } from "./claude";
import { codexDir, headText, tailText } from "./codex";
import type { AiSession, AiSubagent, SessionState, SessionTool, WaitingHint } from "./types";

export const WORKING_MS = 20_000;
export const RECENT_MS = 24 * 3600_000;
export const MAX_SESSIONS = 12;
export const MAX_SUBAGENTS = 6;
/** A finished turn only counts as "needs you" while the transcript was touched in the last 10 minutes. */
export const INPUT_WINDOW_MS = 10 * 60_000;

export function sessionState(mtime: number, now: number, waiting: boolean): SessionState {
  if (waiting) return "waiting";
  return now - mtime < WORKING_MS ? "working" : "idle";
}

/** Last path segment of a cwd, tolerant of both separators. */
export function projectName(cwd: string): string {
  return cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || cwd;
}

/** Best effort decode of Claude's project folder name ("-Users-me-code-app" -> "app"). */
export function decodeProjectDir(dir: string): string {
  return dir.replace(/^-+/, "").split("-").filter(Boolean).pop() ?? dir;
}

const parseLines = (text: string): any[] => {
  const out: any[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    try { out.push(JSON.parse(line)); } catch { /* cut line */ }
  }
  return out;
};

/**
 * Has this Claude Code session finished its turn and is waiting for the user to type? True when the last conversation
 * entry is an assistant message that ended its turn (no pending tool call) and nothing newer from the user, and the
 * transcript was modified within the last 10 minutes. Never reads or returns prompt or response text.
 */
export function claudeNeedsInput(tail: string, mtime: number, now: number): boolean {
  if (now - mtime >= INPUT_WINDOW_MS) return false;
  const lines = parseLines(tail);
  for (let i = lines.length - 1; i >= 0; i--) {
    const o = lines[i];
    if (o.type !== "assistant" && o.type !== "user") continue; // summaries, titles, snapshots, system notes
    if (o.isSidechain === true) continue; // sub-agent traffic
    if (o.type === "user") return false; // a newer user entry (or a tool result): the assistant is up
    const content = o.message?.content;
    if (Array.isArray(content) && content.some((c: any) => c?.type === "tool_use")) return false; // a tool call is pending
    const stop = o.message?.stop_reason;
    if (typeof stop === "string") return stop !== "tool_use";
    return now - mtime >= WORKING_MS; // no stop reason recorded: treat quiet for 20 s as finished
  }
  return false;
}

/** Same for a Codex rollout: the last response item is an assistant message (or the turn reported complete). */
export function codexNeedsInput(tail: string, mtime: number, now: number): boolean {
  if (now - mtime >= INPUT_WINDOW_MS) return false;
  const lines = parseLines(tail);
  for (let i = lines.length - 1; i >= 0; i--) {
    const o = lines[i];
    const p = o?.payload;
    if (o?.type === "event_msg") {
      if (p?.type === "task_complete") return true;
      if (p?.type === "task_started" || p?.type === "user_message") return false;
      continue;
    }
    if (o?.type !== "response_item") continue;
    if (p?.type === "reasoning") continue;
    return p?.type === "message" && p?.role === "assistant";
  }
  return false;
}

export interface TailInfo {
  cwd?: string;
  model?: string;
  title?: string;
  tokens?: number;
}

/**
 * Pulls cwd, model and an explicit session title out of the last lines of a Claude Code transcript.
 * Never returns prompt or response text.
 */
export function summarizeClaudeTail(text: string): TailInfo {
  const info: TailInfo = {};
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0 && !(info.cwd && info.model && info.title); i--) {
    const line = lines[i]!;
    if (!line.startsWith("{")) continue;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!info.cwd && typeof o.cwd === "string") info.cwd = o.cwd;
    if (!info.model && o.type === "assistant" && typeof o.message?.model === "string" && o.message.model !== "<synthetic>") info.model = o.message.model;
    if (!info.title && o.type === "custom-title" && typeof o.customTitle === "string" && o.customTitle) info.title = o.customTitle.slice(0, 80);
  }
  return info;
}

/** cwd from the session_meta line at the head, model from the last turn_context in the tail. */
export function summarizeCodex(head: string, tail: string): TailInfo {
  const info: TailInfo = {};
  const cwd = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(head)?.[1];
  if (cwd) {
    try {
      info.cwd = JSON.parse(`"${cwd}"`);
    } catch {
      info.cwd = cwd;
    }
  }
  const models = [...tail.matchAll(/"model":"([^"]+)"/g)];
  const last = models[models.length - 1]?.[1];
  if (last) info.model = last;
  return info;
}

const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

const GENERIC_ROLES = new Set(["user", "assistant", "system", "tool"]);

/** Sanitizes a subagent role/type/slug metadata value into a short label (<= 32 chars). Rejects paths and prose. */
export function sanitizeSubagentRole(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (!s || s.length > 64) return undefined;
  if (/[\u0000-\u001f\u007f/\\]/.test(s)) return undefined;
  if (GENERIC_ROLES.has(s.toLowerCase())) return undefined;
  return s.slice(0, 32).trim() || undefined;
}

function sanitizeSubagentModel(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (!s || s === "<synthetic>" || s.length > 64) return undefined;
  if (/[\u0000-\u001f\u007f/\\\s]/.test(s)) return undefined;
  return s;
}

function parseTimestampMs(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return Math.round(v < 1e12 ? v * 1000 : v);
  if (typeof v === "string" && v) {
    const ms = Date.parse(v);
    if (Number.isFinite(ms) && ms > 0) return Math.round(ms);
  }
  return undefined;
}

function extractSubagentRole(o: any, allowRoleKey = false): { explicit?: string; slug?: string } {
  if (!o || typeof o !== "object") return {};
  const explicitKeys = ["subagent_type", "agentType", "subagentType", "agent_type", "agentName", "agent_name", "agentRole"];
  if (allowRoleKey) explicitKeys.push("role");
  let explicit: string | undefined;
  for (const k of explicitKeys) {
    const clean = sanitizeSubagentRole(o[k]);
    if (clean) { explicit = clean; break; }
  }
  const slug = sanitizeSubagentRole(o.slug);
  return { explicit, slug };
}

export interface SubagentSummary {
  role?: string;
  model?: string;
  startedAt?: number;
}

/**
 * Extracts strictly whitelisted metadata (role/type/slug, model, startedAt) from a Claude Code subagent transcript.
 * Never reads or returns prompt text, response text, file paths, or secrets.
 */
export function summarizeClaudeSubagent(head: string, tail: string, meta?: Record<string, unknown>): SubagentSummary {
  let explicitRole: string | undefined;
  let slugRole: string | undefined;
  let model: string | undefined;
  let startedAt: number | undefined;

  if (meta) {
    const mRole = extractSubagentRole(meta, true);
    if (mRole.explicit) explicitRole = mRole.explicit;
    if (mRole.slug) slugRole = mRole.slug;
    const mModel = sanitizeSubagentModel(meta.model);
    if (mModel) model = mModel;
    const mStart = parseTimestampMs(meta.startedAt ?? meta.timestamp);
    if (mStart) startedAt = mStart;
  }

  const headLines = parseLines(head);
  for (const o of headLines) {
    if (!startedAt) {
      const ts = parseTimestampMs(o.timestamp);
      if (ts) startedAt = ts;
    }
    if (!explicitRole || !slugRole) {
      const r = extractSubagentRole(o);
      if (!explicitRole && r.explicit) explicitRole = r.explicit;
      if (!slugRole && r.slug) slugRole = r.slug;
    }
    if (!model) {
      const m = o.type === "assistant" ? sanitizeSubagentModel(o.message?.model) : sanitizeSubagentModel(o.model);
      if (m) model = m;
    }
  }

  const tailLines = parseLines(tail);
  for (let i = tailLines.length - 1; i >= 0; i--) {
    const o = tailLines[i];
    if (!explicitRole || !slugRole) {
      const r = extractSubagentRole(o);
      if (!explicitRole && r.explicit) explicitRole = r.explicit;
      if (!slugRole && r.slug) slugRole = r.slug;
    }
    const m = o.type === "assistant" ? sanitizeSubagentModel(o.message?.model) : sanitizeSubagentModel(o.model);
    if (m) {
      model = m;
      if (explicitRole) break;
    }
  }

  const role = explicitRole ?? slugRole;
  return {
    ...(role ? { role } : {}),
    ...(model ? { model } : {}),
    ...(startedAt ? { startedAt } : {}),
  };
}

function sidechainSubagentsFromTail(tail: string, now: number, seenIds: Set<string>, hints: WaitingHint[]): AiSubagent[] {
  const byId = new Map<string, { role?: string; slug?: string; model?: string; startedAt: number; updatedAt: number }>();
  for (const o of parseLines(tail)) {
    if (o.isSidechain !== true || typeof o.agentId !== "string") continue;
    const rawId = o.agentId.trim();
    if (!rawId || rawId.length > 64 || /[\u0000-\u001f\u007f/\\]/.test(rawId)) continue;
    if (seenIds.has(rawId) || seenIds.has(`agent-${rawId}`)) continue;
    const ts = parseTimestampMs(o.timestamp);
    if (!ts || now - ts >= RECENT_MS) continue;
    const cur = byId.get(rawId) ?? { startedAt: ts, updatedAt: ts };
    if (ts < cur.startedAt) cur.startedAt = ts;
    if (ts > cur.updatedAt) cur.updatedAt = ts;
    const r = extractSubagentRole(o);
    if (!cur.role && r.explicit) cur.role = r.explicit;
    if (!cur.slug && r.slug) cur.slug = r.slug;
    const m = o.type === "assistant" ? sanitizeSubagentModel(o.message?.model) : sanitizeSubagentModel(o.model);
    if (m) cur.model = m;
    byId.set(rawId, cur);
  }
  const out: AiSubagent[] = [];
  for (const [id, info] of byId) {
    const role = info.role ?? info.slug;
    const waiting = isWaiting({ tool: "claude", id }, hints);
    out.push({
      id,
      ...(role ? { role } : {}),
      ...(info.model ? { model: info.model } : {}),
      startedAt: info.startedAt,
      updatedAt: info.updatedAt,
      state: sessionState(info.updatedAt, now, waiting),
    });
  }
  return out;
}

async function claudeSubagents(projectDir: string, sessionStem: string, tail: string, now: number, hints: WaitingHint[]): Promise<AiSubagent[]> {
  const subDir = join(projectDir, sessionStem, "subagents");
  const files: Array<{ file: string; id: string; mtime: number; birthtime: number }> = [];
  for (const name of await readdir(subDir).catch(() => [] as string[])) {
    if (!name.startsWith("agent-") || !name.endsWith(".jsonl")) continue;
    const file = join(subDir, name);
    try {
      const st = await stat(file);
      if (now - st.mtimeMs < RECENT_MS) {
        files.push({ file, id: basename(name, ".jsonl"), mtime: st.mtimeMs, birthtime: st.birthtimeMs });
      }
    } catch {
      // vanished
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);

  const seenIds = new Set<string>();
  const out: AiSubagent[] = [];
  for (const f of files.slice(0, MAX_SUBAGENTS)) {
    seenIds.add(f.id);
    const shortId = f.id.startsWith("agent-") ? f.id.slice(6) : f.id;
    if (shortId) seenIds.add(shortId);
    const metaFile = f.file.slice(0, -6) + ".meta.json";
    const [head, subTail, rawMeta] = await Promise.all([
      headText(f.file, 32 * 1024).catch(() => ""),
      tailText(f.file, 64 * 1024).catch(() => ""),
      readFile(metaFile, "utf8").catch(() => ""),
    ]);
    let meta: Record<string, unknown> | undefined;
    if (rawMeta && rawMeta.length < 16 * 1024) {
      try {
        const parsed = JSON.parse(rawMeta);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) meta = parsed;
      } catch {
        // ignore invalid meta json
      }
    }
    const summary = summarizeClaudeSubagent(head, subTail, meta);
    const updatedAt = Math.round(f.mtime);
    const fallbackStart = f.birthtime > 0 && f.birthtime <= f.mtime ? Math.round(f.birthtime) : updatedAt;
    const startedAt = summary.startedAt && summary.startedAt <= updatedAt + 60_000 ? Math.min(summary.startedAt, updatedAt) : fallbackStart;
    const waiting = isWaiting({ tool: "claude", id: f.id }, hints);
    out.push({
      id: f.id,
      ...(summary.role ? { role: summary.role } : {}),
      ...(summary.model ? { model: summary.model } : {}),
      startedAt,
      updatedAt,
      state: sessionState(f.mtime, now, waiting),
    });
  }

  if (out.length < MAX_SUBAGENTS && tail) {
    const side = sidechainSubagentsFromTail(tail, now, seenIds, hints);
    for (const s of side) out.push(s);
  }

  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out.slice(0, MAX_SUBAGENTS);
}

const isWaiting = (s: { tool: SessionTool; id: string; cwd?: string }, hints: WaitingHint[]) =>
  hints.some((h) => h.source === s.tool && (h.sessionId ? h.sessionId === s.id : !!h.cwd && h.cwd === s.cwd));

async function claudeSessions(dir: string, now: number, hints: WaitingHint[]): Promise<AiSession[]> {
  const root = join(dir, "projects");
  const cands: Array<{ file: string; folder: string; mtime: number }> = [];
  for (const folder of await readdir(root).catch(() => [] as string[])) {
    for (const name of await readdir(join(root, folder)).catch(() => [] as string[])) {
      if (!name.endsWith(".jsonl")) continue;
      try {
        const mtime = (await stat(join(root, folder, name))).mtimeMs;
        if (now - mtime < RECENT_MS) cands.push({ file: join(root, folder, name), folder, mtime });
      } catch {
        // vanished
      }
    }
  }
  cands.sort((a, b) => b.mtime - a.mtime);
  const out: AiSession[] = [];
  for (const c of cands.slice(0, MAX_SESSIONS)) {
    const tail = await tailText(c.file, 128 * 1024).catch(() => "");
    const info = summarizeClaudeTail(tail);
    const stem = basename(c.file, ".jsonl");
    const id = UUID.exec(c.file)?.[1] ?? stem;
    const prompt = isWaiting({ tool: "claude", id, cwd: info.cwd }, hints);
    const subagents = await claudeSubagents(join(root, c.folder), stem, tail, now, hints);
    out.push({
      id,
      tool: "claude",
      project: info.cwd ? projectName(info.cwd) : decodeProjectDir(c.folder),
      ...(info.title ? { title: info.title } : {}),
      ...(info.model ? { model: info.model } : {}),
      state: sessionState(c.mtime, now, prompt || claudeNeedsInput(tail, c.mtime, now)),
      ...(prompt ? { prompt: true as const } : {}),
      updatedAt: Math.round(c.mtime),
      ...(subagents.length ? { subagents } : {}),
    });
  }
  return out;
}

async function codexSessions(dir: string, now: number, hints: WaitingHint[]): Promise<AiSession[]> {
  const root = join(dir, "sessions");
  const cands: Array<{ file: string; mtime: number }> = [];
  const ls = (p: string) => readdir(p).catch(() => [] as string[]);
  // only the newest few day folders can hold files changed in the last 24 h
  let days = 0;
  outer: for (const y of (await ls(root)).sort().reverse()) {
    for (const m of (await ls(join(root, y))).sort().reverse()) {
      for (const d of (await ls(join(root, y, m))).sort().reverse()) {
        for (const n of await ls(join(root, y, m, d))) {
          if (!n.endsWith(".jsonl")) continue;
          try {
            const mtime = (await stat(join(root, y, m, d, n))).mtimeMs;
            if (now - mtime < RECENT_MS) cands.push({ file: join(root, y, m, d, n), mtime });
          } catch {
            // vanished
          }
        }
        if (++days >= 3) break outer;
      }
    }
  }
  cands.sort((a, b) => b.mtime - a.mtime);
  const out: AiSession[] = [];
  for (const c of cands.slice(0, MAX_SESSIONS)) {
    const [head, tail] = await Promise.all([headText(c.file).catch(() => ""), tailText(c.file, 128 * 1024).catch(() => "")]);
    const info = summarizeCodex(head, tail);
    const id = UUID.exec(c.file)?.[1] ?? basename(c.file, ".jsonl");
    const prompt = isWaiting({ tool: "codex", id, cwd: info.cwd }, hints);
    out.push({
      id,
      tool: "codex",
      project: info.cwd ? projectName(info.cwd) : "codex",
      ...(info.model ? { model: info.model } : {}),
      state: sessionState(c.mtime, now, prompt || codexNeedsInput(tail, c.mtime, now)),
      ...(prompt ? { prompt: true as const } : {}),
      updatedAt: Math.round(c.mtime),
    });
  }
  return out;
}

export interface SessionDirs {
  claude?: string;
  codex?: string;
}

/** Claude Code and Codex sessions touched in the last 24 h, newest first, at most 12. */
export async function listSessions(hints: WaitingHint[] = [], now = Date.now(), dirs: SessionDirs = {}): Promise<AiSession[]> {
  const [a, b] = await Promise.all([
    claudeSessions(dirs.claude ?? claudeDir(), now, hints).catch(() => []),
    codexSessions(dirs.codex ?? codexDir(), now, hints).catch(() => []),
  ]);
  return [...a, ...b].sort((x, y) => y.updatedAt - x.updatedAt).slice(0, MAX_SESSIONS);
}
