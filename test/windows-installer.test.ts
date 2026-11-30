import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const iss = readFileSync(new URL("../apps/desktop/installer/nookdeck.iss", import.meta.url), "utf8");

describe("nookdeck.iss: the uninstaller", () => {
  test("an update replaces the uninstall log, so the uninstaller runs this version's [Code]", () => {
    // appended logs keep the first install's code: 0.7.4 still failed on 0.7.1's "Unknown constant userprofile"
    expect(iss).toMatch(/^UninstallLogMode=overwrite$/m);
  });

  test("uses only constants Inno Setup knows", () => {
    expect(iss).not.toMatch(/\{userprofile\}/i);
  });
});
