import readline from "node:readline/promises";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { config } from "../utils/config.mts";
import { getLatestVersion } from "../utils/getLatestVersion.mts";
import { HTTP_TIMEOUT } from "../shared/timeout.mts";
import semver from "semver";
import logger from "../utils/Loggers.mts";

export type UpdateCommandOptions = {
  yes?: boolean;
  isRoot?: boolean;
};

export type UpdateOptions = {
  yes?: boolean;
  currentVersion?: string;
  isRoot?: boolean;
  fetchLatestVersion?: () => Promise<string>;
  confirm?: (question: string) => Promise<string>;
  runInstaller?: (
    tag: string,
    options: UpdateCommandOptions
  ) => Promise<void> | void;
};

export function getInstallerUrl(tag: string): string {
  return `https://raw.githubusercontent.com/thomas-lebeau/resideo/${tag}/scripts/install.sh`;
}

/**
 * Runs the installer from the release tag rather than `main`, so the script
 * matches the release being installed. `tag` must be validated by
 * `getLatestVersion()`.
 */
export function getUpdateCommand(
  tag: string,
  options: UpdateCommandOptions = {}
): string {
  const { yes = false, isRoot = false } = options;
  const runner = isRoot ? "bash" : "sudo bash";
  const scriptArgs = yes ? " -s -- --yes" : "";

  return `curl -fsSL ${getInstallerUrl(tag)} | ${runner}${scriptArgs}`;
}

async function promptQuestion(question: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

export type RunInstallerOptions = UpdateCommandOptions & {
  execFile?: (file: string, args: string[]) => void;
};

export async function runDefaultInstaller(
  tag: string,
  options: RunInstallerOptions = {}
): Promise<void> {
  const {
    yes = false,
    isRoot = false,
    execFile = (file, args) => execFileSync(file, args, { stdio: "inherit" }),
  } = options;
  const response = await fetch(getInstallerUrl(tag), {
    signal: AbortSignal.timeout(HTTP_TIMEOUT),
  });

  if (!response.ok) {
    throw new Error(
      `Could not download installer for ${tag}: HTTP ${response.status} ${response.statusText}`.trim()
    );
  }

  const script = await response.text();
  if (!script.trim()) {
    throw new Error(`Downloaded empty installer script for ${tag}`);
  }

  const tempDir = mkdtempSync(join(tmpdir(), "raspberry-home-monitor-update-"));
  const scriptPath = join(tempDir, "install.sh");

  try {
    writeFileSync(scriptPath, script, { mode: 0o700 });
    const scriptArgs = yes ? [scriptPath, "--yes"] : [scriptPath];

    if (isRoot) {
      execFile("bash", scriptArgs);
    } else {
      execFile("sudo", ["bash", ...scriptArgs]);
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export async function update(options: UpdateOptions = {}) {
  const {
    yes = false,
    currentVersion = config.PACKAGE_VERSION,
    isRoot = process.getuid?.() === 0,
    fetchLatestVersion = getLatestVersion,
    confirm = promptQuestion,
    runInstaller = runDefaultInstaller,
  } = options;

  const latestVersion = await fetchLatestVersion();
  if (semver.gte(currentVersion, latestVersion)) {
    logger.info(`You are already on the latest version (v${currentVersion})`);
    return;
  }

  const commandOptions = { yes, isRoot };

  if (!yes) {
    const updateCommand = getUpdateCommand(latestVersion, commandOptions);

    logger.info(`
New version available: ${latestVersion}

To update the application, run the following command:
${updateCommand}

`);

    const answer = await confirm("Are you sure you want to update? (Y/n) ");

    const normalizedAnswer = answer.trim().toLowerCase();
    if (
      normalizedAnswer !== "" &&
      normalizedAnswer !== "y" &&
      normalizedAnswer !== "yes"
    ) {
      logger.info("Update cancelled");
      return;
    }
  } else {
    logger.info(`Updating from v${currentVersion} to ${latestVersion}...`);
  }

  await runInstaller(latestVersion, commandOptions);
}
