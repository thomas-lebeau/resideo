import { args } from "./args.mts";
import { Logger } from "./Loggers.mts";
import { Store } from "./store.mts";
import type { PlexHistoryEvent } from "../plugins/plex-media-server.mts";

const logger = new Logger("Aftershow");

export type AftershowStoreData = {
  pendingEvents: string;
};

export type AftershowStoreLike = {
  get(): AftershowStoreData | undefined;
  set(value: AftershowStoreData): void;
  clear(): void;
};

type AftershowOptions = {
  /** Aftershow ingestion endpoint URL */
  url?: string;
  /** Shared secret used to authenticate ingestion requests */
  apiKey?: string;
  /** Max number of viewing events kept in memory while Aftershow is unreachable */
  maxQueueSize?: number;
  /** Max number of events per HTTP request */
  maxBatchEntries?: number;
  /** Max time per request before it is aborted and its events are kept, in ms */
  requestTimeout?: number;
  /** Optional persistent store for unsent events across restarts (pass null to disable) */
  store?: AftershowStoreLike | null;
};

const MAX_QUEUE_SIZE = 1_000;
const MAX_BATCH_ENTRIES = 50;
const REQUEST_TIMEOUT = 15_000;

export function isPlexHistoryEvent(value: unknown): value is PlexHistoryEvent {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  const hasEpisode =
    typeof candidate.show === "object" &&
    candidate.show !== null &&
    typeof candidate.episode === "object" &&
    candidate.episode !== null;
  const hasMovie =
    typeof candidate.movie === "object" && candidate.movie !== null;

  return (
    candidate.type === "plex-history" &&
    typeof candidate.eventId === "string" &&
    typeof candidate.occurredAt === "string" &&
    (hasEpisode || hasMovie)
  );
}

export class Aftershow {
  private readonly url: string | undefined;
  private readonly apiKey: string | undefined;
  private readonly queue: Array<PlexHistoryEvent> = [];
  private pending: Array<PlexHistoryEvent> = [];
  private readonly maxQueueSize: number;
  private readonly maxBatchEntries: number;
  private readonly requestTimeout: number;
  private readonly store: AftershowStoreLike | null;
  private dropped = 0;
  private warnedIncompleteConfig = false;
  private inFlightFlush: Promise<boolean> | null = null;

  constructor({
    url = process.env.AFTERSHOW_URL,
    apiKey = process.env.AFTERSHOW_API_KEY,
    maxQueueSize = MAX_QUEUE_SIZE,
    maxBatchEntries = MAX_BATCH_ENTRIES,
    requestTimeout = REQUEST_TIMEOUT,
    store = new Store<AftershowStoreData>("Aftershow"),
  }: AftershowOptions = {}) {
    this.url = url?.trim() || undefined;
    this.apiKey = apiKey?.trim() || undefined;
    this.maxQueueSize = maxQueueSize;
    this.maxBatchEntries = maxBatchEntries;
    this.requestTimeout = requestTimeout;
    this.store = store;

    if (this.enabled) {
      this.loadPersistedQueue();
    }
  }

  get enabled(): boolean {
    return Boolean(this.url && this.apiKey);
  }

  get size(): number {
    return this.queue.length;
  }

  private loadPersistedQueue() {
    if (!this.store) {
      return;
    }

    const saved = this.store.get()?.pendingEvents;
    if (!saved) {
      return;
    }

    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (isPlexHistoryEvent(item)) {
            this.enqueue(item, false);
          }
        }
      }
    } catch {
      this.store.clear();
    }
  }

  private getAllUnsentEvents(): Array<PlexHistoryEvent> {
    if (this.pending.length === 0) {
      return this.queue;
    }

    const queuedIds = new Set(this.queue.map((event) => event.eventId));
    return [
      ...this.pending.filter((event) => !queuedIds.has(event.eventId)),
      ...this.queue,
    ];
  }

  private persistQueue() {
    if (!this.store || args.values["dry-run"]) {
      return;
    }

    const unsent = this.getAllUnsentEvents();

    if (unsent.length === 0) {
      this.store.clear();
      return;
    }

    this.store.set({
      pendingEvents: JSON.stringify(unsent),
    });
  }

  private trim() {
    const overflow = this.queue.length - this.maxQueueSize;

    if (overflow > 0) {
      this.queue.splice(0, overflow);
      this.dropped += overflow;
    }
  }

  private requeue(events: Array<PlexHistoryEvent>) {
    const queuedIds = new Set(this.queue.map((event) => event.eventId));
    const toRestore = events.filter((event) => !queuedIds.has(event.eventId));

    this.queue.unshift(...toRestore);
    this.trim();
    this.persistQueue();
  }

  private enqueue(event: PlexHistoryEvent, persist = true) {
    // Replace an older queued snapshot for the same eventId (e.g. active session progress)
    const existingIndex = this.queue.findIndex(
      (queued) => queued.eventId === event.eventId
    );

    if (existingIndex !== -1) {
      this.queue[existingIndex] = event;
    } else {
      this.queue.push(event);
      this.trim();
    }

    if (persist) {
      this.persistQueue();
    }
  }

  send(_plugin: string, data: unknown) {
    if (!this.enabled) {
      if ((this.url || this.apiKey) && !this.warnedIncompleteConfig) {
        this.warnedIncompleteConfig = true;
        logger.warn(
          "Aftershow integration partially configured: set both AFTERSHOW_URL and AFTERSHOW_API_KEY"
        );
      }
      return;
    }

    const items = Array.isArray(data) ? data : [data];
    let added = false;

    for (const item of items) {
      if (isPlexHistoryEvent(item)) {
        this.enqueue(item, false);
        added = true;
      }
    }

    if (added) {
      this.persistQueue();
    }
  }

  async flush(): Promise<boolean> {
    if (!this.enabled) {
      return true;
    }

    // Serialize flushes so overlapping timers or shutdown wait for in-flight requests
    while (this.inFlightFlush) {
      const succeeded = await this.inFlightFlush;
      if (!succeeded) {
        return false;
      }
      if (!this.inFlightFlush && this.queue.length === 0) {
        return true;
      }
    }

    const run = this.flushOnce().finally(() => {
      if (this.inFlightFlush === run) {
        this.inFlightFlush = null;
      }
    });
    this.inFlightFlush = run;
    return await run;
  }

  private async flushOnce(): Promise<boolean> {
    if (this.pending.length > 0) {
      this.requeue(this.pending.splice(0));
    }

    if (this.dropped > 0) {
      logger.warn(
        `Queue full, dropped ${this.dropped} oldest Plex viewing events since last flush`
      );
      this.dropped = 0;
    }

    if (this.queue.length === 0) {
      logger.debug("No Plex viewing events to send to Aftershow");
      return true;
    }

    if (args.values["dry-run"]) {
      const preview = this.queue.splice(0);
      logger.debug("Aftershow batch", { events: preview });
      logger.info(
        `Dry run mode, skipping sending ${preview.length} Plex viewing event(s) to Aftershow`
      );
      return true;
    }

    this.pending = this.queue.splice(0);

    while (this.pending.length > 0) {
      const batch = this.pending.slice(0, this.maxBatchEntries);
      let response: Response;

      try {
        response = await fetch(this.url!, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.apiKey!}`,
          },
          body: JSON.stringify({
            source: "resideo",
            events: batch,
          }),
          signal: AbortSignal.timeout(this.requestTimeout),
        });
      } catch (error) {
        const unsent = this.pending.splice(0);
        this.requeue(unsent);
        logger.error(
          new Error("Failed to send Plex viewing events to Aftershow", {
            cause: error,
          })
        );
        return false;
      }

      if (response.ok) {
        logger.info(
          `✅ Sent ${batch.length} Plex viewing event(s) to Aftershow`
        );
      } else if (isRetryable(response.status)) {
        const unsent = this.pending.splice(0);
        this.requeue(unsent);
        logger.error(
          new Error("Failed to send Plex viewing events to Aftershow", {
            cause: new Error(`HTTP error! status: ${response.status}`),
          })
        );
        return false;
      } else {
        logger.error(
          new Error(
            `Dropped ${batch.length} Plex viewing event(s) rejected by Aftershow`,
            {
              cause: new Error(`HTTP error! status: ${response.status}`),
            }
          )
        );
      }

      this.pending.splice(0, batch.length);
      this.persistQueue();
    }

    return true;
  }
}

/**
 * Server errors, timeouts and rate limits are transient, other 4xx are not
 */
function isRetryable(status: number) {
  return status >= 500 || status === 408 || status === 429;
}

export default new Aftershow();
