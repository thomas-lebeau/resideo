import { afterEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";

process.env.PLEX_HOST = "plex.local:32400";
process.env.PLEX_TOKEN = "plex-token";

const { PlexMediaServer, parsePlexExternalIds } = await import(
  "./plex-media-server.mts"
);
const { args } = await import("../utils/args.mts");

const SECTIONS = [
  { key: 1, title: "Movies", type: "movie" },
  { key: 2, title: "TV Shows", type: "show" },
  { key: 3, title: "Music", type: "artist" },
  { key: 4, title: "Photos", type: "photo" },
];

// totalSize returned by /library/sections/:key/all, by section key and `type` param
const TOTAL_SIZES: Record<string, number> = {
  "1": 10,
  "2": 20,
  "2:4": 200,
  "3": 30,
  "3:9": 300,
  "3:10": 3000,
  "4": 40,
};

type PlexStore = {
  lastHistoryViewedAt: number;
  lastHistoryKeys: string;
};

type StoreLike = {
  get(): PlexStore | undefined;
  set(value: PlexStore): void;
  clear(): void;
};

function createPlugin(initialStore?: PlexStore) {
  const plugin = new PlexMediaServer();
  const store = (plugin as unknown as { store: StoreLike }).store;
  let value = initialStore;

  mock.method(store, "get", () => value);
  mock.method(store, "set", (next: PlexStore) => {
    value = next;
  });
  mock.method(store, "clear", () => {
    value = undefined;
  });

  return { plugin, getStore: () => value };
}

function mockPlex({
  sections = SECTIONS,
  sessions,
  history,
  historyStatus = 200,
  accounts = [],
  metadata = {},
}: {
  sections?: unknown[];
  sessions?: unknown[];
  history?: unknown[];
  historyStatus?: number;
  accounts?: unknown[];
  metadata?: Record<string, unknown>;
} = {}) {
  return mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    let container: unknown;

    if (url.pathname === "/identity") {
      container = { version: "1.2.3", machineIdentifier: "plex-server-1" };
    } else if (url.pathname === "/library/sections") {
      container = { size: sections.length, Directory: sections };
    } else if (url.pathname === "/status/sessions") {
      container = sessions
        ? { size: sessions.length, Metadata: sessions }
        : { size: 0 };
    } else if (url.pathname === "/status/sessions/history/all") {
      if (historyStatus !== 200) {
        return new Response(null, { status: historyStatus });
      }
      if (!history) {
        container = { size: 0, totalSize: 0 };
      } else {
        const viewedAfter = url.searchParams.get("viewedAt>");
        const sort = url.searchParams.get("sort");
        let filtered = [...(history as Array<{ viewedAt?: number }>)];
        if (viewedAfter !== null) {
          const threshold = Number(viewedAfter);
          filtered = filtered.filter(
            (item) => item.viewedAt !== undefined && item.viewedAt > threshold
          );
        }
        if (sort === "viewedAt:asc") {
          filtered.sort((a, b) => (a.viewedAt ?? 0) - (b.viewedAt ?? 0));
        } else if (sort === "viewedAt:desc") {
          filtered.sort((a, b) => (b.viewedAt ?? 0) - (a.viewedAt ?? 0));
        }
        const start = Number(url.searchParams.get("X-Plex-Container-Start") ?? "0");
        const size = Number(
          url.searchParams.get("X-Plex-Container-Size") ?? String(filtered.length)
        );
        const page = filtered.slice(start, start + size);
        container = {
          size: page.length,
          totalSize: filtered.length,
          Metadata: page,
        };
      }
    } else if (url.pathname === "/accounts") {
      container = { size: accounts.length, Account: accounts };
    } else if (url.pathname.startsWith("/library/metadata/")) {
      const ratingKey = url.pathname.replace("/library/metadata/", "");
      const item = metadata[ratingKey] as Record<string, unknown> | undefined;
      if (!item) {
        return new Response(null, { status: 404 });
      }
      const includeGuids = url.searchParams.get("includeGuids") === "1";
      const responseItem = includeGuids
        ? item
        : Object.fromEntries(
            Object.entries(item).filter(([key]) => key !== "Guid")
          );
      container = { size: 1, Metadata: [responseItem] };
    } else {
      const key = url.pathname.match(/^\/library\/sections\/(\d+)\/all$/)?.[1];
      const type = url.searchParams.get("type");
      const totalSize = TOTAL_SIZES[type ? `${key}:${type}` : `${key}`];

      if (totalSize === undefined) {
        return new Response(null, { status: 404 });
      }

      container = { totalSize };
    }

    return Response.json({ MediaContainer: container });
  });
}

function session(decisions?: { videoDecision: string; audioDecision: string }) {
  return {
    title: "Some title",
    type: "track",
    Player: { state: "playing", machineIdentifier: "id", platform: "web" },
    User: { id: "1", title: "user" },
    ...(decisions ? { TranscodeSession: decisions } : {}),
  };
}

describe("parsePlexExternalIds", () => {
  test("extracts imdb, tvdb, and tmdb from modern Guid array and legacy guid", () => {
    assert.deepEqual(
      parsePlexExternalIds(
        [
          { id: "imdb://tt0903747" },
          { id: "tvdb://81189" },
          { id: "tmdb://1396" },
        ],
        "plex://show/5d9c086fe9d5a1001f4d7f4b"
      ),
      {
        imdb: "tt0903747",
        tvdb: 81189,
        tmdb: 1396,
        guids: [
          "imdb://tt0903747",
          "tvdb://81189",
          "tmdb://1396",
          "plex://show/5d9c086fe9d5a1001f4d7f4b",
        ],
      }
    );
  });

  test("extracts legacy thetvdb guid when modern Guid array is absent", () => {
    assert.deepEqual(
      parsePlexExternalIds(
        undefined,
        "com.plexapp.agents.thetvdb://81189/1/1?lang=en"
      ),
      {
        tvdb: 81189,
        guids: ["com.plexapp.agents.thetvdb://81189/1/1?lang=en"],
      }
    );
  });

  test("preserves legacy guid without extracting series-level IDs when parseLegacyGuid is false", () => {
    assert.deepEqual(
      parsePlexExternalIds(
        [{ id: "imdb://tt11280742" }],
        "com.plexapp.agents.thetvdb://81189/1/1?lang=en",
        { parseLegacyGuid: false }
      ),
      {
        imdb: "tt11280742",
        guids: [
          "imdb://tt11280742",
          "com.plexapp.agents.thetvdb://81189/1/1?lang=en",
        ],
      }
    );
  });
});

describe("PlexMediaServer", () => {
  afterEach(() => {
    mock.restoreAll();
  });

  test("run reports each library with the counts that fit its type", async () => {
    mockPlex();
    const { plugin } = createPlugin();

    const data = await plugin.run();

    assert.deepEqual(data, [
      { plexVersion: "1.2.3", name: "Movies", count: 10, type: "movie-library" },
      {
        plexVersion: "1.2.3",
        name: "TV Shows",
        count: 20,
        type: "show-library",
        episodeCount: 200,
      },
      {
        plexVersion: "1.2.3",
        name: "Music",
        count: 30,
        type: "music-library",
        albumCount: 300,
        trackCount: 3000,
      },
      { plexVersion: "1.2.3", name: "Photos", count: 40, type: "photo-library" },
    ]);
  });

  test("run skips libraries of an unknown type", async () => {
    mockPlex({
      sections: [...SECTIONS.slice(0, 1), { key: 5, title: "Other", type: "x" }],
    });
    const { plugin } = createPlugin();

    const data = await plugin.run();

    assert.deepEqual(
      data.map(({ name }) => name),
      ["Movies"]
    );
  });

  test("run returns no session events when nothing is playing", async () => {
    mockPlex({ sections: [] });
    const { plugin } = createPlugin();

    assert.deepEqual(await plugin.run(), []);
  });

  test("run skips non-video sessions", async () => {
    mockPlex({
      sections: [],
      sessions: [
        session(),
        session({ videoDecision: "copy", audioDecision: "copy" }),
      ],
    });
    const { plugin } = createPlugin();

    assert.deepEqual(await plugin.run(), []);
  });

  test("run emits enriched viewing events for active TV episode sessions", async () => {
    mockPlex({
      sections: [],
      sessions: [
        {
          ratingKey: "2001",
          grandparentRatingKey: "1001",
          grandparentTitle: "Severance",
          title: "Good News About Hell",
          type: "episode",
          parentIndex: 1,
          index: 1,
          originallyAvailableAt: "2022-02-18",
          duration: 3_400_000,
          viewOffset: 3_200_000,
          Player: {
            state: "playing",
            machineIdentifier: "apple-tv",
            platform: "tvOS",
            product: "Plex for Apple TV",
            title: "Living Room Apple TV",
            local: true,
            relayed: false,
          },
          Session: {
            bandwidth: 24_000,
            location: "lan",
          },
          Media: [
            {
              videoResolution: "4k",
              bitrate: 22_500,
              videoCodec: "hevc",
              audioCodec: "eac3",
              audioChannels: 6,
              container: "mkv",
            },
          ],
          TranscodeSession: {
            videoDecision: "transcode",
            audioDecision: "copy",
            subtitleDecision: "burn",
            speed: 1.4,
            throttled: false,
            transcodeHwFullPipeline: true,
          },
          User: { id: "7", title: "thomas" },
        },
      ],
      metadata: {
        "1001": {
          ratingKey: "1001",
          title: "Severance",
          year: 2022,
          originallyAvailableAt: "2022-02-18",
          Guid: [{ id: "imdb://tt11280740" }, { id: "tvdb://371980" }],
        },
        "2001": {
          ratingKey: "2001",
          title: "Good News About Hell",
          parentIndex: 1,
          index: 1,
          duration: 3_400_000,
          Guid: [{ id: "imdb://tt11280742" }],
        },
      },
    });
    const { plugin } = createPlugin();

    const data = await plugin.run();
    const events = data.filter((item) => item.type === "plex-session");

    assert.equal(events.length, 1);
    const event = events[0];
    assert.equal(event.mediaType, "episode");
    assert.equal(event.name, "Severance - S01E01 - Good News About Hell");
    assert.equal(event.eventId, "session:plex-server-1:7:2001:apple-tv");
    assert.deepEqual(event.user, { id: "7", name: "thomas" });
    assert.deepEqual(event.player, {
      state: "playing",
      machineIdentifier: "apple-tv",
      platform: "tvOS",
      product: "Plex for Apple TV",
      title: "Living Room Apple TV",
      local: true,
      relayed: false,
    });
    assert.deepEqual(event.stream, {
      bandwidthKbps: 24_000,
      location: "lan",
      decision: "transcode",
      videoResolution: "4k",
      bitrateKbps: 22_500,
      videoCodec: "hevc",
      audioCodec: "eac3",
      audioChannels: 6,
      container: "mkv",
      transcode: {
        videoDecision: "transcode",
        audioDecision: "copy",
        subtitleDecision: "burn",
        speed: 1.4,
        throttled: false,
        hwAccelerated: true,
      },
    });
    assert.equal(event.playback.viewOffsetMs, 3_200_000);
    assert.equal(event.playback.durationMs, 3_400_000);
    assert.ok(event.playback.progress && event.playback.progress > 0.94);
    assert.deepEqual(event.show, {
      ratingKey: "1001",
      title: "Severance",
      year: 2022,
      originallyAvailableAt: "2022-02-18",
      externalIds: {
        imdb: "tt11280740",
        tvdb: 371980,
        guids: ["imdb://tt11280740", "tvdb://371980"],
      },
    });
    assert.equal(event.episode.season, 1);
    assert.equal(event.episode.episode, 1);
    assert.equal(event.episode.externalIds.imdb, "tt11280742");
  });

  test("run emits enriched viewing events for active movie sessions", async () => {
    mockPlex({
      sections: [],
      sessions: [
        {
          ratingKey: "9001",
          title: "Inception",
          type: "movie",
          year: 2010,
          originallyAvailableAt: "2010-07-16",
          duration: 8_880_000,
          viewOffset: 4_440_000,
          Player: {
            state: "playing",
            machineIdentifier: "apple-tv",
            platform: "tvOS",
            product: "Plex for Apple TV",
            title: "Living Room Apple TV",
            local: true,
            relayed: false,
          },
          Session: {
            bandwidth: 24_000,
            location: "lan",
          },
          Media: [
            {
              videoResolution: "4k",
              bitrate: 22_500,
              videoCodec: "hevc",
              audioCodec: "eac3",
              audioChannels: 6,
              container: "mkv",
            },
          ],
          TranscodeSession: {
            videoDecision: "transcode",
            audioDecision: "copy",
            subtitleDecision: "burn",
            speed: 1.4,
            throttled: false,
            transcodeHwFullPipeline: true,
          },
          User: { id: "7", title: "thomas" },
        },
      ],
      metadata: {
        "9001": {
          ratingKey: "9001",
          title: "Inception",
          year: 2010,
          originallyAvailableAt: "2010-07-16",
          duration: 8_880_000,
          Guid: [{ id: "imdb://tt1375666" }, { id: "tmdb://27205" }],
        },
      },
    });
    const { plugin } = createPlugin();

    const data = await plugin.run();
    const events = data.filter((item) => item.type === "plex-session");

    assert.equal(events.length, 1);
    const event = events[0];
    assert.equal(event.mediaType, "movie");
    assert.equal(event.name, "Inception (2010)");
    assert.equal(event.eventId, "session:plex-server-1:7:9001:apple-tv");
    assert.deepEqual(event.user, { id: "7", name: "thomas" });
    assert.deepEqual(event.player, {
      state: "playing",
      machineIdentifier: "apple-tv",
      platform: "tvOS",
      product: "Plex for Apple TV",
      title: "Living Room Apple TV",
      local: true,
      relayed: false,
    });
    assert.deepEqual(event.stream, {
      bandwidthKbps: 24_000,
      location: "lan",
      decision: "transcode",
      videoResolution: "4k",
      bitrateKbps: 22_500,
      videoCodec: "hevc",
      audioCodec: "eac3",
      audioChannels: 6,
      container: "mkv",
      transcode: {
        videoDecision: "transcode",
        audioDecision: "copy",
        subtitleDecision: "burn",
        speed: 1.4,
        throttled: false,
        hwAccelerated: true,
      },
    });
    assert.equal(event.playback.viewOffsetMs, 4_440_000);
    assert.equal(event.playback.durationMs, 8_880_000);
    assert.equal(event.playback.progress, 0.5);
    assert.deepEqual(event.movie, {
      ratingKey: "9001",
      title: "Inception",
      year: 2010,
      originallyAvailableAt: "2010-07-16",
      durationMs: 8_880_000,
      externalIds: {
        imdb: "tt1375666",
        tmdb: 27205,
        guids: ["imdb://tt1375666", "tmdb://27205"],
      },
    });
  });

  test("run emits new playback history events in chronological order and advances store cursor", async () => {
    const viewedAt1 = 1_766_100_000;
    const viewedAt2 = 1_766_103_600;

    mockPlex({
      sections: [],
      accounts: [{ id: 1, name: "thomas" }],
      history: [
        {
          historyKey: "/status/sessions/history/502",
          key: "/library/metadata/3002",
          ratingKey: "3002",
          grandparentKey: "/library/metadata/1001",
          grandparentTitle: "Severance",
          title: "Half Loop",
          type: "episode",
          parentIndex: 1,
          index: 2,
          viewedAt: viewedAt2,
          accountID: 1,
        },
        {
          historyKey: "/status/sessions/history/501",
          key: "/library/metadata/3001",
          ratingKey: "3001",
          grandparentKey: "/library/metadata/1001",
          grandparentTitle: "Severance",
          title: "Good News About Hell",
          type: "episode",
          parentIndex: 1,
          index: 1,
          viewedAt: viewedAt1,
          accountID: 1,
        },
        {
          historyKey: "/status/sessions/history/500",
          ratingKey: "9001",
          title: "Inception",
          type: "movie",
          viewedAt: viewedAt2,
          accountID: 1,
        },
        {
          historyKey: "/status/sessions/history/499",
          ratingKey: "8001",
          title: "Some Song",
          type: "track",
          viewedAt: viewedAt2,
          accountID: 1,
        },
      ],
      metadata: {
        "1001": {
          ratingKey: "1001",
          title: "Severance",
          year: 2022,
          Guid: [{ id: "imdb://tt11280740" }],
        },
        "3001": {
          ratingKey: "3001",
          title: "Good News About Hell",
          parentIndex: 1,
          index: 1,
          duration: 3_400_000,
        },
        "3002": {
          ratingKey: "3002",
          title: "Half Loop",
          parentIndex: 1,
          index: 2,
          duration: 3_300_000,
        },
        "9001": {
          ratingKey: "9001",
          title: "Inception",
          year: 2010,
          duration: 8_880_000,
          Guid: [{ id: "imdb://tt1375666" }, { id: "tmdb://27205" }],
        },
      },
    });

    const { plugin, getStore } = createPlugin({
      lastHistoryViewedAt: viewedAt1 - 10,
      lastHistoryKeys: "[]",
    });

    const firstRun = await plugin.run();
    const firstEvents = firstRun.filter(
      (item) => item.type === "plex-history"
    );

    assert.equal(firstEvents.length, 3);
    assert.equal(firstEvents[0].mediaType, "episode");
    assert.equal(firstEvents[0].episode.episode, 1);
    assert.deepEqual(firstEvents[0].user, { id: "1", name: "thomas" });
    assert.equal(firstEvents[0].show.externalIds.imdb, "tt11280740");
    assert.equal(firstEvents[1].mediaType, "episode");
    assert.equal(firstEvents[1].episode.episode, 2);
    assert.equal(firstEvents[2].mediaType, "movie");
    assert.equal(firstEvents[2].name, "Inception (2010)");
    assert.equal(firstEvents[2].movie.externalIds.imdb, "tt1375666");
    assert.equal(firstEvents[2].playback.durationMs, 8_880_000);
    // Cursor is not persisted until commit() is called after durable enqueue
    assert.equal(getStore()?.lastHistoryViewedAt, viewedAt1 - 10);

    plugin.markEnqueued()?.commit();
    assert.equal(getStore()?.lastHistoryViewedAt, viewedAt2);

    // Second run with the same history should emit no duplicate history events
    const secondRun = await plugin.run();
    const secondEvents = secondRun.filter(
      (item) => item.type === "plex-history"
    );
    assert.equal(secondEvents.length, 0);
  });

  test("run paginates playback history beyond a single page before advancing cursor", async () => {
    const baseTime = 1_766_200_000;
    // 55 episodes sorted newest-first as returned by Plex
    const history = Array.from({ length: 55 }, (_, i) => {
      const episodeNumber = 55 - i;
      return {
        historyKey: `/status/sessions/history/${episodeNumber}`,
        ratingKey: `ep-${episodeNumber}`,
        grandparentRatingKey: "show-1",
        grandparentTitle: "Long Show",
        title: `Episode ${episodeNumber}`,
        type: "episode",
        parentIndex: 1,
        index: episodeNumber,
        viewedAt: baseTime + episodeNumber * 60,
        accountID: 1,
      };
    });

    mockPlex({
      sections: [],
      history,
      metadata: {
        "show-1": { ratingKey: "show-1", title: "Long Show", year: 2020 },
      },
    });

    const { plugin, getStore } = createPlugin({
      lastHistoryViewedAt: baseTime,
      lastHistoryKeys: "[]",
    });

    const data = await plugin.run();
    plugin.markEnqueued()?.commit();
    const events = data.filter((item) => item.type === "plex-history");

    assert.equal(events.length, 55);
    assert.equal(events[0].mediaType, "episode");
    assert.equal(events[0].episode.episode, 1);
    assert.equal(events[54].mediaType, "episode");
    assert.equal(events[54].episode.episode, 55);
    assert.equal(getStore()?.lastHistoryViewedAt, baseTime + 55 * 60);
  });

  test("run advances history cursor across non-video records without emitting them", async () => {
    const baseTime = 1_766_300_000;

    mockPlex({
      sections: [],
      history: [
        {
          historyKey: "/status/sessions/history/track-2",
          ratingKey: "t-2",
          title: "Track Two",
          type: "track",
          viewedAt: baseTime + 120,
          accountID: 1,
        },
        {
          historyKey: "/status/sessions/history/track-1",
          ratingKey: "t-1",
          title: "Track One",
          type: "track",
          viewedAt: baseTime + 60,
          accountID: 1,
        },
      ],
    });

    const { plugin, getStore } = createPlugin({
      lastHistoryViewedAt: baseTime,
      lastHistoryKeys: "[]",
    });

    const data = await plugin.run();
    plugin.markEnqueued()?.commit();
    const events = data.filter((item) => item.type === "plex-history");

    assert.equal(events.length, 0);
    assert.equal(getStore()?.lastHistoryViewedAt, baseTime + 120);
  });

  test("run leaves persisted history cursor unchanged in dry-run mode", async () => {
    const baseTime = 1_766_400_000;
    const originalDryRun = args.values["dry-run"];
    (args.values as { "dry-run": boolean })["dry-run"] = true;

    try {
      mockPlex({
        sections: [],
        history: [
          {
            historyKey: "/status/sessions/history/ep-dry",
            ratingKey: "ep-1",
            grandparentRatingKey: "show-1",
            grandparentTitle: "Dry Run Show",
            title: "Pilot",
            type: "episode",
            parentIndex: 1,
            index: 1,
            viewedAt: baseTime + 60,
            accountID: 1,
          },
        ],
        metadata: {
          "show-1": { ratingKey: "show-1", title: "Dry Run Show" },
        },
      });

      const { plugin, getStore } = createPlugin({
        lastHistoryViewedAt: baseTime,
        lastHistoryKeys: "[]",
      });

      const data = await plugin.run();
      plugin.markEnqueued()?.commit();
      const events = data.filter((item) => item.type === "plex-history");

      assert.equal(events.length, 1);
      assert.equal(getStore()?.lastHistoryViewedAt, baseTime);
    } finally {
      (args.values as { "dry-run": boolean })["dry-run"] = originalDryRun;
    }
  });

  test("run still returns library and session events if history endpoint fails", async () => {
    mockPlex({ sections: [], historyStatus: 500 });
    const { plugin } = createPlugin();

    const data = await plugin.run();

    assert.deepEqual(data, []);
  });

  test("run includes Plex session identifier in session eventId and excludes legacy series GUID from episode externalIds", async () => {
    mockPlex({
      sections: [],
      sessions: [
        {
          sessionKey: "42",
          ratingKey: "2001",
          grandparentRatingKey: "1001",
          grandparentTitle: "Breaking Bad",
          title: "Pilot",
          type: "episode",
          parentIndex: 1,
          index: 1,
          Player: {
            state: "playing",
            machineIdentifier: "apple-tv",
            platform: "tvOS",
          },
          Session: {
            id: "playback-session-1",
            bandwidth: 12_000,
            location: "lan",
          },
          User: { id: "7", title: "thomas" },
        },
        {
          sessionKey: "43",
          ratingKey: "9001",
          title: "Inception",
          type: "movie",
          year: 2010,
          Player: {
            state: "playing",
            machineIdentifier: "apple-tv",
            platform: "tvOS",
          },
          User: { id: "7", title: "thomas" },
        },
      ],
      metadata: {
        "1001": {
          ratingKey: "1001",
          title: "Breaking Bad",
          guid: "com.plexapp.agents.thetvdb://81189?lang=en",
        },
        "2001": {
          ratingKey: "2001",
          title: "Pilot",
          parentIndex: 1,
          index: 1,
          guid: "com.plexapp.agents.thetvdb://81189/1/1?lang=en",
          Guid: [{ id: "imdb://tt0959621" }],
        },
        "9001": {
          ratingKey: "9001",
          title: "Inception",
          year: 2010,
        },
      },
    });
    const { plugin } = createPlugin();

    const data = await plugin.run();
    const events = data.filter((item) => item.type === "plex-session");

    assert.equal(events.length, 2);
    const episodeEvent = events[0];
    assert.equal(episodeEvent.mediaType, "episode");
    assert.equal(
      episodeEvent.eventId,
      "session:plex-server-1:7:2001:apple-tv:playback-session-1"
    );
    assert.equal(episodeEvent.show.externalIds.tvdb, 81189);
    assert.equal(episodeEvent.episode.externalIds.tvdb, undefined);
    assert.equal(episodeEvent.episode.externalIds.imdb, "tt0959621");
    assert.deepEqual(episodeEvent.episode.externalIds.guids, [
      "imdb://tt0959621",
      "com.plexapp.agents.thetvdb://81189/1/1?lang=en",
    ]);

    const movieEvent = events[1];
    assert.equal(movieEvent.mediaType, "movie");
    assert.equal(movieEvent.eventId, "session:plex-server-1:7:9001:apple-tv:43");
  });

  test("run initializes persisted history cursor on an empty first poll unless in dry-run mode", async () => {
    mockPlex({ sections: [], history: [] });
    const { plugin, getStore } = createPlugin();

    const before = Math.floor(Date.now() / 1000);
    await plugin.run();
    assert.equal(getStore(), undefined);
    plugin.markEnqueued()?.commit();
    const after = Math.floor(Date.now() / 1000);

    const store = getStore();
    assert.ok(store);
    assert.ok(store.lastHistoryViewedAt >= before && store.lastHistoryViewedAt <= after);
    assert.equal(store.lastHistoryKeys, "[]");

    // Dry-run mode should not initialize the cursor
    const originalDryRun = args.values["dry-run"];
    (args.values as { "dry-run": boolean })["dry-run"] = true;
    try {
      const { plugin: dryPlugin, getStore: getDryStore } = createPlugin();
      await dryPlugin.run();
      assert.equal(dryPlugin.markEnqueued(), undefined);
      assert.equal(getDryStore(), undefined);
    } finally {
      (args.values as { "dry-run": boolean })["dry-run"] = originalDryRun;
    }
  });

  test("run deduplicates history records repeated across paginated responses", async () => {
    const baseTime = 1_766_500_000;
    const repeatedRecord = {
      historyKey: "/status/sessions/history/50",
      ratingKey: "ep-50",
      grandparentRatingKey: "show-1",
      grandparentTitle: "Long Show",
      title: "Episode 50",
      type: "episode",
      parentIndex: 1,
      index: 50,
      viewedAt: baseTime + 50 * 60,
      accountID: 1,
    };

    mock.method(globalThis, "fetch", async (input: string) => {
      const url = new URL(input);
      if (url.pathname === "/identity") {
        return Response.json({
          MediaContainer: { version: "1.2.3", machineIdentifier: "plex-server-1" },
        });
      }
      if (url.pathname === "/library/sections") {
        return Response.json({ MediaContainer: { size: 0, Directory: [] } });
      }
      if (url.pathname === "/status/sessions") {
        return Response.json({ MediaContainer: { size: 0 } });
      }
      if (url.pathname === "/accounts") {
        return Response.json({ MediaContainer: { size: 0, Account: [] } });
      }
      if (url.pathname === "/library/metadata/show-1") {
        return Response.json({
          MediaContainer: {
            size: 1,
            Metadata: [{ ratingKey: "show-1", title: "Long Show", year: 2020 }],
          },
        });
      }
      if (url.pathname === "/status/sessions/history/all") {
        const start = Number(url.searchParams.get("X-Plex-Container-Start") ?? "0");
        if (start === 0) {
          const page1 = Array.from({ length: 49 }, (_, i) => {
            const n = 99 - i;
            return {
              historyKey: `/status/sessions/history/${n}`,
              ratingKey: `ep-${n}`,
              grandparentRatingKey: "show-1",
              grandparentTitle: "Long Show",
              title: `Episode ${n}`,
              type: "episode",
              parentIndex: 1,
              index: n,
              viewedAt: baseTime + n * 60,
              accountID: 1,
            };
          });
          page1.push(repeatedRecord);
          return Response.json({
            MediaContainer: { size: 50, totalSize: 52, Metadata: page1 },
          });
        }
        // Page 2 repeats repeatedRecord at its boundary (simulating a new watch inserted mid-pagination)
        return Response.json({
          MediaContainer: {
            size: 2,
            totalSize: 52,
            Metadata: [
              repeatedRecord,
              {
                historyKey: "/status/sessions/history/49",
                ratingKey: "ep-49",
                grandparentRatingKey: "show-1",
                grandparentTitle: "Long Show",
                title: "Episode 49",
                type: "episode",
                parentIndex: 1,
                index: 49,
                viewedAt: baseTime + 49 * 60,
                accountID: 1,
              },
            ],
          },
        });
      }
      return new Response(null, { status: 404 });
    });

    const { plugin } = createPlugin({
      lastHistoryViewedAt: baseTime,
      lastHistoryKeys: "[]",
    });

    const data = await plugin.run();
    const events = data.filter((item) => item.type === "plex-history");

    assert.equal(events.length, 51);
    const ids = events.map((e) => e.eventId);
    assert.equal(new Set(ids).size, 51);
  });

  test("run stops paginating after 100 unseen records and advances cursor incrementally", async () => {
    const baseTime = 1_766_600_000;
    const history = Array.from({ length: 120 }, (_, i) => {
      const episodeNumber = i + 1;
      return {
        historyKey: `/status/sessions/history/${episodeNumber}`,
        ratingKey: `ep-${episodeNumber}`,
        grandparentRatingKey: "show-1",
        grandparentTitle: "Backlog Show",
        title: `Episode ${episodeNumber}`,
        type: "episode",
        parentIndex: 1,
        index: episodeNumber,
        viewedAt: baseTime + episodeNumber * 60,
        accountID: 1,
      };
    });

    const fetchMock = mockPlex({
      sections: [],
      history,
      metadata: {
        "show-1": { ratingKey: "show-1", title: "Backlog Show", year: 2020 },
      },
    });

    const { plugin, getStore } = createPlugin({
      lastHistoryViewedAt: baseTime,
      lastHistoryKeys: "[]",
    });

    const firstData = await plugin.run();
    const firstHistoryCalls = fetchMock.mock.calls.filter((call) =>
      String(call.arguments[0]).includes("/status/sessions/history/all")
    );
    assert.equal(firstHistoryCalls.length, 2);

    const firstEvents = firstData.filter((item) => item.type === "plex-history");
    assert.equal(firstEvents.length, 100);
    assert.equal(firstEvents[0].mediaType, "episode");
    assert.equal(firstEvents[0].episode.episode, 1);
    assert.equal(firstEvents[99].mediaType, "episode");
    assert.equal(firstEvents[99].episode.episode, 100);
    plugin.markEnqueued()?.commit();
    assert.equal(getStore()?.lastHistoryViewedAt, baseTime + 100 * 60);

    const secondData = await plugin.run();
    const secondEvents = secondData.filter((item) => item.type === "plex-history");
    assert.equal(secondEvents.length, 20);
    assert.equal(secondEvents[0].mediaType, "episode");
    assert.equal(secondEvents[0].episode.episode, 101);
    assert.equal(secondEvents[19].mediaType, "episode");
    assert.equal(secondEvents[19].episode.episode, 120);
    plugin.markEnqueued()?.commit();
    assert.equal(getStore()?.lastHistoryViewedAt, baseTime + 120 * 60);
  });

  test("markEnqueued prevents duplicate history re-emission while Datadog flush is retrying before commit", async () => {
    const baseTime = 1_766_700_000;
    mockPlex({
      sections: [],
      history: [
        {
          historyKey: "/status/sessions/history/1",
          ratingKey: "ep-1",
          grandparentRatingKey: "show-1",
          grandparentTitle: "Retry Show",
          title: "Episode 1",
          type: "episode",
          parentIndex: 1,
          index: 1,
          viewedAt: baseTime + 60,
          accountID: 1,
        },
      ],
      metadata: {
        "show-1": { ratingKey: "show-1", title: "Retry Show", year: 2024 },
      },
    });

    const { plugin: firstRunPlugin, getStore } = createPlugin({
      lastHistoryViewedAt: baseTime,
      lastHistoryKeys: "[]",
    });

    const firstData = await firstRunPlugin.run();
    assert.equal(
      firstData.filter((item) => item.type === "plex-history").length,
      1
    );
    const checkpoint = firstRunPlugin.markEnqueued();
    assert.ok(checkpoint);
    // Persisted cursor has not advanced yet because Datadog flush hasn't succeeded
    assert.equal(getStore()?.lastHistoryViewedAt, baseTime);

    // Next tick instantiates a new plugin instance while firstRunPlugin is still uncommitted
    const { plugin: secondRunPlugin } = createPlugin(getStore());
    const secondData = await secondRunPlugin.run();
    assert.equal(
      secondData.filter((item) => item.type === "plex-history").length,
      0
    );
    assert.equal(secondRunPlugin.markEnqueued(), undefined);

    // Releasing on a non-retryable rejection allows replay without advancing persisted cursor
    checkpoint.release();
    assert.equal(getStore()?.lastHistoryViewedAt, baseTime);

    const { plugin: replayPlugin, getStore: getReplayStore } = createPlugin(
      getStore()
    );
    const replayData = await replayPlugin.run();
    assert.equal(
      replayData.filter((item) => item.type === "plex-history").length,
      1
    );
    const replayCheckpoint = replayPlugin.markEnqueued();
    assert.ok(replayCheckpoint);

    // Once Datadog flush succeeds, commit persists the cursor and clears in-flight state
    replayCheckpoint.commit();
    assert.equal(getReplayStore()?.lastHistoryViewedAt, baseTime + 60);
  });

  test("commit clears in-flight cursor without throwing if store.set fails", async () => {
    const baseTime = 1_766_800_000;
    mockPlex({
      sections: [],
      history: [
        {
          historyKey: "/status/sessions/history/1",
          ratingKey: "ep-1",
          grandparentRatingKey: "show-1",
          grandparentTitle: "Disk Full Show",
          title: "Episode 1",
          type: "episode",
          parentIndex: 1,
          index: 1,
          viewedAt: baseTime + 60,
          accountID: 1,
        },
      ],
      metadata: {
        "show-1": { ratingKey: "show-1", title: "Disk Full Show", year: 2024 },
      },
    });

    const { plugin, getStore } = createPlugin({
      lastHistoryViewedAt: baseTime,
      lastHistoryKeys: "[]",
    });
    const store = (plugin as unknown as { store: StoreLike }).store;
    mock.method(store, "set", () => {
      throw new Error("ENOSPC");
    });

    await plugin.run();
    const checkpoint = plugin.markEnqueued();
    assert.ok(checkpoint);

    // Must not throw and must clear in-flight cursor so subsequent poll can replay
    assert.doesNotThrow(() => checkpoint.commit());
    assert.equal(getStore()?.lastHistoryViewedAt, baseTime);

    const { plugin: nextPlugin } = createPlugin(getStore());
    const nextData = await nextPlugin.run();
    assert.equal(
      nextData.filter((item) => item.type === "plex-history").length,
      1
    );
  });
});
