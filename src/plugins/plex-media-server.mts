import { agent, AbstractPlugin, HTTP_TIMEOUT } from "../shared/index.mts";

type Library = MovieLibrary | ShowLibrary | MusicLibrary | PhotoLibrary;

type AbstractLibrary = {
  name: string;
  count: number;
  plexVersion: string;
};

type MovieLibrary = AbstractLibrary & {
  type: typeof TYPE.Movie;
};

type ShowLibrary = AbstractLibrary & {
  type: typeof TYPE.Show;
  episodeCount: number;
};

type MusicLibrary = AbstractLibrary & {
  type: typeof TYPE.Music;
  albumCount: number;
  trackCount: number;
};

type PhotoLibrary = AbstractLibrary & {
  type: typeof TYPE.Photo;
};

export type PlexExternalIds = {
  imdb?: string;
  tvdb?: number;
  tmdb?: number;
  guids: string[];
};

export type PlexShowMetadata = {
  ratingKey?: string;
  title: string;
  year?: number;
  originallyAvailableAt?: string;
  externalIds: PlexExternalIds;
};

export type PlexEpisodeMetadata = {
  ratingKey?: string;
  title: string;
  season?: number;
  episode?: number;
  originallyAvailableAt?: string;
  durationMs?: number;
  externalIds: PlexExternalIds;
};

export type PlexMovieMetadata = {
  ratingKey?: string;
  title: string;
  year?: number;
  originallyAvailableAt?: string;
  durationMs?: number;
  externalIds: PlexExternalIds;
};

export type PlexStreamMetadata = {
  bandwidthKbps?: number;
  location?: "lan" | "wan";
  decision: "direct_play" | "direct_stream" | "transcode";
  videoResolution?: string;
  bitrateKbps?: number;
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: number;
  container?: string;
  transcode?: {
    videoDecision?: string;
    audioDecision?: string;
    subtitleDecision?: string;
    speed?: number;
    throttled?: boolean;
    hwAccelerated?: boolean;
  };
};

type PlexPlaybackEventBase = {
  name: string;
  plexVersion: string;
  serverMachineIdentifier: string;
  eventId: string;
  occurredAt: string;
  user: {
    id: string;
    name?: string;
  };
  playback: {
    viewOffsetMs?: number;
    durationMs?: number;
    progress?: number;
    viewCount?: number;
    viewedAt?: string;
  };
};

type PlexSessionEventFields = PlexPlaybackEventBase & {
  type: typeof TYPE.Session;
  player: {
    state: "playing" | "paused" | "stopped" | "buffering";
    machineIdentifier: string;
    platform: string;
    product?: string;
    device?: string;
    title?: string;
    local?: boolean;
    relayed?: boolean;
  };
  stream: PlexStreamMetadata;
};

type PlexHistoryEventFields = PlexPlaybackEventBase & {
  type: typeof TYPE.History;
};

type PlexMediaPayload =
  | {
      mediaType: "episode";
      show: PlexShowMetadata;
      episode: PlexEpisodeMetadata;
    }
  | {
      mediaType: "movie";
      movie: PlexMovieMetadata;
    };

export type PlexSessionEvent = PlexSessionEventFields & PlexMediaPayload;
export type PlexHistoryEvent = PlexHistoryEventFields & PlexMediaPayload;

export type PlexPluginData = Library | PlexSessionEvent | PlexHistoryEvent;

const TYPE = {
  Movie: "movie-library",
  Show: "show-library",
  Music: "music-library",
  Photo: "photo-library",
  Session: "plex-session",
  History: "plex-history",
} as const;

/**
 * Plex metadata type ids, used to count the items of a given type in a library section.
 */
const METADATA_TYPE = {
  Episode: 4,
  Album: 9,
  Track: 10,
} as const;

/**
 * Plex library section types this plugin reports on.
 */
const LIBRARY_SECTION_TYPES = ["movie", "show", "artist", "photo"] as const;

/**
 * On a fresh store (first run), look back 24 hours so recently watched episodes
 * are captured without replaying years of historical Plex data.
 */
const INITIAL_HISTORY_LOOKBACK_SECONDS = 24 * 60 * 60;
const HISTORY_PAGE_SIZE = 50;
const MAX_HISTORY_EVENTS_PER_RUN = 100;

const CONFIG = ["PLEX_HOST", "PLEX_TOKEN"] as const;

export function parsePlexExternalIds(
  guids?: Array<{ id: string }>,
  legacyGuid?: string,
  { parseLegacyGuid = true }: { parseLegacyGuid?: boolean } = {}
): PlexExternalIds {
  const raw = new Set<string>();
  const parseable = new Set<string>();

  for (const entry of guids ?? []) {
    if (entry.id) {
      raw.add(entry.id);
      parseable.add(entry.id);
    }
  }

  if (legacyGuid) {
    raw.add(legacyGuid);
    if (parseLegacyGuid) {
      parseable.add(legacyGuid);
    }
  }

  const rawList = Array.from(raw);
  let imdb: string | undefined;
  let tvdb: number | undefined;
  let tmdb: number | undefined;

  for (const value of Array.from(parseable)) {
    if (!imdb) {
      const match = value.match(/(?:^|\/\/)(tt\d+)/i);
      if (match?.[1]) {
        imdb = match[1].toLowerCase();
      }
    }

    if (tvdb === undefined) {
      const match = value.match(/(?:tvdb|thetvdb):\/\/(\d+)/i);
      if (match?.[1]) {
        tvdb = Number(match[1]);
      }
    }

    if (tmdb === undefined) {
      const match = value.match(/(?:tmdb|themoviedb):\/\/(\d+)/i);
      if (match?.[1]) {
        tmdb = Number(match[1]);
      }
    }
  }

  return {
    ...(imdb ? { imdb } : {}),
    ...(tvdb !== undefined && Number.isFinite(tvdb) ? { tvdb } : {}),
    ...(tmdb !== undefined && Number.isFinite(tmdb) ? { tmdb } : {}),
    guids: rawList,
  };
}

function extractRatingKey(key?: string): string | undefined {
  if (!key) {
    return undefined;
  }

  const match = key.match(/\/library\/metadata\/([^/?]+)/);
  return match?.[1] ?? key;
}

function formatEpisodeLabel(
  showTitle: string,
  season?: number,
  episode?: number,
  episodeTitle?: string
): string {
  const code =
    season !== undefined && episode !== undefined
      ? `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`
      : undefined;

  return [showTitle, code, episodeTitle].filter(Boolean).join(" - ");
}

function formatMovieLabel(title: string, year?: number): string {
  return year !== undefined ? `${title} (${year})` : title;
}

function getStreamDecision(
  item: PlexSessionItem
): "direct_play" | "direct_stream" | "transcode" {
  const ts = item.TranscodeSession;
  if (!ts) {
    return "direct_play";
  }

  if (
    ts.videoDecision === "transcode" ||
    ts.audioDecision === "transcode" ||
    ts.subtitleDecision === "burn"
  ) {
    return "transcode";
  }

  return "direct_stream";
}

function getSessionLocation(item: PlexSessionItem): "lan" | "wan" | undefined {
  if (item.Session?.location === "lan" || item.Session?.location === "wan") {
    return item.Session.location;
  }
  if (item.Player.local === true) {
    return "lan";
  }
  if (item.Player.local === false) {
    return "wan";
  }
  return undefined;
}

function isHwTranscode(ts?: PlexSessionItem["TranscodeSession"]): boolean {
  if (!ts) {
    return false;
  }
  return Boolean(
    ts.transcodeHwFullPipeline ||
      ts.transcodeHwDecoding ||
      ts.transcodeHwEncoding
  );
}

function buildStreamMetadata(item: PlexSessionItem): PlexStreamMetadata {
  const decision = getStreamDecision(item);
  const location = getSessionLocation(item);
  const bandwidthKbps = item.Session?.bandwidth;
  const media = item.Media?.[0];
  const ts = item.TranscodeSession;

  return {
    ...(bandwidthKbps !== undefined ? { bandwidthKbps } : {}),
    ...(location ? { location } : {}),
    decision,
    ...(media?.videoResolution
      ? { videoResolution: media.videoResolution }
      : {}),
    ...(media?.bitrate !== undefined ? { bitrateKbps: media.bitrate } : {}),
    ...(media?.videoCodec ? { videoCodec: media.videoCodec } : {}),
    ...(media?.audioCodec ? { audioCodec: media.audioCodec } : {}),
    ...(media?.audioChannels !== undefined
      ? { audioChannels: media.audioChannels }
      : {}),
    ...(media?.container ? { container: media.container } : {}),
    ...(ts
      ? {
          transcode: {
            ...(ts.videoDecision ? { videoDecision: ts.videoDecision } : {}),
            ...(ts.audioDecision ? { audioDecision: ts.audioDecision } : {}),
            ...(ts.subtitleDecision
              ? { subtitleDecision: ts.subtitleDecision }
              : {}),
            ...(ts.speed !== undefined ? { speed: ts.speed } : {}),
            ...(ts.throttled !== undefined ? { throttled: ts.throttled } : {}),
            hwAccelerated: isHwTranscode(ts),
          },
        }
      : {}),
  };
}

export class PlexMediaServer extends AbstractPlugin<
  PlexPluginData,
  typeof CONFIG
> {
  static readonly description = "Plex Media Server library";

  private static inFlightHistoryCursor: {
    lastHistoryViewedAt: number;
    lastHistoryKeys: string;
  } | null = null;

  private readonly metadataCache = new Map<
    string,
    PlexMetadataItem | null
  >();
  private pendingHistoryCursor: {
    lastHistoryViewedAt: number;
    lastHistoryKeys: string;
  } | null = null;

  constructor() {
    super(CONFIG);
  }

  private async fetch<T extends PlexEndpoint>(
    endpoint: T,
    params?: Record<string, string>
  ): Promise<PlexResponse<T>> {
    const paramsString = new URLSearchParams(params).toString();
    const query = paramsString ? `?${paramsString}` : "";

    const response = await fetch(
      `https://${this.config.PLEX_HOST}${endpoint}${query}`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          "X-Plex-Token": this.config.PLEX_TOKEN,
        },
        signal: AbortSignal.timeout(HTTP_TIMEOUT),
        // @ts-expect-error - dispatcher is not defined in the fetch API types
        dispatcher: agent,
      }
    );

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const json = (await response.json()) as { MediaContainer: PlexResponse<T> };

    return json.MediaContainer;
  }

  private async getMediaSectionCount(
    key: number,
    params: Record<string, number> = {}
  ) {
    const stringParams: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) {
      stringParams[k] = String(v);
    }

    const { totalSize } = await this.fetch(`/library/sections/${key}/all`, {
      ...stringParams,
      "X-Plex-Container-Size": "0",
      "X-Plex-Container-Start": "0",
    });

    return totalSize;
  }

  private async getLibrary(
    section: PlexLibrarySection,
    plexVersion: string
  ): Promise<Library | undefined> {
    // The API can return section types this plugin doesn't know about
    if (!(LIBRARY_SECTION_TYPES as readonly string[]).includes(section.type)) {
      this.logger.debug(
        `Skipping library "${section.title}" of unsupported type "${section.type}"`
      );
      return undefined;
    }

    const library: AbstractLibrary = {
      plexVersion,
      name: section.title,
      count: await this.getMediaSectionCount(section.key),
    };

    switch (section.type) {
      case "movie":
        return { ...library, type: TYPE.Movie };

      case "show":
        return {
          ...library,
          type: TYPE.Show,
          episodeCount: await this.getMediaSectionCount(section.key, {
            type: METADATA_TYPE.Episode,
          }),
        };

      case "artist":
        return {
          ...library,
          type: TYPE.Music,
          albumCount: await this.getMediaSectionCount(section.key, {
            type: METADATA_TYPE.Album,
          }),
          trackCount: await this.getMediaSectionCount(section.key, {
            type: METADATA_TYPE.Track,
          }),
        };

      case "photo":
        return { ...library, type: TYPE.Photo };
    }
  }

  private async getMetadata(
    ratingKey?: string
  ): Promise<PlexMetadataItem | null> {
    if (!ratingKey) {
      return null;
    }

    if (this.metadataCache.has(ratingKey)) {
      return this.metadataCache.get(ratingKey) ?? null;
    }

    try {
      const container = await this.fetch(`/library/metadata/${ratingKey}`, {
        includeGuids: "1",
      });
      const item = container.Metadata?.[0] ?? null;
      this.metadataCache.set(ratingKey, item);
      return item;
    } catch (error) {
      this.logger.debug(
        `Could not fetch Plex metadata for ratingKey ${ratingKey}: ${error instanceof Error ? error.message : String(error)}`
      );
      this.metadataCache.set(ratingKey, null);
      return null;
    }
  }

  private async getAccountsMap(): Promise<Map<string, string>> {
    const accounts = new Map<string, string>();

    try {
      const container = await this.fetch("/accounts");
      for (const account of container.Account ?? []) {
        if (account.id !== undefined && account.name) {
          accounts.set(String(account.id), account.name);
        }
      }
    } catch (error) {
      this.logger.debug(
        `Could not fetch Plex accounts: ${error instanceof Error ? error.message : String(error)}`
      );
    }

    return accounts;
  }

  private async buildShowAndEpisodeMetadata(input: {
    showRatingKey?: string;
    showTitle: string;
    episodeRatingKey?: string;
    episodeTitle: string;
    season?: number;
    episode?: number;
    originallyAvailableAt?: string;
    durationMs?: number;
    episodeGuids?: Array<{ id: string }>;
    episodeLegacyGuid?: string;
  }): Promise<{ show: PlexShowMetadata; episode: PlexEpisodeMetadata }> {
    const [showMeta, episodeMeta] = await Promise.all([
      this.getMetadata(input.showRatingKey),
      this.getMetadata(input.episodeRatingKey),
    ]);

    const resolvedShowRatingKey =
      showMeta?.ratingKey ??
      input.showRatingKey ??
      extractRatingKey(episodeMeta?.grandparentKey) ??
      episodeMeta?.grandparentRatingKey;

    const resolvedShowMeta =
      showMeta ??
      (resolvedShowRatingKey && resolvedShowRatingKey !== input.showRatingKey
        ? await this.getMetadata(resolvedShowRatingKey)
        : null);

    const showYear = resolvedShowMeta?.year;
    const showAired = resolvedShowMeta?.originallyAvailableAt;

    const show: PlexShowMetadata = {
      ...(resolvedShowRatingKey ? { ratingKey: resolvedShowRatingKey } : {}),
      title: resolvedShowMeta?.title ?? input.showTitle,
      ...(showYear !== undefined ? { year: showYear } : {}),
      ...(showAired ? { originallyAvailableAt: showAired } : {}),
      externalIds: parsePlexExternalIds(
        resolvedShowMeta?.Guid,
        resolvedShowMeta?.guid
      ),
    };

    const season = input.season ?? episodeMeta?.parentIndex;
    const episodeNumber = input.episode ?? episodeMeta?.index;
    const originallyAvailableAt =
      input.originallyAvailableAt ?? episodeMeta?.originallyAvailableAt;
    const durationMs = input.durationMs ?? episodeMeta?.duration;
    const episodeRatingKey = input.episodeRatingKey ?? episodeMeta?.ratingKey;

    const episode: PlexEpisodeMetadata = {
      ...(episodeRatingKey ? { ratingKey: episodeRatingKey } : {}),
      title: input.episodeTitle || episodeMeta?.title || "",
      ...(season !== undefined ? { season } : {}),
      ...(episodeNumber !== undefined ? { episode: episodeNumber } : {}),
      ...(originallyAvailableAt ? { originallyAvailableAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      externalIds: parsePlexExternalIds(
        episodeMeta?.Guid ?? input.episodeGuids,
        episodeMeta?.guid ?? input.episodeLegacyGuid,
        { parseLegacyGuid: false }
      ),
    };

    return { show, episode };
  }

  private async buildMovieMetadata(input: {
    movieRatingKey?: string;
    movieTitle: string;
    year?: number;
    originallyAvailableAt?: string;
    durationMs?: number;
    movieGuids?: Array<{ id: string }>;
    movieLegacyGuid?: string;
  }): Promise<PlexMovieMetadata> {
    const movieMeta = await this.getMetadata(input.movieRatingKey);

    const ratingKey = input.movieRatingKey ?? movieMeta?.ratingKey;
    const year = input.year ?? movieMeta?.year;
    const originallyAvailableAt =
      input.originallyAvailableAt ?? movieMeta?.originallyAvailableAt;
    const durationMs = input.durationMs ?? movieMeta?.duration;

    return {
      ...(ratingKey ? { ratingKey } : {}),
      title: movieMeta?.title ?? input.movieTitle,
      ...(year !== undefined ? { year } : {}),
      ...(originallyAvailableAt ? { originallyAvailableAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      externalIds: parsePlexExternalIds(
        movieMeta?.Guid ?? input.movieGuids,
        movieMeta?.guid ?? input.movieLegacyGuid
      ),
    };
  }

  private async getSessionEvents(
    plexVersion: string,
    serverMachineIdentifier: string
  ): Promise<PlexSessionEvent[]> {
    const { Metadata: sessionItems = [] } =
      await this.fetch("/status/sessions");

    const sessionEvents: PlexSessionEvent[] = [];
    const nowIso = new Date().toISOString();

    for (const item of sessionItems) {
      if (item.type !== "episode" && item.type !== "movie") {
        continue;
      }

      const userId = String(item.User.id);
      const user = {
        id: userId,
        ...(item.User.title ? { name: item.User.title } : {}),
      };
      const player = {
        state: item.Player.state,
        machineIdentifier: item.Player.machineIdentifier,
        platform: item.Player.platform,
        ...(item.Player.product ? { product: item.Player.product } : {}),
        ...(item.Player.device ? { device: item.Player.device } : {}),
        ...(item.Player.title ? { title: item.Player.title } : {}),
        ...(item.Player.local !== undefined ? { local: item.Player.local } : {}),
        ...(item.Player.relayed !== undefined
          ? { relayed: item.Player.relayed }
          : {}),
      };
      const stream = buildStreamMetadata(item);
      const sessionIdentifier = item.Session?.id ?? item.sessionKey;

      if (item.type === "movie") {
        const movieRatingKey = item.ratingKey ?? extractRatingKey(item.key);
        const movie = await this.buildMovieMetadata({
          ...(movieRatingKey ? { movieRatingKey } : {}),
          movieTitle: item.title,
          ...(item.year !== undefined ? { year: item.year } : {}),
          ...(item.originallyAvailableAt
            ? { originallyAvailableAt: item.originallyAvailableAt }
            : {}),
          ...(item.duration !== undefined ? { durationMs: item.duration } : {}),
          ...(item.Guid ? { movieGuids: item.Guid } : {}),
          ...(item.guid ? { movieLegacyGuid: item.guid } : {}),
        });

        const durationMs = item.duration ?? movie.durationMs;
        const viewOffsetMs = item.viewOffset;
        const progress =
          durationMs && durationMs > 0 && viewOffsetMs !== undefined
            ? Math.min(1, Math.max(0, viewOffsetMs / durationMs))
            : undefined;

        const eventKeyParts = [
          "session",
          serverMachineIdentifier,
          userId,
          movie.ratingKey ?? movie.title,
          item.Player.machineIdentifier,
          ...(sessionIdentifier ? [sessionIdentifier] : []),
        ];

        sessionEvents.push({
          type: TYPE.Session,
          mediaType: "movie",
          name: formatMovieLabel(movie.title, movie.year),
          plexVersion,
          serverMachineIdentifier,
          eventId: eventKeyParts.join(":"),
          occurredAt: nowIso,
          user,
          player,
          stream,
          playback: {
            ...(viewOffsetMs !== undefined ? { viewOffsetMs } : {}),
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(progress !== undefined ? { progress } : {}),
            ...(item.viewCount !== undefined
              ? { viewCount: item.viewCount }
              : {}),
            ...(item.lastViewedAt !== undefined
              ? { viewedAt: new Date(item.lastViewedAt * 1000).toISOString() }
              : {}),
          },
          movie,
        });
        continue;
      }

      const showTitle = item.grandparentTitle ?? item.title;
      const showRatingKey =
        item.grandparentRatingKey ?? extractRatingKey(item.grandparentKey);
      const episodeRatingKey = item.ratingKey ?? extractRatingKey(item.key);

      const { show, episode } = await this.buildShowAndEpisodeMetadata({
        ...(showRatingKey ? { showRatingKey } : {}),
        showTitle,
        ...(episodeRatingKey ? { episodeRatingKey } : {}),
        episodeTitle: item.title,
        ...(item.parentIndex !== undefined ? { season: item.parentIndex } : {}),
        ...(item.index !== undefined ? { episode: item.index } : {}),
        ...(item.originallyAvailableAt
          ? { originallyAvailableAt: item.originallyAvailableAt }
          : {}),
        ...(item.duration !== undefined ? { durationMs: item.duration } : {}),
        ...(item.Guid ? { episodeGuids: item.Guid } : {}),
        ...(item.guid ? { episodeLegacyGuid: item.guid } : {}),
      });

      const durationMs = item.duration ?? episode.durationMs;
      const viewOffsetMs = item.viewOffset;
      const progress =
        durationMs && durationMs > 0 && viewOffsetMs !== undefined
          ? Math.min(1, Math.max(0, viewOffsetMs / durationMs))
          : undefined;

      const eventKeyParts = [
        "session",
        serverMachineIdentifier,
        userId,
        episode.ratingKey ??
          `${show.title}:${episode.season ?? ""}:${episode.episode ?? ""}`,
        item.Player.machineIdentifier,
        ...(sessionIdentifier ? [sessionIdentifier] : []),
      ];

      sessionEvents.push({
        type: TYPE.Session,
        mediaType: "episode",
        name: formatEpisodeLabel(
          show.title,
          episode.season,
          episode.episode,
          episode.title
        ),
        plexVersion,
        serverMachineIdentifier,
        eventId: eventKeyParts.join(":"),
        occurredAt: nowIso,
        user,
        player,
        stream,
        playback: {
          ...(viewOffsetMs !== undefined ? { viewOffsetMs } : {}),
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(progress !== undefined ? { progress } : {}),
          ...(item.viewCount !== undefined ? { viewCount: item.viewCount } : {}),
          ...(item.lastViewedAt !== undefined
            ? { viewedAt: new Date(item.lastViewedAt * 1000).toISOString() }
            : {}),
        },
        show,
        episode,
      });
    }

    return sessionEvents;
  }

  private async getHistoryEvents(
    plexVersion: string,
    serverMachineIdentifier: string
  ): Promise<PlexHistoryEvent[]> {
    // Wait for the previous history batch to be committed or released before emitting another
    if (PlexMediaServer.inFlightHistoryCursor) {
      return [];
    }

    const stored = this.store.get();
    const storedLastViewedAt =
      typeof stored?.lastHistoryViewedAt === "number"
        ? stored.lastHistoryViewedAt
        : undefined;
    const nowSeconds = Math.floor(Date.now() / 1000);
    const defaultSince = nowSeconds - INITIAL_HISTORY_LOOKBACK_SECONDS;
    const lastViewedAt = storedLastViewedAt ?? defaultSince;
    let seenAtCursor: string[] = [];

    if (typeof stored?.lastHistoryKeys === "string") {
      try {
        const parsed = JSON.parse(stored.lastHistoryKeys);
        if (Array.isArray(parsed)) {
          seenAtCursor = parsed.filter(
            (key): key is string => typeof key === "string"
          );
        }
      } catch {
        seenAtCursor = [];
      }
    }

    const seenSet = new Set(seenAtCursor);
    const seenFetchedKeys = new Set<string>();
    const unseenHistory: PlexHistoryItem[] = [];

    try {
      for (let start = 0; ; start += HISTORY_PAGE_SIZE) {
        const container = await this.fetch("/status/sessions/history/all", {
          sort: "viewedAt:asc",
          "X-Plex-Container-Start": String(start),
          "X-Plex-Container-Size": String(HISTORY_PAGE_SIZE),
          "viewedAt>": String(Math.max(0, lastViewedAt - 1)),
        });
        const page = container.Metadata ?? [];

        for (const item of page) {
          if (item.viewedAt === undefined || item.viewedAt < lastViewedAt) {
            continue;
          }

          const key = this.getHistoryEntryKey(item);
          if (seenFetchedKeys.has(key)) {
            continue;
          }
          seenFetchedKeys.add(key);

          if (item.viewedAt === lastViewedAt && seenSet.has(key)) {
            continue;
          }

          unseenHistory.push(item);
          if (unseenHistory.length >= MAX_HISTORY_EVENTS_PER_RUN) {
            break;
          }
        }

        const reachedTotal =
          container.totalSize !== undefined &&
          start + page.length >= container.totalSize;

        if (
          unseenHistory.length >= MAX_HISTORY_EVENTS_PER_RUN ||
          page.length < HISTORY_PAGE_SIZE ||
          reachedTotal
        ) {
          break;
        }
      }
    } catch (error) {
      this.logger.warn(
        `Could not fetch Plex playback history: ${error instanceof Error ? error.message : String(error)}`
      );
      return [];
    }

    if (unseenHistory.length === 0) {
      if (storedLastViewedAt === undefined && !this.isDryRun) {
        this.pendingHistoryCursor = {
          lastHistoryViewedAt: nowSeconds,
          lastHistoryKeys: JSON.stringify([]),
        };
      }
      return [];
    }

    // Ensure oldest-first ordering so downstream consumers receive watch order naturally
    unseenHistory.sort((a, b) => (a.viewedAt ?? 0) - (b.viewedAt ?? 0));

    let maxViewedAt = lastViewedAt;
    const keysAtMax = new Set(seenAtCursor);

    for (const item of unseenHistory) {
      const viewedAt = item.viewedAt!;
      const entryKey = this.getHistoryEntryKey(item);

      if (viewedAt > maxViewedAt) {
        maxViewedAt = viewedAt;
        keysAtMax.clear();
        keysAtMax.add(entryKey);
      } else if (viewedAt === maxViewedAt) {
        keysAtMax.add(entryKey);
      }
    }

    const viewingHistory = unseenHistory.filter(
      (item) => item.type === "episode" || item.type === "movie"
    );

    const events: PlexHistoryEvent[] = [];

    if (viewingHistory.length > 0) {
      const accounts = await this.getAccountsMap();

      for (const item of viewingHistory) {
        const viewedAt = item.viewedAt!;
        const entryKey = this.getHistoryEntryKey(item);
        const userId = String(item.accountID ?? "");
        const userName = accounts.get(userId);
        const viewedAtIso = new Date(viewedAt * 1000).toISOString();
        const user = {
          id: userId,
          ...(userName ? { name: userName } : {}),
        };

        if (item.type === "movie") {
          const movieRatingKey = item.ratingKey ?? extractRatingKey(item.key);
          const movie = await this.buildMovieMetadata({
            ...(movieRatingKey ? { movieRatingKey } : {}),
            movieTitle: item.title,
            ...(item.year !== undefined ? { year: item.year } : {}),
            ...(item.originallyAvailableAt
              ? { originallyAvailableAt: item.originallyAvailableAt }
              : {}),
          });

          events.push({
            type: TYPE.History,
            mediaType: "movie",
            name: formatMovieLabel(movie.title, movie.year),
            plexVersion,
            serverMachineIdentifier,
            eventId: `history:${serverMachineIdentifier}:${entryKey}`,
            occurredAt: viewedAtIso,
            user,
            playback: {
              ...(movie.durationMs !== undefined
                ? { durationMs: movie.durationMs }
                : {}),
              viewedAt: viewedAtIso,
            },
            movie,
          });
          continue;
        }

        const showTitle = item.grandparentTitle ?? item.title;
        const showRatingKey =
          item.grandparentRatingKey ?? extractRatingKey(item.grandparentKey);
        const episodeRatingKey = item.ratingKey ?? extractRatingKey(item.key);

        const { show, episode } = await this.buildShowAndEpisodeMetadata({
          ...(showRatingKey ? { showRatingKey } : {}),
          showTitle,
          ...(episodeRatingKey ? { episodeRatingKey } : {}),
          episodeTitle: item.title,
          ...(item.parentIndex !== undefined
            ? { season: item.parentIndex }
            : {}),
          ...(item.index !== undefined ? { episode: item.index } : {}),
          ...(item.originallyAvailableAt
            ? { originallyAvailableAt: item.originallyAvailableAt }
            : {}),
        });

        events.push({
          type: TYPE.History,
          mediaType: "episode",
          name: formatEpisodeLabel(
            show.title,
            episode.season,
            episode.episode,
            episode.title
          ),
          plexVersion,
          serverMachineIdentifier,
          eventId: `history:${serverMachineIdentifier}:${entryKey}`,
          occurredAt: viewedAtIso,
          user,
          playback: {
            ...(episode.durationMs !== undefined
              ? { durationMs: episode.durationMs }
              : {}),
            viewedAt: viewedAtIso,
          },
          show,
          episode,
        });
      }
    }

    if (!this.isDryRun) {
      this.pendingHistoryCursor = {
        lastHistoryViewedAt: maxViewedAt,
        lastHistoryKeys: JSON.stringify(Array.from(keysAtMax)),
      };
    }

    return events;
  }

  private getHistoryEntryKey(item: PlexHistoryItem): string {
    if (item.historyKey) {
      return item.historyKey;
    }

    return [
      item.accountID ?? "unknown",
      item.ratingKey ?? item.key ?? item.title,
      item.viewedAt ?? 0,
    ].join(":");
  }

  override markEnqueued() {
    const cursor = this.pendingHistoryCursor;
    this.pendingHistoryCursor = null;

    if (!cursor || this.isDryRun) {
      return undefined;
    }

    PlexMediaServer.inFlightHistoryCursor = cursor;
    const store = this.store;
    const pluginLogger = this.logger;

    return {
      commit: () => {
        try {
          store.set(cursor);
        } catch (error) {
          pluginLogger.warn(
            `Could not persist Plex history cursor: ${error instanceof Error ? error.message : String(error)}`
          );
        } finally {
          if (PlexMediaServer.inFlightHistoryCursor === cursor) {
            PlexMediaServer.inFlightHistoryCursor = null;
          }
        }
      },
      release: () => {
        if (PlexMediaServer.inFlightHistoryCursor === cursor) {
          PlexMediaServer.inFlightHistoryCursor = null;
        }
      },
    };
  }

  override clearStore(): void {
    PlexMediaServer.inFlightHistoryCursor = null;
    super.clearStore();
  }

  async run() {
    this.metadataCache.clear();
    this.pendingHistoryCursor = null;

    try {
      const { version, machineIdentifier } = await this.fetch("/identity");
      const librarySections = await this.fetch("/library/sections");

      const results: Array<PlexPluginData> = [];

      for (const section of librarySections.Directory) {
        const library = await this.getLibrary(section, version);

        if (library) {
          results.push(library);
        }
      }

      const sessionEvents = await this.getSessionEvents(
        version,
        machineIdentifier ?? ""
      );
      const historyEvents = await this.getHistoryEvents(
        version,
        machineIdentifier ?? ""
      );

      results.push(...historyEvents, ...sessionEvents);

      return results;
    } finally {
      this.metadataCache.clear();
    }
  }
}

type PlexEndpoint =
  | "/identity"
  | "/activities"
  | "/accounts"
  | "/status/sessions"
  | "/status/sessions/history/all"
  | "/library/sections"
  | `/library/sections/${number}/all`
  | `/library/metadata/${string}`;

type PlexIdentityResponse = {
  size: number;
  apiVersion: number;
  claimed: boolean;
  machineIdentifier: string;
  version: string;
};

type PlexActivitiesResponse = {
  Activity?: Array<{
    type: "media.download";
    title: string;
    userId: string;
  }>;
};

type PlexAccountsResponse = {
  size: number;
  Account?: Array<{
    id: number;
    name: string;
  }>;
};

type PlexGuid = {
  id: string;
};

type PlexSessionItem = {
  sessionKey?: string;
  key?: string;
  ratingKey?: string;
  parentKey?: string;
  parentRatingKey?: string;
  grandparentKey?: string;
  grandparentRatingKey?: string;
  grandparentTitle?: string;
  parentTitle?: string;
  parentIndex?: number;
  index?: number;
  year?: number;
  originallyAvailableAt?: string;
  duration?: number;
  viewOffset?: number;
  viewCount?: number;
  lastViewedAt?: number;
  guid?: string;
  Guid?: Array<PlexGuid>;
  Player: {
    state: "playing" | "paused" | "stopped" | "buffering";
    machineIdentifier: string;
    platform: string;
    product?: string;
    device?: string;
    title?: string;
    local?: boolean;
    relayed?: boolean;
  };
  Session?: {
    id?: string;
    bandwidth?: number;
    location?: "lan" | "wan";
  };
  Media?: Array<{
    bitrate?: number;
    videoResolution?: string;
    videoCodec?: string;
    audioCodec?: string;
    audioChannels?: number;
    container?: string;
  }>;
  User: {
    id: string;
    title: string;
  };
  // Omitted when the stream is played directly, without transcoding
  TranscodeSession?: {
    audioDecision?: "copy" | "transcode";
    videoDecision?: "copy" | "transcode";
    subtitleDecision?: "copy" | "transcode" | "burn";
    speed?: number;
    throttled?: boolean;
    transcodeHwFullPipeline?: boolean;
    transcodeHwDecoding?: string;
    transcodeHwEncoding?: string;
  };
  title: string;
  type: "movie" | "episode" | "track" | "photo" | "clip";
};

type PlexSessionResponse = {
  size: number;
  // Omitted when nothing is playing
  Metadata?: Array<PlexSessionItem>;
};

type PlexHistoryItem = {
  historyKey?: string;
  key?: string;
  ratingKey?: string;
  parentKey?: string;
  grandparentKey?: string;
  grandparentRatingKey?: string;
  type: "movie" | "episode" | "track" | "photo" | "clip";
  title: string;
  grandparentTitle?: string;
  parentIndex?: number;
  index?: number;
  year?: number;
  originallyAvailableAt?: string;
  viewedAt?: number;
  accountID?: number;
};

type PlexHistoryResponse = {
  size: number;
  totalSize?: number;
  Metadata?: Array<PlexHistoryItem>;
};

type PlexMetadataItem = {
  ratingKey?: string;
  key?: string;
  grandparentKey?: string;
  grandparentRatingKey?: string;
  title?: string;
  grandparentTitle?: string;
  parentIndex?: number;
  index?: number;
  year?: number;
  originallyAvailableAt?: string;
  duration?: number;
  guid?: string;
  Guid?: Array<PlexGuid>;
};

type PlexMetadataResponse = {
  size: number;
  Metadata?: Array<PlexMetadataItem>;
};

type PlexLibrarySectionType = (typeof LIBRARY_SECTION_TYPES)[number];

type PlexLibrarySection = {
  key: number;
  title: string;
  type: PlexLibrarySectionType;
};

type PlexLibrarySectionsResponse = {
  size: number;
  Directory: Array<PlexLibrarySection>;
};

type PlexLibrarySectionAllResponse = {
  totalSize: number;
};

type PlexResponse<T extends PlexEndpoint> = T extends "/identity"
  ? PlexIdentityResponse
  : T extends "/activities"
  ? PlexActivitiesResponse
  : T extends "/accounts"
  ? PlexAccountsResponse
  : T extends "/status/sessions"
  ? PlexSessionResponse
  : T extends "/status/sessions/history/all"
  ? PlexHistoryResponse
  : T extends "/library/sections"
  ? PlexLibrarySectionsResponse
  : T extends `/library/sections/${number}/all`
  ? PlexLibrarySectionAllResponse
  : T extends `/library/metadata/${string}`
  ? PlexMetadataResponse
  : unknown;
