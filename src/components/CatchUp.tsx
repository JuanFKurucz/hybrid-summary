import { useEffect, useId, useRef, useState } from "react";
import type { Book } from "../book/book";
import { FormattedText, SourceBadge } from "./AiPanel";
import type { AiResult } from "./AiPanel";

export interface CatchUpProps {
  readonly book: Book;
  readonly chapterIndex: number;
  readonly sectionIndex: number;
  /** Saved section summaries by section id. Read only: this component sends nothing. */
  readonly summaries: Readonly<Record<string, AiResult>>;
  /** Summarises one section on device and resolves with the result. Never uses the cloud. */
  readonly summariseSection: (
    text: string,
    signal: AbortSignal,
  ) => Promise<AiResult>;
  /** Saves a finished summary under its section id. */
  readonly onSummary: (sectionId: string, result: AiResult) => void;
  /** Says something to screen readers. */
  readonly announce?: (message: string) => void;
  /** When set, summarising is not possible: the button is disabled and this reason is shown. */
  readonly unavailableReason?: string;
}

interface Entry {
  readonly id: string;
  readonly chapterTitle: string;
  readonly number: number;
  readonly current: boolean;
  readonly text: string;
}

function entriesUpTo(
  book: Book,
  chapterIndex: number,
  sectionIndex: number,
): Entry[] {
  const entries: Entry[] = [];
  for (let c = 0; c <= chapterIndex; c++) {
    const chapter = book.chapters[c];
    if (!chapter) break;
    const last =
      c === chapterIndex ? sectionIndex : chapter.sections.length - 1;
    for (let s = 0; s <= last; s++) {
      entries.push({
        id: chapter.sections[s].id,
        chapterTitle: chapter.title,
        number: s + 1,
        current: c === chapterIndex && s === sectionIndex,
        text: chapter.sections[s].text,
      });
    }
  }
  return entries;
}

/** A recap of the saved summaries from the start of the document to the current section. */
export function CatchUp({
  book,
  chapterIndex,
  sectionIndex,
  summaries,
  summariseSection,
  onSummary,
  announce,
  unavailableReason,
}: CatchUpProps) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const reasonId = useId();
  const headingId = useId();
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [failure, setFailure] = useState("");
  const running = useRef<AbortController | null>(null);
  const entries = open ? entriesUpTo(book, chapterIndex, sectionIndex) : [];
  const missing = entries.filter((e) => !summaries[e.id]);

  // Leaving the page or the book stops the run.
  useEffect(() => () => running.current?.abort(), []);

  async function summariseSoFar() {
    if (running.current) return;
    const queue = missing;
    const controller = new AbortController();
    running.current = controller;
    setFailure("");
    let done = 0;
    try {
      for (const entry of queue) {
        if (controller.signal.aborted) break;
        setProgress({ done, total: queue.length });
        const result = await summariseSection(entry.text, controller.signal);
        if (controller.signal.aborted) break;
        onSummary(entry.id, result);
        done += 1;
      }
      if (!controller.signal.aborted) {
        announce?.(`Summarised ${done} sections on your device.`);
      }
    } catch (caught) {
      if (!controller.signal.aborted) {
        const reason = caught instanceof Error ? caught.message : "";
        const message = `Stopped after ${done} of ${queue.length}. ${reason || "Press the button to continue."}`;
        setFailure(message);
        announce?.(message);
      }
    } finally {
      if (running.current === controller) running.current = null;
      setProgress(null);
    }
  }

  function cancel() {
    running.current?.abort();
    announce?.("Cancelled. Summaries already made are kept.");
  }

  return (
    <section className="catch-up" aria-labelledby={headingId}>
      <h2 id={headingId} className="panel-heading">
        Catch me up
      </h2>
      <p className="hint">
        Your saved summaries up to this section. Any made here run on your
        device; nothing is sent.
      </p>
      <button
        type="button"
        className="btn"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? "Hide recap" : "Catch me up"}
      </button>
      <div id={bodyId} hidden={!open}>
        {open ? (
          <>
            <ol className="catch-up-list" aria-label="Summaries so far">
              {entries.map((entry) => {
                const saved = summaries[entry.id];
                return (
                  <li key={entry.id} className="catch-up-item">
                    <h3 className="catch-up-title">
                      {entry.chapterTitle}, section {entry.number}
                      {entry.current ? " (you are here)" : ""}
                    </h3>
                    {saved ? (
                      <>
                        <SourceBadge source={saved.source} />
                        <FormattedText text={saved.text} />
                      </>
                    ) : (
                      <p className="hint">Not summarised yet</p>
                    )}
                  </li>
                );
              })}
            </ol>
            {progress ? (
              <>
                <output className="hint">
                  Summarising on your device: {progress.done} of{" "}
                  {progress.total} done
                </output>
                <button type="button" className="btn" onClick={cancel}>
                  Cancel
                </button>
              </>
            ) : missing.length > 0 ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={Boolean(unavailableReason)}
                  aria-describedby={unavailableReason ? reasonId : undefined}
                  onClick={() => void summariseSoFar()}
                >
                  Summarise sections so far
                </button>
                {unavailableReason ? (
                  <p id={reasonId} className="hint" role="note">
                    {unavailableReason}
                  </p>
                ) : null}
              </>
            ) : null}
            {failure ? (
              <p className="hint" role="alert">
                {failure}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
