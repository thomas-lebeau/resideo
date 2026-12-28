// @ts-check
import process from "node:process";
import { build } from "esbuild";
import { execSync } from "child_process";
import packageJson from "../package.json" with { type: "json" };
import { parseArgs } from "util";

const args = parseArgs({
  args: process.argv.slice(2),
  strict: true,
  options: {
    dev: {
      type: "boolean",
      default: false,
    },
  },
});

const versionSuffix = args.values.dev ? "-dev" : "";
const gitCommitSha = execSync("git rev-parse HEAD", {
  encoding: "utf8",
}).trim();
const gitRepositoryUrl = execSync("git config --get remote.origin.url", {
  encoding: "utf8",
})
  .trim()
  .replace(/^https?:\/\/(.*)$/g, "git@$1.git");

await build({
  entryPoints: ["src/main.mts"],
  outfile: `bin/${packageJson.name}`,
  bundle: true,
  sourcemap: "inline",
  platform: "node",
  // The bundle targets an older Node than `engines` (which is for running the
  // .mts sources): the armv7/arm64 releases are built in a `node:18-buster`
  // container and must run on Node 18. Keep this script runnable on Node 18 too.
  target: "node18",
  external: [
    // Native modules must be external (can't be bundled)
    "@abandonware/noble",
    "@abandonware/bluetooth-hci-socket",
    "ws", // Required by @abandonware/noble
    "node-dht-sensor",
    // Large, and only needed by the Matter plugins: loaded lazily at runtime
    "@matter/main",
    "@matter/main/*",
    "@project-chip/matter.js",
  ],
  banner: {
    js: `
globalThis.PACKAGE_VERSION = "${packageJson.version}${versionSuffix}";
globalThis.PACKAGE_NAME = "${packageJson.name}";
globalThis.GIT_COMMIT_SHA = "${gitCommitSha}";
globalThis.GIT_REPOSITORY_URL = "${gitRepositoryUrl}";
  `,
  },
});
