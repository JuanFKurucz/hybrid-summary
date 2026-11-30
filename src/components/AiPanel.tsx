import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { classifyFailure } from "../ai/errors";
import type { SummarySource } from "../ai/hybrid";
import {
  EVIDENCE_EVENT,
  ReaderError,
  type ReaderEvent,
  type ReaderRequestOptions,
  ReaderTimeout,
  findPassage,
  splitEvidence,
} from "../ai/reader";
import {
  type AnonymiseResult,
  MASK_LABELS,
  NANO_LABEL,
  PATTERN_ONLY_LABEL,
  TextTooLong,
} from "../anonymise/anonymise";
import type { Section } from "../book/book";
import { wordingFor } from "../book/wording";
import {
  VoicePicker,
  listVoices,
  useVoiceChoice,
  useVoices,
} from "./VoicePicker";

export interface ReaderApi {
  summariseSection(
    text: string,
    options?: ReaderRequestOptions,
  ): AsyncIterable<ReaderEvent>;
  askSection(
    text: string,
    question: string,
    options?: ReaderRequestOptions,
  ): AsyncIterable<ReaderEvent>;
  summariseChapter(
    text: string,
    options?: ReaderRequestOptions,
  ): AsyncIterable<ReaderEvent>;
}

export interface AiResult {
  readonly text: string;
  readonly source: SummarySource;
  /** The cloud model's own thought summary; only ever set on a cloud result. */
  readonly thoughts?: string;
}

export interface Problem {
  readonly title: string;
  readonly message: string;
  readonly retry?: () => void;
}

const SOURCE_LABELS: Record<SummarySource, string> = {
  "on-device": "On device",
  cloud: "Cloud",
};

const PROBLEM_TITLES: Record<string, string> = {
  offline: "You are offline",
  quota: "Cloud quota used up",
  "app-check": "App Check rejected the request",
  config: "Cloud setup is missing",
  "model-downloading": "On-device model is downloading",
  other: "That did not work",
};

/** The action's own verb, so a failed question never says "Summarising". */
function verbFor(kind: Busy): string {
  return kind === "ask" || kind === "cloud-ask" ? "Answering" : "Summarising";
}

/** The failure text with the verb of what was attempted, and a timeout spelled out. */
function messageFor(kind: Busy, caught: unknown, message: string): string {
  const verb = verbFor(kind);
  if (caught instanceof ReaderTimeout) {
    return `${verb} failed. ${caught.message} Press Retry to try again.`;
  }
  return message.replace(/^Summarising failed\./, `${verb} failed.`);
}

/** Added to every cloud notice: the free tier may train on what is sent. */
export const CLOUD_TRAINING_WARNING =
  "Google's free tier may use the text to improve its products, so only send public-domain text or text you have the right to share.";

/** "11,224": the same count the Where it ran log records once the request is sent. */
export function formatChars(chars: number): string {
  return chars.toLocaleString("en-US");
}

/** The chapter consent text, with exactly how many characters would go to Google. */
export function chapterNotice(chars: number, unit = "chapter"): string {
  return `Summarising a whole ${unit} runs in the cloud. ${formatChars(chars)} characters of this ${unit} would be sent to Google. ${CLOUD_TRAINING_WARNING}`;
}

export const MIN_RATE = 1;
export const MAX_RATE = 2.5;

/** Usage tips for the wait. Only mention features that exist; edit them here. */
export const TIPS: readonly string[] = [
  "Tip: Key points first puts the summary above the text.",
  `Tip: Read aloud can go up to ${MAX_RATE}x speed.`,
  "Tip: Nothing leaves your device unless you press a Send to Google button.",
  "Tip: The Forget button at the top removes it from this browser.",
  "Tip: Ask about this section answers from the section you are on.",
  "Tip: The badge on each result says whether it ran on your device or in the cloud.",
];

/** Friendly status lines for the wait. Labelled as status, never as the model's reasoning. */
export const DEVICE_STATUS_LINES: readonly string[] = [
  "Reading the section... (on your device)",
  "Picking out the key ideas... (on your device)",
  "Checking names and events... (on your device)",
  "Putting it into a few short lines... (on your device)",
];

export const DEVICE_ASK_STATUS_LINES: readonly string[] = [
  "Reading the section... (on your device)",
  "Looking for the answer... (on your device)",
  "Checking names and events... (on your device)",
  "Putting it into a short answer... (on your device)",
];

export const CLOUD_STATUS_LINES: readonly string[] = [
  "Waiting for Google's reply... (in the cloud)",
  "Google's model is working on it... (in the cloud)",
  "Only the text you confirmed was sent... (in the cloud)",
  "Still waiting for the cloud... (in the cloud)",
];

export const STATUS_DELAY_MS = { min: 6_000, max: 10_000 } as const;
export const TIP_DELAY_MS = { min: 8_000, max: 12_000 } as const;

export const NO_REASONING_NOTE =
  "On-device models do not share their reasoning, so only these steps are shown.";

type Busy = "summary" | "ask" | "chapter" | "cloud-section" | "cloud-ask";
type Phase = "waiting" | "writing" | "done";

/** What the checklist is built from: the real request, never invented reasoning. */
interface Trail {
  readonly kind: Busy;
  readonly phase: Phase;
  /** Words read for an on-device request; characters sent for a cloud one. */
  readonly size: number;
  /** The section and chapter it was started in: it is shown only there. */
  readonly scope: string;
}

interface Step {
  readonly label: string;
  readonly state: "done" | "active" | "todo";
}

const STEP_STATE_WORDS: Record<Step["state"], string> = {
  done: "done",
  active: "in progress",
  todo: "waiting",
};

function isOnDevice(kind: Busy): boolean {
  return kind === "summary" || kind === "ask";
}

function statusLinesFor(kind: Busy): readonly string[] {
  if (kind === "summary") return DEVICE_STATUS_LINES;
  if (kind === "ask") return DEVICE_ASK_STATUS_LINES;
  return CLOUD_STATUS_LINES;
}

/** The chapter arrives in one piece, so it has no "writing" step. */
function stepsFor({ kind, phase, size }: Trail): Step[] {
  const count = size.toLocaleString("en-US");
  const writing = kind === "ask" || kind === "cloud-ask" ? "answer" : "summary";
  let labels: string[];
  let waitingAt: number;
  if (isOnDevice(kind)) {
    labels = [
      `Reading this section (${count} words)`,
      "Running on this device (Gemini Nano)",
      `Writing the ${writing}`,
      "Done, nothing sent",
    ];
    waitingAt = 1;
  } else {
    labels = [
      "You confirmed sending",
      `Sending ${count} characters to Google`,
      "Google's model is thinking",
      ...(kind === "chapter" ? [] : [`Writing the ${writing}`]),
      "Done",
    ];
    waitingAt = 2;
  }
  const hasWriting = labels[waitingAt + 1]?.startsWith("Writing") ?? false;
  const active =
    phase === "done"
      ? labels.length
      : phase === "writing" && hasWriting
        ? waitingAt + 1
        : waitingAt;
  return labels.map((label, index) => ({
    label,
    state: index < active ? "done" : index === active ? "active" : "todo",
  }));
}

function StepList({ trail }: { readonly trail: Trail }) {
  return (
    <div className="steps-block" data-testid="steps">
      <ol className="steps" aria-label="Steps">
        {stepsFor(trail).map((step) => (
          <li
            key={step.label}
            className={`step step-${step.state}`}
            data-state={step.state}
            aria-current={step.state === "active" ? "step" : undefined}
          >
            <span className="step-mark" aria-hidden="true" />
            <span>
              {step.label}
              <span className="sr-only"> ({STEP_STATE_WORDS[step.state]})</span>
            </span>
          </li>
        ))}
      </ol>
      {isOnDevice(trail.kind) ? (
        <p className="hint" data-testid="no-reasoning-note">
          {NO_REASONING_NOTE}
        </p>
      ) : null}
    </div>
  );
}

/** Collapsed by default; shown only when the cloud model returned a summary. */
function ThoughtSummary({ result }: { readonly result: AiResult }) {
  if (result.source !== "cloud" || !result.thoughts) return null;
  return (
    <details className="thoughts" data-testid="thoughts">
      <summary>How the model approached it</summary>
      <p className="hint">
        The cloud model's own summary of its thinking, as Google's model
        returned it. It may be incomplete.
      </p>
      <p className="result-text">{result.thoughts}</p>
    </details>
  );
}

function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function shuffled<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
  }
  return copy;
}

/** Chip icon with a solid outline for On device; dashed cloud for Cloud. */
export function SourceBadge({ source }: { readonly source: SummarySource }) {
  return (
    <span
      className={`badge badge-${source}`}
      data-testid="source-badge"
      data-source={source}
    >
      {source === "on-device" ? (
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <rect x="4" y="4" width="8" height="8" rx="1" />
          <path d="M6 1v3M10 1v3M6 12v3M10 12v3M1 6h3M1 10h3M12 6h3M12 10h3" />
        </svg>
      ) : (
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="M4.5 12.5a3 3 0 0 1-.4-5.97A4 4 0 0 1 11.8 5.6 3.5 3.5 0 0 1 11.5 12.5z" />
        </svg>
      )}
      {SOURCE_LABELS[source]}
    </span>
  );
}

const SOURCE_NOTES: Record<SummarySource, string> = {
  "on-device": "Private: stayed on this device",
  cloud: "Sent to Google: you confirmed",
};

/** The badge with a plain-language line beside it saying what it means. */
export function SourceLine({ source }: { readonly source: SummarySource }) {
  return (
    <div className="source-line">
      <SourceBadge source={source} />
      <span className="source-note" data-testid="source-note">
        {SOURCE_NOTES[source]}
      </span>
    </div>
  );
}

export const ANONYMISE_FAILED_MESSAGE =
  "This section could not be anonymised. Try again.";

/** A masked text with its mode, a count per type and Copy. Always on device. */
export function MaskedResult({
  result,
  announce,
}: {
  readonly result: AnonymiseResult;
  readonly announce: (message: string) => void;
}) {
  const textId = useId();
  const [copyNote, setCopyNote] = useState("");
  const counted = MASK_LABELS.filter(
    ([type]) => (result.counts[type] ?? 0) > 0,
  );

  async function copy() {
    let message = "Copied the masked text.";
    try {
      await navigator.clipboard.writeText(result.text);
    } catch {
      message =
        "Copy is not allowed here. Select the masked text and copy it yourself.";
    }
    setCopyNote(message);
    announce(message);
  }

  return (
    <div className="result anon-result" data-testid="masked-result">
      <SourceLine source="on-device" />
      <p className="anon-mode">
        <strong data-testid="anon-mode">
          {result.nano ? NANO_LABEL : PATTERN_ONLY_LABEL}
        </strong>
      </p>
      {result.nano ? null : (
        <p className="notice anon-note" data-testid="anon-note">
          {result.note}
        </p>
      )}
      <label className="field-label anon-label" htmlFor={textId}>
        Masked text
      </label>
      <textarea
        id={textId}
        className="anon-text"
        rows={8}
        readOnly
        value={result.text}
      />
      <div className="btn-row anon-actions">
        <button type="button" className="btn" onClick={() => void copy()}>
          Copy
        </button>
        <span className="hint" data-testid="copy-note">
          {copyNote}
        </span>
      </div>
      {counted.length > 0 ? (
        <ul className="anon-counts" aria-label="Masked items by type">
          {counted.map(([type, label]) => (
            <li key={type}>
              {label}: <strong>{result.counts[type]}</strong>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">Nothing was masked.</p>
      )}
    </div>
  );
}

export function ProblemCard({ problem }: { readonly problem: Problem }) {
  return (
    <div className="problem-card" data-testid="problem-card">
      <h3>{problem.title}</h3>
      <p>{problem.message}</p>
      {problem.retry ? (
        <button type="button" className="btn" onClick={problem.retry}>
          Retry
        </button>
      ) : null}
    </div>
  );
}

/** An indeterminate bar has a range but no current value (ARIA). */
const INDETERMINATE_BAR = {
  role: "progressbar",
  "aria-valuemin": 0,
  "aria-valuemax": 100,
} as const;

/** Shown only while the work runs on this device, so it is always true. */
export const CALM_ON_DEVICE = "Working on your device. Nothing is being sent.";

/** Wait this long with no text before offering the cloud. */
export const SLOW_AFTER_SECONDS = 45;

/** The section cloud offer, with exactly how many characters would go to Google. */
export function sectionCloudNotice(chars: number): string {
  return `Sending this section to the cloud sends ${formatChars(chars)} characters to Google. ${CLOUD_TRAINING_WARNING}`;
}

export const ON_DEVICE_UNAVAILABLE_MESSAGE =
  "On-device AI could not run this request. Use the cloud instead?";

export const EMPTY_QUESTION_MESSAGE =
  "Type a question about this section first.";

/** Lines that start with "- " become a real list; other lines stay paragraphs. */
export function FormattedText({ text }: { readonly text: string }) {
  const blocks: Array<{ list: boolean; lines: string[] }> = [];
  for (const line of text.split("\n")) {
    const bullet = line.startsWith("- ");
    const content = bullet ? line.slice(2) : line;
    const last = blocks[blocks.length - 1];
    if (last && last.list === bullet) last.lines.push(content);
    else blocks.push({ list: bullet, lines: [content] });
  }
  return (
    <div className="result-text">
      {blocks.map((block, index) =>
        block.list ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: static, ordered text
          <ul key={index}>
            {block.lines.map((line, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static, ordered text
              <li key={i}>{line}</li>
            ))}
          </ul>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: static, ordered text
          <p key={index}>{block.lines.join("\n")}</p>
        ),
      )}
    </div>
  );
}

/**
 * The quote behind an answer. It is shown only when it appears word for word in
 * the current section; otherwise the reader is told nothing was verified.
 */
export function Evidence({
  text,
  sectionText,
}: {
  readonly text: string;
  readonly sectionText: string;
}) {
  const { quote } = splitEvidence(text);
  const passage = quote ? findPassage(sectionText, quote) : null;
  if (!quote || !passage) {
    return (
      <p className="hint" data-testid="evidence-none">
        No supporting passage could be verified in this section. Treat the
        answer with care.
      </p>
    );
  }
  return (
    <div className="evidence" data-testid="evidence">
      <p className="hint">
        Supporting passage:{" "}
        <q>{sectionText.slice(passage.start, passage.end)}</q>
      </p>
      <button
        type="button"
        className="btn btn-quiet"
        onClick={() =>
          window.dispatchEvent(
            new CustomEvent(EVIDENCE_EVENT, { detail: { quote } }),
          )
        }
      >
        Show in section text
      </button>
    </div>
  );
}

/**
 * Whole seconds since this request began; 0 when idle. Never announced.
 * Counted from the start time, not from ticks, so a throttled timer cannot lag.
 */
function useElapsedSeconds(isBusy: boolean, runId: number): number {
  const [seconds, setSeconds] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runId restarts the clock for a new request
  useEffect(() => {
    setSeconds(0);
    if (!isBusy) return;
    const startedAt = Date.now();
    const timer = setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 250);
    return () => clearInterval(timer);
  }, [isBusy, runId]);
  return seconds;
}

/**
 * Counts up at random intervals between min and max ms while active, and stops
 * the moment it is not. Restarts from 0 for each request. Never announced.
 */
function useRandomTicks(
  active: boolean,
  runId: number,
  { min, max }: { readonly min: number; readonly max: number },
): number {
  const [ticks, setTicks] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runId restarts the count for a new request
  useEffect(() => {
    setTicks(0);
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(
        () => {
          setTicks((count) => count + 1);
          schedule();
        },
        min + Math.random() * (max - min),
      );
    };
    schedule();
    return () => clearTimeout(timer);
  }, [active, runId, min, max]);
  return ticks;
}

type Speech = "idle" | "playing" | "paused";

interface ReadAloudProps {
  readonly text: string;
  readonly rate: number;
  readonly onRateChange: (rate: number) => void;
  readonly announce: (message: string) => void;
}

export const NO_LOCAL_VOICE_ONLINE =
  "No English voice runs on this device. Confirm the online voice above to read aloud.";
export const VOICES_NOT_READY =
  "Voices are not loaded yet, so Read aloud can't start. Try again in a moment.";
export const NO_ENGLISH_VOICE =
  "No English voice is available in this browser, so Read aloud can't start.";

function ReadAloud({ text, rate, onRateChange, announce }: ReadAloudProps) {
  const rateId = useId();
  const [state, setState] = useState<Speech>("idle");
  const current = useRef<SpeechSynthesisUtterance | null>(null);
  const synth =
    typeof window !== "undefined" ? window.speechSynthesis : undefined;
  const voices = useVoices();
  const choice = useVoiceChoice(voices);
  const [noLocalVoice, setNoLocalVoice] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: stop whenever the text changes or the panel goes away
  useEffect(() => {
    return () => {
      current.current = null;
      synth?.cancel();
      setState("idle");
    };
  }, [text, synth]);

  if (!synth) {
    return (
      <p className="hint">
        Read aloud is not available in this browser. Try a current Chrome, Edge
        or Safari.
      </p>
    );
  }

  function play() {
    if (!synth) return;
    // With voices listed but no on-device or confirmed one, the browser's own
    // default may be online: never fall back to it silently. Ask first.
    // An empty list (Chrome fills it in late) counts too: no voice, no speech.
    if (!choice.voice) {
      if (voices.length === 0) {
        announce(VOICES_NOT_READY);
        return;
      }
      const online = listVoices(voices).find((v) => !v.localService);
      if (online) choice.choose(online);
      setNoLocalVoice(true);
      announce(online ? NO_LOCAL_VOICE_ONLINE : NO_ENGLISH_VOICE);
      return;
    }
    setNoLocalVoice(false);
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = rate;
    if (choice.voice) utterance.voice = choice.voice;
    const finish = () => {
      if (current.current === utterance) {
        current.current = null;
        setState("idle");
      }
    };
    utterance.onend = finish;
    utterance.onerror = finish;
    current.current = utterance;
    synth.speak(utterance);
    setState("playing");
    announce("Reading aloud.");
  }

  function toggle() {
    if (!synth) return;
    if (state === "idle") play();
    else if (state === "playing") {
      synth.pause();
      setState("paused");
      announce("Paused.");
    } else {
      synth.resume();
      setState("playing");
      announce("Reading aloud.");
    }
  }

  function stop() {
    if (!synth) return;
    current.current = null;
    synth.cancel();
    setState("idle");
    announce("Stopped reading.");
  }

  return (
    <div className="ai-block">
      <div className="btn-row">
        <button type="button" className="btn" onClick={toggle}>
          {state === "idle"
            ? "Read aloud"
            : state === "playing"
              ? "Pause"
              : "Resume"}
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          disabled={state === "idle"}
          onClick={stop}
        >
          Stop
        </button>
      </div>
      <VoicePicker
        voices={voices}
        value={choice.voice}
        pending={choice.pending}
        onChoose={choice.choose}
        onConfirm={choice.confirm}
        onCancel={choice.cancel}
      />
      {noLocalVoice && !choice.voice ? (
        <p className="hint" data-testid="no-local-voice">
          {listVoices(voices).some((v) => !v.localService)
            ? NO_LOCAL_VOICE_ONLINE
            : NO_ENGLISH_VOICE}
        </p>
      ) : null}
      <label className="field-label" htmlFor={rateId}>
        Speed: {rate}x
      </label>
      <input
        id={rateId}
        className="range"
        type="range"
        min={MIN_RATE}
        max={MAX_RATE}
        step={0.25}
        value={rate}
        aria-label="Speed"
        aria-valuetext={`${rate}x`}
        onChange={(event) => onRateChange(Number(event.target.value))}
      />
      <p className="hint">A new speed or voice applies on the next play.</p>
    </div>
  );
}

/** Why the AI buttons are off; the full explanation is the status line at the top. */
export const AI_OFF_REASON = "Off until AI is set up (see the status above).";

export interface AiPanelProps {
  /** True while the sample book is open: a user document says "part", not "chapter". Defaults to true. */
  readonly sample?: boolean;
  /** False when AI is not set up: the AI buttons stay, disabled with a reason. */
  readonly aiConfigured?: boolean;
  readonly reader: ReaderApi;
  readonly section: Section;
  readonly chapterId: string;
  readonly chapterText: string;
  readonly chapterSummary: AiResult | null;
  readonly onChapterSummary: (chapterId: string, result: AiResult) => void;
  readonly summary: AiResult | null;
  readonly onSummary: (sectionId: string, result: AiResult) => void;
  /** A saved answer for this section, and a callback to remember new ones. */
  readonly answer?: (AiResult & { question: string }) | null;
  readonly onAnswer?: (
    sectionId: string,
    answer: AiResult & { question: string },
  ) => void;
  readonly rate: number;
  readonly onRateChange: (rate: number) => void;
  readonly announce: (message: string) => void;
  /** Masks a section on this device. Without it the panel offers no anonymising. */
  readonly onAnonymise?: (
    section: Section,
    signal: AbortSignal,
  ) => Promise<AnonymiseResult>;
}

export function AiPanel({
  aiConfigured = true,
  sample = true,
  reader,
  section,
  chapterId,
  chapterText,
  chapterSummary,
  onChapterSummary,
  summary,
  onSummary,
  answer: savedAnswer,
  onAnswer,
  rate,
  onRateChange,
  announce,
  onAnonymise,
}: AiPanelProps) {
  const questionId = useId();
  const offReasonId = useId();
  const masking = useRef<AbortController | null>(null);
  const [maskBusy, setMaskBusy] = useState(false);
  const [masked, setMasked] = useState<AnonymiseResult | null>(null);
  const [maskProblem, setMaskProblem] = useState("");
  const questionHintId = useId();
  const questionInput = useRef<HTMLInputElement | null>(null);
  const [emptyQuestion, setEmptyQuestion] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState<Busy | null>(null);
  // Set when an on-device request failed: the cloud is offered, never used unasked.
  const [failedOffer, setFailedOffer] = useState<"summary" | "ask" | null>(
    null,
  );
  const [partial, setPartial] = useState("");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [answers, setAnswers] = useState<
    Record<string, AiResult & { question: string }>
  >(() => (savedAnswer ? { [section.id]: savedAnswer } : {}));
  const [askingChapter, setAskingChapter] = useState(false);
  const [chapterAcknowledged, setChapterAcknowledged] = useState(false);
  const inFlight = useRef(false);
  // The question as submitted: the cloud offer must send this, not the live box.
  const submitted = useRef("");
  const mounted = useRef(true);
  const request = useRef<AbortController | null>(null);
  const statusArea = useRef<HTMLDivElement | null>(null);
  const chapterTrigger = useRef<HTMLButtonElement | null>(null);
  const chapterConfirm = useRef<HTMLButtonElement | null>(null);
  const chapterFocus = useRef<"confirm" | "trigger" | "status" | null>(null);
  const [runId, setRunId] = useState(0);
  const [trail, setTrail] = useState<Trail | null>(null);
  // A request that outlives navigation keeps running, but its checklist and word
  // count belong to where it started, so they are hidden anywhere else.
  const scope = `${section.id}|${chapterId}`;
  const scopeNow = useRef(scope);
  scopeNow.current = scope;
  const elapsed = useElapsedSeconds(busy !== null, runId);
  // Status lines and tips are only for the wait: both stop at the first text.
  const waiting = busy !== null && partial === "";
  const statusTick = useRandomTicks(waiting, runId, STATUS_DELAY_MS);
  const tipTick = useRandomTicks(waiting, runId, TIP_DELAY_MS);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a fresh order for each request
  const tipOrder = useMemo(() => shuffled(TIPS), [runId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current?.abort();
      masking.current?.abort();
    };
  }, []);

  async function anonymiseSection() {
    if (!onAnonymise || masking.current) return;
    const controller = new AbortController();
    masking.current = controller;
    setMaskBusy(true);
    setMaskProblem("");
    setMasked(null);
    announce("Anonymising this section on this device. Nothing is sent.");
    try {
      const made = await onAnonymise(section, controller.signal);
      if (!mounted.current || controller.signal.aborted) return;
      setMasked(made);
      announce(
        made.nano
          ? "Section anonymised on this device."
          : `${PATTERN_ONLY_LABEL}. ${made.note}`,
      );
    } catch (caught: unknown) {
      if (!mounted.current) return;
      if (controller.signal.aborted) {
        announce("Cancelled. Nothing was sent.");
      } else {
        const message =
          caught instanceof TextTooLong
            ? caught.message
            : ANONYMISE_FAILED_MESSAGE;
        setMaskProblem(message);
        announce(message);
      }
    } finally {
      if (masking.current === controller) {
        masking.current = null;
        if (mounted.current) setMaskBusy(false);
      }
    }
  }

  // A notice or problem from another section must not follow the reader.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on navigation only
  useEffect(() => {
    chapterFocus.current = null;
    setProblem(null);
    setAskingChapter(false);
    setCancelled(false);
    setEmptyQuestion(false);
    setFailedOffer(null);
    setTrail((current) => (inFlight.current ? current : null));
  }, [section.id, chapterId]);

  useEffect(() => {
    const target = chapterFocus.current;
    if (!target) return;
    if (askingChapter) {
      if (target === "confirm") {
        chapterFocus.current = null;
        chapterConfirm.current?.focus();
      }
      return;
    }
    chapterFocus.current = null;
    if (target === "trigger") {
      if (chapterTrigger.current && !chapterTrigger.current.disabled) {
        chapterTrigger.current.focus();
      } else {
        statusArea.current?.focus();
      }
    } else if (target === "status") {
      statusArea.current?.focus();
    }
  }, [askingChapter]);

  const run = useCallback(
    async (
      kind: Busy,
      working: string,
      start: (signal: AbortSignal) => AsyncIterable<ReaderEvent>,
      done: (result: AiResult) => void,
      readyLabel: string,
      size: number,
    ): Promise<void> => {
      if (inFlight.current) return;
      inFlight.current = true;
      const controller = new AbortController();
      request.current = controller;
      setRunId((id) => id + 1);
      setBusy(kind);
      const startedIn = scopeNow.current;
      setTrail({ kind, phase: "waiting", size, scope: startedIn });
      setPartial("");
      setProblem(null);
      setCancelled(false);
      setFailedOffer(null);
      announce(working);
      try {
        let text = "";
        let source: SummarySource | undefined;
        let thoughts: string | undefined;
        for await (const event of start(controller.signal)) {
          if (!mounted.current || controller.signal.aborted) return;
          if (typeof event === "string") {
            text += event;
            if (mounted.current) setPartial(text);
            setTrail((current) =>
              current?.phase === "waiting"
                ? { ...current, phase: "writing" }
                : current,
            );
          } else {
            source = event.source;
            thoughts = event.thoughts;
          }
        }
        // The panel is re-created per book and section ids repeat across books, so a
        // stream that finishes after another book opened must not touch its results.
        if (!mounted.current || controller.signal.aborted) return;
        if (!source) throw new Error("The model did not report a source.");
        // Only a cloud answer can carry the model's thinking; on-device has none.
        done({
          text: text.trim(),
          source,
          ...(source === "cloud" && thoughts ? { thoughts } : {}),
        });
        setTrail({ kind, phase: "done", size, scope: startedIn });
        announce(`${readyLabel} ready (${SOURCE_LABELS[source]}).`);
      } catch (caught: unknown) {
        if (controller.signal.aborted) return;
        const failure =
          caught instanceof ReaderError
            ? caught.failure
            : classifyFailure(caught);
        if (!mounted.current) return;
        setTrail(null);
        // A missing setup is not an on-device failure: the cloud cannot work either.
        if (
          (kind === "summary" || kind === "ask") &&
          failure.kind !== "config"
        ) {
          setFailedOffer(kind);
        }
        const message = messageFor(kind, caught, failure.message);
        setProblem({
          title: PROBLEM_TITLES[failure.kind] ?? PROBLEM_TITLES.other,
          message,
          retry: () => void run(kind, working, start, done, readyLabel, size),
        });
        announce(message);
      } finally {
        // A cancelled request has already freed the panel; do not undo a newer one.
        if (request.current === controller) {
          request.current = null;
          inFlight.current = false;
          if (mounted.current) {
            setBusy(null);
            setPartial("");
          }
        }
      }
    },
    [announce],
  );

  function summariseSection() {
    const target = section;
    void run(
      "summary",
      "Summarising this section...",
      (signal) => reader.summariseSection(target.text, { signal }),
      (result) => onSummary(target.id, result),
      "Section summary",
      wordCount(target.text),
    );
  }

  function cancel() {
    request.current?.abort();
    request.current = null;
    inFlight.current = false;
    setBusy(null);
    setTrail(null);
    setPartial("");
    setCancelled(true);
    announce("Cancelled.");
  }

  function summariseSectionInCloud() {
    const target = section;
    request.current?.abort();
    request.current = null;
    inFlight.current = false;
    void run(
      "cloud-section",
      "Summarising this section in the cloud...",
      (signal) => reader.summariseSection(target.text, { signal, cloud: true }),
      (result) => onSummary(target.id, result),
      "Section summary",
      target.text.length,
    );
  }

  function askInCloud() {
    const target = section;
    const asked = submitted.current;
    request.current?.abort();
    request.current = null;
    inFlight.current = false;
    void run(
      "cloud-ask",
      "Finding an answer in the cloud...",
      (signal) =>
        reader.askSection(target.text, asked, { signal, cloud: true }),
      (result) => {
        const made = { ...result, question: asked };
        setAnswers((all) => ({ ...all, [target.id]: made }));
        onAnswer?.(target.id, made);
      },
      "Answer",
      target.text.length + asked.length,
    );
  }

  function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = section;
    const asked = question.trim();
    if (asked.length === 0) {
      setEmptyQuestion(true);
      questionInput.current?.focus();
      announce(EMPTY_QUESTION_MESSAGE);
      return;
    }
    setEmptyQuestion(false);
    submitted.current = asked;
    void run(
      "ask",
      "Finding an answer...",
      (signal) => reader.askSection(target.text, asked, { signal }),
      (result) => {
        const made = { ...result, question: asked };
        setAnswers((all) => ({ ...all, [target.id]: made }));
        onAnswer?.(target.id, made);
      },
      "Answer",
      wordCount(target.text),
    );
  }

  function runChapter() {
    const id = chapterId;
    const text = chapterText;
    setAskingChapter(false);
    setChapterAcknowledged(true);
    void run(
      "chapter",
      `Summarising the whole ${unit} in the cloud...`,
      (signal) => reader.summariseChapter(text, { signal }),
      (result) => onChapterSummary(id, result),
      `${Unit} summary`,
      text.length,
    );
  }

  function confirmChapter() {
    chapterFocus.current = "status";
    runChapter();
  }

  function cancelChapter() {
    chapterFocus.current = "trigger";
    setAskingChapter(false);
  }

  function requestChapter() {
    if (chapterAcknowledged) {
      runChapter();
    } else {
      chapterFocus.current = "confirm";
      setAskingChapter(true);
      setProblem(null);
      announce(chapterNotice(chapterText.length, unit));
    }
  }

  const { unit, Unit } = wordingFor(sample);
  const answer = answers[section.id];
  const isBusy = busy !== null;
  const busyText: Record<Busy, string> = {
    summary: "Summarising this section",
    ask: "Finding an answer",
    chapter: `Summarising the ${unit}`,
    "cloud-section": "Summarising this section in the cloud",
    "cloud-ask": "Finding an answer in the cloud",
  };
  const offerCloud =
    (busy === "summary" || busy === "ask") &&
    partial === "" &&
    elapsed >= SLOW_AFTER_SECONDS;

  const statusLines = statusLinesFor(busy ?? "summary");

  const offerKind = offerCloud ? busy : failedOffer;
  const showOffer = offerKind === "summary" || offerKind === "ask";
  // The same count the cloud request logs: the section, plus the question for an answer.
  const offerChars =
    section.text.length + (offerKind === "ask" ? submitted.current.length : 0);
  const offerNotice = sectionCloudNotice(offerChars);

  useEffect(() => {
    if (offerCloud) {
      announce(
        `This is taking long on this device. Use the cloud instead? ${offerNotice}`,
      );
    }
  }, [offerCloud, announce, offerNotice]);

  return (
    <section className="ai-panel" aria-labelledby="ai-heading">
      <h2 id="ai-heading" className="panel-heading">
        AI helper
      </h2>

      <>
        {aiConfigured ? null : (
          <p className="hint" id={offReasonId} data-testid="ai-off-reason">
            {AI_OFF_REASON}
          </p>
        )}
        <div
          ref={statusArea}
          tabIndex={-1}
          className="busy-slot"
          aria-busy={isBusy}
          data-testid="status-area"
        >
          {busy ? (
            <>
              <div className="busy-row">
                <p className="busy-line">
                  {busyText[busy]}...{" "}
                  <span data-testid="elapsed" aria-hidden="true">
                    ({elapsed}s elapsed)
                  </span>
                </p>
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={cancel}
                >
                  Cancel
                </button>
              </div>
              <div
                className="progress"
                {...INDETERMINATE_BAR}
                aria-label={busyText[busy]}
                aria-valuetext={`Working, ${elapsed} seconds`}
                data-testid="busy-progress"
              >
                <span className="progress-fill indeterminate" />
              </div>
            </>
          ) : cancelled ? (
            <p className="busy-line" data-testid="cancelled-line">
              Cancelled.
            </p>
          ) : null}
          {trail && trail.scope === scope ? <StepList trail={trail} /> : null}
          {busy ? (
            <>
              {busy === "summary" || busy === "ask" ? (
                <p className="hint calm-line" data-testid="calm-line">
                  {CALM_ON_DEVICE}
                </p>
              ) : null}
              {waiting ? (
                <>
                  <p className="status-line">
                    <span className="status-tag">Status</span>{" "}
                    <span
                      className="status-text"
                      key={statusTick}
                      data-testid="status-text"
                    >
                      {statusLines[statusTick % statusLines.length]}
                    </span>
                  </p>
                  <p className="hint tip-line" data-testid="tip-line">
                    {tipOrder[tipTick % tipOrder.length]}
                  </p>
                </>
              ) : null}
              {partial ? (
                <p className="result-text partial-text" data-testid="partial">
                  {partial.split("\n").map((line, index, lines) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: streamed lines only ever append
                    <span className="line-in" key={index}>
                      {index < lines.length - 1 ? `${line}\n` : line}
                    </span>
                  ))}
                </p>
              ) : (
                <div
                  className="skeleton"
                  aria-hidden="true"
                  data-testid="skeleton"
                >
                  <span />
                  <span />
                  <span />
                </div>
              )}
            </>
          ) : null}
          {showOffer ? (
            <fieldset
              className="notice plain"
              aria-label="Use the cloud instead"
              data-testid={offerCloud ? "slow-offer" : "unavailable-offer"}
            >
              <p>
                {offerCloud
                  ? "This is taking long on this device. Use the cloud instead?"
                  : ON_DEVICE_UNAVAILABLE_MESSAGE}{" "}
                {offerNotice} Nothing is sent until you confirm.
              </p>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={
                    offerKind === "ask" ? askInCloud : summariseSectionInCloud
                  }
                >
                  Send section to Google
                </button>
              </div>
            </fieldset>
          ) : null}
        </div>

        {problem ? <ProblemCard problem={problem} /> : null}

        <div className="ai-block">
          <h3>This section</h3>
          <button
            type="button"
            className="btn btn-primary"
            disabled={isBusy || !aiConfigured}
            aria-describedby={aiConfigured ? undefined : offReasonId}
            onClick={summariseSection}
          >
            Summarise this section
          </button>
          {summary ? (
            <div className="result" data-testid="section-summary">
              <SourceLine source={summary.source} />
              <FormattedText text={summary.text} />
              <ThoughtSummary result={summary} />
            </div>
          ) : null}
        </div>

        <form className="ai-block" onSubmit={ask}>
          <label className="field-label" htmlFor={questionId}>
            Ask about this section
          </label>
          <div className="btn-row">
            <input
              id={questionId}
              className="text-input"
              type="text"
              value={question}
              maxLength={500}
              ref={questionInput}
              disabled={!aiConfigured}
              aria-invalid={emptyQuestion}
              aria-describedby={
                emptyQuestion
                  ? questionHintId
                  : aiConfigured
                    ? undefined
                    : offReasonId
              }
              onChange={(event) => {
                setQuestion(event.target.value);
                setEmptyQuestion(false);
              }}
              placeholder="Ask a question about this section"
            />
            <button
              type="submit"
              className="btn"
              disabled={isBusy || !aiConfigured}
              aria-describedby={aiConfigured ? undefined : offReasonId}
            >
              Ask
            </button>
          </div>
          {emptyQuestion ? (
            <p className="hint field-error" id={questionHintId}>
              {EMPTY_QUESTION_MESSAGE}
            </p>
          ) : null}
          {answer ? (
            <div className="result" data-testid="answer">
              <SourceLine source={answer.source} />
              <p className="hint">Q: {answer.question}</p>
              <FormattedText text={splitEvidence(answer.text).answer} />
              <Evidence text={answer.text} sectionText={section.text} />
              <ThoughtSummary result={answer} />
            </div>
          ) : null}
        </form>

        <div className="ai-block">
          <h3>Whole {unit}</h3>
          <p className="hint" data-testid="chapter-hint">
            Cloud only. The {unit} text goes to Google. {CLOUD_TRAINING_WARNING}
          </p>
          {askingChapter ? (
            <fieldset
              className="notice plain"
              aria-label={`Before the ${unit} is sent`}
              data-testid="cloud-notice"
            >
              <p>
                {chapterNotice(chapterText.length, unit)} Nothing is sent until
                you confirm.
              </p>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  ref={chapterConfirm}
                  disabled={isBusy}
                  onClick={confirmChapter}
                >
                  Send {unit} to Google
                </button>
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={cancelChapter}
                >
                  Cancel
                </button>
              </div>
            </fieldset>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={isBusy || !aiConfigured}
              aria-describedby={aiConfigured ? undefined : offReasonId}
              ref={chapterTrigger}
              onClick={requestChapter}
            >
              Summarise whole {unit}
            </button>
          )}
          {chapterSummary ? (
            <div className="result" data-testid="chapter-summary">
              <h4 className="result-heading">{Unit} summary</h4>
              <SourceLine source={chapterSummary.source} />
              <FormattedText text={chapterSummary.text} />
              <ThoughtSummary result={chapterSummary} />
            </div>
          ) : null}
        </div>
      </>

      {onAnonymise ? (
        <div className="ai-block">
          <h3>Anonymise</h3>
          <p className="hint">
            Masks names, addresses and other personal details. On this device
            only: nothing is sent.
          </p>
          <div className="btn-row">
            <button
              type="button"
              className="btn"
              disabled={maskBusy}
              onClick={() => void anonymiseSection()}
            >
              Anonymise this section
            </button>
            {maskBusy ? (
              <button
                type="button"
                className="btn btn-quiet"
                onClick={() => masking.current?.abort()}
              >
                Cancel anonymising
              </button>
            ) : null}
          </div>
          {maskBusy ? (
            <p className="busy-line" data-testid="anon-busy">
              Masking on this device...
            </p>
          ) : null}
          {maskProblem ? (
            <p className="field-error" role="alert">
              {maskProblem}
            </p>
          ) : null}
          {masked ? <MaskedResult result={masked} announce={announce} /> : null}
        </div>
      ) : null}

      <div className="ai-block">
        <h3>Listen</h3>
        <ReadAloud
          text={section.text}
          rate={rate}
          onRateChange={onRateChange}
          announce={announce}
        />
      </div>
    </section>
  );
}
