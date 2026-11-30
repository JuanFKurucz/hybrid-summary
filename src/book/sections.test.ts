import { describe, expect, it } from "vitest";
import { MAX_SECTION_LENGTH } from "../ai/reader";
import {
  MAX_SECTION_WORDS,
  MIN_SECTION_WORDS,
  countWords,
  splitIntoSections,
} from "./sections";

function wordsOf(text: string): string[] {
  const trimmed = text.trim();
  return trimmed.length === 0 ? [] : trimmed.split(/\s+/);
}

function makeSentence(
  prefix: string,
  index: number,
  wordCount: number,
): string {
  const words: string[] = [];
  for (let i = 0; i < wordCount; i += 1) {
    words.push(`${prefix}${index}w${i}`);
  }
  return `${words.join(" ")}.`;
}

function makeParagraph(
  pIndex: number,
  sentenceCount: number,
  wordsPerSentence: number,
): string {
  const sentences: string[] = [];
  for (let s = 0; s < sentenceCount; s += 1) {
    sentences.push(makeSentence(`p${pIndex}s`, s, wordsPerSentence));
  }
  return sentences.join(" ");
}

describe("splitIntoSections", () => {
  it("returns an empty list for empty or whitespace-only text", () => {
    expect(splitIntoSections("")).toEqual([]);
    expect(splitIntoSections("   \n\t\r\n   ")).toEqual([]);
  });

  it("rejects non-string inputs at the boundary", () => {
    for (const invalid of [null, undefined, 42, {}]) {
      expect(() => splitIntoSections(invalid as string)).toThrow(TypeError);
    }
  });

  it("keeps short chapters under 800 words in a single section", () => {
    const chapter = [
      makeParagraph(0, 4, 15),
      makeParagraph(1, 5, 15),
      makeParagraph(2, 4, 15),
    ].join("\n\n");

    const sections = splitIntoSections(chapter);
    expect(sections).toHaveLength(1);
    expect(sections[0].id).toBe("section-1");
    expect(wordsOf(sections[0].text)).toEqual(wordsOf(chapter));
  });

  it("keeps chapters between 800 and 1200 words as one section", () => {
    const paragraphs: string[] = [];
    for (let p = 0; p < 11; p += 1) {
      paragraphs.push(makeParagraph(p, 5, 20));
    }
    const chapter = paragraphs.join("\n\n");
    expect(countWords(chapter)).toBe(1100);

    const sections = splitIntoSections(chapter);
    expect(sections).toHaveLength(1);
    expect(countWords(sections[0].text)).toBe(1100);
    expect(wordsOf(sections[0].text)).toEqual(wordsOf(chapter));
  });

  it("splits multi-paragraph chapters into 800-1200 word sections at paragraph breaks", () => {
    const paragraphs: string[] = [];
    for (let p = 0; p < 26; p += 1) {
      paragraphs.push(makeParagraph(p, 5, 20));
    }
    const chapter = paragraphs.join("\n\n");
    const sections = splitIntoSections(chapter);

    expect(sections.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < sections.length - 1; i += 1) {
      const count = countWords(sections[i].text);
      expect(count).toBeGreaterThanOrEqual(MIN_SECTION_WORDS);
      expect(count).toBeLessThanOrEqual(MAX_SECTION_WORDS);
    }
    const lastCount = countWords(sections[sections.length - 1].text);
    expect(lastCount).toBeLessThanOrEqual(MAX_SECTION_WORDS);

    // Every section starts and ends on whole paragraphs.
    const paragraphSet = new Set(paragraphs);
    for (const section of sections) {
      for (const part of section.text.split("\n\n")) {
        expect(paragraphSet.has(part)).toBe(true);
      }
    }

    // Every word of the chapter is preserved in exact order.
    const rejoined = sections.flatMap((section) => wordsOf(section.text));
    expect(rejoined).toEqual(wordsOf(chapter));
    const uniqueIds = new Set(sections.map((section) => section.id));
    expect(uniqueIds.size).toBe(sections.length);
  });

  it("splits a single oversized paragraph on sentence boundaries without cutting mid-sentence", () => {
    const sentences: string[] = [];
    for (let s = 0; s < 100; s += 1) {
      sentences.push(makeSentence("solo", s, 25));
    }
    const chapter = sentences.join(" ");
    const sections = splitIntoSections(chapter);

    expect(sections).toHaveLength(3);
    for (let i = 0; i < sections.length - 1; i += 1) {
      const count = countWords(sections[i].text);
      expect(count).toBeGreaterThanOrEqual(MIN_SECTION_WORDS);
      expect(count).toBeLessThanOrEqual(MAX_SECTION_WORDS);
      expect(sections[i].text.endsWith(".")).toBe(true);
    }

    // Every original sentence appears intact inside exactly one section.
    for (const sentence of sentences) {
      const matches = sections.filter((s) => s.text.includes(sentence));
      expect(matches).toHaveLength(1);
    }

    const rejoined = sections.flatMap((section) => wordsOf(section.text));
    expect(rejoined).toEqual(wordsOf(chapter));
  });

  it("splits a paragraph straddling the 1200-word limit at a sentence boundary", () => {
    const p1 = makeParagraph(1, 30, 25); // 750 words
    const p2Sentences: string[] = [];
    for (let s = 0; s < 22; s += 1) {
      p2Sentences.push(makeSentence("bridge", s, 25));
    }
    const p2 = p2Sentences.join(" "); // 550 words
    const p3 = makeParagraph(3, 16, 25); // 400 words
    const chapter = [p1, p2, p3].join("\n\n");

    const sections = splitIntoSections(chapter);
    expect(sections).toHaveLength(2);
    const firstCount = countWords(sections[0].text);
    expect(firstCount).toBeGreaterThanOrEqual(MIN_SECTION_WORDS);
    expect(firstCount).toBeLessThanOrEqual(MAX_SECTION_WORDS);
    expect(sections[0].text.endsWith(".")).toBe(true);

    for (const sentence of p2Sentences) {
      const matches = sections.filter((s) => s.text.includes(sentence));
      expect(matches).toHaveLength(1);
    }

    const rejoined = sections.flatMap((section) => wordsOf(section.text));
    expect(rejoined).toEqual(wordsOf(chapter));
  });

  it("does not split on abbreviations, decimals, or dialogue tags", () => {
    const lead = makeParagraph(0, 38, 25); // 950 words
    const tricky1 =
      "Dr. Smith met Mrs. Jones at St. Jude regarding version 3.14 today.";
    const tricky2 = "“Curiouser and curiouser!” cried Alice in great surprise.";
    const tail = makeParagraph(1, 38, 25); // 950 words
    const chapter = `${lead} ${tricky1} ${tricky2} ${tail}`;

    const sections = splitIntoSections(chapter);
    expect(sections.length).toBeGreaterThanOrEqual(2);
    for (const phrase of [tricky1, tricky2]) {
      const matches = sections.filter((s) => s.text.includes(phrase));
      expect(matches).toHaveLength(1);
    }

    const rejoined = sections.flatMap((section) => wordsOf(section.text));
    expect(rejoined).toEqual(wordsOf(chapter));
  });

  it("never splits an indivisible sentence even if it exceeds 1200 words", () => {
    const words = Array.from({ length: 1350 }, (_, i) => `tok${i}`);
    const hugeSentence = words.join(" ");
    const sections = splitIntoSections(hugeSentence);
    expect(sections).toHaveLength(1);
    expect(wordsOf(sections[0].text)).toEqual(wordsOf(hugeSentence));
  });

  it("handles huge chapters, CRLF endings, Unicode locales, and time zones", () => {
    const paragraphs: string[] = [];
    for (let p = 0; p < 150; p += 1) {
      const body = makeParagraph(p, 4, 24);
      paragraphs.push(
        `¡Hola café ${p}! 2026-11-25T00:30:00-03:00 素早い対応。 ${body}`,
      );
    }
    const chapter = paragraphs.join("\r\n\r\n");
    const sections = splitIntoSections(chapter, "ch-9-sec");

    expect(sections.length).toBeGreaterThan(10);
    expect(sections[0].id).toBe("ch-9-sec-1");
    for (let i = 0; i < sections.length - 1; i += 1) {
      const count = countWords(sections[i].text);
      expect(count).toBeGreaterThanOrEqual(MIN_SECTION_WORDS);
      expect(count).toBeLessThanOrEqual(MAX_SECTION_WORDS);
    }
    const lastCount = countWords(sections[sections.length - 1].text);
    expect(lastCount).toBeLessThanOrEqual(MAX_SECTION_WORDS);

    const rejoined = sections.flatMap((section) => wordsOf(section.text));
    expect(rejoined).toEqual(wordsOf(chapter));
  });

  it("keeps a sentence longer than the AI limit within it without losing text", () => {
    const longSentence = `${Array.from({ length: 4000 }, (_, i) => `word${i}`).join(" ")}.`;
    expect(longSentence.length).toBeGreaterThan(MAX_SECTION_LENGTH);
    const sections = splitIntoSections(`${longSentence}\n\nTail paragraph.`);
    for (const section of sections) {
      expect(section.text.length).toBeLessThanOrEqual(MAX_SECTION_LENGTH);
    }
    const joined = sections.map((s) => s.text).join(" ");
    expect(wordsOf(joined)).toEqual(wordsOf(`${longSentence} Tail paragraph.`));
    expect(new Set(sections.map((s) => s.id)).size).toBe(sections.length);
  });

  it("cuts a single unbroken token that exceeds the limit", () => {
    const blob = "x".repeat(MAX_SECTION_LENGTH * 2 + 5);
    const sections = splitIntoSections(blob);
    expect(sections.every((s) => s.text.length <= MAX_SECTION_LENGTH)).toBe(
      true,
    );
    expect(sections.map((s) => s.text).join("")).toBe(blob);
  });
});
