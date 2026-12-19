import { afterEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import {
  getInstallerUrl,
  getUpdateCommand,
  runDefaultInstaller,
  update,
} from "./update.mts";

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

describe("runDefaultInstaller", () => {
  afterEach(() => mock.restoreAll());

  test("downloads installer and executes bash with --yes when running as root", async () => {
    const fetchSpy = mock.method(
      globalThis,
      "fetch",
      async () => new Response("#!/bin/bash\necho ok\n", { status: 200 })
    );

    let capturedFile = "";
    let capturedArgs: string[] = [];
    let scriptContentDuringRun = "";

    await runDefaultInstaller("v4.2.0", {
      isRoot: true,
      yes: true,
      execFile: (file, args) => {
        capturedFile = file;
        capturedArgs = args;
        scriptContentDuringRun = readFileSync(args[0], "utf8");
      },
    });

    assert.equal(
      fetchSpy.mock.calls[0].arguments[0],
      "https://raw.githubusercontent.com/thomas-lebeau/resideo/v4.2.0/scripts/install.sh"
    );
    assert.equal(capturedFile, "bash");
    assert.equal(capturedArgs.length, 2);
    assert.match(capturedArgs[0], /\/install\.sh$/);
    assert.equal(capturedArgs[1], "--yes");
    assert.equal(scriptContentDuringRun, "#!/bin/bash\necho ok\n");
    assert.equal(existsSync(dirname(capturedArgs[0])), false);
  });

  test("executes bash without --yes when running as root interactively", async () => {
    mock.method(
      globalThis,
      "fetch",
      async () => new Response("#!/bin/bash\necho ok\n", { status: 200 })
    );

    let capturedFile = "";
    let capturedArgs: string[] = [];

    await runDefaultInstaller("v4.2.0", {
      isRoot: true,
      yes: false,
      execFile: (file, args) => {
        capturedFile = file;
        capturedArgs = args;
      },
    });

    assert.equal(capturedFile, "bash");
    assert.equal(capturedArgs.length, 1);
    assert.match(capturedArgs[0], /\/install\.sh$/);
    assert.equal(existsSync(dirname(capturedArgs[0])), false);
  });

  test("executes sudo bash with and without --yes when not running as root", async () => {
    mock.method(
      globalThis,
      "fetch",
      async () => new Response("#!/bin/bash\necho ok\n", { status: 200 })
    );

    const calls: Array<{ file: string; args: string[] }> = [];

    await runDefaultInstaller("v4.2.0", {
      isRoot: false,
      yes: false,
      execFile: (file, args) => {
        calls.push({ file, args });
      },
    });

    await runDefaultInstaller("v4.2.0", {
      isRoot: false,
      yes: true,
      execFile: (file, args) => {
        calls.push({ file, args });
      },
    });

    assert.equal(calls[0].file, "sudo");
    assert.equal(calls[0].args[0], "bash");
    assert.equal(calls[0].args.length, 2);
    assert.match(calls[0].args[1], /\/install\.sh$/);
    assert.equal(existsSync(dirname(calls[0].args[1])), false);

    assert.equal(calls[1].file, "sudo");
    assert.equal(calls[1].args[0], "bash");
    assert.equal(calls[1].args.length, 3);
    assert.match(calls[1].args[1], /\/install\.sh$/);
    assert.equal(calls[1].args[2], "--yes");
    assert.equal(existsSync(dirname(calls[1].args[1])), false);
  });

  test("rejects an empty installer script without executing it", async () => {
    mock.method(
      globalThis,
      "fetch",
      async () => new Response("   \n", { status: 200 })
    );
    const execFile = mock.fn();

    await assert.rejects(
      runDefaultInstaller("v4.2.0", { isRoot: true, yes: true, execFile }),
      { message: "Downloaded empty installer script for v4.2.0" }
    );
    assert.equal(execFile.mock.callCount(), 0);
  });

  test("propagates child-process errors and cleans up the temporary directory", async () => {
    mock.method(
      globalThis,
      "fetch",
      async () => new Response("#!/bin/bash\nexit 1\n", { status: 200 })
    );

    let tempDir = "";

    await assert.rejects(
      runDefaultInstaller("v4.2.0", {
        isRoot: true,
        yes: true,
        execFile: (_file, args) => {
          tempDir = dirname(args[0]);
          assert.equal(existsSync(tempDir), true);
          throw new Error("install script exited with code 1");
        },
      }),
      { message: "install script exited with code 1" }
    );

    assert.notEqual(tempDir, "");
    assert.equal(existsSync(tempDir), false);
  });
});

describe("update", () => {
  afterEach(() => mock.restoreAll());

  test("does nothing when already on the latest version", async () => {
    mock.method(console, "info", () => {});

    const fetchSpy = mock.method(globalThis, "fetch", async () => {
      throw new Error("should not fetch installer");
    });
    const confirm = mock.fn(async () => "y");
    const execFile = mock.fn();

    await update({
      currentVersion: "4.1.0",
      fetchLatestVersion: async () => "v4.1.0",
      confirm,
      execFile,
    });

    assert.equal(confirm.mock.callCount(), 0);
    assert.equal(fetchSpy.mock.callCount(), 0);
    assert.equal(execFile.mock.callCount(), 0);
  });

  test("skips confirmation and runs installer non-interactively with --yes", async () => {
    mock.method(console, "info", () => {});
    mock.method(
      globalThis,
      "fetch",
      async () => new Response("#!/bin/bash\necho ok\n", { status: 200 })
    );

    const confirm = mock.fn(async () => "n");
    let capturedFile = "";
    let capturedArgs: string[] = [];

    await update({
      yes: true,
      isRoot: true,
      currentVersion: "4.1.0",
      fetchLatestVersion: async () => "v4.2.0",
      confirm,
      execFile: (file, args) => {
        capturedFile = file;
        capturedArgs = args;
      },
    });

    assert.equal(confirm.mock.callCount(), 0);
    assert.equal(capturedFile, "bash");
    assert.equal(capturedArgs.length, 2);
    assert.match(capturedArgs[0], /\/install\.sh$/);
    assert.equal(capturedArgs[1], "--yes");
    assert.equal(existsSync(dirname(capturedArgs[0])), false);
  });

  test("prompts and runs installer interactively when confirmed", async () => {
    mock.method(console, "info", () => {});
    mock.method(
      globalThis,
      "fetch",
      async () => new Response("#!/bin/bash\necho ok\n", { status: 200 })
    );

    const confirm = mock.fn(async () => "");
    let capturedFile = "";
    let capturedArgs: string[] = [];

    await update({
      yes: false,
      isRoot: false,
      currentVersion: "4.1.0",
      fetchLatestVersion: async () => "v4.2.0",
      confirm,
      execFile: (file, args) => {
        capturedFile = file;
        capturedArgs = args;
      },
    });

    assert.equal(confirm.mock.callCount(), 1);
    assert.equal(capturedFile, "sudo");
    assert.equal(capturedArgs[0], "bash");
    assert.equal(capturedArgs.length, 2);
    assert.match(capturedArgs[1], /\/install\.sh$/);
    assert.equal(existsSync(dirname(capturedArgs[1])), false);
  });

  test("cancels when interactive confirmation is declined", async () => {
    mock.method(console, "info", () => {});

    const confirm = mock.fn(async () => "n");
    const execFile = mock.fn();

    await update({
      yes: false,
      isRoot: false,
      currentVersion: "4.1.0",
      fetchLatestVersion: async () => "v4.2.0",
      confirm,
      execFile,
    });

    assert.equal(confirm.mock.callCount(), 1);
    assert.equal(execFile.mock.callCount(), 0);
  });

  test("propagates errors and cleans up temp directory when the installer fails", async () => {
    mock.method(console, "info", () => {});
    mock.method(
      globalThis,
      "fetch",
      async () => new Response("#!/bin/bash\nexit 1\n", { status: 200 })
    );

    let tempDir = "";

    await assert.rejects(
      update({
        yes: true,
        isRoot: true,
        currentVersion: "4.1.0",
        fetchLatestVersion: async () => "v4.2.0",
        execFile: (_file, args) => {
          tempDir = dirname(args[0]);
          throw new Error("installer failed");
        },
      }),
      { message: "installer failed" }
    );

    assert.notEqual(tempDir, "");
    assert.equal(existsSync(tempDir), false);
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
