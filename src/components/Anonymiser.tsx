import { useEffect, useId, useRef, useState } from "react";
import {
  type AnonymiseResult,
  type DocumentAnonymiser,
  TextTooLong,
  checkNano,
  totalMasked,
} from "../anonymise/anonymise";
import type { Book } from "../book/book";
import { wordingFor } from "../book/wording";
import type { PromptApiLanguageModel } from "./ModelStatus";
import type { RunEntry, RunOutcome } from "./RoutingLog";

export const DOWNLOAD_FAILED_MESSAGE =
  "The document could not be anonymised. Try again.";
export const DOWNLOAD_FILE_NAME = "anonymised.txt";

interface Progress {
  readonly done: number;
  readonly total: number;
}

export interface AnonymiserProps {
  readonly book: Book;
  /** True while the sample book is open. Defaults to true. */
  readonly sample?: boolean;
  /** One session per book: every section and the download share its masks. */
  readonly session: DocumentAnonymiser;
  readonly showAnonymised: boolean;
  readonly onShowAnonymisedChange: (show: boolean) => void;
  /** One line for the "Where it ran" log: counts and timing only, never the text. */
  readonly onRun: (entry: Omit<RunEntry, "id">) => void;
  readonly announce: (message: string) => void;
  /** Same model the session uses; only needed to check it is ready before a run. */
  readonly languageModel?: PromptApiLanguageModel;
}

export const PATTERN_ONLY_WARNING =
  "The on-device model is not available, so only patterns (emails, phone numbers, dates and similar) will be masked. Names, companies and addresses will NOT be masked and stay visible.";

/** Hands the text to the browser as a .txt download; nothing is uploaded. */
function saveTextFile(text: string, name: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/plain;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Reader controls: read the document masked, or download it masked. On device only. */
export function Anonymiser({
  book,
  sample = true,
  session,
  showAnonymised,
  onShowAnonymisedChange,
  onRun,
  announce,
  languageModel,
}: AnonymiserProps) {
  const unit = wordingFor(sample).unit;
  const headingId = useId();
  const running = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [problem, setProblem] = useState("");
  const [lastLabel, setLastLabel] = useState("");
  // null until checked; the full-masking promise is only made once it is ready.
  const [nanoReady, setNanoReady] = useState<boolean | null>(null);
  const [confirming, setConfirming] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-check when the book changes
  useEffect(() => {
    let current = true;
    setConfirming(false);
    void checkNano(languageModel).then((status) => {
      if (current) setNanoReady(status.ready);
    });
    return () => {
      current = false;
    };
  }, [session, languageModel]);

  // Abort on unmount and when another book (a new session) replaces this one,
  // so a download never carries on for a book that is no longer open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: session changes with the book
  useEffect(() => () => running.current?.abort(), [session]);

  function requestDownload() {
    if (nanoReady === false && !confirming) {
      setConfirming(true);
      announce(PATTERN_ONLY_WARNING);
      return;
    }
    setConfirming(false);
    void download();
  }

  async function download() {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    const { signal } = controller;
    const startedAt = Date.now();
    let outcome: RunOutcome = "done";
    const total = book.chapters.length;
    setProblem("");
    setLastLabel("");
    setProgress({ done: 0, total });
    announce("Anonymising the whole document on this device. Nothing is sent.");
    try {
      const options = { signal };
      const masked: AnonymiseResult[] = [];
      const run = async (id: string, text: string) => {
        const made = await session.maskSection(id, text, options);
        masked.push(made);
        return made.text;
      };
      // Pass 1 finds every name in the whole document, chapter by chapter.
      const layout: { id: string; text: string }[][] = [
        [{ id: "book-title", text: book.title }],
      ];
      await run("book-title", book.title);
      for (const [index, chapter] of book.chapters.entries()) {
        const group = [{ id: `chapter-title:${index}`, text: chapter.title }];
        await run(group[0].id, chapter.title);
        for (const section of chapter.sections) {
          group.push({ id: section.id, text: section.text });
          await run(section.id, section.text);
        }
        layout.push(group);
        if (running.current === controller) {
          setProgress({ done: index + 1, total });
        }
      }
      if (signal.aborted) throw signal.reason;
      // Pass 2 re-masks every part with all the names found, so a name Nano
      // first saw in a later chapter is masked in the title and earlier parts too.
      // Every part is cached now, so this makes no model calls.
      const parts: string[] = [];
      for (const group of layout) {
        const lines: string[] = [];
        for (const part of group) {
          lines.push(
            (await session.maskSection(part.id, part.text, options)).text,
          );
        }
        parts.push(lines.join("\n\n"));
      }
      if (signal.aborted) throw signal.reason;
      saveTextFile(parts.join("\n\n\n"), DOWNLOAD_FILE_NAME);
      const nano = masked.every((made) => made.nano);
      const items = masked.reduce(
        (sum, made) => sum + totalMasked(made.counts),
        0,
      );
      const message = nano
        ? `Downloaded ${DOWNLOAD_FILE_NAME}. ${items} items masked on this device.`
        : `Downloaded ${DOWNLOAD_FILE_NAME} with pattern masking only: Gemini Nano was not available, so names, organisations and addresses were not masked.`;
      setLastLabel(message);
      announce(message);
    } catch (caught: unknown) {
      if (signal.aborted) {
        outcome = "cancelled";
        announce("Cancelled. Nothing was downloaded or sent.");
      } else {
        outcome = "failed";
        const message =
          caught instanceof TextTooLong
            ? caught.message
            : DOWNLOAD_FAILED_MESSAGE;
        setProblem(message);
        announce(message);
      }
    } finally {
      if (running.current === controller) running.current = null;
      setProgress(null);
      onRun({
        kind: "Anonymise document",
        source: "on-device",
        sentChars: 0,
        maybeChars: 0,
        ms: Math.max(0, Date.now() - startedAt),
        outcome,
      });
    }
  }

  const busy = progress !== null;

  return (
    <section className="anonymiser" aria-labelledby={headingId}>
      <h2 id={headingId} className="panel-heading">
        Anonymise
      </h2>
      <label className="check-row">
        <input
          type="checkbox"
          checked={showAnonymised}
          onChange={(event) => {
            onShowAnonymisedChange(event.target.checked);
            announce(
              event.target.checked
                ? "Showing each section anonymised."
                : "Showing the original text.",
            );
          }}
        />
        Show anonymised
      </label>
      {nanoReady === false ? (
        <p className="field-error" data-testid="pattern-only-warning">
          {PATTERN_ONLY_WARNING}
        </p>
      ) : (
        <p className="hint">
          {nanoReady
            ? "Names, addresses, emails and other details become masks such as [PERSON_1], the same across the whole document. On this device only."
            : "Checking whether the on-device model is ready. On this device only."}
        </p>
      )}
      <div className="btn-row">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={requestDownload}
        >
          {confirming
            ? "Download with pattern masking only"
            : "Download anonymised text"}
        </button>
        {confirming ? (
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => setConfirming(false)}
          >
            Do not download
          </button>
        ) : null}
      </div>
      <div className="anon-status">
        {busy && progress ? (
          <>
            <div className="busy-row">
              <p className="busy-line">
                Anonymised {progress.done} of {progress.total} {unit}s on this
                device...
              </p>
              <button
                type="button"
                className="btn btn-quiet"
                onClick={() => running.current?.abort()}
              >
                Cancel
              </button>
            </div>
            <progress
              className="model-progress anon-progress"
              aria-label="Anonymising progress"
              aria-valuetext={`${progress.done} of ${progress.total} ${unit}s`}
              value={progress.done}
              max={Math.max(1, progress.total)}
            />
          </>
        ) : problem ? (
          <p className="field-error" role="alert">
            {problem}
          </p>
        ) : lastLabel ? (
          <p className="hint" data-testid="download-note">
            {lastLabel}
          </p>
        ) : null}
      </div>
    </section>
  );
}
