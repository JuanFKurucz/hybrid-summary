import { useEffect, useId, useRef, useState } from "react";
import { EVIDENCE_EVENT, findPassage } from "../ai/reader";
import type { Section } from "../book/book";
import { countWords } from "../book/sections";
import { wordingFor } from "../book/wording";
import { type AiResult, SourceBadge } from "./AiPanel";

export const MIN_WPM = 100;
export const MAX_WPM = 1000;
export const MIN_SCALE = 0;
export const MAX_SCALE = 4;

/** Whole minutes, never below 1. */
export function readingMinutes(words: number, wpm: number): number {
  return Math.max(1, Math.ceil(words / wpm));
}

/** Paragraphs with where each starts in the section text. */
function paragraphs(text: string): Array<{ text: string; offset: number }> {
  const out: Array<{ text: string; offset: number }> = [];
  let offset = 0;
  for (const part of text.split(/(\n[ \t]*\n+)/)) {
    if (!/^\n[ \t]*\n+$/.test(part)) out.push({ text: part, offset });
    offset += part.length;
  }
  return out;
}

/** Wraps the part of a paragraph inside [start, end) in <mark>. */
function highlight(text: string, start: number, end: number) {
  const from = Math.max(0, start);
  const to = Math.min(text.length, end);
  if (from >= to) return text;
  return (
    <>
      {text.slice(0, from)}
      <mark data-testid="evidence-mark">{text.slice(from, to)}</mark>
      {text.slice(to)}
    </>
  );
}

export interface ReaderProps {
  readonly chapterTitle: string;
  readonly section: Section;
  readonly sectionNumber: number;
  readonly sectionCount: number;
  readonly chapterWords: number;
  /** True while the sample book is open. Defaults to true. */
  readonly sample?: boolean;
  readonly summary: AiResult | null;
  readonly wpm: number;
  readonly onWpmChange: (wpm: number) => void;
  readonly keyPointsFirst: boolean;
  readonly onKeyPointsFirstChange: (value: boolean) => void;
  readonly scale: number;
  readonly onScaleChange: (scale: number) => void;
  readonly onPrevious?: () => void;
  readonly onNext?: () => void;
  /** A line shown above the text, such as why anonymising fell back to patterns. */
  readonly notice?: string;
}

export function Reader({
  chapterTitle,
  section,
  sectionNumber,
  sectionCount,
  chapterWords,
  sample = true,
  summary,
  wpm,
  onWpmChange,
  keyPointsFirst,
  onKeyPointsFirstChange,
  scale,
  onScaleChange,
  onPrevious,
  onNext,
  notice,
}: ReaderProps) {
  const headingId = useId();
  const wpmId = useId();
  const keyId = useId();
  const [wpmText, setWpmText] = useState(String(wpm));
  const top = useRef<HTMLElement>(null);
  const words = countWords(section.text);
  const [evidence, setEvidence] = useState<{
    sectionId: string;
    quote: string;
  } | null>(null);
  const passage =
    evidence && evidence.sectionId === section.id
      ? findPassage(section.text, evidence.quote)
      : null;

  // The panel asks for a highlight; it is verified again against this section.
  useEffect(() => {
    function onEvidence(event: Event) {
      const quote = (event as CustomEvent<{ quote?: unknown }>).detail?.quote;
      if (typeof quote === "string")
        setEvidence({ sectionId: section.id, quote });
    }
    window.addEventListener(EVIDENCE_EVENT, onEvidence);
    return () => window.removeEventListener(EVIDENCE_EVENT, onEvidence);
  }, [section.id]);

  // Navigating away drops the highlight, so returning does not revive it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on section change
  useEffect(() => {
    setEvidence(null);
  }, [section.id]);

  // Bring the highlighted passage into view.
  useEffect(() => {
    if (!passage) return;
    const mark = top.current?.querySelector("mark");
    if (mark && typeof mark.scrollIntoView === "function") {
      mark.scrollIntoView({ block: "center" });
    }
  }, [passage]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll to the top of the pane when the section changes
  useEffect(() => {
    if (top.current && typeof top.current.scrollIntoView === "function") {
      top.current.scrollIntoView({ block: "start" });
    }
  }, [section.id]);

  function changeWpm(raw: string) {
    setWpmText(raw);
    const value = Number(raw);
    if (Number.isInteger(value) && value >= MIN_WPM && value <= MAX_WPM) {
      onWpmChange(value);
    }
  }

  const wpmInvalid = wpmText !== String(wpm);
  const showKeyPoints = keyPointsFirst && summary !== null;

  return (
    <section
      className="reader"
      id="reader"
      tabIndex={-1}
      ref={top}
      aria-labelledby={headingId}
    >
      <header className="reader-head">
        <p className="reader-kicker">{chapterTitle}</p>
        <h2 id={headingId} className="reader-title">
          Section {sectionNumber} of {sectionCount}
        </h2>
        <p className="reader-time" data-testid="reading-time">
          About {readingMinutes(words, wpm)} min for this section,{" "}
          {readingMinutes(chapterWords, wpm)} min for the{" "}
          {wordingFor(sample).unit}, at {wpm} words per minute.
        </p>
      </header>

      <div className="reader-tools">
        <fieldset className="btn-row plain" aria-label="Text size">
          <button
            type="button"
            className="btn"
            aria-label="Smaller text"
            disabled={scale <= MIN_SCALE}
            onClick={() => onScaleChange(scale - 1)}
          >
            A-
          </button>
          <button
            type="button"
            className="btn"
            aria-label="Larger text"
            disabled={scale >= MAX_SCALE}
            onClick={() => onScaleChange(scale + 1)}
          >
            A+
          </button>
        </fieldset>
        <div className="tool-field">
          <label htmlFor={wpmId}>Words per minute</label>
          <input
            id={wpmId}
            className="text-input narrow"
            type="number"
            inputMode="numeric"
            min={MIN_WPM}
            max={MAX_WPM}
            value={wpmText}
            aria-label="Words per minute"
            aria-invalid={wpmInvalid}
            onChange={(event) => changeWpm(event.target.value)}
          />
        </div>
        <label className="check" htmlFor={keyId}>
          <input
            id={keyId}
            type="checkbox"
            checked={keyPointsFirst}
            onChange={(event) => onKeyPointsFirstChange(event.target.checked)}
          />
          Key points first
        </label>
      </div>

      {keyPointsFirst && !summary ? (
        <p className="hint" data-testid="key-points-hint">
          Summarise this section to see its key points here.
        </p>
      ) : null}
      {showKeyPoints ? (
        <aside className="key-points" aria-label="Key points">
          <SourceBadge source={summary.source} />
          <p className="result-text">{summary.text}</p>
        </aside>
      ) : null}

      {notice ? (
        <p className="notice anon-note" data-testid="reader-anon-note">
          Pattern masking only: {notice}
        </p>
      ) : null}

      <article
        className="reading-text"
        // Focusable so keyboard users can scroll the text with the arrow keys.
        // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region
        tabIndex={0}
        aria-label="Section text"
        style={{ fontSize: `${1.0625 + scale * 0.125}rem` }}
        data-testid="section-text"
      >
        {paragraphs(section.text).map(({ text, offset }) => (
          <p key={offset}>
            {passage
              ? highlight(text, passage.start - offset, passage.end - offset)
              : text}
          </p>
        ))}
      </article>

      <div className="btn-row">
        <button
          type="button"
          className="btn"
          disabled={!onPrevious}
          onClick={onPrevious}
        >
          Previous section
        </button>
        <button
          type="button"
          className="btn"
          disabled={!onNext}
          onClick={onNext}
        >
          Next section
        </button>
      </div>
    </section>
  );
}
