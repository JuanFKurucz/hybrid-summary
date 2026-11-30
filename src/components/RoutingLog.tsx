import { classifyFailure } from "../ai/errors";
import type { SummarySource } from "../ai/hybrid";
import {
  MAX_CHAPTER_LENGTH,
  MAX_QUESTION_LENGTH,
  MAX_SECTION_LENGTH,
  ReaderError,
  type ReaderEvent,
  type ReaderRequestOptions,
} from "../ai/reader";
import { SourceBadge } from "./AiPanel";
import type { ReaderApi } from "./AiPanel";

export type RunKind =
  | "Section summary"
  | "Answer"
  | "Chapter summary"
  | "Anonymise section"
  | "Anonymise document";
export type RunOutcome = "done" | "failed" | "cancelled";

/** One request made in this visit. Never holds book text, only counts. */
export interface RunEntry {
  readonly id: number;
  readonly kind: RunKind;
  readonly source: SummarySource | null;
  /** Characters of book text and question sent to Google; 0 when it stayed on device. */
  readonly sentChars: number;
  /** Characters that may have gone to Google: dispatched, route never reported. */
  readonly maybeChars: number;
  readonly ms: number;
  readonly outcome: RunOutcome;
}

/** Mirrors the reader's own checks: a request it refuses never reaches the SDK. */
function dispatchable(...parts: [string, number][]): boolean {
  return parts.every(
    ([value, limit]) => value.trim().length > 0 && value.length <= limit,
  );
}

/** Config errors fail before any SDK call is made (wrapped or unwrapped). */
function isConfigError(error: unknown): boolean {
  const failure =
    error instanceof ReaderError ? error.failure : classifyFailure(error);
  return failure.kind === "config";
}

/**
 * Wrap the reader once so every request is timed and counted in one place.
 * Characters count as sent only once the request passed the reader's checks
 * (so it reached the SDK) and went, or was bound, to the cloud. Pre-aborted
 * calls and configuration errors fail before dispatch and count 0 characters.
 * The source is the one the reader reports. Default section and question
 * requests run on-device only (no automatic cloud fallback), so if one fails
 * it was not sent; only a cloud-bound request whose route went unreported may
 * have been.
 */
export function measureReader(
  reader: ReaderApi,
  record: (entry: Omit<RunEntry, "id">) => void,
  now: () => number = Date.now,
): ReaderApi {
  function measure(
    kind: RunKind,
    chars: number,
    dispatched: boolean,
    cloudBound: boolean,
    start: () => AsyncIterable<ReaderEvent>,
    signal?: AbortSignal,
  ): AsyncIterable<ReaderEvent> {
    return (async function* () {
      const startedAt = now();
      let attempted = dispatched && signal?.aborted !== true;
      let source: SummarySource | null =
        attempted && cloudBound ? "cloud" : null;
      let outcome: RunOutcome = "done";
      let notDispatched = false;
      try {
        for await (const event of start()) {
          if (typeof event !== "string") source = event.source;
          yield event;
        }
        if (signal?.aborted) outcome = "cancelled";
      } catch (error) {
        if (isConfigError(error)) {
          attempted = false;
          source = null;
        }
        outcome = signal?.aborted ? "cancelled" : "failed";
        // A config failure happens before any request is made: nothing was sent.
        if (error instanceof ReaderError && error.failure.kind === "config") {
          source = null;
          notDispatched = true;
        }
        throw error;
      } finally {
        // Leaving the loop early (the panel dropped the request) is a cancel.
        if (outcome === "done" && signal?.aborted) outcome = "cancelled";
        record({
          kind,
          source,
          sentChars: source === "cloud" ? chars : 0,
          maybeChars:
            attempted && cloudBound && source === null && !notDispatched
              ? chars
              : 0,
          ms: Math.max(0, now() - startedAt),
          outcome,
        });
      }
    })();
  }
  return {
    summariseSection: (text, options?: ReaderRequestOptions) =>
      measure(
        "Section summary",
        text.length,
        dispatchable([text, MAX_SECTION_LENGTH]),
        options?.cloud === true,
        () => reader.summariseSection(text, options),
        options?.signal,
      ),
    askSection: (text, question, options?: ReaderRequestOptions) =>
      measure(
        "Answer",
        text.length + question.length,
        dispatchable(
          [text, MAX_SECTION_LENGTH],
          [question, MAX_QUESTION_LENGTH],
        ),
        options?.cloud === true,
        () => reader.askSection(text, question, options),
        options?.signal,
      ),
    summariseChapter: (text, options?: ReaderRequestOptions) =>
      measure(
        "Chapter summary",
        text.length,
        dispatchable([text, MAX_CHAPTER_LENGTH]),
        true,
        () => reader.summariseChapter(text, options),
        options?.signal,
      ),
  };
}

const OUTCOME_LABELS: Record<RunOutcome, string> = {
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function privacyLine(entries: readonly RunEntry[]): string {
  if (entries.length === 0) {
    return "Nothing has been sent in this visit. Requests will be listed here.";
  }
  const cloud = entries.filter((e) => e.source === "cloud");
  const maybe = entries.filter((e) => e.maybeChars > 0);
  const maybeText =
    maybe.length === 0
      ? ""
      : `${plural(maybe.length, "request")} failed before reporting where ${maybe.length === 1 ? "it" : "they"} ran, so up to ${maybe.reduce((n, e) => n + e.maybeChars, 0).toLocaleString("en-US")} more characters may have been sent to Google.`;
  if (cloud.length === 0) {
    return maybe.length === 0
      ? "Nothing was sent to Google in this visit."
      : `No request is confirmed to have gone to the cloud, but ${maybeText}`;
  }
  const chars = cloud.reduce((sum, e) => sum + e.sentChars, 0);
  return `${plural(cloud.length, "request")} went to the cloud in this visit, sending ${chars.toLocaleString("en-US")} characters to Google. ${maybe.length === 0 ? "Everything else stayed on your device." : `Also, ${maybeText}`}`;
}

/** What ran in this visit, where, and what it meant for privacy. */
export function RoutingLog({
  entries,
  sample = true,
}: {
  readonly entries: readonly RunEntry[];
  /** True while the sample book is open: a user document says "Part", not "Chapter". */
  readonly sample?: boolean;
}) {
  return (
    <section className="run-log" aria-labelledby="run-log-heading">
      <h2 className="panel-heading" id="run-log-heading">
        Where it ran
      </h2>
      <p className="hint" data-testid="run-log-privacy">
        {privacyLine(entries)}
      </p>
      {entries.length > 0 ? (
        <ul className="run-log-list">
          {entries.map((entry) => (
            <li key={entry.id} className="run-log-item">
              <span className="run-chip">
                {entry.source ? <SourceBadge source={entry.source} /> : null}
              </span>
              <span className="run-text">
                <span className="run-label">
                  {sample ? entry.kind : entry.kind.replace("Chapter", "Part")}
                </span>
                <span className="run-detail" data-testid="run-detail">
                  {" "}
                  <span aria-hidden="true">·</span>{" "}
                  {OUTCOME_LABELS[entry.outcome]},{" "}
                  {(entry.ms / 1000).toFixed(1)} s
                  {entry.source === "cloud"
                    ? `, ${entry.sentChars.toLocaleString("en-US")} characters sent`
                    : entry.maybeChars > 0
                      ? ", may have been sent"
                      : ""}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
