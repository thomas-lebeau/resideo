import { afterEach, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";

import { Datadog, flattenErrorCauses, formatLogPayload } from "./Datadog.mts";

describe("formatLogPayload", () => {
  test("drops empty payloads", () => {
    assert.equal(formatLogPayload(undefined), undefined);
    assert.equal(formatLogPayload(null), undefined);
    assert.equal(formatLogPayload(""), undefined);
  });

  test("wraps primitives in a message", () => {
    assert.deepEqual(formatLogPayload("hello"), { message: "hello" });
    assert.deepEqual(formatLogPayload(42), { message: "42" });
    assert.deepEqual(formatLogPayload(false), { message: "false" });
  });

  test("passes objects through unchanged", () => {
    const payload = { type: "light", name: "Kitchen", state: 1 };
    assert.equal(formatLogPayload(payload), payload);
  });

  test("formats errors with their causes and code", () => {
    const root = Object.assign(new TypeError("socket hang up"), {
      code: "ECONNRESET",
    });
    const error = new Error("Failed to fetch", { cause: root });

    const formatted = formatLogPayload(error);

    assert.deepEqual(formatted, {
      status: "error",
      message: "Failed to fetch",
      error: {
        type: "Error",
        message: "Failed to fetch",
        stack: error.stack,
        causes: [
          {
            type: "TypeError",
            message: "socket hang up",
            stack: root.stack,
            code: "ECONNRESET",
          },
        ],
      },
    });
  });
});

describe("flattenErrorCauses", () => {
  test("returns an empty list for non errors", () => {
    assert.deepEqual(flattenErrorCauses("oops"), []);
    assert.deepEqual(flattenErrorCauses(new Error("no cause")), []);
  });

  test("walks the cause chain in order", () => {
    const error = new Error("a", {
      cause: new Error("b", { cause: new Error("c") }),
    });

    assert.deepEqual(
      flattenErrorCauses(error).map((cause) => cause.message),
      ["b", "c"]
    );
  });

  test("stops at non error causes", () => {
    const error = new Error("a", {
      cause: new Error("b", { cause: "not an error" }),
    });

    assert.deepEqual(
      flattenErrorCauses(error).map((cause) => cause.message),
      ["b"]
    );
  });

  test("caps the chain at 10 causes", () => {
    const cyclic = new Error("cyclic");
    cyclic.cause = cyclic;

    assert.equal(flattenErrorCauses(cyclic).length, 10);
  });
});

describe("Datadog.flush", () => {
  let requests: Array<Array<{ message: string }>>;
  let statuses: Array<number | Error>;

  beforeEach(() => {
    requests = [];
    statuses = [];
    mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      requests.push(JSON.parse(init.body as string));
      const status = statuses.shift() ?? 202;
      if (status instanceof Error) {
        throw status;
      }
      return new Response(null, { status });
    });
    // Keep the test output clean
    mock.method(console, "info", () => {});
    mock.method(console, "warn", () => {});
    mock.method(console, "error", () => {});
  });

  afterEach(() => {
    mock.restoreAll();
  });

  const messages = (count: number, from = 0) =>
    Array.from({ length: count }, (_, i) => `log ${from + i}`);

  test("sends logs in chunks of at most maxBatchEntries", async () => {
    const datadog = new Datadog({ maxBatchEntries: 2 });
    datadog.send("test", messages(5));

    await datadog.flush();

    assert.deepEqual(
      requests.map((logs) => logs.map((log) => log.message)),
      [["log 0", "log 1"], ["log 2", "log 3"], ["log 4"]]
    );
    assert.equal(datadog.size, 0);
  });

  test("sends logs in chunks of at most maxBatchBytes", async () => {
    const datadog = new Datadog({ maxBatchBytes: 1000 });
    datadog.send("test", messages(10));

    await datadog.flush();

    assert.ok(requests.length > 1);
    assert.equal(requests.flat().length, 10);
    for (const logs of requests) {
      assert.ok(Buffer.byteLength(JSON.stringify(logs)) <= 1000);
    }
  });

  test("keeps unsent logs on a retryable error, in order", async () => {
    const datadog = new Datadog({ maxBatchEntries: 2 });
    datadog.send("test", messages(5));
    statuses = [202, 503];

    await datadog.flush();

    // stops sending after the first failure
    assert.equal(requests.length, 2);
    assert.equal(datadog.size, 3);

    datadog.send("test", "log 5");
    requests = [];
    await datadog.flush();

    assert.deepEqual(
      requests.flat().map((log) => log.message),
      messages(4, 2)
    );
  });

  test("keeps unsent logs on network errors", async () => {
    const datadog = new Datadog();
    datadog.send("test", messages(3));
    statuses = [new TypeError("fetch failed")];

    await datadog.flush();

    assert.equal(datadog.size, 3);
  });

  test("aborts stalled requests and keeps their logs", async (t) => {
    // The request below only settles when aborted. This timer also keeps the
    // event loop alive, as an open socket would: AbortSignal.timeout() doesn't
    const failsafe = setTimeout(() => assert.fail("not aborted"), 1_000);
    t.after(() => clearTimeout(failsafe));

    mock.method(
      globalThis,
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason)
          );
        })
    );
    const datadog = new Datadog({ requestTimeout: 10 });
    datadog.send("test", messages(3));

    await datadog.flush();

    assert.equal(datadog.size, 3);
  });

  for (const status of [408, 429, 500]) {
    test(`retries on HTTP ${status}`, async () => {
      const datadog = new Datadog();
      datadog.send("test", messages(3));
      statuses = [status];

      await datadog.flush();

      assert.equal(datadog.size, 3);
    });
  }

  test("drops chunks rejected with a non retryable 4xx", async () => {
    const datadog = new Datadog({ maxBatchEntries: 2 });
    datadog.send("test", messages(4));
    statuses = [413, 202];

    await datadog.flush();

    assert.equal(requests.length, 2);
    assert.equal(datadog.size, 0);
  });

  test("drops the oldest logs when the queue is full", async () => {
    const datadog = new Datadog({ maxQueueSize: 3 });
    datadog.send("test", messages(5));

    assert.equal(datadog.size, 3);

    await datadog.flush();

    assert.deepEqual(
      requests.flat().map((log) => log.message),
      messages(3, 2)
    );
  });

  test("caps the queue when failed logs are put back", async () => {
    const datadog = new Datadog({ maxQueueSize: 3 });
    datadog.send("test", messages(3));
    statuses = [503];

    const flushing = datadog.flush();
    // logs sent while the request is in flight
    datadog.send("test", messages(2, 3));
    await flushing;

    assert.equal(datadog.size, 3);

    requests = [];
    await datadog.flush();

    assert.deepEqual(
      requests.flat().map((log) => log.message),
      messages(3, 2)
    );
  });

  test("serializes overlapping flush calls and awaits subsequent in-flight delivery before reporting success", async () => {
    const datadog = new Datadog();
    const releases: Array<() => void> = [];

    mock.restoreAll();
    mock.method(console, "info", () => {});
    mock.method(console, "warn", () => {});
    mock.method(console, "error", () => {});
    mock.method(globalThis, "fetch", async () => {
      await new Promise<void>((resolve) => {
        releases.push(resolve);
      });
      return new Response(null, { status: 202 });
    });

    datadog.send("test", ["msg-1"]);
    const firstFlush = datadog.flush();

    // Queue another batch while firstFlush is in flight, then start two more overlapping flushes
    datadog.send("test", ["msg-2"]);
    let thirdFinished = false;
    const secondFlush = datadog.flush();
    const thirdFlush = datadog.flush().then((result) => {
      thirdFinished = true;
      return result;
    });

    await Promise.resolve();
    assert.equal(releases.length, 1);
    assert.equal(thirdFinished, false);

    // Finish first flush: secondFlush starts uploading msg-2, thirdFlush must still wait
    releases[0]();
    await firstFlush;
    await Promise.resolve();
    assert.equal(releases.length, 2);
    assert.equal(thirdFinished, false);

    releases[1]();
    await Promise.all([secondFlush, thirdFlush]);
    assert.equal(thirdFinished, true);
  });

  test("commits a checkpoint only after all of its logs are acknowledged", async () => {
    const datadog = new Datadog({ maxBatchEntries: 1 });
    let committed = 0;
    let released = 0;

    datadog.send("plex-media-server", ["ep-1", "ep-2"], {
      commit: () => committed++,
      release: () => released++,
    });

    statuses = [202, 503];
    await datadog.flush();
    assert.equal(committed, 0);
    assert.equal(released, 0);

    statuses = [202];
    await datadog.flush();
    assert.equal(committed, 1);
    assert.equal(released, 0);
  });

  test("releases a checkpoint instead of committing when any of its logs are evicted from the queue", async () => {
    const datadog = new Datadog({ maxQueueSize: 2 });
    let committed = 0;
    let released = 0;

    datadog.send("plex-media-server", ["ep-1", "ep-2"], {
      commit: () => committed++,
      release: () => released++,
    });
    // Evict ep-1 while ep-2 survives
    datadog.send("other-plugin", ["other-1"]);

    await datadog.flush();
    assert.equal(committed, 0);
    assert.equal(released, 1);
  });

  test("keeps a queued checkpoint in flight when an earlier unrelated chunk gets 400 and its own chunk gets 503", async () => {
    const datadog = new Datadog({ maxBatchEntries: 1 });
    let committed = 0;
    let released = 0;

    datadog.send("other-plugin", ["bad-log"]);
    datadog.send("plex-media-server", ["ep-1"], {
      commit: () => committed++,
      release: () => released++,
    });

    statuses = [400, 503];
    await datadog.flush();
    assert.equal(committed, 0);
    assert.equal(released, 0);
    assert.equal(datadog.size, 1);

    statuses = [202];
    await datadog.flush();
    assert.equal(committed, 1);
    assert.equal(released, 0);
  });

  test("releases a checkpoint when its chunk is discarded on a non-retryable 4xx error", async () => {
    const datadog = new Datadog();
    let committed = 0;
    let released = 0;

    datadog.send("plex-media-server", ["ep-1"], {
      commit: () => committed++,
      release: () => released++,
    });
    statuses = [401];

    await datadog.flush();
    assert.equal(committed, 0);
    assert.equal(released, 1);
    assert.equal(datadog.size, 0);
  });
});

describe("Datadog without DD_API_KEY", () => {
  let apiKey: string | undefined;

  beforeEach(() => {
    apiKey = process.env.DD_API_KEY;
    delete process.env.DD_API_KEY;
    mock.method(console, "info", () => {});
    mock.method(console, "warn", () => {});
    mock.method(console, "error", () => {});
  });

  afterEach(() => {
    process.env.DD_API_KEY = apiKey;
    mock.restoreAll();
  });

  test("can be constructed, but refuses to send", () => {
    const datadog = new Datadog();

    assert.throws(() => datadog.assertCanSend(), /DD_API_KEY is not set/);
  });

  test("keeps logs in the queue instead of sending them", async () => {
    const fetchMock = mock.method(globalThis, "fetch", async () => {
      return new Response(null, { status: 202 });
    });
    const datadog = new Datadog();
    datadog.send("test", ["a", "b"]);

    await datadog.flush();

    assert.equal(datadog.size, 2);
    assert.equal(fetchMock.mock.callCount(), 0);
  });
});
