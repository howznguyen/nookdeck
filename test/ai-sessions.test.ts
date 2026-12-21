import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSessions, MAX_SUBAGENTS, RECENT_MS, sanitizeSubagentRole, summarizeClaudeSubagent } from "../src/ai/sessions";
import { fitSessionRows, formatSubagentElapsed, visibleSubagents } from "../web/deck/src/ai-logic";
import type { AiSession, AiSubagent } from "../web/deck/src/types";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

const writeJsonl = (file: string, lines: unknown[], mtimeMs: number) => {
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const t = mtimeMs / 1000;
  utimesSync(file, t, t);
};

describe("Claude Code subagents in listSessions", () => {
  test("detects subagent transcript with metadata and never leaks prompt or response text", async () => {
    const claude = tmp("nd-sub-cl-");
    const codex = tmp("nd-sub-cx-");
    const now = Date.now();
    const sid = "11111111-2222-4333-8444-555555555555";
    const projDir = join(claude, "projects", "-Users-dev-nookdeck");
    const subDir = join(projDir, sid, "subagents");
    mkdirSync(subDir, { recursive: true });

    const parentMtime = now - 5_000;
    writeJsonl(
      join(projDir, `${sid}.jsonl`),
      [
        { type: "user", cwd: "/Users/dev/nookdeck", message: { role: "user", content: "TOP_SECRET_PROMPT_DO_NOT_LEAK" } },
        { type: "assistant", cwd: "/Users/dev/nookdeck", message: { model: "claude-opus-4-6", content: [{ type: "text", text: "TOP_SECRET_REPLY_DO_NOT_LEAK" }] } },
      ],
      parentMtime,
    );

    const subStarted = now - 42_000;
    const subUpdated = now - 4_000;
    writeJsonl(
      join(subDir, "agent-1.jsonl"),
      [
        {
          type: "user",
          isSidechain: true,
          subagent_type: "Explore",
          timestamp: new Date(subStarted).toISOString(),
          cwd: "/Users/dev/secret-path/nookdeck",
          message: { role: "user", content: "TOP_SECRET_PROMPT_DO_NOT_LEAK" },
        },
        {
          type: "assistant",
          isSidechain: true,
          timestamp: new Date(subUpdated).toISOString(),
          message: {
            role: "assistant",
            model: "claude-haiku-4-5",
            content: [{ type: "text", text: "ANOTHER_SECRET_RESPONSE" }],
          },
        },
      ],
      subUpdated,
    );

    const sessions = await listSessions([], now, { claude, codex });
    expect(sessions.length).toBe(1);
    const s = sessions[0]!;
    expect(s.id).toBe(sid);
    expect(s.project).toBe("nookdeck");
    expect(s.subagents).toBeDefined();
    expect(s.subagents!.length).toBe(1);

    const sub = s.subagents![0]!;
    expect(sub.id).toBe("agent-1");
    expect(sub.role).toBe("Explore");
    expect(sub.model).toBe("claude-haiku-4-5");
    expect(sub.state).toBe("working");
    expect(sub.startedAt).toBe(subStarted);
    expect(Math.abs(sub.updatedAt - subUpdated)).toBeLessThan(1000);

    const serialized = JSON.stringify(sessions);
    expect(serialized).not.toContain("TOP_SECRET_PROMPT_DO_NOT_LEAK");
    expect(serialized).not.toContain("TOP_SECRET_REPLY_DO_NOT_LEAK");
    expect(serialized).not.toContain("ANOTHER_SECRET_RESPONSE");
    expect(serialized).not.toContain("secret-path");
  });

  test("caps subagents at MAX_SUBAGENTS sorted newest first, skips stale, supports meta.json and slug fallback", async () => {
    const claude = tmp("nd-sub-cap-");
    const codex = tmp("nd-sub-cap-cx-");
    const now = Date.now();
    const sid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const projDir = join(claude, "projects", "-w-app");
    const subDir = join(projDir, sid, "subagents");
    mkdirSync(subDir, { recursive: true });

    writeJsonl(join(projDir, `${sid}.jsonl`), [{ type: "assistant", cwd: "/w/app", message: { model: "claude-sonnet-4-5" } }], now - 2_000);

    // 8 recent subagents + 1 stale subagent older than RECENT_MS
    for (let i = 1; i <= 8; i++) {
      const mtime = now - i * 30_000;
      const lines = i === 1
        ? [{ type: "assistant", slug: "tidy-otter", timestamp: new Date(mtime - 10_000).toISOString(), message: { model: "claude-sonnet-4-5" } }]
        : i === 2
          ? [{ type: "assistant", timestamp: new Date(mtime - 10_000).toISOString(), message: { model: "claude-haiku-4-5" } }]
          : [{ type: "assistant", agentType: `Worker-${i}`, timestamp: new Date(mtime - 10_000).toISOString(), message: { model: "claude-haiku-4-5" } }];
      writeJsonl(join(subDir, `agent-${i}.jsonl`), lines, mtime);
      if (i === 2) {
        writeFileSync(join(subDir, "agent-2.meta.json"), JSON.stringify({ agentType: "CodeReviewer" }));
      }
    }
    writeJsonl(
      join(subDir, "agent-old.jsonl"),
      [{ type: "assistant", subagent_type: "Ancient" }],
      now - RECENT_MS - 60_000,
    );

    const sessions = await listSessions([], now, { claude, codex });
    const subs = sessions[0]!.subagents!;
    expect(subs.length).toBe(MAX_SUBAGENTS);
    expect(subs.map((x) => x.id)).toEqual(["agent-1", "agent-2", "agent-3", "agent-4", "agent-5", "agent-6"]);
    expect(subs[0]!.role).toBe("tidy-otter");
    expect(subs[1]!.role).toBe("CodeReviewer");
    expect(subs[2]!.role).toBe("Worker-3");
    expect(subs[0]!.state).toBe("idle"); // 30s > WORKING_MS
  });

  test("detects inline sidechain subagent records as fallback without leaking content", async () => {
    const claude = tmp("nd-sub-side-");
    const codex = tmp("nd-sub-side-cx-");
    const now = Date.now();
    const sid = "22222222-2222-4222-8222-222222222222";
    const projDir = join(claude, "projects", "-w-side");
    mkdirSync(projDir, { recursive: true });

    const start = now - 15_000;
    const end = now - 3_000;
    writeJsonl(
      join(projDir, `${sid}.jsonl`),
      [
        { type: "assistant", cwd: "/w/side", message: { model: "claude-opus-4-6" } },
        {
          type: "user",
          isSidechain: true,
          agentId: "a99",
          subagent_type: "Plan",
          timestamp: new Date(start).toISOString(),
          message: { role: "user", content: "SIDECHAIN_SECRET_TEXT" },
        },
        {
          type: "assistant",
          isSidechain: true,
          agentId: "a99",
          timestamp: new Date(end).toISOString(),
          message: { role: "assistant", model: "claude-sonnet-4-5", content: [{ type: "text", text: "SIDECHAIN_REPLY" }] },
        },
      ],
      end,
    );

    const sessions = await listSessions([], now, { claude, codex });
    const subs = sessions[0]!.subagents!;
    expect(subs.length).toBe(1);
    expect(subs[0]).toEqual({
      id: "a99",
      role: "Plan",
      model: "claude-sonnet-4-5",
      startedAt: start,
      updatedAt: end,
      state: "working",
    });
    expect(JSON.stringify(sessions)).not.toContain("SIDECHAIN_SECRET_TEXT");
    expect(JSON.stringify(sessions)).not.toContain("SIDECHAIN_REPLY");
  });

  test("sanitizeSubagentRole rejects paths, generic roles, control chars, and overly long strings", () => {
    expect(sanitizeSubagentRole("Explore")).toBe("Explore");
    expect(sanitizeSubagentRole("general-purpose")).toBe("general-purpose");
    expect(sanitizeSubagentRole("a".repeat(40))).toBe("a".repeat(32));
    expect(sanitizeSubagentRole("a".repeat(80))).toBeUndefined();
    expect(sanitizeSubagentRole("/Users/me/secret")).toBeUndefined();
    expect(sanitizeSubagentRole("C:\\secret\\path")).toBeUndefined();
    expect(sanitizeSubagentRole("user")).toBeUndefined();
    expect(sanitizeSubagentRole("assistant")).toBeUndefined();
    expect(sanitizeSubagentRole("line1\nline2")).toBeUndefined();
  });

  test("summarizeClaudeSubagent prioritizes explicit subagent_type over slug", () => {
    const head = JSON.stringify({ slug: "sleepy-fox", subagent_type: "Explore", timestamp: "2026-12-22T01:00:00.000Z" });
    const tail = JSON.stringify({ type: "assistant", message: { model: "claude-haiku-4-5" } });
    expect(summarizeClaudeSubagent(head, tail)).toEqual({
      role: "Explore",
      model: "claude-haiku-4-5",
      startedAt: Date.parse("2026-12-22T01:00:00.000Z"),
    });
  });
});

describe("deck ai-logic subagent and list helpers", () => {
  test("formatSubagentElapsed formats compact durations", () => {
    expect(formatSubagentElapsed(0)).toBe("0s");
    expect(formatSubagentElapsed(42)).toBe("42s");
    expect(formatSubagentElapsed(84)).toBe("1m 24s");
    expect(formatSubagentElapsed(120)).toBe("2m");
    expect(formatSubagentElapsed(740)).toBe("12m");
    expect(formatSubagentElapsed(3665)).toBe("1h 1m");
  });

  test("visibleSubagents prioritizes working then waiting then idle and reports overflow", () => {
    const subs: AiSubagent[] = [
      { id: "a1", role: "OldIdle", startedAt: 1000, updatedAt: 5000, state: "idle" },
      { id: "a2", role: "Waiter", startedAt: 2000, updatedAt: 4000, state: "waiting" },
      { id: "a3", role: "Explore", startedAt: 3000, updatedAt: 6000, state: "working" },
      { id: "a4", role: "Worker", startedAt: 3500, updatedAt: 7000, state: "working" },
    ];
    const v = visibleSubagents(subs, 2);
    expect(v.activeCount).toBe(3);
    expect(v.overflow).toBe(2);
    expect(v.items.map((x) => x.id)).toEqual(["a4", "a3"]);
  });

  test("fitSessionRows accounts for nested subagent strip height", () => {
    const mk = (id: string, subs?: AiSubagent[]): AiSession => ({
      id,
      tool: "claude",
      project: id,
      state: "working",
      updatedAt: 1000,
      ...(subs ? { subagents: subs } : {}),
    });
    const list = [
      mk("s1", [{ id: "a1", role: "Explore", startedAt: 500, updatedAt: 1000, state: "working" }]),
      mk("s2"),
      mk("s3"),
    ];
    // availH = 120, baseRowH = 38, subRowH = 22, gap = 0 -> s1 (60) + s2 (38) = 98 <= 120; s3 would be 136 > 120
    expect(fitSessionRows(list, 120, 38, 22, 0, true).map((s) => s.id)).toEqual(["s1", "s2"]);
    // with showSubagents = false: 3 * 38 = 114 <= 120 -> all 3 fit
    expect(fitSessionRows(list, 120, 38, 22, 0, false).map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
  });
});
