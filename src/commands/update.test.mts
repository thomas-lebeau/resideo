import { afterEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";

import { getInstallerUrl, getUpdateCommand, update } from "./update.mts";

describe("getInstallerUrl", () => {
  test("pins the installer script to the release tag", () => {
    assert.equal(
      getInstallerUrl("v3.2.3"),
      "https://raw.githubusercontent.com/thomas-lebeau/resideo/v3.2.3/scripts/install.sh"
    );
  });
});

describe("getUpdateCommand", () => {
  test("runs the installer from the release tag with sudo by default", () => {
    assert.equal(
      getUpdateCommand("v3.2.3"),
      "curl -fsSL https://raw.githubusercontent.com/thomas-lebeau/resideo/v3.2.3/scripts/install.sh | sudo bash"
    );
  });

  test("passes --yes to the installer when yes is true", () => {
    assert.equal(
      getUpdateCommand("v3.2.3", { yes: true }),
      "curl -fsSL https://raw.githubusercontent.com/thomas-lebeau/resideo/v3.2.3/scripts/install.sh | sudo bash -s -- --yes"
    );
  });

  test("omits sudo when already running as root", () => {
    assert.equal(
      getUpdateCommand("v3.2.3", { isRoot: true }),
      "curl -fsSL https://raw.githubusercontent.com/thomas-lebeau/resideo/v3.2.3/scripts/install.sh | bash"
    );
    assert.equal(
      getUpdateCommand("v3.2.3", { yes: true, isRoot: true }),
      "curl -fsSL https://raw.githubusercontent.com/thomas-lebeau/resideo/v3.2.3/scripts/install.sh | bash -s -- --yes"
    );
  });
});

describe("update", () => {
  afterEach(() => mock.restoreAll());

  test("does nothing when already on the latest version", async () => {
    mock.method(console, "info", () => {});

    const confirm = mock.fn(async () => "y");
    const runInstaller = mock.fn();

    await update({
      currentVersion: "4.1.0",
      fetchLatestVersion: async () => "v4.1.0",
      confirm,
      runInstaller,
    });

    assert.equal(confirm.mock.callCount(), 0);
    assert.equal(runInstaller.mock.callCount(), 0);
  });

  test("skips confirmation and runs installer non-interactively with --yes", async () => {
    mock.method(console, "info", () => {});

    const confirm = mock.fn(async () => "n");
    const runInstaller = mock.fn();

    await update({
      yes: true,
      isRoot: true,
      currentVersion: "4.1.0",
      fetchLatestVersion: async () => "v4.2.0",
      confirm,
      runInstaller,
    });

    assert.equal(confirm.mock.callCount(), 0);
    assert.equal(runInstaller.mock.callCount(), 1);
    assert.deepEqual(runInstaller.mock.calls[0].arguments, [
      "v4.2.0",
      { yes: true, isRoot: true },
    ]);
  });

  test("prompts and runs installer interactively when confirmed", async () => {
    mock.method(console, "info", () => {});

    const confirm = mock.fn(async () => "");
    const runInstaller = mock.fn();

    await update({
      yes: false,
      isRoot: false,
      currentVersion: "4.1.0",
      fetchLatestVersion: async () => "v4.2.0",
      confirm,
      runInstaller,
    });

    assert.equal(confirm.mock.callCount(), 1);
    assert.equal(runInstaller.mock.callCount(), 1);
    assert.deepEqual(runInstaller.mock.calls[0].arguments, [
      "v4.2.0",
      { yes: false, isRoot: false },
    ]);
  });

  test("cancels when interactive confirmation is declined", async () => {
    mock.method(console, "info", () => {});

    const confirm = mock.fn(async () => "n");
    const runInstaller = mock.fn();

    await update({
      yes: false,
      isRoot: false,
      currentVersion: "4.1.0",
      fetchLatestVersion: async () => "v4.2.0",
      confirm,
      runInstaller,
    });

    assert.equal(confirm.mock.callCount(), 1);
    assert.equal(runInstaller.mock.callCount(), 0);
  });

  test("propagates errors when the installer fails", async () => {
    mock.method(console, "info", () => {});

    await assert.rejects(
      update({
        yes: true,
        isRoot: true,
        currentVersion: "4.1.0",
        fetchLatestVersion: async () => "v4.2.0",
        runInstaller: () => {
          throw new Error("installer failed");
        },
      }),
      { message: "installer failed" }
    );
  });

  test("throws when downloading the installer script fails", async () => {
    mock.method(console, "info", () => {});
    mock.method(
      globalThis,
      "fetch",
      async () =>
        new Response("Not Found", { status: 404, statusText: "Not Found" })
    );

    await assert.rejects(
      update({
        yes: true,
        isRoot: true,
        currentVersion: "4.1.0",
        fetchLatestVersion: async () => "v4.2.0",
      }),
      {
        message: "Could not download installer for v4.2.0: HTTP 404 Not Found",
      }
    );
  });
});
