import { type CSSProperties, useEffect, useState } from "react";
import {
  ENGLISH_TEXT_OPTIONS,
  type PromptTextOptions,
  destroySessionIfPresent,
  joinDeviceWarmUp,
} from "../ai/hybrid";

export type ModelReadinessState =
  | "checking"
  | "available"
  | "warming"
  | "ready"
  | "downloadable"
  | "downloading"
  | "unsupported";

export interface ModelReadiness {
  readonly state: ModelReadinessState;
  readonly progress?: number;
}

export interface DownloadProgressEvent {
  readonly loaded: number;
  readonly total?: number;
}

export interface DownloadMonitor {
  addEventListener(
    type: "downloadprogress",
    listener: (event: DownloadProgressEvent) => void,
  ): void;
}

export interface PromptApiCreateOptions extends PromptTextOptions {
  readonly monitor?: (monitor: DownloadMonitor) => void;
  readonly signal?: AbortSignal;
}

export interface PromptApiLanguageModel {
  availability?: (options?: PromptTextOptions) => Promise<string>;
  create?: (options?: PromptApiCreateOptions) => Promise<unknown>;
}

interface LegacyCapabilities {
  readonly available?: string;
}

interface LegacyAiScope {
  readonly languageModel?: {
    readonly capabilities?: () => Promise<LegacyCapabilities>;
  };
}

interface GlobalPromptApiScope {
  readonly LanguageModel?: PromptApiLanguageModel;
  readonly ai?: LegacyAiScope;
}

export interface ModelStatusProps {
  readonly readiness?: ModelReadiness;
  readonly languageModel?: PromptApiLanguageModel;
  /** "anonymiser" swaps the reader's summary and cloud guidance for on-device-only text. */
  readonly view?: "reader" | "anonymiser";
}

export function normalizeProgress(
  loaded: number,
  total?: number,
): number | null {
  if (!Number.isFinite(loaded) || loaded < 0) {
    return null;
  }
  if (total !== undefined) {
    if (!Number.isFinite(total) || total <= 0) {
      return null;
    }
    const ratio = Math.min(1, Math.max(0, loaded / total));
    return Math.round(ratio * 100);
  }
  if (loaded <= 1) {
    return Math.round(loaded * 100);
  }
  return null;
}

function mapAvailability(value: unknown): ModelReadinessState {
  switch (value) {
    case "available":
    case "readily":
      return "available";
    case "downloading":
      return "downloading";
    case "downloadable":
    case "after-download":
      return "downloadable";
    default:
      return "unsupported";
  }
}

export function observeModelReadiness(
  onChange: (readiness: ModelReadiness) => void,
  languageModel?: PromptApiLanguageModel,
): () => void {
  let active = true;
  const controller = new AbortController();
  let releaseWarmUp: (() => void) | undefined;
  const scope = globalThis as GlobalPromptApiScope;
  const api = languageModel ?? scope.LanguageModel;

  const emit = (readiness: ModelReadiness) => {
    if (active) {
      onChange(readiness);
    }
  };

  const legacy = !languageModel ? scope.ai?.languageModel : undefined;

  if (api && typeof api.availability === "function") {
    const checkAvailability = api.availability.bind(api);
    const createSession =
      typeof api.create === "function" ? api.create.bind(api) : undefined;

    void checkAvailability(ENGLISH_TEXT_OPTIONS)
      .then((value) => {
        if (!active) {
          return;
        }
        const state = mapAvailability(value);

        // Load an installed model in the background so the first summary is
        // quick. Local Prompt API only: nothing is sent to the cloud.
        if (state === "available" && createSession) {
          emit({ state: "warming" });
          const warmUp = joinDeviceWarmUp(api, createSession);
          releaseWarmUp = warmUp.release;
          void warmUp.promise.then(
            () => emit({ state: "ready" }),
            () => emit({ state: "available" }),
          );
          return;
        }

        emit({ state });

        if (state !== "downloading" || !createSession) {
          return;
        }

        void createSession({
          ...ENGLISH_TEXT_OPTIONS,
          signal: controller.signal,
          monitor(monitor) {
            monitor.addEventListener("downloadprogress", (event) => {
              const progress = normalizeProgress(event.loaded, event.total);
              if (progress !== null) {
                emit({ state: "downloading", progress });
              }
            });
          },
        })
          .then((session) => {
            destroySessionIfPresent(session);
            emit({ state: "available" });
          })
          .catch(() => undefined);
      })
      .catch(() => {
        emit({ state: "unsupported" });
      });
  } else if (legacy && typeof legacy.capabilities === "function") {
    const checkCapabilities = legacy.capabilities.bind(legacy);
    void checkCapabilities()
      .then((capabilities) => {
        emit({ state: mapAvailability(capabilities?.available) });
      })
      .catch(() => {
        emit({ state: "unsupported" });
      });
  } else {
    emit({ state: "unsupported" });
  }

  return () => {
    active = false;
    releaseWarmUp?.();
    controller.abort();
  };
}

interface ReadinessCopy {
  readonly label: string;
  readonly nextStep: string;
}

export function formatElapsed(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const rest = String(whole % 60).padStart(2, "0");
  return `${Math.floor(whole / 60)}:${rest}`;
}

/** Anonymising never uses the cloud, so it gets its own next-step wording. */
function getAnonymiserCopy(
  readiness: ModelReadiness,
  elapsedSeconds: number,
): ReadinessCopy {
  const never =
    "Anonymising only runs on this device and never uses the cloud.";
  switch (readiness.state) {
    case "warming":
      return {
        label: "Preparing on-device AI (one time, can take a few minutes)",
        nextStep: `Elapsed ${formatElapsed(elapsedSeconds)}. Anonymising will be slow until this finishes. ${never}`,
      };
    case "ready":
    case "available":
      return {
        label:
          readiness.state === "ready"
            ? "On-device AI ready"
            : "On-device model available",
        nextStep: `Sections are anonymised on this device as you reach them. ${never}`,
      };
    case "downloadable":
      return {
        label: "On-device model ready to download",
        nextStep: `Anonymising a section starts the one-time download. Until it finishes, sections cannot be anonymised. ${never}`,
      };
    case "downloading": {
      const suffix =
        readiness.progress !== undefined ? ` (${readiness.progress}%)` : "";
      return {
        label: `Downloading on-device model${suffix}`,
        nextStep: `Keep Chrome open while the download finishes. Sections cannot be anonymised until then. ${never}`,
      };
    }
    case "unsupported":
      return {
        label: "On-device model unsupported on this device",
        nextStep: `Anonymising is not available here. Use a supported desktop Chrome browser with built-in AI enabled. ${never}`,
      };
    case "checking":
      return getReadinessCopy(readiness, elapsedSeconds);
  }
}

function getReadinessCopy(
  readiness: ModelReadiness,
  elapsedSeconds: number,
): ReadinessCopy {
  switch (readiness.state) {
    case "warming":
      return {
        label: "Getting Gemini Nano ready on this device",
        nextStep: `The first time after Chrome starts can take a few minutes. Nothing is sent. Elapsed ${formatElapsed(elapsedSeconds)}. You can keep reading. If you press Summarise this section now, it will be slow until this finishes.`,
      };
    case "ready":
      return {
        label: "On-device AI ready",
        nextStep:
          "Press Summarise this section to summarise it on this device.",
      };
    case "available":
      return {
        label: "On-device model available",
        nextStep:
          "Press Summarise this section to summarise it on this device.",
      };
    case "downloadable":
      return {
        label: "On-device model ready to download",
        nextStep:
          "Press Summarise this section to start the one-time download. Until it finishes, you will be offered the cloud, and nothing is sent until you confirm.",
      };
    case "downloading": {
      const suffix =
        readiness.progress !== undefined ? ` (${readiness.progress}%)` : "";
      return {
        label: `Downloading on-device model${suffix}`,
        nextStep:
          "Keep Chrome open while the download finishes. If you press Summarise this section now, you will be offered the cloud, and nothing is sent until you confirm.",
      };
    }
    case "unsupported":
      return {
        label: "On-device model unsupported on this device",
        nextStep:
          "On-device is not available here, so summaries and answers will not run on this device. You will be offered the cloud, and nothing is sent until you confirm. For on-device summaries, use a supported desktop Chrome browser with built-in AI enabled.",
      };
    case "checking":
      return {
        label: "Checking on-device model",
        nextStep:
          "Checking whether this browser supports on-device summarisation.",
      };
  }
}

const containerStyle: CSSProperties = {
  marginBottom: "1.25rem",
  minHeight: "4.5rem",
  padding: "0.875rem 1.25rem",
  border: "1px solid var(--border)",
  borderRadius: "0.75rem",
  backgroundColor: "var(--surface)",
};

const headerRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "0.5rem",
};

const labelStyle: CSSProperties = {
  margin: 0,
  fontSize: "0.9375rem",
  fontWeight: 600,
  color: "var(--text)",
};

const nextStepStyle: CSSProperties = {
  margin: "0.25rem 0 0",
  fontSize: "0.875rem",
  color: "var(--muted)",
  fontVariantNumeric: "tabular-nums",
};

const progressStyle: CSSProperties = {
  display: "block",
  width: "100%",
  maxWidth: "18rem",
  height: "0.5rem",
  marginTop: "0.5rem",
};

const stageStyle: CSSProperties = {
  margin: "0.5rem 0 0",
  fontSize: "0.8125rem",
  fontWeight: 600,
  color: "var(--muted)",
};

/** The warm-up stages the reader sees; other states show no bar. */
const STAGES: Partial<Record<ModelReadinessState, string>> = {
  downloading: "Downloading",
  warming: "Preparing",
  ready: "Ready",
};

const DOT_COLORS: Record<ModelReadinessState, string> = {
  available: "var(--accent)",
  ready: "var(--accent)",
  warming: "var(--focus)",
  downloadable: "var(--focus)",
  downloading: "var(--focus)",
  unsupported: "var(--muted)",
  checking: "var(--muted)",
};

function getDotStyle(state: ModelReadinessState): CSSProperties {
  return {
    display: "inline-block",
    width: "0.625rem",
    height: "0.625rem",
    borderRadius: "9999px",
    flexShrink: 0,
    backgroundColor: DOT_COLORS[state],
  };
}

export function ModelStatus({
  readiness,
  languageModel,
  view = "reader",
}: ModelStatusProps) {
  const [observed, setObserved] = useState<ModelReadiness>({
    state: "checking",
  });

  useEffect(() => {
    if (readiness) {
      return;
    }
    return observeModelReadiness(setObserved, languageModel);
  }, [readiness, languageModel]);

  const current = readiness ?? observed;
  const warming = current.state === "warming";
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!warming) {
      return;
    }
    setElapsed(0);
    const timer = setInterval(() => setElapsed((seconds) => seconds + 1), 1000);
    return () => clearInterval(timer);
  }, [warming]);

  const copy =
    view === "anonymiser"
      ? getAnonymiserCopy(current, elapsed)
      : getReadinessCopy(current, elapsed);
  const stage = STAGES[current.state];
  const progressValue =
    current.state === "ready"
      ? 100
      : current.state === "downloading"
        ? current.progress
        : undefined;

  return (
    <section
      aria-label="On-device model status"
      data-testid="model-status"
      data-state={current.state}
      style={containerStyle}
    >
      <div style={headerRowStyle}>
        <span aria-hidden="true" style={getDotStyle(current.state)} />
        <p aria-live="polite" style={labelStyle}>
          {copy.label}
        </p>
      </div>
      <p style={nextStepStyle}>{copy.nextStep}</p>
      {stage ? (
        <>
          <p style={stageStyle} data-testid="model-stage">
            {stage}
          </p>
          {/* No value = indeterminate: the browser reported no real progress. */}
          <progress
            className="model-progress"
            value={progressValue}
            max={100}
            aria-label={
              current.state === "downloading"
                ? "On-device model download progress"
                : "On-device model preparation progress"
            }
            aria-valuetext={
              progressValue === undefined ? `${stage}, in progress` : undefined
            }
            style={progressStyle}
          />
        </>
      ) : null}
    </section>
  );
}
