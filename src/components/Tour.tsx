import { type RefObject, useEffect, useId, useRef, useState } from "react";

export const TOUR_SEEN_KEY = "tour.seen";

interface TourStep {
  readonly target: string;
  readonly title: string;
  readonly text: string;
}

export const TOUR_STEPS: readonly TourStep[] = [
  {
    target: ".open-bar",
    title: "Open a document or try a sample",
    text: "Open a .txt, .epub or .pdf file, or press Try the sample book to see how everything works.",
  },
  {
    target: ".toc",
    title: "Contents and sections",
    text: "Documents are split into short sections. Pick one here; each shows its reading time.",
  },
  {
    target: ".ai-panel",
    title: "Summarise and ask, on this device",
    text: "Summarise this section and Ask run on this device. The On device badge tells you so, and nothing leaves your browser.",
  },
  {
    target: ".run-log",
    title: "Longer summaries go to Google only after you confirm",
    text: "A whole-part summary is sent to Google only after you confirm. Those results carry the Cloud badge, and Where it ran lists every request from this visit.",
  },
  {
    target: ".ai-panel > .ai-block:last-of-type",
    title: "Listen, and stay in control",
    text: "Read aloud speaks the section. The Forget button at the top removes it and its results from this browser.",
  },
];

const NUMBER_WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six"];

/** Steps whose target is on the page now: the one list the intro and counter share. */
export function availableSteps(): readonly TourStep[] {
  return TOUR_STEPS.filter((s) => document.querySelector(s.target));
}

export function countWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

export function hasSeenTour(): boolean {
  try {
    return window.localStorage.getItem(TOUR_SEEN_KEY) !== null;
  } catch {
    return true; // Storage blocked: do not nag on every load.
  }
}

function markSeen() {
  try {
    window.localStorage.setItem(TOUR_SEEN_KEY, "1");
  } catch {
    // The offer may show again next visit; harmless.
  }
}

const reducedMotion = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export interface TourProps {
  readonly open: boolean;
  /** Show the Start / Skip offer first; otherwise go straight to step 1. */
  readonly offer: boolean;
  readonly onClose: () => void;
  /** Where focus goes on close when the opener is no longer on the page. */
  readonly fallbackFocus?: RefObject<HTMLElement | null>;
}

export function Tour({ open, offer, onClose, fallbackFocus }: TourProps) {
  const [phase, setPhase] = useState<"offer" | "steps">("offer");
  const [steps, setSteps] = useState<readonly TourStep[]>([]);
  const [index, setIndex] = useState(0);
  const opener = useRef<HTMLElement | null>(null);
  const card = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const textId = useId();

  function begin() {
    const found = availableSteps();
    setSteps(found);
    setIndex(0);
    setPhase("steps");
    if (found.length === 0) close();
  }

  // Opening: remember who had focus, then start at the offer or step 1.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when open changes
  useEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    opener.current =
      active instanceof HTMLElement && active !== document.body ? active : null;
    if (offer) {
      setSteps(availableSteps());
      setPhase("offer");
    } else begin();
  }, [open]);

  function close() {
    markSeen();
    onClose();
    const back =
      opener.current?.isConnected === true
        ? opener.current
        : fallbackFocus?.current;
    back?.focus();
  }

  const step = phase === "steps" ? steps[index] : undefined;

  // Outline the target; skip a step whose target has gone from the page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: close is stable enough here
  useEffect(() => {
    if (!open || !step) return;
    const el = document.querySelector(step.target);
    if (!el) {
      if (index < steps.length - 1) setIndex(index + 1);
      else close();
      return;
    }
    el.classList.add("tour-target");
    el.scrollIntoView?.({
      block: "center",
      behavior: reducedMotion() ? "auto" : "smooth",
    });
    return () => el.classList.remove("tour-target");
  }, [open, step, index, steps.length]);

  // Keep focus inside the card: first button on open and on each change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refocus on phase/step change
  useEffect(() => {
    if (!open) return;
    card.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [open, phase, index]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      } else if (event.key === "Tab" && card.current) {
        const buttons = Array.from(
          card.current.querySelectorAll<HTMLElement>("button:not(:disabled)"),
        );
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        if (!buttons.includes(document.activeElement as HTMLElement)) {
          event.preventDefault();
          first?.focus();
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  if (!open) return null;

  const last = index === steps.length - 1;
  const offerCount = steps.length;

  return (
    <dialog
      open
      ref={card}
      className="tour-card"
      aria-labelledby={titleId}
      aria-describedby={textId}
    >
      {phase === "offer" ? (
        <>
          <h2 id={titleId} className="tour-title">
            Take a 30-second tour?
          </h2>
          <p id={textId} className="tour-text">
            {countWord(offerCount)} short{" "}
            {offerCount === 1 ? "step shows" : "steps show"} how to read,
            summarise and ask. You can skip it, and replay it any time from the
            Tour button.
          </p>
          <div className="btn-row">
            <button type="button" className="btn btn-primary" onClick={begin}>
              Start
            </button>
            <button type="button" className="btn btn-quiet" onClick={close}>
              Skip
            </button>
          </div>
        </>
      ) : step ? (
        <>
          <p className="tour-count">
            Step {index + 1} of {steps.length}
          </p>
          <div aria-live="polite">
            <h2 id={titleId} className="tour-title">
              {step.title}
            </h2>
            <p id={textId} className="tour-text">
              {step.text}
            </p>
          </div>
          <div className="btn-row">
            <button
              type="button"
              className="btn"
              disabled={index === 0}
              onClick={() => setIndex(index - 1)}
            >
              Back
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => (last ? close() : setIndex(index + 1))}
            >
              {last ? "Done" : "Next"}
            </button>
            <button type="button" className="btn btn-quiet" onClick={close}>
              Skip
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
