import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { notaryAuth } from "../scripts/notarize-macos";
import { ENTITLEMENTS, IDENTIFIER, chooseMode, checkRequired, codesignArgv, parseIdentities, signDir } from "../scripts/sign-macos";

// Pure mode selection only: these tests never sign anything and never touch a keychain.
describe("sign-macos mode", () => {
  const has = (...paths: string[]) => (p: string) => paths.includes(p);
  test("CI secret wins, then the local keychain, then ad hoc", () => {
    const env = { NOOKDECK_SIGN_DIR: "/s" };
    const kc = join("/s", "signing.keychain-db"); // the script joins with the OS separator
    expect(chooseMode({ ...env, MACOS_SIGN_P12: "AAAA" }, has(kc))).toBe("ci");
    expect(chooseMode({ ...env, MACOS_SIGN_P12: "AAAA", APPLE_SIGNING_IDENTITY: "Developer ID Application: X (T)" }, has(kc))).toBe("ci");
    expect(chooseMode({ ...env, APPLE_SIGNING_IDENTITY: "Developer ID Application: X (T)" }, has(kc))).toBe("named");
    expect(chooseMode(env, has(kc))).toBe("local");
    expect(chooseMode(env, has())).toBe("adhoc");
    expect(chooseMode({ ...env, MACOS_SIGN_P12: "" }, has())).toBe("adhoc");
  });
  test("NOOKDECK_SIGN_DIR overrides the default folder", () => {
    expect(signDir({ NOOKDECK_SIGN_DIR: "/x" })).toBe("/x");
    expect(signDir({})).toContain(join(".config", "nookdeck-signing"));
  });
  test("a tag build refuses anything but the CI identity", () => {
    const req = { NOOKDECK_REQUIRE_CI_SIGNING: "1" };
    expect(() => checkRequired("adhoc", req)).toThrow("CI identity");
    expect(() => checkRequired("local", req)).toThrow("CI identity");
    expect(() => checkRequired("ci", req)).not.toThrow();
    expect(() => checkRequired("adhoc", {})).not.toThrow();
  });
});

describe("Developer ID", () => {
  const A = "A".repeat(40), B = "B".repeat(40);
  const own = { hash: A, name: "Nookdeck Release" }, dev = { hash: B, name: "Developer ID Application: Someone (ABCDE12345)" };

  test("the Developer ID identity is picked from a .p12 with several; a self-signed one is still found", () => {
    const out = `  1) ${A} "Apple Development: x@y.z (Q)"\n  2) ${B} "${dev.name}"\n     2 identities found\n  1) ${B} "${dev.name}"\n`;
    expect(parseIdentities(out).map((x) => x.hash)).toEqual([B, A]);
    expect(parseIdentities(`  1) ${A} "Nookdeck Release" (CSSMERR_TP_NOT_TRUSTED)`)).toEqual([own]);
    expect(parseIdentities("     0 identities found")).toEqual([]);
  });
  test("the agent gets the hardened runtime, a timestamp and its entitlements; the app no entitlements; a dmg only a timestamp", () => {
    const agent = codesignArgv({ file: "nookdeck", id: dev, identifier: IDENTIFIER, keychain: "k" });
    expect(agent).toEqual(["codesign", "--force", "-s", B, "-i", IDENTIFIER, "--keychain", "k", "--timestamp", "--options", "runtime", "--entitlements", ENTITLEMENTS, "nookdeck"]);
    expect(codesignArgv({ file: "Nookdeck.app", id: dev, identifier: "dev.nookdeck.app" })).toEqual(["codesign", "--force", "-s", B, "-i", "dev.nookdeck.app", "--timestamp", "--options", "runtime", "Nookdeck.app"]);
    expect(codesignArgv({ file: "Nookdeck.dmg", id: dev })).toEqual(["codesign", "--force", "-s", B, "--timestamp", "Nookdeck.dmg"]);
  });
  test("a self-signed identity signs as before", () => {
    expect(codesignArgv({ file: "nookdeck", id: own, identifier: IDENTIFIER, keychain: "k" })).toEqual(["codesign", "--force", "-s", A, "-i", IDENTIFIER, "--keychain", "k", "nookdeck"]);
  });
  test("the entitlements a Bun program needs under the hardened runtime", () => {
    const x = readFileSync(ENTITLEMENTS, "utf8");
    for (const k of ["cs.allow-jit", "cs.allow-unsigned-executable-memory", "automation.apple-events"]) expect(x).toContain(`<key>com.apple.security.${k}</key><true/>`);
  });
  test("notarization credentials: a profile, all three secrets, or none; half a set is an error", () => {
    const all = { APPLE_ID: "a@b.c", APPLE_TEAM_ID: "T", APPLE_APP_PASSWORD: "p" };
    expect(notaryAuth({ NOTARY_PROFILE: "n", ...all })).toEqual(["--keychain-profile", "n"]);
    expect(notaryAuth(all)).toEqual(["--apple-id", "a@b.c", "--team-id", "T", "--password", "p"]);
    expect(notaryAuth({ APPLE_ID: "", APPLE_TEAM_ID: "", APPLE_APP_PASSWORD: "" })).toBeNull(); // GitHub gives an unset secret as ""
    expect(() => notaryAuth({ ...all, APPLE_APP_PASSWORD: "" })).toThrow("APPLE_APP_PASSWORD not set");
  });
});
