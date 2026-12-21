import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MEDIA_ARTWORK_FITS, validateLayout } from "../src/config";
import { friendlyPlayerName, macSeekScript, parseControl } from "../src/media";
import { nowPlayingApp } from "../src/mediaremote";
import { createLinux, linuxSeekCommand } from "../src/platform/linux";
import { friendlyAppName } from "../src/platform/win32";
import { NP_SKIP_VOL_W, NP_SKIP_W, npShowSkip } from "../web/deck/src/now-playing-utils";

describe("Now Playing enhancements: friendly player names", () => {
  test("friendlyPlayerName maps browsers and YouTube Music consistently", () => {
    expect(friendlyPlayerName("vivaldi")).toBe("Vivaldi");
    expect(friendlyPlayerName("vivaldi-stable.instance123")).toBe("Vivaldi");
    expect(friendlyPlayerName("opera")).toBe("Opera");
    expect(friendlyPlayerName("opera-gx")).toBe("Opera");
    expect(friendlyPlayerName("zen")).toBe("Zen");
    expect(friendlyPlayerName("zen-browser")).toBe("Zen");
    expect(friendlyPlayerName("arc")).toBe("Arc");
    expect(friendlyPlayerName("safari")).toBe("Safari");
    expect(friendlyPlayerName("chrome")).toBe("Chrome");
    expect(friendlyPlayerName("google-chrome-stable")).toBe("Chrome");
    expect(friendlyPlayerName("brave-browser")).toBe("Brave");
    expect(friendlyPlayerName("microsoft-edge")).toBe("Edge");
    expect(friendlyPlayerName("firefox-esr")).toBe("Firefox");
    expect(friendlyPlayerName("youtube-music")).toBe("YouTube Music");
    expect(friendlyPlayerName("yt-music")).toBe("YouTube Music");
  });

  test("macOS nowPlayingApp resolves Vivaldi, Opera, Zen, Arc, Safari, Chrome, Brave, Edge, Firefox", () => {
    expect(nowPlayingApp("com.vivaldi.Vivaldi")).toBe("Vivaldi");
    expect(nowPlayingApp("com.operasoftware.Opera")).toBe("Opera");
    expect(nowPlayingApp("com.operasoftware.OperaGX")).toBe("Opera");
    expect(nowPlayingApp("app.zen-browser.zen")).toBe("Zen");
    expect(nowPlayingApp("company.thebrowser.Browser")).toBe("Arc");
    expect(nowPlayingApp("com.apple.Safari")).toBe("Safari");
    expect(nowPlayingApp("com.google.Chrome")).toBe("Chrome");
    expect(nowPlayingApp("com.brave.Browser")).toBe("Brave");
    expect(nowPlayingApp("com.microsoft.edgemac")).toBe("Edge");
    expect(nowPlayingApp("org.mozilla.firefox")).toBe("Firefox");
  });

  test("Windows friendlyAppName resolves common browsers", () => {
    expect(friendlyAppName("msedge.exe")).toBe("Edge");
    expect(friendlyAppName("vivaldi.exe")).toBe("Vivaldi");
    expect(friendlyAppName("opera.exe")).toBe("Opera");
    expect(friendlyAppName("brave.exe")).toBe("Brave");
    expect(friendlyAppName("firefox.exe")).toBe("Firefox");
    expect(friendlyAppName("zen.exe")).toBe("Zen");
    expect(friendlyAppName("arc.exe")).toBe("Arc");
  });
});

describe("Now Playing enhancements: MediaOptions validation", () => {
  const page = (media: unknown) => ({
    version: 1,
    pages: [{ id: "p", name: "P", columns: 4, rows: 2, items: [{ id: "np", kind: "widget", widget: "nowplaying", w: 4, h: 2, media }] }],
  });
  const item = (media: unknown) => (validateLayout(page(media)).pages[0]!.items[0] as any).media;

  test("artworkFit accepts contain, strips default cover, and rejects unknown values", () => {
    expect(MEDIA_ARTWORK_FITS).toEqual(["cover", "contain"]);
    expect(item({ artwork: "square", artworkFit: "contain" })).toEqual({ artwork: "square", artworkFit: "contain" });
    expect(item({ artworkFit: "contain" })).toEqual({ artworkFit: "contain" });
    expect(item({ artworkFit: "cover" })).toBeUndefined();
    expect(item({ artwork: "square", artworkFit: "cover" })).toEqual({ artwork: "square" });
    expect(() => validateLayout(page({ artworkFit: "stretch" }))).toThrow("media.artworkFit must be one of cover, contain");
  });

  test("showSkip keeps false, strips default true, and rejects non-booleans", () => {
    expect(item({ showSkip: false })).toEqual({ showSkip: false });
    expect(item({ showSkip: true })).toBeUndefined();
    expect(item({ artwork: "square", artworkFit: "contain", showSkip: false })).toEqual({ artwork: "square", artworkFit: "contain", showSkip: false });
    expect(() => validateLayout(page({ showSkip: "no" }))).toThrow("media.showSkip must be true or false");
  });
});

describe("Now Playing enhancements: seek commands and scripts", () => {
  test("parseControl validates seek delta bounds", () => {
    expect(parseControl({ type: "media", command: "seek", delta: -10 })).toEqual({ kind: "media", command: "seek", delta: -10 });
    expect(parseControl({ type: "media", command: "seek", delta: 30 })).toEqual({ kind: "media", command: "seek", delta: 30 });
    expect("error" in parseControl({ type: "media", command: "seek", delta: 0 })).toBe(true);
    expect("error" in parseControl({ type: "media", command: "seek", delta: 301 })).toBe(true);
    expect("error" in parseControl({ type: "media", command: "seek", delta: -301 })).toBe(true);
    expect("error" in parseControl({ type: "media", command: "seek", delta: "30" })).toBe(true);
  });

  test("linuxSeekCommand formats playerctl position relative offset", () => {
    expect(linuxSeekCommand(30)).toEqual(["playerctl", "position", "30+"]);
    expect(linuxSeekCommand(-10)).toEqual(["playerctl", "position", "10-"]);
    expect(linuxSeekCommand(15.5)).toEqual(["playerctl", "position", "15.5+"]);
  });

  test("createLinux seekMedia invokes playerctl when installed and is a safe no-op otherwise", async () => {
    const calls: string[][] = [];
    const p1 = createLinux("linux", (bin) => (bin === "playerctl" ? "/usr/bin/playerctl" : null), {}, {
      run: async (argv) => { calls.push(argv); return ""; },
    });
    await p1.seekMedia!(-10);
    await p1.seekMedia!(30);
    expect(calls).toEqual([["playerctl", "position", "10-"], ["playerctl", "position", "30+"]]);

    const calls2: string[][] = [];
    const p2 = createLinux("linux", () => null, {}, {
      run: async (argv) => { calls2.push(argv); return ""; },
    });
    await p2.seekMedia!(30);
    expect(calls2).toEqual([]);
  });

  test("macSeekScript targets only the named running player and clamps position >= 0", () => {
    const back = macSeekScript("Spotify", -10);
    expect(back).toContain('if application "Spotify" is running then');
    expect(back).toContain("set p to (player position) + (-10)");
    expect(back).toContain("if p < 0 then set p to 0");
    expect(back).toContain("set player position to p");
    expect(back).not.toContain('application "Music"');

    const fwd = macSeekScript("Music", 30);
    expect(fwd).toContain('if application "Music" is running then');
    expect(fwd).toContain("set p to (player position) + (30)");
    expect(macSeekScript("Music", 0)).toBe("");
  });
});

describe("Now Playing enhancements: deck skip visibility, swipe guard, and Safari 12 safety", () => {
  test("npShowSkip requires finite duration, showSkip !== false, tall/large layout, and enough width", () => {
    expect(npShowSkip({ variant: "tall", rowW: NP_SKIP_W, hasVolBtn: false, duration: 180 })).toBe(true);
    expect(npShowSkip({ variant: "large", rowW: NP_SKIP_VOL_W, hasVolBtn: true, duration: 180 })).toBe(true);
    expect(npShowSkip({ variant: "large", rowW: NP_SKIP_VOL_W - 1, hasVolBtn: true, duration: 180 })).toBe(false);
    expect(npShowSkip({ variant: "tall", rowW: 320, hasVolBtn: false, duration: 0 })).toBe(false);
    expect(npShowSkip({ variant: "tall", rowW: 320, hasVolBtn: false, duration: 180, showSkip: false })).toBe(false);
    expect(npShowSkip({ variant: "tall", rowW: 320, hasVolBtn: false, duration: 180, xs: true })).toBe(false);
    expect(npShowSkip({ variant: "compact", rowW: 400, hasVolBtn: false, duration: 180 })).toBe(false);
  });

  test("now-playing.tsx marks interactive progress/volume controls with data-no-swipe and stays Safari 12 safe", () => {
    const tsx = readFileSync(join(import.meta.dir, "../web/deck/src/now-playing.tsx"), "utf8");
    expect(tsx).toContain('data-no-swipe="1"');
    expect(tsx).toContain("pd-npc--contain");
    expect(tsx).not.toContain("?.");
    expect(tsx).not.toContain("??");
    expect(tsx).not.toContain("matchAll");
    expect(tsx).not.toContain("\u2014");
  });
});
