#!/usr/bin/env node

import "source-map-support/register.js";

import datadog from "./utils/Datadog.mts";
import aftershow from "./utils/Aftershow.mts";
import logger from "./utils/Loggers.mts";
import homekit from "./utils/HomeKit.mts";

import { args } from "./utils/args.mts";
import { help } from "./commands/help.mts";
import { version } from "./commands/version.mts";
import { update } from "./commands/update.mts";
import { listPlugins } from "./commands/list-plugins.mts";
import { forEachPlugin, getUnknownPluginSlugs } from "./utils/plugins.mts";
import type { AbstractPlugin } from "./shared/AbstractPlugin.mts";

const ONE_MINUTE = 60_000 as const;
const FLUSH_TIMEOUT = 5_000 as const;

async function flushIntegrations(): Promise<void> {
  await Promise.all([
    datadog.flush(),
    aftershow.flush().catch((error) => logger.error(error)),
  ]);
}

async function main(): Promise<void> {
  let isShuttingDown = false;
  let count = 0;

  async function collectAndSendData() {
    count++;

    await forEachPlugin(async (plugin) => {
      const Plugin = plugin.constructor as typeof AbstractPlugin;

      if (count % Plugin.interval !== 0) {
        return;
      }

      const data = await plugin.run();

      if (data) {
        datadog.send(Plugin.slug, data);
        homekit.update(Plugin.slug, data);

        try {
          aftershow.send(Plugin.slug, data);
          plugin.commit();
        } catch (error) {
          logger.error(
            error instanceof Error ? error : new Error(String(error))
          );
        }
      }
    });

    await flushIntegrations();
  }

  async function shutdown() {
    // Prevent multiple shutdowns
    if (isShuttingDown) {
      return;
    }

    isShuttingDown = true;
    clearTimeout(timeout);

    await forEachPlugin(async (plugin) => plugin.stop());
    await homekit.stop();
    await flushIntegrations();

    logger.info("Shutting down...");

    process.exit(0);
  }

  if (args.values.help) {
    return help();
  }

  if (args.values["list-plugins"]) {
    return listPlugins();
  }

  if (args.values.version) {
    return version();
  }

  if (args.values.update) {
    return await update({ yes: args.values.yes });
  }

  const unknownPluginSlugs = getUnknownPluginSlugs();

  if (unknownPluginSlugs.length > 0) {
    logger.warn(
      `Unknown plugin(s): ${unknownPluginSlugs.join(", ")}, run with --list-plugins to see available plugins`
    );
  }

  if (args.values.setup) {
    return await forEachPlugin(async (plugin) => plugin.setup());
  }

  if (args.values["clear-store"]) {
    return await forEachPlugin(async (plugin) => plugin.clearStore());
  }

  datadog.assertCanSend();

  // HomeKit is optional: keep sending data to Datadog if it can't start
  await homekit.start().catch((error) => logger.error(error));

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  await collectAndSendData();

  const timeout = setInterval(
    () => collectAndSendData().catch((error) => logger.error(error)),
    ONE_MINUTE
  );

  // This promise never resolves, keeping the process alive
  await new Promise(() => {});
}

main().catch(async (error) => {
  logger.error(error);

  try {
    // Best effort: don't let a stalled request delay the exit
    await Promise.race([
      Promise.all([
        datadog.flush(),
        aftershow.flush().catch((flushError) => logger.error(flushError)),
      ]),
      new Promise((resolve) => setTimeout(resolve, FLUSH_TIMEOUT)),
    ]);
  } finally {
    process.exit(1);
  }
});
