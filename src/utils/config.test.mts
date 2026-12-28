import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("shell variables take priority over later and then earlier --env files", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "resideo-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = join(dir, "base.env");
  const second = join(dir, "local.env");
  writeFileSync(first, "LOG_LEVEL=5\nENV=base\nBASE_ONLY=yes\n");
  writeFileSync(second, "LOG_LEVEL=6\nENV=local\nOPTIONAL=value\n");

  // Load config in a clean process, before the test runner's Datadog preload.
  const output = execFileSync(process.execPath, [
    "--input-type=module",
    "--eval",
    `import { config } from "./src/utils/config.mts";
     process.stdout.write(JSON.stringify([
       config.LOG_LEVEL, config.ENV, process.env.BASE_ONLY, process.env.OPTIONAL
     ]));`,
    "--", "resideo", "--env", first, "--env", second,
  ], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, LOG_LEVEL: "7", OPTIONAL: "" },
  });

  assert.deepEqual(JSON.parse(output), ["7", "local", "yes", ""]);
});
