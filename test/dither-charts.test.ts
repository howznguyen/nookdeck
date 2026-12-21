import { describe, expect, test } from "bun:test";
import { BAYER8, areaCellDensity, barCellDensity, dialDotAngles, ditherGradientSpec } from "../web/deck/src/dither-charts-logic";
import { LOOK, setPalette } from "../web/deck/src/theme";

describe("Knowns UI Dither chart math (web/deck/src/dither-charts.tsx)", () => {
  test("BAYER8 has 64 unique normalised thresholds in (0, 1)", () => {
    expect(BAYER8.length).toBe(64);
    const seen = new Set<number>();
    for (let i = 0; i < BAYER8.length; i++) {
      expect(BAYER8[i]!).toBeGreaterThan(0);
      expect(BAYER8[i]!).toBeLessThan(1);
      seen.add(BAYER8[i]!);
    }
    expect(seen.size).toBe(64);
  });

  test("barCellDensity and areaCellDensity taper monotonically from dense crest to sparse base", () => {
    expect(barCellDensity(0, 0)).toBeGreaterThan(barCellDensity(0.5, 0));
    expect(barCellDensity(0.5, 0)).toBeGreaterThan(barCellDensity(1, 0));

    expect(areaCellDensity(0, 0)).toBeGreaterThan(areaCellDensity(0.5, 0));
    expect(areaCellDensity(0.5, 0)).toBeGreaterThan(areaCellDensity(1, 0));
    expect(areaCellDensity(1, 0)).toBeCloseTo(0.03, 5);
  });

  test("dialDotAngles clears the 4 cardinal crosshair positions", () => {
    const dots = dialDotAngles(72, 0.115);
    expect(dots.length).toBeGreaterThan(50);
    expect(dots.length).toBeLessThan(72);
    const cardinals = [0, Math.PI / 2, Math.PI, Math.PI * 1.5];
    for (const a of dots) {
      for (const c of cardinals) {
        const diff = Math.abs(a - c);
        expect(Math.min(diff, Math.PI * 2 - diff)).toBeGreaterThanOrEqual(0.115);
      }
    }
  });

  test("ditherGradientSpec wraps safely for any index", () => {
    expect(ditherGradientSpec(0)).toEqual(ditherGradientSpec(6));
    expect(ditherGradientSpec(-1).dense).toBeGreaterThan(0.5);
  });

  test("setPalette toggles LOOK.dither for dev.nookdeck.dither pack and resets otherwise", () => {
    setPalette({ mode: "light", source: { pack: "dev.nookdeck.dither@1.0.0", variant: "paper" } });
    expect(LOOK.dither).toBe(true);
    expect(LOOK.mode).toBe("light");
    expect(LOOK.variant).toBe("paper");

    setPalette({ mode: "dark", source: { pack: "dev.nookdeck.nookdeck@1.0.0", variant: "dark" } });
    expect(LOOK.dither).toBe(false);
    expect(LOOK.mode).toBe("dark");
  });
});
