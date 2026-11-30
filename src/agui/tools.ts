import { MAX_CHAPTER_LENGTH, MAX_QUESTION_LENGTH } from "../ai/reader";
import type { Book } from "../book/book";

/** Chart limits: a small bar chart a reader can still read. */
export const MAX_CHART_ITEMS = 12;
export const MAX_CHART_TITLE_LENGTH = 120;
export const MAX_CHART_LABEL_LENGTH = 60;
export const MAX_REASON_LENGTH = 200;

export const TOOL_NAMES = [
  "navigate_to",
  "show_chart",
  "summarise_section",
  "ask_section",
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** A section of the book, 1-based. A chart names sections; code counts them. */
export interface SectionRef {
  chapter: number;
  section: number;
}

/**
 * The bars of a section-length chart: one per referenced section, valued at the
 * section's character count. The model never supplies a number, so none can be wrong.
 */
export function sectionLengthBars(
  book: Book,
  refs: readonly SectionRef[],
): { labels: string[]; values: number[] } | undefined {
  const labels: string[] = [];
  const values: number[] = [];
  for (const { chapter, section } of refs) {
    const found = book.chapters[chapter - 1]?.sections[section - 1];
    if (!found) return undefined;
    labels.push(`Chapter ${chapter}, section ${section}`);
    values.push(found.text.length);
  }
  return labels.length > 0 ? { labels, values } : undefined;
}

/** The only tool the agent raises by itself; the UI answers it. */
export const CONSENT_TOOL = "request_cloud_consent";

/** A tool call that passed validation against the book. Chapter and section are 1-based. */
export type ToolCall =
  | { tool: "navigate_to"; args: { chapter: number; section: number } }
  | {
      tool: "show_chart";
      args: { title: string; kind: "bar"; sections: SectionRef[] };
    }
  | { tool: "summarise_section"; args: { scope: "section" | "chapter" } }
  | { tool: "ask_section"; args: { question: string } };

export interface CloudConsentRequest {
  reason: string;
  characters: number;
}

export type ParseResult =
  | { ok: true; call: ToolCall }
  | { ok: false; message: string };

/**
 * JSON schema for Gemini Nano's responseConstraint
 * (onDeviceParams.promptOptions.responseConstraint). It only shapes the reply;
 * parseToolCall still validates everything, because a constraint is not a guarantee.
 */
export const TOOL_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    tool: { type: "string", enum: [...TOOL_NAMES] },
    args: {
      type: "object",
      properties: {
        chapter: { type: "integer", minimum: 1 },
        section: { type: "integer", minimum: 1 },
        title: { type: "string" },
        kind: { type: "string", enum: ["bar"] },
        sections: {
          type: "array",
          items: {
            type: "object",
            properties: {
              chapter: { type: "integer", minimum: 1 },
              section: { type: "integer", minimum: 1 },
            },
            required: ["chapter", "section"],
          },
          maxItems: MAX_CHART_ITEMS,
        },
        question: { type: "string" },
        scope: { type: "string", enum: ["section", "chapter"] },
      },
    },
  },
  required: ["tool", "args"],
} as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(message: string): ParseResult {
  return { ok: false, message };
}

function onlyKeys(
  args: Record<string, unknown>,
  allowed: readonly string[],
): string | undefined {
  const extra = Object.keys(args).find((key) => !allowed.includes(key));
  return extra === undefined ? undefined : `Unexpected argument "${extra}".`;
}

function position(
  value: unknown,
  label: string,
  count: number,
): number | string {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return `${label} must be a whole number.`;
  }
  if (value < 1 || value > count) {
    return `${label} ${value} is not in the book; choose 1 to ${count}.`;
  }
  return value;
}

function parseChart(args: Record<string, unknown>, book: Book): ParseResult {
  const extra = onlyKeys(args, ["title", "kind", "sections"]);
  if (extra) return fail(extra);
  const { title, kind, sections } = args;
  if (typeof title !== "string" || !title.trim()) {
    return fail("The chart needs a title.");
  }
  if (title.length > MAX_CHART_TITLE_LENGTH) {
    return fail(
      `The chart title is longer than ${MAX_CHART_TITLE_LENGTH} characters.`,
    );
  }
  if (kind !== "bar") return fail('Only the "bar" chart kind is supported.');
  if (!Array.isArray(sections)) {
    return fail("The chart needs a list of sections.");
  }
  if (sections.length === 0) return fail("The chart has no items.");
  if (sections.length > MAX_CHART_ITEMS) {
    return fail(`A chart can show at most ${MAX_CHART_ITEMS} items.`);
  }
  const refs: SectionRef[] = [];
  for (const item of sections) {
    if (!isPlainObject(item)) {
      return fail("Every chart section must be an object.");
    }
    const unknownKey = onlyKeys(item, ["chapter", "section"]);
    if (unknownKey) return fail(unknownKey);
    const chapter = position(item.chapter, "Chapter", book.chapters.length);
    if (typeof chapter === "string") return fail(chapter);
    const count = book.chapters[chapter - 1]?.sections.length ?? 0;
    const section = position(item.section, "Section", count);
    if (typeof section === "string") return fail(section);
    refs.push({ chapter, section });
  }
  return {
    ok: true,
    call: {
      tool: "show_chart",
      args: { title: title.trim(), kind: "bar", sections: refs },
    },
  };
}

/** Validates a model reply of the shape { tool, args } against the book. Never throws. */
export function parseToolCall(raw: unknown, book: Book): ParseResult {
  if (!isPlainObject(raw) || typeof raw.tool !== "string") {
    return fail("The model did not choose a tool.");
  }
  const args = raw.args === undefined ? {} : raw.args;
  if (!isPlainObject(args))
    return fail("The tool arguments must be an object.");

  switch (raw.tool) {
    case "navigate_to": {
      const extra = onlyKeys(args, ["chapter", "section"]);
      if (extra) return fail(extra);
      const chapter = position(args.chapter, "Chapter", book.chapters.length);
      if (typeof chapter === "string") return fail(chapter);
      const sections = book.chapters[chapter - 1]?.sections.length ?? 0;
      const section = position(args.section, "Section", sections);
      if (typeof section === "string") return fail(section);
      return {
        ok: true,
        call: { tool: "navigate_to", args: { chapter, section } },
      };
    }
    case "show_chart":
      return parseChart(args, book);
    case "summarise_section": {
      const extra = onlyKeys(args, ["scope"]);
      if (extra) return fail(extra);
      const scope = args.scope ?? "section";
      if (scope !== "section" && scope !== "chapter") {
        return fail('The scope must be "section" or "chapter".');
      }
      return { ok: true, call: { tool: "summarise_section", args: { scope } } };
    }
    case "ask_section": {
      const extra = onlyKeys(args, ["question"]);
      if (extra) return fail(extra);
      const { question } = args;
      if (typeof question !== "string" || !question.trim()) {
        return fail("The question is empty.");
      }
      if (question.length > MAX_QUESTION_LENGTH) {
        return fail(
          `The question is longer than ${MAX_QUESTION_LENGTH} characters.`,
        );
      }
      return {
        ok: true,
        call: { tool: "ask_section", args: { question: question.trim() } },
      };
    }
    default:
      return fail(`"${raw.tool.slice(0, 40)}" is not a tool this agent has.`);
  }
}

/** Parses the model's text reply (JSON) and validates it. Never throws. */
export function parseModelReply(text: unknown, book: Book): ParseResult {
  if (typeof text !== "string" || !text.trim()) {
    return fail("The model returned no reply.");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail("The model reply was not valid JSON.");
  }
  return parseToolCall(raw, book);
}

const FILLER_WORDS = new Set(
  "the and for with that this from into about where what when which who whom how are was were not can you please show take bring find went goto jump move open navigate section chapter part page passage text book read reading mention mentions mentioned talks talk discuss discusses says say tell".split(
    " ",
  ),
);

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Searches the section texts on this device for the reader's request.
 * Chapter titles are ignored on purpose: books repeat them. Returns the
 * 1-based position of the section whose text holds the most of the request's
 * words (at least half of them, earliest wins a tie), or undefined for no match.
 */
export function findPassage(
  book: Book,
  request: string,
): { chapter: number; section: number } | undefined {
  const terms = [
    ...new Set(
      words(request).filter((w) => w.length > 2 && !FILLER_WORDS.has(w)),
    ),
  ];
  if (terms.length === 0) return undefined;
  let best: { chapter: number; section: number; score: number } | undefined;
  book.chapters.forEach((chapter, c) =>
    chapter.sections.forEach((section, s) => {
      const present = new Set(words(section.text));
      const score = terms.filter((t) => present.has(t)).length;
      if (score > (best?.score ?? 0)) {
        best = { chapter: c + 1, section: s + 1, score };
      }
    }),
  );
  if (!best || best.score * 2 < terms.length) return undefined;
  return { chapter: best.chapter, section: best.section };
}

/** Validates a consent request before it is shown to the reader. */
export function parseConsentRequest(
  request: CloudConsentRequest,
): CloudConsentRequest {
  const reason = request.reason.trim().slice(0, MAX_REASON_LENGTH);
  if (!reason) throw new Error("A consent request needs a reason.");
  if (
    !Number.isInteger(request.characters) ||
    request.characters < 1 ||
    request.characters > MAX_CHAPTER_LENGTH
  ) {
    throw new Error(
      `A consent request must name 1 to ${MAX_CHAPTER_LENGTH} characters.`,
    );
  }
  return { reason, characters: request.characters };
}
