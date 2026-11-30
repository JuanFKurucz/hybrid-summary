import {
  type MouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createAgent } from "./agui/agent";
import type { ToolPicker } from "./agui/agent";
import { TOOL_RESPONSE_SCHEMA } from "./agui/tools";
import {
  ENGLISH_TEXT_OPTIONS,
  destroySessionIfPresent,
  isRecord,
  readConfiguration,
} from "./ai/hybrid";
import * as defaultReader from "./ai/reader";
import { ReaderError } from "./ai/reader";
import { DocumentAnonymiser } from "./anonymise/anonymise";
import type { Book, Section } from "./book/book";
import {
  NoTextFile,
  UnsupportedFile,
  loadBook,
  loadSampleBook,
} from "./book/load";
import { splitIntoSections } from "./book/sections";
import {
  type BookState,
  type BookStore,
  type SavedAnswer,
  createIdbStore,
  hashBook,
} from "./book/store";
import { isSampleBook, wordingFor } from "./book/wording";
import {
  AiPanel,
  type AiResult,
  type Problem,
  ProblemCard,
  type ReaderApi,
} from "./components/AiPanel";
import { AiStatus } from "./components/AiStatus";
import { Anonymiser } from "./components/Anonymiser";
import { BookChat, type ChatAgent } from "./components/BookChat";
import { CatchUp } from "./components/CatchUp";
import {
  type ModelReadiness,
  type PromptApiLanguageModel,
  observeModelReadiness,
} from "./components/ModelStatus";
import { MAX_SCALE, MIN_SCALE, Reader } from "./components/Reader";
import {
  RoutingLog,
  type RunEntry,
  type RunOutcome,
  measureReader,
} from "./components/RoutingLog";
import { Toc } from "./components/Toc";
import { Tour, hasSeenTour } from "./components/Tour";
import "./styles.css";

const RATE_KEY = "reader.rate";
const WPM_KEY = "reader.wpm";
const DEFAULT_WPM = 250;

export async function openBookFile(file: File): Promise<Book> {
  if (!/\.pdf$/i.test(file.name)) return loadBook(file);
  // Loaded on demand so pdf.js and its worker stay out of the first page load.
  const { loadPdf } = await import("./book/pdf");
  const pdf = await loadPdf(file);
  return {
    title: pdf.title,
    chapters: pdf.chapters.map((chapter, index) => ({
      title: chapter.title,
      sections: splitIntoSections(chapter.text, `chapter-${index + 1}`),
    })),
  };
}

function problemFor(error: unknown, retry: () => void): Problem {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : "";
  if (error instanceof UnsupportedFile || name === "UnsupportedFile") {
    return {
      title: "This file type is not supported",
      message: "Open a .txt, .epub or .pdf file with selectable text.",
      retry,
    };
  }
  if (error instanceof NoTextFile || name === "NoTextFile") {
    return {
      title: "This file has no text to read.",
      message: "Open a .txt, .epub or .pdf file with selectable text.",
      retry,
    };
  }
  if (name === "NoTextLayer") {
    return {
      title: "This PDF has no readable text",
      message:
        message ||
        "It may be a scan. Try a PDF with selectable text, or a .txt or .epub file.",
      retry,
    };
  }
  if (name === "InvalidPdf") {
    return { title: "This PDF could not be read", message, retry };
  }
  return {
    title: "That file could not be opened",
    message: "Try another file, or press Retry.",
    retry,
  };
}

function readStored(key: string, fallback: number, min: number, max: number) {
  try {
    const raw = window.localStorage.getItem(key);
    const value = Number(raw);
    return raw !== null &&
      Number.isFinite(value) &&
      value >= min &&
      value <= max
      ? value
      : fallback;
  } catch {
    return fallback;
  }
}

function useStoredNumber(
  key: string,
  fallback: number,
  min: number,
  max: number,
): [number, (value: number) => void] {
  const [value, setValue] = useState(() => readStored(key, fallback, min, max));
  const update = useCallback(
    (next: number) => {
      setValue(next);
      try {
        window.localStorage.setItem(key, String(next));
      } catch {
        // Storage can be blocked; the setting then lasts for this visit only.
      }
    },
    [key],
  );
  return [value, update];
}

/**
 * Picks a tool with the browser's on-device model only (Prompt API), so
 * choosing what to do can never reach the cloud.
 */
function onDevicePicker(languageModel?: PromptApiLanguageModel): ToolPicker {
  return async (prompt, signal) => {
    const api =
      languageModel ??
      (globalThis as { LanguageModel?: PromptApiLanguageModel }).LanguageModel;
    if (!api?.create) {
      throw new ReaderError({
        kind: "other",
        message:
          "The on-device model is not available in this browser, so the chat cannot choose what to do.",
      });
    }
    const session = await api.create({ ...ENGLISH_TEXT_OPTIONS, signal });
    try {
      if (isRecord(session) && typeof session.prompt === "function") {
        const text: unknown = await session.prompt(prompt, {
          responseConstraint: TOOL_RESPONSE_SCHEMA,
          signal,
        });
        if (typeof text === "string") return text;
      }
      throw new Error("The model returned an invalid reply.");
    } finally {
      destroySessionIfPresent(session);
    }
  };
}

export interface AppProps {
  readonly reader?: ReaderApi;
  /** The agent behind "Chat with your book". Defaults to the in-browser agent. */
  readonly agent?: ChatAgent;
  /** Defaults to true for an injected reader, else whether Firebase env is set. */
  readonly aiConfigured?: boolean;
  readonly languageModel?: PromptApiLanguageModel;
  readonly openFile?: (file: File) => Promise<Book>;
  /** Where the open book, position and results are remembered. Defaults to IndexedDB. */
  readonly store?: BookStore;
}

const MASKING_TEXT = "Anonymising this section on your device...";
const MASK_FAILED_TEXT =
  "This section could not be anonymised, so it is not shown. Turn off Show anonymised to read the original.";

const STORAGE_NOTE =
  "This browser would not save your place, so the book and its results will be gone after a reload. The app still works.";

/** The cloud needs Firebase settings; the browser's own model does not. */
function aiAvailable(): boolean {
  try {
    readConfiguration(import.meta.env);
    return true;
  } catch {
    return "LanguageModel" in globalThis;
  }
}

export function App({
  reader = defaultReader,
  agent: injectedAgent,
  aiConfigured = reader !== defaultReader || aiAvailable(),
  languageModel,
  openFile = openBookFile,
  store: injectedStore,
}: AppProps = {}) {
  const [store] = useState(() => injectedStore ?? createIdbStore());
  const [book, setBook] = useState<Book | null>(null);
  const [position, setPosition] = useState({ chapter: 0, section: 0 });
  const [bookNumber, setBookNumber] = useState(0);
  const [summaries, setSummaries] = useState<Record<string, AiResult>>({});
  const [chapterSummaries, setChapterSummaries] = useState<
    Record<string, AiResult>
  >({});
  const [answers, setAnswers] = useState<Record<string, SavedAnswer>>({});
  const [bookHash, setBookHash] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [storageNote, setStorageNote] = useState(false);
  const [fileProblem, setFileProblem] = useState<Problem | null>(null);
  const [status, setStatus] = useState("");
  const [rate, setRate] = useStoredNumber(RATE_KEY, 1, 1, 2.5);
  const [wpm, setWpm] = useStoredNumber(WPM_KEY, DEFAULT_WPM, 100, 1000);
  const [keyPointsFirst, setKeyPointsFirst] = useState(false);
  const [scale, setScale] = useState(2);
  const [modelReadiness, setModelReadiness] = useState<ModelReadiness>({
    state: "checking",
  });
  // Requests made in this visit only: restored results never ran here, and
  // switching or forgetting a book does not erase what was already sent.
  const [runs, setRuns] = useState<readonly RunEntry[]>([]);
  const runId = useRef(0);
  const [showAnonymised, setShowAnonymised] = useState(false);
  const [maskedView, setMaskedView] = useState<{
    owner: DocumentAnonymiser;
    id: string;
    text: string;
    /** Why Nano did not run for this section; empty when it did. */
    note: string;
  } | null>(null);
  const recordRun = useCallback(
    (entry: Omit<RunEntry, "id">) =>
      setRuns((all) => [...all, { ...entry, id: ++runId.current }]),
    [],
  );
  // One session per open book: the same mask numbers everywhere, kept in memory only.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new book starts a new session
  const anonymiser = useMemo(
    () => new DocumentAnonymiser(languageModel),
    [languageModel, bookNumber],
  );
  const maskSection = useCallback(
    async (target: Section, signal: AbortSignal) => {
      const startedAt = Date.now();
      const fresh = !anonymiser.has(target.id);
      let outcome: RunOutcome = "done";
      try {
        return await anonymiser.maskSection(target.id, target.text, { signal });
      } catch (caught) {
        outcome = signal.aborted ? "cancelled" : "failed";
        throw caught;
      } finally {
        if (fresh) {
          recordRun({
            kind: "Anonymise section",
            source: "on-device",
            sentChars: 0,
            maybeChars: 0,
            ms: Math.max(0, Date.now() - startedAt),
            outcome,
          });
        }
      }
    },
    [anonymiser, recordRun],
  );
  const measured = useMemo(
    () =>
      measureReader(reader, (entry) =>
        setRuns((all) => [...all, { ...entry, id: ++runId.current }]),
      ),
    [reader],
  );
  const agent = useMemo(
    () =>
      injectedAgent ??
      createAgent({
        reader: measured,
        pickTool: onDevicePicker(languageModel),
      }),
    [injectedAgent, measured, languageModel],
  );
  const [tourOpen, setTourOpen] = useState(() => !hasSeenTour());
  const [tourOffer, setTourOffer] = useState(true);
  const tourButton = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const lastFile = useRef<File | null>(null);
  const aiColumn = useRef<HTMLDivElement>(null);

  useEffect(
    () => observeModelReadiness(setModelReadiness, languageModel),
    [languageModel],
  );

  // Storage can be blocked or full; say so once and carry on without it.
  const storageFailed = useCallback(() => setStorageNote(true), []);
  const currentBook = useRef(0);
  currentBook.current = bookNumber;

  function restore(saved: BookState, forBook: Book) {
    const last = forBook.chapters.length - 1;
    const chapterIndex = Math.min(Math.max(saved.position.chapter, 0), last);
    const sectionIndex = Math.min(
      Math.max(saved.position.section, 0),
      forBook.chapters[chapterIndex].sections.length - 1,
    );
    setPosition({ chapter: chapterIndex, section: sectionIndex });
    setSummaries({ ...saved.summaries });
    setChapterSummaries({ ...saved.chapterSummaries });
    setAnswers({ ...saved.answers });
  }

  // Reopen the last book where the reader left off, unless they opened another first.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once on load
  useEffect(() => {
    let cancelled = false;
    store
      .loadLast()
      .then(async (last) => {
        if (cancelled || !last || currentBook.current !== 0) return;
        if (last.book.chapters.every((c) => c.sections.length === 0)) return;
        const saved = await store.loadState(last.hash);
        if (cancelled || currentBook.current !== 0) return;
        setBook(last.book);
        setBookHash(last.hash);
        if (saved) restore(saved, last.book);
        setBookNumber((n) => n + 1);
        setHydrated(true);
        setStatus(
          `Reopened ${last.book.title} where you left off. Nothing was sent.`,
        );
      })
      .catch(() => {
        if (!cancelled) storageFailed();
      });
    return () => {
      cancelled = true;
    };
  }, [store, storageFailed]);

  // Keep the position and every result for this book in the browser.
  useEffect(() => {
    if (!bookHash || !hydrated) return;
    store
      .saveState(bookHash, {
        position,
        summaries,
        chapterSummaries,
        answers,
      })
      .catch(storageFailed);
  }, [
    store,
    storageFailed,
    bookHash,
    hydrated,
    position,
    summaries,
    chapterSummaries,
    answers,
  ]);

  function show(next: Book, message: string) {
    const hash = hashBook(next);
    const number = currentBook.current + 1;
    currentBook.current = number;
    setBook(next);
    setPosition({ chapter: 0, section: 0 });
    setSummaries({});
    setChapterSummaries({});
    setAnswers({});
    setBookNumber(number);
    setBookHash(hash);
    setHydrated(false);
    setFileProblem(null);
    setStatus(message);
    // The same book opened again gets its saved position and results back.
    store
      .saveBook({ hash, book: next })
      .then(() => store.loadState(hash))
      .then((saved) => {
        if (currentBook.current !== number) return;
        if (saved) {
          restore(saved, next);
          setBookNumber((n) => n + 1);
          currentBook.current = number + 1;
        }
      })
      .catch(storageFailed)
      .finally(() => {
        if (currentBook.current >= number) setHydrated(true);
      });
  }

  function forget() {
    if (!bookHash) return;
    const word = wordingFor(isSampleBook(book)).doc;
    const hash = bookHash;
    currentBook.current += 1;
    setBookNumber(currentBook.current);
    setBook(null);
    setBookHash(null);
    setHydrated(false);
    setPosition({ chapter: 0, section: 0 });
    setSummaries({});
    setChapterSummaries({});
    setAnswers({});
    setStatus(
      `Forgot this ${word}. Its position and results were removed from this browser.`,
    );
    store.forget(hash).catch(storageFailed);
  }

  function openSample() {
    const sample = loadSampleBook();
    show(sample, `Opened the sample book, ${sample.title}. Nothing was sent.`);
  }

  async function openChosen(file: File) {
    lastFile.current = file;
    setStatus(`Opening ${file.name}...`);
    try {
      const opened = await openFile(file);
      if (opened.chapters.every((chapter) => chapter.sections.length === 0)) {
        throw new NoTextFile();
      }
      show(
        {
          ...opened,
          chapters: opened.chapters.filter((c) => c.sections.length),
        },
        `Opened ${opened.title}. Nothing was sent.`,
      );
    } catch (caught: unknown) {
      const problem = problemFor(caught, () => {
        if (lastFile.current) void openChosen(lastFile.current);
      });
      setFileProblem(problem);
      setStatus(`${problem.title}. ${problem.message}`);
    }
  }

  const announce = useCallback((message: string) => setStatus(message), []);

  // On phones the AI column sits below the whole section, so this button moves
  // focus up to the AI panel. On desktop the column is already beside the text.
  function jumpToAi() {
    const panel = aiColumn.current?.querySelector<HTMLElement>(".ai-panel");
    if (!panel) return;
    panel.tabIndex = -1;
    panel.focus();
  }

  const sample = isSampleBook(book);
  const words = wordingFor(sample);
  const chapter = book?.chapters[position.chapter];
  const section = chapter?.sections[position.section];
  const chapterId = String(position.chapter);

  function go(chapterIndex: number, sectionIndex: number) {
    setPosition({ chapter: chapterIndex, section: sectionIndex });
  }

  function previous() {
    if (!book) return;
    if (position.section > 0) go(position.chapter, position.section - 1);
    else if (position.chapter > 0) {
      const before = book.chapters[position.chapter - 1];
      go(position.chapter - 1, before.sections.length - 1);
    }
  }

  function next() {
    if (!book || !chapter) return;
    if (position.section < chapter.sections.length - 1) {
      go(position.chapter, position.section + 1);
    } else if (position.chapter < book.chapters.length - 1) {
      go(position.chapter + 1, 0);
    }
  }

  // Catch me up summarises on device only, through the measured reader so each
  // request shows in the Where it ran log.
  async function summariseOnDevice(
    text: string,
    signal: AbortSignal,
  ): Promise<AiResult> {
    let out = "";
    let source: AiResult["source"] | undefined;
    for await (const event of measured.summariseSection(text, { signal })) {
      if (typeof event === "string") out += event;
      else source = event.source;
    }
    if (!source) throw new Error("The model did not report a source.");
    return { text: out.trim(), source };
  }

  const hasPrevious = position.chapter > 0 || position.section > 0;
  const hasNext =
    book !== null &&
    chapter !== undefined &&
    (position.section < chapter.sections.length - 1 ||
      position.chapter < book.chapters.length - 1);
  // With "Show anonymised" on, each section is masked as the reader reaches it.
  // The original is never shown meanwhile or if masking fails.
  useEffect(() => {
    if (!showAnonymised || !section) return;
    const controller = new AbortController();
    maskSection(section, controller.signal).then(
      (made) =>
        setMaskedView({
          owner: anonymiser,
          id: section.id,
          text: made.text,
          note: made.note,
        }),
      () => {
        if (controller.signal.aborted) return;
        setMaskedView({
          owner: anonymiser,
          id: section.id,
          text: MASK_FAILED_TEXT,
          note: "",
        });
        announce(MASK_FAILED_TEXT);
      },
    );
    return () => controller.abort();
  }, [showAnonymised, section, maskSection, anonymiser, announce]);

  const shownSection =
    showAnonymised && section
      ? {
          id: section.id,
          text:
            maskedView?.owner === anonymiser && maskedView.id === section.id
              ? maskedView.text
              : MASKING_TEXT,
        }
      : section;
  const fallbackNote =
    showAnonymised &&
    section &&
    maskedView?.owner === anonymiser &&
    maskedView.id === section.id
      ? maskedView.note
      : "";
  const chapterText = chapter?.sections.map((s) => s.text).join("\n\n") ?? "";
  const chapterWords = chapterText.split(/\s+/).filter(Boolean).length;

  /** Move focus to the target by hand: it works the same with or without a hash router. */
  function skipTo(event: MouseEvent<HTMLAnchorElement>) {
    const id = event.currentTarget.getAttribute("href")?.slice(1);
    const target = id ? document.getElementById(id) : null;
    if (!target) return;
    event.preventDefault();
    target.focus();
    target.scrollIntoView?.({ block: "start" });
  }

  return (
    <main className="app-shell" id="main-content" tabIndex={-1}>
      <nav className="skip-links" aria-label="Skip links">
        <a
          className="skip-link"
          href={book ? "#reader" : "#main-content"}
          onClick={skipTo}
        >
          Skip to content
        </a>
        {book ? (
          // biome-ignore lint/a11y/useValidAnchor: real in-page link; onClick only moves focus
          <a className="skip-link" href="#ai-helper" onClick={skipTo}>
            Skip to AI helper
          </a>
        ) : null}
      </nav>
      <header className="app-header">
        <div className="app-header-top">
          <h1>Hybrid Summary</h1>
          <div className="app-header-actions">
            <button
              type="button"
              className="btn btn-quiet"
              ref={tourButton}
              onClick={() => {
                setTourOffer(false);
                setTourOpen(true);
              }}
            >
              Tour
            </button>
          </div>
        </div>
        <p className="purpose">
          {book
            ? book.title
            : "Read books, reports and contracts faster: summaries and answers on your device, read aloud."}
        </p>
        {book ? null : (
          <p className="hybrid-line">
            Summaries and answers for books, reports and contracts run on your
            device with Gemini Nano. Longer passages use Google's cloud, and
            only after you confirm.
          </p>
        )}
      </header>

      <AiStatus
        readiness={modelReadiness}
        aiConfigured={aiConfigured}
        view={showAnonymised ? "anonymiser" : "reader"}
      />

      <>
        <div className="open-bar">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => picker.current?.click()}
          >
            Open document
          </button>
          <button type="button" className="btn" onClick={openSample}>
            Try the sample book
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            tabIndex={-1}
            accept=".txt,.epub,.pdf,text/plain,application/epub+zip,application/pdf"
            data-testid="file-input"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void openChosen(file);
            }}
          />
          {book ? (
            <button type="button" className="btn" onClick={forget}>
              Forget this {words.doc}
            </button>
          ) : null}
          <span className="hint">.txt, .epub or .pdf with selectable text</span>
        </div>

        <section className="badge-legend" aria-label="What the badges mean">
          <span className="legend-item">
            <span className="badge badge-on-device">On device</span> stayed on
            this computer
          </span>
          <span className="legend-item">
            <span className="badge badge-cloud">Cloud</span> sent to Google
            after you confirmed
          </span>
        </section>
      </>

      {storageNote ? (
        <p className="hint" role="note">
          {STORAGE_NOTE}
        </p>
      ) : null}

      <output className="status-region" aria-live="polite">
        {status}
      </output>

      {fileProblem ? <ProblemCard problem={fileProblem} /> : null}

      {book && chapter && section && shownSection ? (
        <div className="workspace">
          <Toc
            book={book}
            chapterIndex={position.chapter}
            sectionIndex={position.section}
            wpm={wpm}
            onSelect={go}
          />
          <Reader
            notice={fallbackNote}
            chapterTitle={chapter.title}
            section={shownSection}
            sectionNumber={position.section + 1}
            sectionCount={chapter.sections.length}
            chapterWords={chapterWords}
            sample={sample}
            summary={summaries[section.id] ?? null}
            wpm={wpm}
            onWpmChange={setWpm}
            keyPointsFirst={keyPointsFirst}
            onKeyPointsFirstChange={setKeyPointsFirst}
            scale={Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))}
            onScaleChange={setScale}
            onPrevious={hasPrevious ? previous : undefined}
            onNext={hasNext ? next : undefined}
          />
          <div
            className="side-column"
            ref={aiColumn}
            id="ai-helper"
            tabIndex={-1}
          >
            <RoutingLog entries={runs} sample={sample} />
            <CatchUp
              book={book}
              chapterIndex={position.chapter}
              sectionIndex={position.section}
              summaries={summaries}
              summariseSection={summariseOnDevice}
              onSummary={(id, result) =>
                setSummaries((all) => ({ ...all, [id]: result }))
              }
              announce={announce}
              unavailableReason={
                aiConfigured
                  ? undefined
                  : "AI is not available here, so a summary cannot be made."
              }
            />
            <Anonymiser
              book={book}
              session={anonymiser}
              languageModel={languageModel}
              showAnonymised={showAnonymised}
              onShowAnonymisedChange={setShowAnonymised}
              sample={sample}
              onRun={recordRun}
              announce={announce}
            />
            <AiPanel
              // One panel per book and section: a request still running when the
              // reader moves on is dropped instead of showing on the new section.
              key={`${bookNumber}:${position.chapter}:${section.id}`}
              aiConfigured={aiConfigured}
              sample={sample}
              reader={measured}
              section={section}
              chapterId={chapterId}
              chapterText={chapterText}
              chapterSummary={chapterSummaries[chapterId] ?? null}
              onChapterSummary={(id, result) =>
                setChapterSummaries((all) => ({ ...all, [id]: result }))
              }
              summary={summaries[section.id] ?? null}
              onSummary={(id, result) =>
                setSummaries((all) => ({ ...all, [id]: result }))
              }
              answer={answers[section.id] ?? null}
              onAnswer={(id, made) =>
                setAnswers((all) => ({ ...all, [id]: made }))
              }
              rate={rate}
              onRateChange={setRate}
              announce={announce}
              onAnonymise={maskSection}
            />
            <BookChat
              // A new chat for each book; the reader's position is shared.
              key={bookNumber}
              agent={agent}
              sample={sample}
              book={book}
              chapterIndex={position.chapter}
              sectionIndex={position.section}
              onNavigate={go}
              announce={announce}
            />
          </div>
          <button
            type="button"
            className="btn btn-primary ai-jump"
            onClick={jumpToAi}
          >
            AI tools
          </button>
        </div>
      ) : (
        <>
          <section className="empty-state" aria-labelledby="empty-heading">
            <h2 id="empty-heading" className="panel-heading">
              Start with a document
            </h2>
            <p>
              Open a .txt, .epub or .pdf file above, or use the sample book to
              see summaries, questions and read aloud.
            </p>
          </section>
          <RoutingLog entries={runs} />
        </>
      )}
      <Tour
        open={tourOpen}
        offer={tourOffer}
        onClose={() => setTourOpen(false)}
        fallbackFocus={tourButton}
      />
    </main>
  );
}
