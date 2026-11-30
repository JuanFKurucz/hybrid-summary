import { MAX_SECTION_LENGTH } from "../ai/reader";
import type { Section } from "./book";

export const MIN_SECTION_WORDS = 800;
export const TARGET_SECTION_WORDS = 1000;
export const MAX_SECTION_WORDS = 1200;

const ABBREVIATIONS = new Set([
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
  "sr",
  "jr",
  "st",
  "vs",
  "etc",
  "fig",
  "no",
  "ch",
  "vol",
  "pp",
  "ed",
  "rev",
  "gen",
  "col",
  "capt",
  "lt",
  "sgt",
]);

const TERMINAL_PUNCT = new Set([".", "!", "?", "…", "。", "！", "？"]);
const CLOSING_PUNCT = new Set(['"', "'", "”", "’", ")", "]", "»", "」", "』"]);
const CLOSING_QUOTES = new Set(['"', "'", "”", "’", "»"]);
const LOWERCASE_LETTER = /\p{Ll}/u;
const WHITESPACE_CHAR = /\s/;

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 0;
  }
  return trimmed.split(/\s+/).length;
}

function isAbbreviationBefore(text: string, dotIndex: number): boolean {
  let start = dotIndex - 1;
  while (start >= 0 && /[A-Za-z.]/.test(text[start])) {
    start -= 1;
  }
  const token = text.slice(start + 1, dotIndex).toLowerCase();
  if (token.length === 0) {
    return false;
  }
  if (ABBREVIATIONS.has(token)) {
    return true;
  }
  // Multi-part abbreviations like "e.g." or "i.e." or single-letter initials.
  if (token.includes(".")) {
    return true;
  }
  return token.length === 1 && /^[A-Z]$/.test(text[dotIndex - 1]);
}

function splitParagraphIntoSentences(paragraph: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  let i = 0;
  const len = paragraph.length;

  while (i < len) {
    const ch = paragraph[i];
    if (!TERMINAL_PUNCT.has(ch)) {
      i += 1;
      continue;
    }

    const punctStart = i;
    while (i < len && TERMINAL_PUNCT.has(paragraph[i])) {
      i += 1;
    }
    const punctEnd = i;
    const isSingleDot = punctEnd - punctStart === 1 && ch === ".";

    let sawClosingQuote = false;
    while (i < len && CLOSING_PUNCT.has(paragraph[i])) {
      if (CLOSING_QUOTES.has(paragraph[i])) {
        sawClosingQuote = true;
      }
      i += 1;
    }

    const endOfSentence = i;
    if (i >= len || !WHITESPACE_CHAR.test(paragraph[i])) {
      continue;
    }

    while (i < len && WHITESPACE_CHAR.test(paragraph[i])) {
      i += 1;
    }
    if (i >= len) {
      break;
    }

    if (isSingleDot && isAbbreviationBefore(paragraph, punctStart)) {
      continue;
    }

    // Keep literary dialogue tags (e.g. '"Wait!" cried Alice.') attached.
    if (sawClosingQuote && LOWERCASE_LETTER.test(paragraph[i])) {
      continue;
    }

    const piece = paragraph.slice(start, endOfSentence).trim();
    if (piece.length > 0) {
      sentences.push(piece);
    }
    start = i;
  }

  const tail = paragraph.slice(start).trim();
  if (tail.length > 0) {
    sentences.push(tail);
  }
  return sentences;
}

function shouldFlushBeforeAdding(
  currentWords: number,
  nextWords: number,
  remainingWords: number,
): boolean {
  if (currentWords === 0) {
    return false;
  }
  if (currentWords + nextWords > MAX_SECTION_WORDS) {
    return true;
  }
  if (currentWords < MIN_SECTION_WORDS) {
    return false;
  }
  // If everything left in the chapter fits into this section, avoid an orphan.
  if (currentWords + remainingWords <= MAX_SECTION_WORDS) {
    return false;
  }
  const distKeep = Math.abs(currentWords + nextWords - TARGET_SECTION_WORDS);
  const distFlush = Math.abs(currentWords - TARGET_SECTION_WORDS);
  return distFlush < distKeep;
}

function packUnits(units: string[], separator: string): string[] {
  const out: string[] = [];
  let current = "";
  for (const unit of units) {
    for (const piece of fitToLimit(unit)) {
      if (current.length === 0) {
        current = piece;
      } else if (
        current.length + separator.length + piece.length <=
        MAX_SECTION_LENGTH
      ) {
        current += separator + piece;
      } else {
        out.push(current);
        current = piece;
      }
    }
  }
  if (current.length > 0) {
    out.push(current);
  }
  return out;
}

/**
 * Splits text that is longer than the AI character limit: at paragraph, then
 * sentence, then word boundaries, and as a last resort inside a single huge
 * word. Every character of the input is kept.
 */
function fitToLimit(text: string): string[] {
  if (text.length <= MAX_SECTION_LENGTH) {
    return [text];
  }
  const paragraphs = text.split("\n\n");
  if (paragraphs.length > 1) {
    return packUnits(paragraphs, "\n\n");
  }
  const sentences = splitParagraphIntoSentences(text);
  if (sentences.length > 1) {
    return packUnits(sentences, " ");
  }
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  if (words.length > 1) {
    return packUnits(words, " ");
  }
  const pieces: string[] = [];
  for (let i = 0; i < text.length; i += MAX_SECTION_LENGTH) {
    pieces.push(text.slice(i, i + MAX_SECTION_LENGTH));
  }
  return pieces;
}

export function splitIntoSections(
  chapterText: string,
  idPrefix = "section",
): Section[] {
  const sections = splitByWords(chapterText, idPrefix);
  if (sections.every((section) => section.text.length <= MAX_SECTION_LENGTH)) {
    return sections;
  }
  return sections
    .flatMap((section) => fitToLimit(section.text))
    .map((text, index) => ({ id: `${idPrefix}-${index + 1}`, text }));
}

function splitByWords(chapterText: string, idPrefix: string): Section[] {
  if (typeof chapterText !== "string") {
    throw new TypeError("Chapter text must be a string.");
  }

  const normalized = chapterText.replace(/\r\n?/g, "\n").trim();
  if (normalized.length === 0) {
    return [];
  }

  const paragraphs = normalized
    .split(/\n[ \t]*\n+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (paragraphs.length === 0) {
    return [];
  }

  const paraWordCounts = paragraphs.map(countWords);
  const suffixWords = new Array<number>(paragraphs.length + 1).fill(0);
  for (let i = paragraphs.length - 1; i >= 0; i -= 1) {
    suffixWords[i] = suffixWords[i + 1] + paraWordCounts[i];
  }

  const sections: Section[] = [];
  let currentParagraphs: string[] = [];
  let pendingSentences: string[] = [];
  let currentWords = 0;

  function commitPendingSentences(): void {
    if (pendingSentences.length > 0) {
      currentParagraphs.push(pendingSentences.join(" "));
      pendingSentences = [];
    }
  }

  function flushSection(): void {
    commitPendingSentences();
    if (currentParagraphs.length === 0) {
      return;
    }
    const id = `${idPrefix}-${sections.length + 1}`;
    sections.push({ id, text: currentParagraphs.join("\n\n") });
    currentParagraphs = [];
    currentWords = 0;
  }

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx += 1) {
    const paragraph = paragraphs[pIdx];
    const pWords = paraWordCounts[pIdx];
    const remainingFromHere = suffixWords[pIdx];
    const remainingAfterPara = suffixWords[pIdx + 1];

    if (
      currentWords >= MIN_SECTION_WORDS &&
      shouldFlushBeforeAdding(currentWords, pWords, remainingFromHere)
    ) {
      flushSection();
    }

    if (currentWords + pWords <= MAX_SECTION_WORDS) {
      currentParagraphs.push(paragraph);
      currentWords += pWords;
      continue;
    }

    // Adding the whole paragraph would exceed MAX_SECTION_WORDS while the
    // current section is still under MIN_SECTION_WORDS (or empty for an
    // oversized paragraph). Split at sentence boundaries only.
    const sentences = splitParagraphIntoSentences(paragraph);
    const sentWordCounts = sentences.map(countWords);
    const sentSuffix = new Array<number>(sentences.length + 1).fill(0);
    for (let j = sentences.length - 1; j >= 0; j -= 1) {
      sentSuffix[j] = sentSuffix[j + 1] + sentWordCounts[j];
    }

    for (let sIdx = 0; sIdx < sentences.length; sIdx += 1) {
      const sentence = sentences[sIdx];
      const sWords = sentWordCounts[sIdx];
      const remainingTotal = sentSuffix[sIdx] + remainingAfterPara;

      if (shouldFlushBeforeAdding(currentWords, sWords, remainingTotal)) {
        flushSection();
      }

      pendingSentences.push(sentence);
      currentWords += sWords;
    }

    commitPendingSentences();
  }

  flushSection();
  return sections;
}
