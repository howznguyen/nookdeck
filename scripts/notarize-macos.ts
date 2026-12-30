// Notarizes programs, apps and disk images signed with a Developer ID, and staples the ticket where the format can carry one.
//
//   bun scripts/notarize-macos.ts <file>...        one submission; .app and .dmg are stapled, a bare program cannot be
//
// Credentials (nothing of them is ever printed):
//   CI     APPLE_ID + APPLE_TEAM_ID + APPLE_APP_PASSWORD (an app-specific password)
//   local  NOTARY_PROFILE: a keychain profile made with `xcrun notarytool store-credentials`
// Without credentials, or when a file is not signed with a Developer ID, it does nothing but say so (dry runs, dev builds). A
// submission that Apple does not accept is an error, with Apple's log.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { sh } from "./sign-macos";

type Env = Record<string, string | undefined>;

/** Pure: the notarytool credential arguments, or null without any. Half a set of secrets is a mistake, not a dry run. */
export function notaryAuth(env: Env): string[] | null {
  if (env.NOTARY_PROFILE) return ["--keychain-profile", env.NOTARY_PROFILE];
  const names = ["APPLE_ID", "APPLE_TEAM_ID", "APPLE_APP_PASSWORD"] as const;
  const missing = names.filter((n) => !env[n]);
  if (missing.length === names.length) return null;
  if (missing.length) throw new Error(`notarization needs ${names.join(", ")}: ${missing.join(", ")} not set`);
  return ["--apple-id", env.APPLE_ID!, "--team-id", env.APPLE_TEAM_ID!, "--password", env.APPLE_APP_PASSWORD!];
}

function skip(why: string): boolean {
  console.warn(`${process.env.GITHUB_ACTIONS ? "::warning::" : ""}not notarized: ${why}`);
  return false;
}

/** One submission for all files. True when Apple accepted it. */
export function notarize(files: string[], env: Env = process.env): boolean {
  const auth = notaryAuth(env);
  if (!auth) return skip("no notarization credentials (APPLE_ID, APPLE_TEAM_ID, APPLE_APP_PASSWORD)");
  for (const f of files) if (!/^Authority=Developer ID Application:/m.test(sh(["codesign", "-dvv", f]))) return skip(`${basename(f)} is not signed with a Developer ID`);

  const secrets = env.NOTARY_PROFILE ? [] : [env.APPLE_APP_PASSWORD!, env.APPLE_ID!];
  const work = mkdtempSync(join(tmpdir(), "nookdeck-notarize-"));
  try {
    let upload = files[0]!;
    if (files.length > 1 || !upload.endsWith(".dmg")) { // notarytool takes a zip, a dmg or a pkg
      const dir = join(work, "files");
      mkdirSync(dir);
      for (const f of files) sh(["ditto", f, join(dir, basename(f))]);
      upload = join(work, "upload.zip");
      sh(["ditto", "-c", "-k", dir, upload]);
    }
    console.log(`notarizing ${files.map((f) => basename(f)).join(", ")} ...`);
    // --wait exits 0 for a rejected submission too: the status is in the JSON
    const p = Bun.spawnSync(["xcrun", "notarytool", "submit", upload, ...auth, "--wait", "--timeout", "30m", "--output-format", "json"], { stdout: "pipe", stderr: "pipe" });
    let r: { id?: string; status?: string } = {};
    try { r = JSON.parse(p.stdout.toString()); } catch { /* reported below */ }
    if (r.status !== "Accepted") {
      let why = `${p.stdout.toString()}${p.stderr.toString()}`.trim();
      if (r.id) { try { why += `\n${sh(["xcrun", "notarytool", "log", r.id, ...auth], secrets)}`; } catch { /* no log yet */ } }
      for (const s of secrets) why = why.split(s).join("***");
      throw new Error(`notarization failed (${r.status ?? `exit ${p.exitCode}`}): ${why.slice(0, 4000)}`);
    }
    console.log(`notarized (${r.id})`);
  } finally { rmSync(work, { recursive: true, force: true }); }

  for (const f of files) if (/\.(app|dmg)$/.test(f)) { sh(["xcrun", "stapler", "staple", f]); sh(["xcrun", "stapler", "validate", f]); console.log(`stapled ${basename(f)}`); }
  return true;
}

if (import.meta.main) {
  const files = process.argv.slice(2);
  if (process.platform !== "darwin" || !files.length) { console.error("usage (macOS): bun scripts/notarize-macos.ts <file>..."); process.exit(1); }
  try { notarize(files); } catch (e: any) { console.error(`notarize-macos: ${e?.message ?? e}`); process.exit(1); }
}
