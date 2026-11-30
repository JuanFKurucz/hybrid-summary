// @vitest-environment node
import { GoogleAIBackend, getAI, getGenerativeModel } from "firebase/ai";
import { initializeApp } from "firebase/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ReaderEvent, createReader } from "./reader";

// HTTP contract: the real Firebase AI SDK runs; only fetch is replaced. Both
// cloud actions (chapter summary, "Send section to Google") call
// summariseChapter, so they share this one request. App Check is the only SDK
// piece stubbed, because its reCAPTCHA provider needs a real browser.
const env = {
  VITE_FIREBASE_API_KEY: "test-key",
  VITE_FIREBASE_PROJECT_ID: "test-project",
  VITE_FIREBASE_APP_ID: "test-app",
  VITE_APPCHECK_SITE_KEY: "test-site-key",
};

let appCount = 0;

function realSdkReader() {
  return createReader(env, {
    initializeApp: (config) =>
      initializeApp(config, `http-contract-${appCount++}`),
    setDebugMode: () => undefined,
    createAppCheckProvider: () => ({}),
    initializeAppCheck: () => undefined,
    createBackend: () => new GoogleAIBackend(),
    getAI,
    getGenerativeModel,
  });
}

const cloudAnswer = {
  candidates: [{ content: { role: "model", parts: [{ text: "- Done" }] } }],
};

async function collect(stream: AsyncIterable<ReaderEvent>) {
  const events: ReaderEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

afterEach(() => vi.unstubAllGlobals());

describe("cloud actions over HTTP", () => {
  it("POSTs one non-streaming generateContent request to the cloud model", async () => {
    const fetchMock = vi.fn(
      async (_url: unknown, _init?: RequestInit) =>
        new Response(JSON.stringify(cloudAnswer), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const events = await collect(
      realSdkReader().summariseChapter("Chapter text."),
    );

    expect(events).toEqual(["- Done", { source: "cloud" }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    const target = new URL(String(url));
    expect(init?.method).toBe("POST");
    expect(target.pathname).toBe(
      "/v1beta/projects/test-project/models/gemini-3.5-flash-lite:generateContent",
    );
    expect(target.searchParams.get("alt")).toBeNull();
    const body = JSON.parse(String(init?.body)) as {
      contents: { parts: { text: string }[] }[];
    };
    expect(body.contents[0]?.parts[0]?.text).toContain("Chapter text.");
  });

  it("maps an HTTP failure to a readable error after exactly one request", async () => {
    const fetchMock = vi.fn(
      async (_url: unknown, _init?: RequestInit) =>
        new Response(JSON.stringify({ error: { code: 503, message: "x" } }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      collect(realSdkReader().summariseChapter("Chapter text.")),
    ).rejects.toMatchObject({ name: "ReaderError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
