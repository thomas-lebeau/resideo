import { describe, mock, test } from "node:test";
import assert from "node:assert/strict";

import { getUpdateCommand, update } from "./update.mts";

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
  test("does nothing when already on the latest version", async (t) => {
    const infoSpy = mock.method(console, "info", () => {});
    t.after(() => infoSpy.mock.restore());

    const confirm = mock.fn(async () => "y");
    const runCommand = mock.fn();

    await update({
      currentVersion: "4.1.0",
      fetchLatestVersion: async () => "v4.1.0",
      confirm,
      runCommand,
    });

    assert.equal(confirm.mock.callCount(), 0);
    assert.equal(runCommand.mock.callCount(), 0);
  });

  test("skips confirmation and runs installer non-interactively with --yes", async (t) => {
    const infoSpy = mock.method(console, "info", () => {});
    t.after(() => infoSpy.mock.restore());

    const confirm = mock.fn(async () => "n");
    const runCommand = mock.fn();

    await update({
      yes: true,
      isRoot: true,
      currentVersion: "4.1.0",
      fetchLatestVersion: async () => "v4.2.0",
      confirm,
      runCommand,
    });

    assert.equal(confirm.mock.callCount(), 0);
    assert.equal(runCommand.mock.callCount(), 1);
    assert.equal(
      runCommand.mock.calls[0].arguments[0],
      "curl -fsSL https://raw.githubusercontent.com/thomas-lebeau/resideo/v4.2.0/scripts/install.sh | bash -s -- --yes"
    );
  });

  test("prompts and runs installer interactively when confirmed", async (t) => {
    const infoSpy = mock.method(console, "info", () => {});
    t.after(() => infoSpy.mock.restore());

    const confirm = mock.fn(async () => "");
    const runCommand = mock.fn();

    await update({
      yes: false,
      isRoot: false,
      currentVersion: "4.1.0",
      fetchLatestVersion: async () => "v4.2.0",
      confirm,
      runCommand,
    });

    assert.equal(confirm.mock.callCount(), 1);
    assert.equal(runCommand.mock.callCount(), 1);
    assert.equal(
      runCommand.mock.calls[0].arguments[0],
      "curl -fsSL https://raw.githubusercontent.com/thomas-lebeau/resideo/v4.2.0/scripts/install.sh | sudo bash"
    );
  });

  test("cancels when interactive confirmation is declined", async (t) => {
    const infoSpy = mock.method(console, "info", () => {});
    t.after(() => infoSpy.mock.restore());

    const confirm = mock.fn(async () => "n");
    const runCommand = mock.fn();

    await update({
      yes: false,
      isRoot: false,
      currentVersion: "4.1.0",
      fetchLatestVersion: async () => "v4.2.0",
      confirm,
      runCommand,
    });

    assert.equal(confirm.mock.callCount(), 1);
    assert.equal(runCommand.mock.callCount(), 0);
  });

  test("propagates errors when the installer command fails", async (t) => {
    const infoSpy = mock.method(console, "info", () => {});
    t.after(() => infoSpy.mock.restore());

    await assert.rejects(
      update({
        yes: true,
        isRoot: true,
        currentVersion: "4.1.0",
        fetchLatestVersion: async () => "v4.2.0",
        runCommand: () => {
          throw new Error("installer failed");
        },
      }),
      { message: "installer failed" }
    );
  });
});
