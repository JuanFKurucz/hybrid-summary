import type { ReactNode } from "react";
import { type ModelReadiness, ModelStatus } from "./ModelStatus";

/** The one answer to "can the AI run here?". Every other component reads this. */
export type AiStatusValue =
  | "ready"
  | "preparing"
  | "unavailable"
  | "needs-setup";

export const SETUP_URL =
  "https://github.com/JuanFKurucz/hybrid-summary#set-up-firebase-on-the-spark-plan-without-billing";

/** Plain words, no product jargon. Exactly one of these is on the page. */
export const AI_STATUS_MESSAGE: Record<AiStatusValue, string> = {
  ready: "AI is ready on this device.",
  preparing: "Getting AI ready on this device. You can keep reading.",
  unavailable:
    "AI is not available here. Reading, navigating and listening still work.",
  "needs-setup":
    "AI needs a cloud setup before it can run. Reading, navigating and listening still work.",
};

/** Why an AI button is off; null when the AI can run (or offers the cloud). */
export function aiDisabledReason(status: AiStatusValue): string | null {
  return status === "needs-setup" ? AI_STATUS_MESSAGE["needs-setup"] : null;
}

export function deriveAiStatus(
  readiness: ModelReadiness,
  aiConfigured: boolean,
): AiStatusValue {
  if (!aiConfigured) return "needs-setup";
  switch (readiness.state) {
    case "ready":
    case "available":
      return "ready";
    case "unsupported":
      return "unavailable";
    default:
      return "preparing";
  }
}

const DOT: Record<AiStatusValue, string> = {
  ready: "var(--accent)",
  preparing: "var(--focus)",
  unavailable: "var(--muted)",
  "needs-setup": "var(--muted)",
};

export interface AiStatusProps {
  readonly readiness: ModelReadiness;
  readonly aiConfigured: boolean;
  readonly view?: "reader" | "anonymiser";
}

export function AiStatus({
  readiness,
  aiConfigured,
  view = "reader",
}: AiStatusProps) {
  const status = deriveAiStatus(readiness, aiConfigured);
  const details: ReactNode =
    status === "needs-setup" ? (
      <p className="hint">
        Summaries and questions need a Firebase project, and none is configured
        for this copy of the app.{" "}
        <a href={SETUP_URL} target="_blank" rel="noreferrer">
          How to set it up (README)
        </a>
      </p>
    ) : (
      <ModelStatus readiness={readiness} view={view} />
    );

  return (
    <section
      aria-label="AI status"
      className="ai-status"
      data-testid="ai-status"
      data-status={status}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
        <span
          aria-hidden="true"
          style={{
            width: "0.625rem",
            height: "0.625rem",
            borderRadius: "9999px",
            flexShrink: 0,
            backgroundColor: DOT[status],
          }}
        />
        <p aria-live="polite" style={{ margin: 0, fontWeight: 600 }}>
          {AI_STATUS_MESSAGE[status]}
        </p>
      </div>
      <details style={{ marginTop: "0.5rem", minHeight: "1.5rem" }}>
        <summary>Technical details</summary>
        {details}
      </details>
    </section>
  );
}
