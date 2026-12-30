// bun 1.3.x on macOS 27 emits a compiled binary with a malformed signature slot, and the kernel SIGKILLs it on launch
// (exit 137). Strip it and sign again. No-op elsewhere.
//
// Which identity (so Accessibility grants survive updates: the designated requirement is the same for every build):
//   ci     MACOS_SIGN_P12 (base64 .p12) + MACOS_SIGN_P12_PASSWORD: a temporary keychain is made, used and deleted
//   named  APPLE_SIGNING_IDENTITY: an identity of the user's own keychains, e.g. "Developer ID Application: Name (TEAMID)" (a release
//          build on the owner's Mac)
//   local  ~/.config/nookdeck-signing/signing.keychain-db (NOOKDECK_SIGN_DIR overrides): unlocked with its password file
//   adhoc  otherwise, with a loud log line. A tag build (NOOKDECK_REQUIRE_CI_SIGNING=1) refuses to fall back.
// A Developer ID identity (ci or named) also gets what notarization asks for: the hardened runtime and a secure timestamp. The agent
// then needs scripts/macos/agent.entitlements: without allow-jit + allow-unsigned-executable-memory a Bun program runs without its
// JIT and is killed at the first bun:ffi call, and without automation.apple-events macOS refuses its Apple events. A self-signed identity gets neither.
// The agent also gets its Info.plist here (the texts of macOS's privacy prompts), between unsigning and signing.
// Nothing from the signing folder is ever printed; the keychain is never added to the user's search list.
import { existsSync } from "node:fs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { agentInfoPlist, embedInfoPlist, isMacho64, packageVersion } from "./embed-info-plist";

export const IDENTIFIER = "dev.nookdeck.agent";
export const ENTITLEMENTS = join(import.meta.dir, "macos/agent.entitlements");
export type SignMode = "ci" | "named" | "local" | "adhoc";
export interface Identity { hash: string; name: string }

export function signDir(env: Record<string, string | undefined> = process.env): string {
  return env.NOOKDECK_SIGN_DIR ?? join(homedir(), ".config", "nookdeck-signing");
}

/** Pure: which mode to use. */
export function chooseMode(env: Record<string, string | undefined>, exists: (p: string) => boolean = existsSync): SignMode {
  if (env.MACOS_SIGN_P12) return "ci";
  if (env.APPLE_SIGNING_IDENTITY) return "named";
  if (exists(join(signDir(env), "signing.keychain-db"))) return "local";
  return "adhoc";
}

/** Throws when a release build would ship with less than the CI identity. */
export function checkRequired(mode: SignMode, env: Record<string, string | undefined>): void {
  if (env.NOOKDECK_REQUIRE_CI_SIGNING === "1" && mode !== "ci") {
    throw new Error(`this build must be signed with the CI identity, but the mode is "${mode}" (is the MACOS_SIGN_P12 secret set for this step?)`);
  }
}

/** The identities in `security find-identity` output, Developer ID Application first (a .p12 can hold more than one). */
export function parseIdentities(out: string): Identity[] {
  const all = [...out.matchAll(/\b([0-9A-F]{40}) "([^"]*)"/g)].map((m) => ({ hash: m[1]!, name: m[2]! }));
  const unique = all.filter((x, i) => all.findIndex((y) => y.hash === x.hash) === i);
  return [...unique.filter(isDeveloperId), ...unique.filter((x) => !isDeveloperId(x))];
}

export const isDeveloperId = (id: Identity): boolean => id.name.startsWith("Developer ID Application:");

/** Pure: the codesign call. The hardened runtime and entitlements are for programs, not for a disk image. */
export function codesignArgv(o: { file: string; id: Identity; identifier?: string; keychain?: string }): string[] {
  const argv = ["codesign", "--force", "-s", o.id.hash];
  if (o.identifier) argv.push("-i", o.identifier);
  if (o.keychain) argv.push("--keychain", o.keychain);
  if (isDeveloperId(o.id)) {
    argv.push("--timestamp");
    if (!o.file.endsWith(".dmg")) argv.push("--options", "runtime");
    if (o.identifier === IDENTIFIER) argv.push("--entitlements", ENTITLEMENTS);
  }
  return [...argv, o.file];
}

export function sh(argv: string[], secrets: string[] = []): string {
  const p = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
  const out = `${p.stdout.toString()}${p.stderr.toString()}`.trim();
  if (p.exitCode !== 0) {
    let msg = `${argv[0]} ${argv[1] ?? ""}: ${out}`;
    for (const s of secrets) if (s) msg = msg.split(s).join("***");
    throw new Error(msg.slice(0, 400));
  }
  return out;
}

function addInfoPlist(file: string): void {
  const program = readFileSync(file);
  if (!isMacho64(program)) return console.warn(`${file} is not a thin Mach-O program: no Info.plist added`);
  writeFileSync(file, embedInfoPlist(program, Buffer.from(agentInfoPlist(IDENTIFIER, packageVersion())))); // in place: the mode stays
}

/** Runs `use` with the identity of the ci or named mode; the ci keychain exists only during the call. */
function withIdentity<T>(mode: "ci" | "named", env: Record<string, string | undefined>, use: (id: Identity, keychain?: string) => T): T {
  if (mode === "named") {
    const want = env.APPLE_SIGNING_IDENTITY!;
    const id = parseIdentities(sh(["security", "find-identity", "-v", "-p", "codesigning"])).find((x) => x.hash === want || x.name === want);
    if (!id) throw new Error("APPLE_SIGNING_IDENTITY names no valid code-signing identity in the keychains");
    return use(id);
  }
  const work = mkdtempSync(join(tmpdir(), "nookdeck-sign-"));
  const kc = join(work, "build.keychain-db");
  const pw = randomBytes(18).toString("hex");
  const p12Pass = env.MACOS_SIGN_P12_PASSWORD ?? "";
  // codesign on the CI runner only finds an identity in a keychain that is on the user search list, even with
  // --keychain. The runner is thrown away after the job; the list is restored anyway.
  const listed = Bun.spawnSync(["security", "list-keychains", "-d", "user"], { stdout: "pipe" }).stdout.toString()
    .split("\n").map((l) => l.trim().replace(/^"|"$/g, "")).filter(Boolean);
  try {
    writeFileSync(join(work, "id.p12"), Buffer.from(env.MACOS_SIGN_P12!, "base64"), { mode: 0o600 });
    sh(["security", "create-keychain", "-p", pw, kc], [pw]);
    sh(["security", "set-keychain-settings", "-lut", "3600", kc]);
    sh(["security", "unlock-keychain", "-p", pw, kc], [pw]);
    sh(["security", "import", join(work, "id.p12"), "-k", kc, "-P", p12Pass, "-T", "/usr/bin/codesign"], [pw, p12Pass]);
    sh(["security", "set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", pw, kc], [pw]);
    sh(["security", "list-keychains", "-d", "user", "-s", kc, ...listed]);
    const id = parseIdentities(sh(["security", "find-identity", "-p", "codesigning", kc]))[0];
    if (!id) throw new Error("the imported .p12 has no signing identity");
    return use(id, kc);
  } finally {
    if (listed.length) Bun.spawnSync(["security", "list-keychains", "-d", "user", "-s", ...listed]);
    Bun.spawnSync(["security", "delete-keychain", kc]);
    rmSync(work, { recursive: true, force: true });
  }
}

/** `identifier`: the code-signing identifier (the agent's dev.nookdeck.agent, or dev.nookdeck.app for the menu bar app bundle). */
export function signMacos(file: string, env: Record<string, string | undefined> = process.env, identifier: string = IDENTIFIER): SignMode {
  const mode = chooseMode(env);
  checkRequired(mode, env);
  try { sh(["codesign", "--remove-signature", file]); } catch { /* an unsigned bundle has nothing to remove */ }
  if (identifier === IDENTIFIER) addInfoPlist(file);
  if (mode === "adhoc") {
    sh(["codesign", "--force", "-s", "-", file]);
    console.warn(`signed ${file} AD-HOC: no signing identity found. Accessibility resets on every update. Set MACOS_SIGN_P12 (CI) or create ${signDir(env)}.`);
  } else if (mode === "local") {
    const dir = signDir(env);
    const kc = join(dir, "signing.keychain-db");
    const pw = readFileSync(join(dir, "keychain-password.txt"), "utf8").trim();
    const hash = readFileSync(join(dir, "sha1.txt"), "utf8").trim();
    sh(["security", "unlock-keychain", "-p", pw, kc], [pw]);
    sh(["codesign", "--force", "-s", hash, "-i", identifier, "--keychain", kc, file], [pw]);
    console.log(`signed ${file} with the local identity ${hash.slice(0, 8)}...`);
  } else {
    withIdentity(mode, env, (id, keychain) => {
      sh(codesignArgv({ file, id, identifier, keychain }));
      console.log(`signed ${file} with the ${mode} identity ${id.hash.slice(0, 8)}...${isDeveloperId(id) ? " (Developer ID, hardened runtime)" : ""}`);
    });
  }
  const dr = Bun.spawnSync(["codesign", "-d", "-r-", file], { stdout: "pipe", stderr: "pipe" });
  console.log(`mode: ${mode}\n${`${dr.stdout.toString()}${dr.stderr.toString()}`.split("\n").filter((l) => l.startsWith("designated")).join("\n")}`);
  return mode;
}

/** Signs a disk image, with a Developer ID only (any other signature on it means nothing to Gatekeeper). False when it was left unsigned. */
export function signDmg(file: string, env: Record<string, string | undefined> = process.env): boolean {
  const mode = chooseMode(env);
  if (mode !== "ci" && mode !== "named") return false;
  return withIdentity(mode, env, (id, keychain) => {
    if (!isDeveloperId(id)) return false;
    sh(codesignArgv({ file, id, keychain }));
    console.log(`signed ${file} with the Developer ID`);
    return true;
  });
}

if (import.meta.main && process.platform === "darwin") {
  const file = process.argv[2] ?? "dist/nookdeck";
  try { signMacos(file); } catch (e: any) { console.error(`sign-macos: ${e?.message ?? e}`); process.exit(1); }
}
