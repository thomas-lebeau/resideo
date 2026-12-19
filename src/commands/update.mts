import readline from "node:readline/promises";
import { execFileSync } from "node:child_process";

import { config } from "../utils/config.mts";
import { getLatestVersion } from "../utils/getLatestVersion.mts";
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
  runCommand?: (command: string) => void;
};

/**
 * Runs the installer from the release tag rather than `main`, so the script
 * matches the release being installed. `tag` must be validated by
 * `getLatestVersion()`, as it is interpolated into a shell command.
 */
export function getUpdateCommand(
  tag: string,
  options: UpdateCommandOptions = {}
): string {
  const { yes = false, isRoot = false } = options;
  const runner = isRoot ? "bash" : "sudo bash";
  const scriptArgs = yes ? " -s -- --yes" : "";

  return `curl -fsSL https://raw.githubusercontent.com/thomas-lebeau/resideo/${tag}/scripts/install.sh | ${runner}${scriptArgs}`;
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

function runShellCommand(command: string): void {
  execFileSync("bash", ["-o", "pipefail", "-c", command], {
    stdio: "inherit",
  });
}

export async function update(options: UpdateOptions = {}) {
  const {
    yes = false,
    currentVersion = config.PACKAGE_VERSION,
    isRoot = process.getuid?.() === 0,
    fetchLatestVersion = getLatestVersion,
    confirm = promptQuestion,
    runCommand = runShellCommand,
  } = options;

  const latestVersion = await fetchLatestVersion();
  if (semver.gte(currentVersion, latestVersion)) {
    logger.info(`You are already on the latest version (v${currentVersion})`);
    return;
  }

  const updateCommand = getUpdateCommand(latestVersion, { yes, isRoot });

  if (!yes) {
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

  runCommand(updateCommand);
}
