export type FailureKind =
  | "config"
  | "app-check"
  | "quota"
  | "offline"
  | "model-downloading"
  | "cut-off"
  | "other";

export interface Failure {
  kind: FailureKind;
  message: string;
}

type ClassifiedKind = Exclude<FailureKind, "config">;

// Fixed strings only: raw SDK errors can carry tokens, keys or project ids.
const MESSAGES: Record<ClassifiedKind, string> = {
  "app-check":
    "The cloud service rejected this app's App Check token. Register your own App Check debug token in the Firebase console, then press Retry.",
  quota:
    "The cloud quota is used up for now. Wait a while, then press Retry. No upgrade is needed.",
  offline:
    "You appear to be offline. Reconnect to the internet, then press Retry.",
  "model-downloading":
    "The on-device model is still downloading. Wait a moment, then press Retry.",
  "cut-off": "The cloud answer was cut off. Press Retry.",
  other: "Summarising failed. Press Retry to try again.",
};

// Matches the reader's own length message (src/ai/reader.ts, validate).
const LENGTH_ERROR =
  /^The (?:section|chapter|question) is [\d,]+ characters; at most [\d,]+ fit\. Select a shorter piece\.$/;

// Shown instead of the developer hint on a hosted build, where .env.local does not exist.
const HOSTED_CONFIG_MESSAGE = "This copy of the app isn't configured yet.";

// Thrown by requiredEnv / envString / readConfiguration in src/ai/hybrid.ts.
// Only the variable name is captured so raw values can never leak.
const MISSING_SETTING =
  /^Set ([A-Z][A-Z0-9_]*) in \.env\.local before summarising\.$/;
const INVALID_WHITESPACE_SETTING =
  /^([A-Z][A-Z0-9_]*) must be a string without surrounding whitespace\.$/;
const INVALID_DEBUG_FLAG =
  /^VITE_APPCHECK_DEBUG must be empty, false, or true\.$/;

function describe(error: unknown): string {
  if (typeof error !== "object" || error === null) return String(error);
  const { code, message, status } = error as Record<string, unknown>;
  return [code, status, message]
    .filter((part) => typeof part === "string" || typeof part === "number")
    .join(" ")
    .toLowerCase();
}

function kindOf(error: unknown, online: boolean): ClassifiedKind {
  const text = describe(error);
  if (/app-?check|appcheck|token.*(reject|invalid|expired)/.test(text)) {
    return "app-check";
  }
  if (/quota|resource[-_ ]exhausted|rate.?limit|\b429\b/.test(text)) {
    return "quota";
  }
  if (
    !online ||
    /network|offline|failed to fetch|fetch-error|unavailable/.test(text)
  ) {
    return "offline";
  }
  if (/download|model.*(not (yet )?(ready|available)|loading)/.test(text)) {
    return "model-downloading";
  }
  if (/parse-?failed|failed to parse/.test(text)) {
    return "cut-off";
  }
  return "other";
}

export function classifyFailure(
  error: unknown,
  online: boolean = typeof navigator === "undefined" || navigator.onLine,
): Failure {
  // Checked first: VITE_APPCHECK_* names would otherwise match the App Check pattern.
  if (error instanceof Error) {
    const missing = MISSING_SETTING.exec(error.message);
    if (missing) {
      return {
        kind: "config",
        message: import.meta.env.PROD
          ? HOSTED_CONFIG_MESSAGE
          : `${missing[1]} is missing from .env.local. Add it, then restart npm run dev and press Retry.`,
      };
    }
    const invalid = INVALID_WHITESPACE_SETTING.exec(error.message);
    if (invalid) {
      return {
        kind: "config",
        message: import.meta.env.PROD
          ? HOSTED_CONFIG_MESSAGE
          : `${invalid[1]} in .env.local must not have surrounding whitespace. Fix it, then restart npm run dev and press Retry.`,
      };
    }
    if (INVALID_DEBUG_FLAG.test(error.message)) {
      return {
        kind: "config",
        message: import.meta.env.PROD
          ? HOSTED_CONFIG_MESSAGE
          : "VITE_APPCHECK_DEBUG in .env.local must be empty, false, or true. Fix it, then restart npm run dev and press Retry.",
      };
    }
  }
  const kind = kindOf(error, online);
  if (
    kind === "other" &&
    error instanceof Error &&
    LENGTH_ERROR.test(error.message)
  ) {
    return { kind, message: error.message };
  }
  return { kind, message: MESSAGES[kind] };
}
