import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("shell environment wins over env files", () => {
  const directory = mkdtempSync(join(tmpdir(), "resideo-config-"));
  const envFile = join(directory, ".env");
  const script = join(directory, "check.mts");
  writeFileSync(envFile, "LOG_LEVEL=6\n");
  writeFileSync(
    script,
    `import { config } from ${JSON.stringify(pathToFileURL(join(process.cwd(), "src/utils/config.mts")).href)};\nprocess.stdout.write(config.LOG_LEVEL ?? "undefined");\n`,
  );

  const result = spawnSync(
    process.execPath,
    ["--import", "./src/utils/Datadog.mts", script, "--env", envFile],
    { env: { ...process.env, DD_API_KEY: "test", LOG_LEVEL: "7" }, encoding: "utf8" },
  );

  rmSync(directory, { recursive: true, force: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "7");
});
