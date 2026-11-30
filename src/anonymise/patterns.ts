// Deterministic masking of well-formed identifiers. Pure: no model call, no I/O.

export type PatternType =
  | "EMAIL"
  | "URL"
  | "IP"
  | "DATE"
  | "CARD"
  | "ID"
  | "PHONE";

/** A mask this module can emit, such as [EMAIL_1]. Other bracketed text is left alone. */
export const MASK_TOKEN = /(\[[A-Z]+_\d+\])/;

const TLDS =
  "com|net|org|info|biz|io|co|me|app|dev|xyz|top|online|site|shop|store|club|live|cc|tv|ly|link|click|support|help|ai|us|uk|de|fr|es|it|nl|ru|cn|in|br|mx|ar|cl|au|ca|jp|kr|ch|se|no|pl|za|to";

const MONTHS =
  "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?";

const URL_SCHEMED = /\b(?:https?|ftp):\/\/[^\s<>"'[\]]+/giu;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const IPV4 = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w]|\.\d)/gu;
const DATE = new RegExp(
  [
    String.raw`(?<![\w-])\d{4}-\d{2}-\d{2}(?![\w-])`,
    String.raw`(?<![\w/.-])\d{1,2}[/.]\d{1,2}[/.]\d{2,4}(?![\w/.-])`,
    String.raw`\b\d{1,2}(?:st|nd|rd|th)?\s+(?:${MONTHS})\.?,?\s+\d{4}\b`,
    String.raw`\b(?:${MONTHS})\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b`,
  ].join("|"),
  "giu",
);
const URL_BARE = new RegExp(
  String.raw`\bwww\.[^\s<>"'[\]]+|\b(?:[a-z0-9-]+\.)+(?:${TLDS})\b(?::\d+)?(?:/[^\s<>"'[\]]*)?`,
  "giu",
);
const CARD = /(?<![\w-])(?:\d[ -]?){12,18}\d(?![\w-])/gu;
const ID_STRUCTURED =
  /(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])|(?<![\w-])[A-Z]{1,3}[ -]?\d{6,10}(?![\w-])/gu;
const PHONE =
  /(?<![\w+])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,4}\)[\s.-]?)?\d{1,4}(?:[\s.-]\d{1,4}){1,5}(?!\w)|\+\d{7,15}(?!\w)/gu;
const ID_DIGITS = /(?<![\w.-])\d{6,}(?![\w-])/gu;

function digitCount(value: string): number {
  return value.replace(/\D/g, "").length;
}

function trimTrailing(value: string): string {
  return value.replace(/[.,;:!?)]+$/, "");
}

function validIp(value: string): boolean {
  return value.split(".").every((part) => Number(part) <= 255);
}

interface Rule {
  readonly type: PatternType;
  readonly regex: RegExp;
  /** Whether the matched span is really of this type (rejects look-alikes). */
  readonly accept?: (span: string) => boolean;
  readonly trim?: boolean;
}

// Order matters: a span masked by an earlier rule is never seen by a later one.
const RULES: readonly Rule[] = [
  { type: "URL", regex: URL_SCHEMED, trim: true },
  { type: "EMAIL", regex: EMAIL },
  { type: "IP", regex: IPV4, accept: validIp },
  { type: "DATE", regex: DATE },
  { type: "URL", regex: URL_BARE, trim: true },
  {
    type: "CARD",
    regex: CARD,
    accept: (span) => digitCount(span) >= 13 && digitCount(span) <= 19,
  },
  { type: "ID", regex: ID_STRUCTURED },
  {
    type: "PHONE",
    regex: PHONE,
    accept: (span) => digitCount(span) >= 7 && digitCount(span) <= 15,
  },
  { type: "ID", regex: ID_DIGITS },
];

/** The same value written differently (spacing, case) is still the same value. */
function normalise(type: PatternType | string, value: string): string {
  const lower = value.toLowerCase();
  return type === "PHONE" || type === "CARD" || type === "ID"
    ? lower.replace(/[^\p{L}\p{N}]/gu, "")
    : lower.replace(/\s+/g, " ").trim();
}

/** Hands out one stable, numbered mask per distinct value and type. */
export class Masker {
  private readonly masks = new Map<string, string>();
  private readonly numbers = new Map<string, number>();
  private readonly tally = new Map<string, number>();

  mask(type: string, value: string): string {
    const key = `${type}:${normalise(type, value)}`;
    let mask = this.masks.get(key);
    if (!mask) {
      const number = (this.numbers.get(type) ?? 0) + 1;
      this.numbers.set(type, number);
      mask = `[${type}_${number}]`;
      this.masks.set(key, mask);
    }
    this.tally.set(type, (this.tally.get(type) ?? 0) + 1);
    return mask;
  }

  /** How many places were masked, per type. */
  counts(): Record<string, number> {
    return Object.fromEntries(this.tally);
  }
}

/** Runs a replacement over the parts of the text that are not already masks. */
export function mapUnmasked(
  text: string,
  replace: (part: string) => string,
): string {
  return text
    .split(MASK_TOKEN)
    .map((part, index) => (index % 2 === 1 ? part : replace(part)))
    .join("");
}

export function maskPatterns(text: string, masker: Masker): string {
  let out = text;
  for (const rule of RULES) {
    out = mapUnmasked(out, (part) =>
      part.replace(rule.regex, (match: string) => {
        const span = rule.trim ? trimTrailing(match) : match;
        if (rule.accept && !rule.accept(span)) return match;
        return masker.mask(rule.type, span) + match.slice(span.length);
      }),
    );
  }
  return out;
}
