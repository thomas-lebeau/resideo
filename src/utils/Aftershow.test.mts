import { afterEach, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";

import {
  Aftershow,
  isPlexHistoryEvent,
  type AftershowStoreData,
  type AftershowStoreLike,
} from "./Aftershow.mts";
import type { PlexHistoryEvent } from "../plugins/plex-media-server.mts";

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

type EpisodeHistoryEvent = Extract<PlexHistoryEvent, { mediaType: "episode" }>;
type MovieHistoryEvent = Extract<PlexHistoryEvent, { mediaType: "movie" }>;

function makeHistoryEvent(
  overrides: Partial<EpisodeHistoryEvent> = {}
): EpisodeHistoryEvent {
  return {
    type: "plex-history",
    mediaType: "episode",
    name: "Severance - S01E01 - Good News About Hell",
    plexVersion: "1.41.0",
    serverMachineIdentifier: "server-1",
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

function makeMovieHistoryEvent(
  overrides: Partial<MovieHistoryEvent> = {}
): MovieHistoryEvent {
  return {
    type: "plex-history",
    mediaType: "movie",
    name: "Inception (2010)",
    plexVersion: "1.41.0",
    serverMachineIdentifier: "server-1",
    eventId: "history:server-1:/status/sessions/history/2",
    occurredAt: "2026-12-19T08:00:00.000Z",
    user: { id: "1", name: "thomas" },
    playback: { viewedAt: "2026-12-19T08:00:00.000Z" },
    movie: {
      ratingKey: "9001",
      title: "Inception",
      year: 2010,
      externalIds: { imdb: "tt1375666", guids: ["imdb://tt1375666"] },
    },
    ...overrides,
  };
}

describe("isPlexHistoryEvent", () => {
  test("recognizes valid plex-history payloads and rejects plex-session and others", () => {
    assert.equal(isPlexHistoryEvent(makeHistoryEvent()), true);
    assert.equal(isPlexHistoryEvent(makeMovieHistoryEvent()), true);
    assert.equal(
      isPlexHistoryEvent({
        ...makeMovieHistoryEvent(),
        type: "plex-session",
      }),
      false
    );
    assert.equal(
      isPlexHistoryEvent({ type: "plex-sessions", name: "Plex", active_streams: 1 }),
      false
    );
    assert.equal(isPlexHistoryEvent(null), false);
    assert.equal(isPlexHistoryEvent("string"), false);
  });
});

describe("Aftershow", () => {
  let requests: Array<{
    url: string;
    headers: Record<string, string>;
    body: { source: string; events: PlexHistoryEvent[] };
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

    integration.send("plex-media-server", [makeHistoryEvent()]);
    assert.equal(integration.size, 0);

    await integration.flush();
    assert.equal(requests.length, 0);
  });

  test("filters plugin output to plex-history entries and posts them with Bearer auth", async () => {
    const integration = new Aftershow({
      url: "https://example.supabase.co/functions/v1/plex-events",
      apiKey: "secret-token",
      store: null,
    });

    const event = makeHistoryEvent();
    integration.send("plex-media-server", [
      { type: "show-library", name: "TV Shows", count: 10 },
      { type: "plex-sessions", name: "Plex", active_streams: 1 },
      { ...makeMovieHistoryEvent(), type: "plex-session" },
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
      makeHistoryEvent({
        eventId: "history:server-1:1",
        playback: { durationMs: 1_000 },
      })
    );
    integration.send(
      "plex-media-server",
      makeHistoryEvent({
        eventId: "history:server-1:1",
        playback: { durationMs: 2_000 },
      })
    );

    assert.equal(integration.size, 1);

    await integration.flush();

    assert.equal(requests[0].body.events.length, 1);
    assert.equal(requests[0].body.events[0].playback.durationMs, 2_000);
  });

  test("requeues events on transient 5xx or network failures and drops on 4xx", async () => {
    const integration = new Aftershow({
      url: "https://example.supabase.co/functions/v1/plex-events",
      apiKey: "secret-token",
      maxBatchEntries: 1,
      store: null,
    });

    const first = makeHistoryEvent({ eventId: "history:1" });
    const second = makeHistoryEvent({ eventId: "history:2" });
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

    const stale = makeHistoryEvent({
      eventId: "history:server-1:1",
      playback: { durationMs: 1_000 },
    });
    const newer = makeHistoryEvent({
      eventId: "history:server-1:1",
      playback: { durationMs: 2_000 },
    });
    const other = makeHistoryEvent({
      eventId: "history:server-1:99",
    });

    mock.restoreAll();
    let attempt = 0;
    const sentPayloads: Array<{ source: string; events: PlexHistoryEvent[] }> = [];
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
        durationMs: event.playback.durationMs,
      })),
      [
        { eventId: "history:server-1:99", durationMs: undefined },
        { eventId: "history:server-1:1", durationMs: 2_000 },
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

    const event = makeHistoryEvent({ eventId: "history:persist-1" });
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
        events: PlexHistoryEvent[];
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

    integration.send("plex-media-server", makeHistoryEvent({ eventId: "e1" }));
    const firstFlush = integration.flush();

    // Queue another event and invoke a concurrent flush (e.g. shutdown)
    integration.send("plex-media-server", makeHistoryEvent({ eventId: "e2" }));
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
      makeHistoryEvent({ eventId: "e1" }),
      makeHistoryEvent({ eventId: "e2" }),
    ]);

    const flushPromise = integration.flush();

    // Send a new event while e1 is in flight and e2 is still pending
    integration.send("plex-media-server", makeHistoryEvent({ eventId: "e3" }));

    const persistedDuringFlush = JSON.parse(
      store.get()?.pendingEvents ?? "[]"
    ) as PlexHistoryEvent[];
    assert.deepEqual(
      persistedDuringFlush.map((e) => e.eventId),
      ["e1", "e2", "e3"]
    );

    releaseFirst();
    await flushPromise;

    // After e1 and e2 are acknowledged, only e3 remains persisted until flushed
    const persistedAfterFirstFlush = JSON.parse(
      store.get()?.pendingEvents ?? "[]"
    ) as PlexHistoryEvent[];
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
      makeHistoryEvent({ eventId: "history:1" }),
      makeHistoryEvent({ eventId: "history:2" }),
      makeHistoryEvent({ eventId: "history:3" }),
    ]);

    await integration.flush();

    assert.equal(requests.length, 2);
    assert.equal(requests[0].body.events.length, 2);
    assert.equal(requests[1].body.events.length, 1);
  });

  test("restores leftover pending events on next flush if persisting queue throws mid-flush", async () => {
    let value: AftershowStoreData | undefined;
    let failNextSet = false;
    const store: AftershowStoreLike = {
      get: () => value,
      set: (next) => {
        if (failNextSet) {
          failNextSet = false;
          throw new Error("disk full");
        }
        value = next;
      },
      clear: () => {
        value = undefined;
      },
    };

    const integration = new Aftershow({
      url: "https://example.supabase.co/functions/v1/plex-events",
      apiKey: "secret-token",
      maxBatchEntries: 1,
      store,
    });

    integration.send("plex-media-server", [
      makeHistoryEvent({ eventId: "history:1" }),
      makeHistoryEvent({ eventId: "history:2", playback: { durationMs: 1_000 } }),
      makeHistoryEvent({ eventId: "history:3" }),
    ]);

    // Fail persistQueue() right after the first batch (history:1) succeeds
    failNextSet = true;
    await assert.rejects(() => integration.flush(), /disk full/);
    assert.equal(requests.length, 1);

    // Enqueue a newer snapshot of history:2 before the retry flush
    integration.send(
      "plex-media-server",
      makeHistoryEvent({ eventId: "history:2", playback: { durationMs: 2_000 } })
    );

    await integration.flush();

    assert.equal(integration.size, 0);
    assert.equal(store.get(), undefined);
    const delivered = requests.slice(1).flatMap((r) => r.body.events);
    assert.deepEqual(
      delivered.map((e) => ({
        eventId: e.eventId,
        durationMs: e.playback.durationMs,
      })),
      [
        { eventId: "history:3", durationMs: undefined },
        { eventId: "history:2", durationMs: 2_000 },
      ]
    );
  });
});
