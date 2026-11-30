// src/ai/reader.ts imports these exports; keep them in step with it.
export type SummarySource = "on-device" | "cloud";

export interface FirebaseConfig {
  apiKey: string;
  projectId: string;
  appId: string;
  authDomain?: string;
  storageBucket?: string;
  messagingSenderId?: string;
}

/**
 * Chrome Prompt API options: English text in and out only. Without these the
 * browser warns about an unspecified language, and the Firebase SDK defaults
 * also expect image input, which can change on-device eligibility.
 */
export type PromptTextOptions = {
  expectedInputs: { type: "text"; languages: string[] }[];
  expectedOutputs: { type: "text"; languages: string[] }[];
};

export const ENGLISH_TEXT_OPTIONS: PromptTextOptions = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
};

export function destroySessionIfPresent(session: unknown): void {
  if (
    typeof session === "object" &&
    session !== null &&
    "destroy" in session &&
    typeof session.destroy === "function"
  ) {
    session.destroy();
  }
}

/** The one tiny prompt that forces the model's first real inference. */
export const WARM_UP_PROMPT = "Reply with OK.";

/**
 * Fixed labels only, so a timing line can never carry document text. Each label
 * is a point in the on-device path, read against the time since page load.
 */
export type TimingLabel =
  | "warm-up start"
  | "warm-up done"
  | "warm-up failed"
  | "on-device request start"
  | "on-device first token"
  | "on-device request done";

/** True inside a Vitest run, where timing lines would only flood test output. */
function inTestRun(): boolean {
  return (
    import.meta.env.MODE === "test" ||
    (typeof process !== "undefined" && Boolean(process.env.VITEST))
  );
}

/** Dev builds only, and never under Vitest: one console line per mark. Production logs nothing. */
export function devTiming(label: TimingLabel): void {
  if (!import.meta.env.DEV || inTestRun()) return;
  console.info(
    `[on-device timing] ${label} at ${Math.round(performance.now())} ms`,
  );
}

type CreateSession = (
  options: PromptTextOptions & { signal?: AbortSignal },
) => Promise<unknown>;

let deviceWarm = false;

/**
 * The warm-up session, kept open for the page's lifetime. Chrome unloads Gemini Nano about a
 * minute after its last session closes, and reloading it can take minutes; an open session keeps
 * the model loaded, so "AI is ready" stays true while the reader reads.
 */
let keptSession: unknown;

/**
 * Chrome also unloads Gemini Nano after a short spell with no inference, even while a session is
 * open: a reader who read for two minutes then waited minutes for a reload. While the page is
 * visible, a tiny local prompt every KEEP_ALIVE_MS keeps the model loaded. Prompt API only, so
 * nothing leaves the device; skipped while the tab is hidden or the model was used recently.
 */
export const KEEP_ALIVE_MS = 45_000;
let lastDeviceActivity = 0;
let keepAliveTimer: ReturnType<typeof setInterval> | undefined;
let pinging = false;

/** Called by on-device requests, so the keep-alive does not run right after real work. */
export function noteDeviceActivity(): void {
  lastDeviceActivity = Date.now();
}

/** One keep-alive run: a throwaway clone of the kept session answers the warm-up prompt. */
export async function pingKeptSession(): Promise<void> {
  const session = keptSession;
  if (pinging || !isRecord(session) || typeof session.prompt !== "function") {
    return;
  }
  if (
    typeof document !== "undefined" &&
    document.visibilityState !== "visible"
  ) {
    return;
  }
  if (Date.now() - lastDeviceActivity < KEEP_ALIVE_MS - 5_000) return;
  pinging = true;
  try {
    // A clone keeps the kept session's context from growing with every ping.
    const target: unknown =
      typeof session.clone === "function" ? await session.clone() : session;
    try {
      if (isRecord(target) && typeof target.prompt === "function") {
        await target.prompt(WARM_UP_PROMPT);
      }
    } finally {
      if (target !== session) destroySessionIfPresent(target);
    }
    lastDeviceActivity = Date.now();
  } catch {
    // Best effort: a failed ping changes nothing the reader can see.
  } finally {
    pinging = false;
  }
}

function startKeepAlive(): void {
  if (keepAliveTimer !== undefined) return;
  keepAliveTimer = setInterval(() => {
    void pingKeptSession();
  }, KEEP_ALIVE_MS);
}

/**
 * True once the on-device model has answered at least once in this page (the warm-up prompt or a
 * real request). Until then its first load can take minutes, so callers must not time it out.
 */
export function isDeviceWarm(): boolean {
  return deviceWarm;
}

export function markDeviceWarm(): void {
  deviceWarm = true;
}

/**
 * A warm call went silent (the model was probably unloaded and is reloading): treat the model as
 * cold again, so the next request waits for the reload instead of hitting the warm deadline.
 */
export function markDeviceCold(): void {
  deviceWarm = false;
}

/** Tests only: start each test with a cold model and no kept session. */
export function resetDeviceWarmForTests(): void {
  deviceWarm = false;
  destroySessionIfPresent(keptSession);
  keptSession = undefined;
  if (keepAliveTimer !== undefined) clearInterval(keepAliveTimer);
  keepAliveTimer = undefined;
  lastDeviceActivity = 0;
  pinging = false;
}

/**
 * Loads the on-device model for real: one local session with the same create
 * options the summary path uses (ENGLISH_TEXT_OPTIONS) and one tiny prompt. The
 * slow first inference happens here, not on the reader's first request. On
 * success the session is kept open (see keptSession); on failure or abort it is
 * destroyed. Uses only the browser's Prompt API, so nothing can reach the cloud.
 */
export async function warmUpDeviceModel(
  create: CreateSession,
  signal?: AbortSignal,
): Promise<void> {
  devTiming("warm-up start");
  try {
    const session = await create({ ...ENGLISH_TEXT_OPTIONS, signal });
    let keep = false;
    try {
      if (
        !isRecord(session) ||
        typeof session.prompt !== "function" ||
        typeof (await session.prompt(WARM_UP_PROMPT, { signal })) !== "string"
      ) {
        throw new Error(
          "The on-device model did not answer the warm-up prompt.",
        );
      }
      keep = !signal?.aborted;
    } finally {
      if (keep) {
        if (keptSession !== session) destroySessionIfPresent(keptSession);
        keptSession = session;
        noteDeviceActivity();
        startKeepAlive();
      } else {
        destroySessionIfPresent(session);
      }
    }
  } catch (error) {
    devTiming("warm-up failed");
    throw error;
  }
  markDeviceWarm();
  devTiming("warm-up done");
}

interface SharedWarmUp {
  readonly promise: Promise<void>;
  readonly controller: AbortController;
  holders: number;
}

const sharedWarmUps = new WeakMap<object, SharedWarmUp>();

/**
 * Starts the warm-up for `owner` (the Prompt API object), or joins the one
 * already running, so a second caller never starts a second model load. The
 * run is aborted only when every holder has called `release`.
 */
export function joinDeviceWarmUp(
  owner: object,
  create: CreateSession,
): { promise: Promise<void>; release: () => void } {
  let entry = sharedWarmUps.get(owner);
  if (!entry) {
    const controller = new AbortController();
    const created: SharedWarmUp = {
      controller,
      holders: 0,
      promise: warmUpDeviceModel(create, controller.signal).finally(() => {
        if (sharedWarmUps.get(owner) === created) sharedWarmUps.delete(owner);
      }),
    };
    created.promise.catch(() => undefined);
    sharedWarmUps.set(owner, created);
    entry = created;
  }
  const joined = entry;
  joined.holders += 1;
  let released = false;
  return {
    promise: joined.promise,
    release() {
      if (released) return;
      released = true;
      joined.holders -= 1;
      if (joined.holders === 0) {
        // Forget it now so a re-mount starts fresh instead of joining an aborted run.
        if (sharedWarmUps.get(owner) === joined) sharedWarmUps.delete(owner);
        joined.controller.abort();
      }
    },
  };
}

export interface HybridModel {
  initializeDeviceModel(): Promise<unknown>;
  generateContentStream(
    prompt: string,
    options?: { signal?: AbortSignal },
  ): Promise<unknown>;
}

function envString(
  env: Readonly<Record<string, unknown>>,
  name: string,
): string {
  const value = env[name];
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || value.trim() !== value) {
    throw new Error(`${name} must be a string without surrounding whitespace.`);
  }
  return value;
}

function requiredEnv(
  env: Readonly<Record<string, unknown>>,
  name: string,
): string {
  const value = envString(env, name);
  if (!value) throw new Error(`Set ${name} in .env.local before summarising.`);
  return value;
}

export function readConfiguration(env: Readonly<Record<string, unknown>>) {
  const config: FirebaseConfig = {
    apiKey: requiredEnv(env, "VITE_FIREBASE_API_KEY"),
    projectId: requiredEnv(env, "VITE_FIREBASE_PROJECT_ID"),
    appId: requiredEnv(env, "VITE_FIREBASE_APP_ID"),
  };
  const optionalFields = {
    authDomain: "VITE_FIREBASE_AUTH_DOMAIN",
    storageBucket: "VITE_FIREBASE_STORAGE_BUCKET",
    messagingSenderId: "VITE_FIREBASE_MESSAGING_SENDER_ID",
  } as const;
  for (const [field, name] of Object.entries(optionalFields)) {
    const value = envString(env, name);
    if (value) config[field as keyof typeof optionalFields] = value;
  }
  const siteKey = requiredEnv(env, "VITE_APPCHECK_SITE_KEY");
  const debugFlag = envString(env, "VITE_APPCHECK_DEBUG");
  if (!["", "false", "true"].includes(debugFlag)) {
    throw new Error("VITE_APPCHECK_DEBUG must be empty, false, or true.");
  }
  return { config, siteKey, debug: debugFlag === "true" };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isAsyncIterable(
  value: unknown,
): value is AsyncIterable<unknown> {
  return (
    isRecord(value) &&
    typeof (value as Partial<AsyncIterable<unknown>>)[Symbol.asyncIterator] ===
      "function"
  );
}

export function chunkText(chunk: unknown): string {
  if (!isRecord(chunk) || typeof chunk.text !== "function") {
    throw new Error("The model returned an invalid text response.");
  }
  const text: unknown = chunk.text();
  if (typeof text !== "string") {
    throw new Error("The model returned an invalid text response.");
  }
  return text;
}
