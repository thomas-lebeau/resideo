import { afterEach, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";

import {
  Aftershow,
  isPlexViewingEvent,
  type AftershowStoreData,
  type AftershowStoreLike,
} from "./Aftershow.mts";
import type { PlexViewingEvent } from "../plugins/plex-media-server.mts";

function createMemoryStore(initial?: AftershowStoreData): AftershowStoreLike {
  let value = initial;
  return {
    get: () => value,
    set: (next) => {
      value = next;
    },
    clear: () => {
      value = undefined;
    },
  };
}

function makeViewingEvent(
  overrides: Partial<PlexViewingEvent> = {}
): PlexViewingEvent {
  return {
    type: "plex-viewing-event",
    name: "Severance - S01E01 - Good News About Hell",
    plexVersion: "1.41.0",
    serverMachineIdentifier: "server-1",
    eventKind: "history",
    eventId: "history:server-1:/status/sessions/history/1",
    occurredAt: "2026-12-19T08:00:00.000Z",
    user: { id: "1", name: "thomas" },
    playback: { viewedAt: "2026-12-19T08:00:00.000Z" },
    show: {
      title: "Severance",
      year: 2022,
      externalIds: { imdb: "tt11280740", guids: ["imdb://tt11280740"] },
    },
    episode: {
      title: "Good News About Hell",
      season: 1,
      episode: 1,
      externalIds: { guids: [] },
    },
    ...overrides,
  };
}

describe("isPlexViewingEvent", () => {
  test("recognizes valid plex-viewing-event payloads and rejects others", () => {
    assert.equal(isPlexViewingEvent(makeViewingEvent()), true);
    assert.equal(
      isPlexViewingEvent({ type: "plex-sessions", name: "Plex", active_streams: 1 }),
      false
    );
    assert.equal(isPlexViewingEvent(null), false);
    assert.equal(isPlexViewingEvent("string"), false);
  });
});

describe("Aftershow", () => {
  let requests: Array<{
    url: string;
    headers: Record<string, string>;
    body: { source: string; events: PlexViewingEvent[] };
  }>;
  let statuses: Array<number | Error>;

  beforeEach(() => {
    requests = [];
    statuses = [];
    mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      requests.push({
        url,
        headers: init.headers as Record<string, string>,
        body: JSON.parse(init.body as string),
      });
      const status = statuses.shift() ?? 200;
      if (status instanceof Error) {
        throw status;
      }
      return new Response(JSON.stringify({ ok: status < 400 }), { status });
    });
  });

  afterEach(() => {
    mock.restoreAll();
  });

  test("is disabled and ignores events when url or apiKey is missing", async () => {
    const integration = new Aftershow({ url: "", apiKey: "", store: null });
    assert.equal(integration.enabled, false);

    integration.send("plex-media-server", [makeViewingEvent()]);
    assert.equal(integration.size, 0);

    await integration.flush();
    assert.equal(requests.length, 0);
  });

  test("filters plugin output to plex-viewing-event entries and posts them with Bearer auth", async () => {
    const integration = new Aftershow({
      url: "https://example.supabase.co/functions/v1/plex-events",
      apiKey: "secret-token",
      store: null,
    });

    const event = makeViewingEvent();
    integration.send("plex-media-server", [
      { type: "show-library", name: "TV Shows", count: 10 },
      { type: "plex-sessions", name: "Plex", active_streams: 1 },
      event,
    ]);
    integration.send("philips-hue", [{ type: "light", name: "Desk", state: 1 }]);

    assert.equal(integration.size, 1);

    await integration.flush();

    assert.equal(integration.size, 0);
    assert.equal(requests.length, 1);
    assert.equal(
      requests[0].url,
      "https://example.supabase.co/functions/v1/plex-events"
    );
    assert.equal(requests[0].headers.Authorization, "Bearer secret-token");
    assert.deepEqual(requests[0].body, {
      source: "resideo",
      events: [event],
    });
  });

  test("replaces queued snapshot when the same eventId is enqueued again", async () => {
    const integration = new Aftershow({
      url: "https://example.supabase.co/functions/v1/plex-events",
      apiKey: "secret-token",
      store: null,
    });

    integration.send(
      "plex-media-server",
      makeViewingEvent({
        eventKind: "session",
        eventId: "session:server-1:1:2001:tv",
        playback: { progress: 0.5 },
      })
    );
    integration.send(
      "plex-media-server",
      makeViewingEvent({
        eventKind: "session",
        eventId: "session:server-1:1:2001:tv",
        playback: { progress: 0.95 },
      })
    );

    assert.equal(integration.size, 1);

    await integration.flush();

    assert.equal(requests[0].body.events.length, 1);
    assert.equal(requests[0].body.events[0].playback.progress, 0.95);
  });

  test("requeues events on transient 5xx or network failures and drops on 4xx", async () => {
    const integration = new Aftershow({
      url: "https://example.supabase.co/functions/v1/plex-events",
      apiKey: "secret-token",
      maxBatchEntries: 1,
      store: null,
    });

    const first = makeViewingEvent({ eventId: "history:1" });
    const second = makeViewingEvent({ eventId: "history:2" });
    integration.send("plex-media-server", [first, second]);

    statuses.push(503);
    await integration.flush();
    assert.equal(integration.size, 2);

    statuses.push(new Error("network down"));
    await integration.flush();
    assert.equal(integration.size, 2);

    statuses.push(400, 200);
    await integration.flush();
    assert.equal(integration.size, 0);
  });

  test("preserves newer queued snapshot when an in-flight flush fails and requeues", async () => {
    const integration = new Aftershow({
      url: "https://example.supabase.co/functions/v1/plex-events",
      apiKey: "secret-token",
      store: null,
    });

    const stale = makeViewingEvent({
      eventKind: "session",
      eventId: "session:server-1:1:2001:tv",
      playback: { progress: 0.4 },
    });
    const newer = makeViewingEvent({
      eventKind: "session",
      eventId: "session:server-1:1:2001:tv",
      playback: { progress: 0.95 },
    });
    const other = makeViewingEvent({
      eventKind: "history",
      eventId: "history:server-1:99",
    });

    mock.restoreAll();
    let attempt = 0;
    const sentPayloads: Array<{ source: string; events: PlexViewingEvent[] }> = [];
    mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      attempt++;
      sentPayloads.push(JSON.parse(init.body as string));
      if (attempt === 1) {
        // Simulate a newer snapshot arriving while the first request is in flight
        integration.send("plex-media-server", newer);
        return new Response(null, { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    integration.send("plex-media-server", [stale, other]);
    await integration.flush();

    assert.equal(integration.size, 2);

    await integration.flush();
    assert.equal(integration.size, 0);
    assert.equal(sentPayloads.length, 2);
    assert.deepEqual(
      sentPayloads[1].events.map((event) => ({
        eventId: event.eventId,
        progress: event.playback.progress,
      })),
      [
        { eventId: "history:server-1:99", progress: undefined },
        { eventId: "session:server-1:1:2001:tv", progress: 0.95 },
      ]
    );
  });

  test("persists unsent events across restarts and clears store after delivery", async () => {
    const store = createMemoryStore();
    const firstInstance = new Aftershow({
      url: "https://example.supabase.co/functions/v1/plex-events",
      apiKey: "secret-token",
      store,
    });

    const event = makeViewingEvent({ eventId: "history:persist-1" });
    firstInstance.send("plex-media-server", [event]);
    statuses.push(503);
    await firstInstance.flush();

    assert.ok(store.get()?.pendingEvents);

    // Simulate process restart with a fresh Aftershow instance using the same store
    const restartedInstance = new Aftershow({
      url: "https://example.supabase.co/functions/v1/plex-events",
      apiKey: "secret-token",
      store,
    });
    assert.equal(restartedInstance.size, 1);

    statuses.push(200);
    await restartedInstance.flush();

    assert.equal(restartedInstance.size, 0);
    assert.equal(store.get(), undefined);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].body.events[0].eventId, "history:persist-1");
  });

  test("serializes overlapping flush calls so shutdown waits for in-flight delivery and newly queued events", async () => {
    const integration = new Aftershow({
      url: "https://example.supabase.co/functions/v1/plex-events",
      apiKey: "secret-token",
      store: null,
    });

    mock.restoreAll();
    const order: string[] = [];
    let releaseFirst!: () => void;
    let call = 0;

    mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      call++;
      const payload = JSON.parse(init.body as string) as {
        events: PlexViewingEvent[];
      };
      const ids = payload.events.map((e) => e.eventId).join(",");
      order.push(`start:${ids}`);
      if (call === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      order.push(`end:${ids}`);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    integration.send("plex-media-server", makeViewingEvent({ eventId: "e1" }));
    const firstFlush = integration.flush();

    // Queue another event and invoke a concurrent flush (e.g. shutdown)
    integration.send("plex-media-server", makeViewingEvent({ eventId: "e2" }));
    let secondFinished = false;
    const secondFlush = integration.flush().then(() => {
      secondFinished = true;
    });

    await Promise.resolve();
    assert.equal(secondFinished, false);

    releaseFirst();
    await Promise.all([firstFlush, secondFlush]);

    assert.equal(secondFinished, true);
    assert.deepEqual(order, ["start:e1", "end:e1", "start:e2", "end:e2"]);
  });

  test("keeps unacknowledged in-flight events persisted when send() runs during flush()", async () => {
    const store = createMemoryStore();
    const integration = new Aftershow({
      url: "https://example.supabase.co/functions/v1/plex-events",
      apiKey: "secret-token",
      maxBatchEntries: 1,
      store,
    });

    mock.restoreAll();
    let releaseFirst!: () => void;
    let call = 0;
    mock.method(globalThis, "fetch", async () => {
      call++;
      if (call === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    integration.send("plex-media-server", [
      makeViewingEvent({ eventId: "e1" }),
      makeViewingEvent({ eventId: "e2" }),
    ]);

    const flushPromise = integration.flush();

    // Send a new event while e1 is in flight and e2 is still pending
    integration.send("plex-media-server", makeViewingEvent({ eventId: "e3" }));

    const persistedDuringFlush = JSON.parse(
      store.get()?.pendingEvents ?? "[]"
    ) as PlexViewingEvent[];
    assert.deepEqual(
      persistedDuringFlush.map((e) => e.eventId),
      ["e1", "e2", "e3"]
    );

    releaseFirst();
    await flushPromise;

    // After e1 and e2 are acknowledged, only e3 remains persisted until flushed
    const persistedAfterFirstFlush = JSON.parse(
      store.get()?.pendingEvents ?? "[]"
    ) as PlexViewingEvent[];
    assert.deepEqual(
      persistedAfterFirstFlush.map((e) => e.eventId),
      ["e3"]
    );

    await integration.flush();
    assert.equal(store.get(), undefined);
  });

  test("splits large queues into batches respecting maxBatchEntries", async () => {
    const integration = new Aftershow({
      url: "https://example.supabase.co/functions/v1/plex-events",
      apiKey: "secret-token",
      maxBatchEntries: 2,
      store: null,
    });

    integration.send("plex-media-server", [
      makeViewingEvent({ eventId: "history:1" }),
      makeViewingEvent({ eventId: "history:2" }),
      makeViewingEvent({ eventId: "history:3" }),
    ]);

    await integration.flush();

    assert.equal(requests.length, 2);
    assert.equal(requests[0].body.events.length, 2);
    assert.equal(requests[1].body.events.length, 1);
  });
});
