import { describe, expect, test } from "bun:test";
import { validateLayout } from "../src/config";
import {
  advancePhase,
  createTimerState,
  dayKeyOf,
  ditherProgressBar,
  formatTimerMMSS,
  last7Days,
  parseStoredHistory,
  parseStoredTimerState,
  pauseTimer,
  recordFocusMinutes,
  remainingMs,
  resetTimer,
  selectPreset,
  startTimer,
  syncTimerOptions,
  tickTimer,
  timerProgress,
} from "../web/deck/src/timer-logic";

describe("timer-logic countdown and pause/resume without drift", () => {
  test("tracks exact wall-clock remaining ms and formats MM:SS", () => {
    const t0 = 1_700_000_000_000;
    const s0 = createTimerState({ mode: "pomodoro", workMin: 25 }, t0);
    expect(s0.phase).toBe("work");
    expect(s0.status).toBe("idle");
    expect(remainingMs(s0, t0)).toBe(25 * 60_000);
    expect(formatTimerMMSS(remainingMs(s0, t0)).text).toBe("25:00");

    const s1 = startTimer(s0, t0);
    expect(s1.status).toBe("running");
    expect(s1.deadline).toBe(t0 + 25 * 60_000);

    // After 1 ms, ceil(seconds) shows 25:00 -> Wait: 1_499_999 ms -> ceil = 1500 s = 25:00; after 1000 ms -> 24:59
    expect(remainingMs(s1, t0 + 1000)).toBe(25 * 60_000 - 1000);
    expect(formatTimerMMSS(remainingMs(s1, t0 + 1000)).text).toBe("24:59");
    expect(remainingMs(s1, t0 + 12 * 60_000 + 34_500)).toBe(12 * 60_000 + 25_500);
    expect(formatTimerMMSS(remainingMs(s1, t0 + 12 * 60_000 + 34_500)).text).toBe("12:26");
    expect(timerProgress(s1, t0 + 12.5 * 60_000)).toBeCloseTo(0.5, 5);
  });

  test("pause and resume preserve exact remaining milliseconds without drift", () => {
    const t0 = 1_700_000_000_000;
    let s = createTimerState({ workMin: 10 }, t0);
    s = startTimer(s, t0);

    // Run for 3 min 15.250 s
    const tPause = t0 + 195_250;
    s = pauseTimer(s, tPause);
    expect(s.status).toBe("paused");
    expect(s.deadline).toBeNull();
    expect(remainingMs(s, tPause)).toBe(600_000 - 195_250);

    // Stay paused for 2 hours (simulating Safari sleep / background throttling)
    const tResume = tPause + 2 * 3_600_000;
    expect(remainingMs(s, tResume)).toBe(404_750);

    s = startTimer(s, tResume);
    expect(s.status).toBe("running");
    expect(s.deadline).toBe(tResume + 404_750);
    expect(remainingMs(s, tResume + 4_750)).toBe(400_000);
  });

  test("reset restores current phase duration to idle", () => {
    const t0 = 1_700_000_000_000;
    const opts = { workMin: 20, breakMin: 5 };
    let s = startTimer(createTimerState(opts, t0), t0);
    s = pauseTimer(s, t0 + 60_000);
    s = resetTimer(s, opts);
    expect(s.status).toBe("idle");
    expect(s.deadline).toBeNull();
    expect(remainingMs(s, t0 + 120_000)).toBe(20 * 60_000);
  });
});

describe("Pomodoro phase transitions and waitForTap", () => {
  test("cycles work -> break -> ... -> longBreak -> work after 4 work sessions", () => {
    const opts = { mode: "pomodoro" as const, workMin: 25, breakMin: 5, longBreakMin: 15, waitForTap: true };
    let now = 1_700_000_000_000;
    let s = createTimerState(opts, now);

    // Sessions 1, 2, 3 -> short break
    for (let i = 1; i <= 3; i++) {
      expect(s.phase).toBe("work");
      s = startTimer(s, now);
      now += 25 * 60_000;
      const doneWork = tickTimer(s, opts, now);
      expect(doneWork.completedPhase).toBe("work");
      expect(doneWork.focusMinutesAdded).toBe(25);
      expect(doneWork.state.phase).toBe("break");
      expect(doneWork.state.status).toBe("ready");
      expect(doneWork.state.deadline).toBeNull();
      expect(doneWork.state.completedSessions).toBe(i);
      expect(doneWork.state.durationMs).toBe(5 * 60_000);

      // Start break and complete it
      s = startTimer(doneWork.state, now + 5000);
      now += 5000 + 5 * 60_000;
      const doneBreak = tickTimer(s, opts, now);
      expect(doneBreak.completedPhase).toBe("break");
      expect(doneBreak.focusMinutesAdded).toBeUndefined();
      expect(doneBreak.state.phase).toBe("work");
      expect(doneBreak.state.status).toBe("ready");
      s = doneBreak.state;
    }

    // Session 4 -> longBreak
    expect(s.phase).toBe("work");
    s = startTimer(s, now);
    now += 25 * 60_000;
    const done4 = tickTimer(s, opts, now);
    expect(done4.completedPhase).toBe("work");
    expect(done4.focusMinutesAdded).toBe(25);
    expect(done4.state.phase).toBe("longBreak");
    expect(done4.state.durationMs).toBe(15 * 60_000);
    expect(done4.state.completedSessions).toBe(4);
    expect(done4.state.status).toBe("ready");

    // Completing longBreak returns to work
    const sLong = startTimer(done4.state, now);
    now += 15 * 60_000;
    const doneLong = tickTimer(sLong, opts, now);
    expect(doneLong.completedPhase).toBe("break");
    expect(doneLong.state.phase).toBe("work");
    expect(doneLong.state.status).toBe("ready");
  });

  test("waitForTap: false auto-starts the next phase immediately", () => {
    const opts = { mode: "pomodoro" as const, workMin: 25, breakMin: 5, waitForTap: false };
    const t0 = 1_700_000_000_000;
    const running = startTimer(createTimerState(opts, t0), t0);
    const tEnd = t0 + 25 * 60_000;

    // Before deadline: no completion
    const mid = tickTimer(running, opts, tEnd - 1);
    expect(mid.completedPhase).toBeUndefined();
    expect(mid.state).toBe(running);

    // At deadline: transitions to break AND auto-starts running
    const res = tickTimer(running, opts, tEnd);
    expect(res.completedPhase).toBe("work");
    expect(res.focusMinutesAdded).toBe(25);
    expect(res.state.phase).toBe("break");
    expect(res.state.status).toBe("running");
    expect(res.state.deadline).toBe(tEnd + 5 * 60_000);
  });

  test("advancePhase manually skips to next phase in ready state", () => {
    const opts = { workMin: 25, breakMin: 5, longBreakMin: 15 };
    let s = createTimerState(opts);
    s = advancePhase(s, opts);
    expect(s.phase).toBe("break");
    expect(s.status).toBe("ready");
    s = advancePhase(s, opts);
    expect(s.phase).toBe("work");
    expect(s.status).toBe("ready");
  });
});

describe("Quick Timer preset selection and completion", () => {
  test("selects preset, counts down, and finishes with completedPhase: quick", () => {
    const opts = { mode: "quick" as const, presets: [3, 10, 30] };
    const t0 = 1_700_000_000_000;
    let s = createTimerState(opts, t0);
    expect(s.mode).toBe("quick");
    expect(s.phase).toBe("quick");
    expect(s.quickMin).toBe(3);
    expect(s.durationMs).toBe(3 * 60_000);

    s = selectPreset(s, 10, t0);
    expect(s.quickMin).toBe(10);
    expect(s.durationMs).toBe(10 * 60_000);
    expect(s.status).toBe("idle");

    s = startTimer(s, t0);
    const done = tickTimer(s, opts, t0 + 10 * 60_000);
    expect(done.completedPhase).toBe("quick");
    expect(done.focusMinutesAdded).toBeUndefined();
    expect(done.state.status).toBe("ready");
    expect(done.state.remainingMs).toBe(10 * 60_000);
  });

  test("syncTimerOptions and parseStoredTimerState handle mode and option changes", () => {
    const s = createTimerState({ mode: "pomodoro", workMin: 25 });
    const updated = syncTimerOptions(s, { mode: "pomodoro", workMin: 50 });
    expect(updated.durationMs).toBe(50 * 60_000);
    expect(updated.remainingMs).toBe(50 * 60_000);

    const switched = syncTimerOptions(updated, { mode: "quick", presets: [7, 14] });
    expect(switched.mode).toBe("quick");
    expect(switched.quickMin).toBe(7);

    const bad = parseStoredTimerState("corrupt", { workMin: 30 });
    expect(bad.durationMs).toBe(30 * 60_000);
  });
});

describe("7-day focus history aggregation and pruning", () => {
  test("aggregates focus minutes by day, orders last 7 days, and prunes > 14 days old", () => {
    const todayTs = new Date(2026, 11, 22, 12, 0, 0).getTime(); // 2026-12-22 local
    const todayKey = dayKeyOf(todayTs);
    expect(todayKey).toBe("2026-12-22");

    let hist = parseStoredHistory({
      "2026-12-01": 90, // 21 days old -> should be pruned
      "2026-12-07": 45, // 15 days old -> should be pruned
      "2026-12-08": 30, // 14 days old -> kept (within 14-day retention)
      "2026-12-16": 25, // 6 days ago -> first of 7-day window
      "2026-12-20": 50,
    });

    hist = recordFocusMinutes(hist, "2026-12-22", 25);
    hist = recordFocusMinutes(hist, "2026-12-22", 25);

    expect(hist["2026-12-01"]).toBeUndefined();
    expect(hist["2026-12-07"]).toBeUndefined();
    expect(hist["2026-12-08"]).toBe(30);
    expect(hist["2026-12-22"]).toBe(50);

    const days = last7Days(hist, todayTs);
    expect(days).toEqual([
      { day: "2026-12-16", minutes: 25 },
      { day: "2026-12-17", minutes: 0 },
      { day: "2026-12-18", minutes: 0 },
      { day: "2026-12-19", minutes: 0 },
      { day: "2026-12-20", minutes: 50 },
      { day: "2026-12-21", minutes: 0 },
      { day: "2026-12-22", minutes: 50 },
    ]);
  });
});

describe("ditherProgressBar", () => {
  test("renders matching length chars and kinds across 0%, 50%, 100%", () => {
    const empty = ditherProgressBar(20, 0, 0);
    expect(empty.chars.length).toBe(20);
    expect(empty.kinds).toBe("0".repeat(20));

    const half = ditherProgressBar(20, 0.5, 1);
    expect(half.chars.length).toBe(20);
    expect(half.kinds.length).toBe(20);
    expect(half.kinds.includes("1")).toBe(true);
    expect(half.kinds.includes("0")).toBe(true);

    const full = ditherProgressBar(20, 1, 2);
    expect(full.chars.length).toBe(20);
    expect(full.kinds).toBe("1".repeat(20));
  });
});

describe("validateLayout for widget: timer", () => {
  const baseLayout = (item: Record<string, unknown>) => ({
    version: 1,
    pages: [{ id: "main", name: "Main", columns: 4, rows: 2, items: [item] }],
  });

  test("accepts timer widget with default and full valid options", () => {
    const minimal = validateLayout(baseLayout({ id: "t1", kind: "widget", widget: "timer", w: 2, h: 2 }));
    const it0 = minimal.pages[0]!.items[0]!;
    expect(it0.kind).toBe("widget");
    if (it0.kind === "widget") {
      expect(it0.widget).toBe("timer");
      expect(it0.timer).toBeUndefined();
    }

    const full = validateLayout(
      baseLayout({
        id: "t2",
        kind: "widget",
        widget: "timer",
        w: 2,
        h: 2,
        timer: {
          mode: "quick",
          style: "dither",
          workMin: 50,
          breakMin: 10,
          longBreakMin: 30,
          presets: [5, 15, 25, 15],
          waitForTap: false,
          sound: "birds",
          showHistory: false,
          label: "Deep Work",
        },
      }),
    );
    const it1 = full.pages[0]!.items[0]!;
    if (it1.kind === "widget") {
      expect(it1.timer).toEqual({
        mode: "quick",
        style: "dither",
        workMin: 50,
        breakMin: 10,
        longBreakMin: 30,
        presets: [5, 15, 25],
        waitForTap: false,
        sound: "birds",
        showHistory: false,
        label: "Deep Work",
      });
    }
  });

  test("rejects invalid timer options", () => {
    expect(() => validateLayout(baseLayout({ id: "t", kind: "widget", widget: "timer", timer: { mode: "stopwatch" } }))).toThrow();
    expect(() => validateLayout(baseLayout({ id: "t", kind: "widget", widget: "timer", timer: { style: "neon" } }))).toThrow();
    expect(() => validateLayout(baseLayout({ id: "t", kind: "widget", widget: "timer", timer: { workMin: 0 } }))).toThrow();
    expect(() => validateLayout(baseLayout({ id: "t", kind: "widget", widget: "timer", timer: { workMin: 121 } }))).toThrow();
    expect(() => validateLayout(baseLayout({ id: "t", kind: "widget", widget: "timer", timer: { breakMin: 61 } }))).toThrow();
    expect(() => validateLayout(baseLayout({ id: "t", kind: "widget", widget: "timer", timer: { longBreakMin: 0 } }))).toThrow();
    expect(() => validateLayout(baseLayout({ id: "t", kind: "widget", widget: "timer", timer: { presets: [] } }))).toThrow();
    expect(() => validateLayout(baseLayout({ id: "t", kind: "widget", widget: "timer", timer: { presets: [1, 2, 3, 4, 5] } }))).toThrow();
    expect(() => validateLayout(baseLayout({ id: "t", kind: "widget", widget: "timer", timer: { presets: [181] } }))).toThrow();
    expect(() => validateLayout(baseLayout({ id: "t", kind: "widget", widget: "timer", timer: { sound: "gong" } }))).toThrow();
    expect(() => validateLayout(baseLayout({ id: "t", kind: "widget", widget: "timer", timer: { waitForTap: "yes" } }))).toThrow();
    expect(() => validateLayout(baseLayout({ id: "t", kind: "widget", widget: "timer", timer: { showHistory: 1 } }))).toThrow();
  });
});
