import { args } from "./args.mts";
import { Logger } from "./Loggers.mts";
import type { PlexViewingEvent } from "../plugins/plex-media-server.mts";

const logger = new Logger("Aftershow");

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
};

const MAX_QUEUE_SIZE = 1_000;
const MAX_BATCH_ENTRIES = 50;
const REQUEST_TIMEOUT = 15_000;

export function isPlexViewingEvent(value: unknown): value is PlexViewingEvent {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    candidate.type === "plex-viewing-event" &&
    typeof candidate.eventId === "string" &&
    (candidate.eventKind === "history" || candidate.eventKind === "session") &&
    typeof candidate.occurredAt === "string" &&
    typeof candidate.show === "object" &&
    candidate.show !== null &&
    typeof candidate.episode === "object" &&
    candidate.episode !== null
  );
}

export class Aftershow {
  private readonly url: string | undefined;
  private readonly apiKey: string | undefined;
  private readonly queue: Array<PlexViewingEvent> = [];
  private readonly maxQueueSize: number;
  private readonly maxBatchEntries: number;
  private readonly requestTimeout: number;
  private dropped = 0;
  private warnedIncompleteConfig = false;

  constructor({
    url = process.env.AFTERSHOW_URL,
    apiKey = process.env.AFTERSHOW_API_KEY,
    maxQueueSize = MAX_QUEUE_SIZE,
    maxBatchEntries = MAX_BATCH_ENTRIES,
    requestTimeout = REQUEST_TIMEOUT,
  }: AftershowOptions = {}) {
    this.url = url?.trim() || undefined;
    this.apiKey = apiKey?.trim() || undefined;
    this.maxQueueSize = maxQueueSize;
    this.maxBatchEntries = maxBatchEntries;
    this.requestTimeout = requestTimeout;
  }

  get enabled(): boolean {
    return Boolean(this.url && this.apiKey);
  }

  get size(): number {
    return this.queue.length;
  }

  private trim() {
    const overflow = this.queue.length - this.maxQueueSize;

    if (overflow > 0) {
      this.queue.splice(0, overflow);
      this.dropped += overflow;
    }
  }

  private requeue(events: Array<PlexViewingEvent>) {
    const queuedIds = new Set(this.queue.map((event) => event.eventId));
    const toRestore = events.filter((event) => !queuedIds.has(event.eventId));

    this.queue.unshift(...toRestore);
    this.trim();
  }

  private enqueue(event: PlexViewingEvent) {
    // Replace an older queued snapshot for the same eventId (e.g. active session progress)
    const existingIndex = this.queue.findIndex(
      (queued) => queued.eventId === event.eventId
    );

    if (existingIndex !== -1) {
      this.queue[existingIndex] = event;
      return;
    }

    this.queue.push(event);
    this.trim();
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

    for (const item of items) {
      if (isPlexViewingEvent(item)) {
        this.enqueue(item);
      }
    }
  }

  async flush() {
    if (!this.enabled) {
      return;
    }

    if (this.dropped > 0) {
      logger.warn(
        `Queue full, dropped ${this.dropped} oldest Plex viewing events since last flush`
      );
      this.dropped = 0;
    }

    if (this.queue.length === 0) {
      logger.debug("No Plex viewing events to send to Aftershow");
      return;
    }

    const pending = this.queue.splice(0);

    if (args.values["dry-run"]) {
      logger.debug("Aftershow batch", { events: pending });
      logger.info(
        `Dry run mode, skipping sending ${pending.length} Plex viewing event(s) to Aftershow`
      );
      return;
    }

    let sent = 0;

    for (let offset = 0; offset < pending.length; offset += this.maxBatchEntries) {
      const batch = pending.slice(offset, offset + this.maxBatchEntries);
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
        this.requeue(pending.slice(sent));
        logger.error(
          new Error("Failed to send Plex viewing events to Aftershow", {
            cause: error,
          })
        );
        return;
      }

      if (response.ok) {
        logger.info(
          `✅ Sent ${batch.length} Plex viewing event(s) to Aftershow`
        );
      } else if (isRetryable(response.status)) {
        this.requeue(pending.slice(sent));
        logger.error(
          new Error("Failed to send Plex viewing events to Aftershow", {
            cause: new Error(`HTTP error! status: ${response.status}`),
          })
        );
        return;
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

      sent += batch.length;
    }
  }
}

/**
 * Server errors, timeouts and rate limits are transient, other 4xx are not
 */
function isRetryable(status: number) {
  return status >= 500 || status === 408 || status === 429;
}

export default new Aftershow();
