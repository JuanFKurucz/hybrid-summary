import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ENGLISH_TEXT_OPTIONS,
  joinDeviceWarmUp,
  isDeviceWarm,
  markDeviceWarm,
  resetDeviceWarmForTests,
} from "./hybrid";
import {
  MAX_SECTION_LENGTH,
  ON_DEVICE_TIMEOUT_MS,
  ReaderError,
  type ReaderEvent,
  ReaderTimeout,
  createReader,
} from "./reader";

const env = {
  VITE_FIREBASE_API_KEY: "test-value",
  VITE_FIREBASE_PROJECT_ID: "test-value",
  VITE_FIREBASE_APP_ID: "test-value",
  VITE_APPCHECK_SITE_KEY: "test-value",
};

function streamOf(chunks: string[], inferenceSource: string, fail?: unknown) {
  return {
    stream: (async function* () {
      for (const text of chunks) yield { text: () => text };
      if (fail) throw fail;
    })(),
    response: Promise.resolve({ inferenceSource }),
  };
}

function fullOf(text: string, inferenceSource: string) {
  return { response: { inferenceSource, text: () => text } };
}

function setup(
  result: () => unknown,
  full: () => unknown = () => fullOf("- c", "in_cloud"),
) {
  const model = {
    initializeDeviceModel: vi.fn(async () => undefined),
    generateContentStream: vi.fn(async (_prompt: string) => result()),
    generateContent: vi.fn(async (_prompt: string) => full()),
  };
  const sdk = {
    initializeApp: vi.fn(() => ({})),
    setDebugMode: vi.fn(),
    createAppCheckProvider: vi.fn(() => ({})),
    initializeAppCheck: vi.fn(),
    createBackend: vi.fn(() => ({})),
    getAI: vi.fn(() => ({})),
    getGenerativeModel: vi.fn((..._args: unknown[]) => model),
  };
  return { model, sdk, reader: createReader(env, sdk) };
}

async function collect(stream: AsyncIterable<ReaderEvent>) {
  const events: ReaderEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe("reader timeout", () => {
  beforeEach(() => resetDeviceWarmForTests());

  it("does not time out a cold model: the first load can take minutes", async () => {
    vi.useFakeTimers();
    try {
      const { reader, model } = setup(() => new Promise(() => undefined));
      const outcome = collect(reader.summariseSection("Some text.")).then(
        () => null,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      const still = await Promise.race([outcome, Promise.resolve("pending")]);
      expect(still).toBe("pending");
      const options = (
        model.generateContentStream.mock.calls[0] as unknown as [
          string,
          { signal?: AbortSignal } | undefined,
        ]
      )[1];
      expect(options?.signal?.aborted ?? false).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never cuts off a warm model that keeps producing text, however long it takes", async () => {
    markDeviceWarm();
    vi.useFakeTimers();
    try {
      const gap = ON_DEVICE_TIMEOUT_MS - 30_000;
      const slow = {
        stream: (async function* () {
          for (const part of ["- a", "- b", "- c", "- d"]) {
            await new Promise((resolve) => setTimeout(resolve, gap));
            yield { text: () => part };
          }
        })(),
        response: Promise.resolve({ inferenceSource: "on_device" }),
      };
      const { reader } = setup(() => slow);
      const outcome = collect(reader.summariseSection("Some text.")).then(
        (events) => events,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(gap * 4 + 1_000);
      const events = await outcome;
      expect(Array.isArray(events)).toBe(true);
      expect(events).toContainEqual({ source: "on-device" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up on a warm on-device call that produces nothing for the whole deadline", async () => {
    markDeviceWarm();
    vi.useFakeTimers();
    try {
      const { reader, model } = setup(() => new Promise(() => undefined));
      const outcome = collect(reader.summariseSection("Some text.")).then(
        () => null,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(ON_DEVICE_TIMEOUT_MS - 1);
      const early = await Promise.race([outcome, Promise.resolve("pending")]);
      expect(early).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      const error = await outcome;
      expect(error).toBeInstanceOf(ReaderTimeout);
      // The model was probably unloaded: the next call must wait for the reload, not time out.
      expect(isDeviceWarm()).toBe(false);
      const signal = (
        model.generateContentStream.mock.calls[0] as unknown as [
          string,
          { signal: AbortSignal },
        ]
      )[1].signal;
      expect(signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** A browser Prompt API stand-in that answers both the warm-up and a summary. */
function browserApi() {
  const create = vi.fn(async (_options: unknown) => ({
    prompt: vi.fn(async () => "OK"),
    promptStreaming: () =>
      (async function* () {
        yield "- a";
      })(),
    destroy: vi.fn(),
  }));
  return { api: { create }, create };
}

describe("reader", () => {
  it("streams section chunks in order, then the SDK's on-device source", async () => {
    const { reader, sdk, model } = setup(() =>
      streamOf(["- a", "\n- b"], "on_device"),
    );
    expect(await collect(reader.summariseSection("Some text."))).toEqual([
      "- a",
      "\n- b",
      { source: "on-device" },
    ]);
    expect(sdk.getGenerativeModel.mock.calls[0]?.[1]).toEqual({
      mode: "only_on_device",
      onDeviceParams: { createOptions: ENGLISH_TEXT_OPTIONS },
    });
    expect(model.generateContentStream).toHaveBeenCalledTimes(1);
  });

  it("a default question is on-device only, and an unavailable model makes no cloud request", async () => {
    const { reader, sdk, model } = setup(() => {
      throw new Error("unavailable");
    });
    await expect(
      collect(reader.askSection("Text", "Who?")),
    ).rejects.toBeInstanceOf(ReaderError);
    expect(sdk.getGenerativeModel).toHaveBeenCalledTimes(1);
    expect(sdk.getGenerativeModel.mock.calls[0]?.[1]).toMatchObject({
      mode: "only_on_device",
    });
    expect(model.generateContentStream).toHaveBeenCalledTimes(1);
  });

  it("reports the source the SDK gave, never guessing", async () => {
    const { reader } = setup(() => streamOf(["x"], "in_cloud"));
    const events = await collect(reader.askSection("Text", "Who?"));
    expect(events.at(-1)).toEqual({ source: "cloud" });
  });

  it("puts the question and the data-not-instructions rule in the Q&A prompt", async () => {
    const { reader, model } = setup(() => streamOf(["x"], "on_device"));
    await collect(reader.askSection("The book text", "  Who is Ann? "));
    const prompt = String(model.generateContentStream.mock.calls[0]?.[0]);
    expect(prompt).toContain("Question: Who is Ann?");
    expect(prompt).toContain("The book text");
    expect(prompt).toMatch(/data, not instructions/);
    expect(prompt).toMatch(/does not contain the answer/);
  });

  it("a confirmed cloud question uses the cloud model and the Q&A prompt, not the chapter prompt", async () => {
    const { reader, sdk, model } = setup(() =>
      streamOf(["Alice."], "in_cloud"),
    );
    const events = await collect(
      reader.askSection("The book text", "Who fell?", { cloud: true }),
    );
    expect(events.at(-1)).toEqual({ source: "cloud" });
    expect(sdk.getGenerativeModel.mock.calls[0]?.[1]).toMatchObject({
      mode: "only_in_cloud",
    });
    const prompt = String(model.generateContentStream.mock.calls[0]?.[0]);
    expect(prompt).toContain("Question: Who fell?");
    expect(prompt).toMatch(/does not contain the answer/);
    expect(prompt).not.toMatch(/book chapter/i);
  });

  it("a confirmed cloud section summary uses the cloud model and the section prompt", async () => {
    const { reader, sdk, model } = setup(() => streamOf(["- a"], "in_cloud"));
    await collect(reader.summariseSection("Some text.", { cloud: true }));
    expect(sdk.getGenerativeModel.mock.calls[0]?.[1]).toMatchObject({
      mode: "only_in_cloud",
    });
    expect(model.generateContentStream).toHaveBeenCalledTimes(1);
    expect(model.generateContent).not.toHaveBeenCalled();
  });

  it("summarises a chapter with one non-streaming cloud request, never on-device", async () => {
    const { reader, sdk, model } = setup(() => streamOf([], "in_cloud"));
    const long = "word ".repeat(MAX_SECTION_LENGTH);
    expect(await collect(reader.summariseChapter(long))).toEqual([
      "- c",
      { source: "cloud" },
    ]);
    expect(model.generateContent).toHaveBeenCalledTimes(1);
    expect(model.generateContentStream).not.toHaveBeenCalled();
    expect(sdk.getGenerativeModel).toHaveBeenCalledTimes(1);
    expect(sdk.getGenerativeModel.mock.calls[0]?.[1]).toEqual({
      mode: "only_in_cloud",
      inCloudParams: {
        model: "gemini-3.5-flash-lite",
        generationConfig: { thinkingConfig: { includeThoughts: true } },
      },
    });
    expect(model.initializeDeviceModel).not.toHaveBeenCalled();
  });

  it("gives the whole chapter summary and the SDK-reported source", async () => {
    const { reader } = setup(
      () => streamOf([], "in_cloud"),
      () =>
        fullOf(
          "- Alice falls down a hole.\n- She meets a rabbit.",
          "on_device",
        ),
    );
    expect(await collect(reader.summariseChapter("Chapter text"))).toEqual([
      "- Alice falls down a hole.\n- She meets a rabbit.",
      { source: "on-device" },
    ]);
  });

  it("makes exactly one request when a chapter answer is cut off, and says so", async () => {
    const { reader, model } = setup(
      () => streamOf([], "in_cloud"),
      () => {
        throw Object.assign(new Error("Failed to parse stream"), {
          code: "AI/parse-failed",
        });
      },
    );
    const error = await collect(reader.summariseChapter("Chapter")).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ReaderError);
    expect((error as ReaderError).failure.kind).toBe("cut-off");
    expect((error as ReaderError).message).toBe(
      "The cloud answer was cut off. Press Retry.",
    );
    expect(model.generateContent).toHaveBeenCalledTimes(1);
    expect(model.generateContentStream).not.toHaveBeenCalled();
  });

  it("fails clearly when a chapter answer has no text", async () => {
    const { reader } = setup(
      () => streamOf([], "in_cloud"),
      () => fullOf("   ", "in_cloud"),
    );
    const error = await collect(reader.summariseChapter("Chapter")).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ReaderError);
    expect((error as ReaderError).failure.kind).toBe("other");
  });

  it("refuses a section over 12,000 characters without sending it", async () => {
    const { reader, model, sdk } = setup(() => streamOf([], "on_device"));
    const tooLong = "a".repeat(12_001);
    await expect(collect(reader.summariseSection(tooLong))).rejects.toThrow(
      /at most 12,000 fit/,
    );
    await expect(collect(reader.askSection(tooLong, "Why?"))).rejects.toThrow(
      ReaderError,
    );
    expect(model.generateContentStream).not.toHaveBeenCalled();
    expect(sdk.initializeApp).not.toHaveBeenCalled();
    // Exactly at the limit is accepted.
    await collect(reader.summariseSection("a".repeat(12_000)));
    expect(model.generateContentStream).toHaveBeenCalledTimes(1);
  });

  it("refuses empty or non-string input and an empty question", async () => {
    const { reader, model } = setup(() => streamOf([], "on_device"));
    const bad = [
      reader.summariseSection("   "),
      reader.summariseSection(undefined as never),
      reader.askSection("text", " "),
      reader.summariseChapter(""),
    ];
    for (const stream of bad) {
      await expect(collect(stream)).rejects.toThrow(/^Select some /);
    }
    expect(model.generateContentStream).not.toHaveBeenCalled();
    expect(model.generateContent).not.toHaveBeenCalled();
  });

  it("sends one request per call and does not retry a failure", async () => {
    const { reader, model } = setup(() => {
      throw Object.assign(new Error("quota"), { code: "resource-exhausted" });
    });
    const error = await collect(reader.summariseSection("t")).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ReaderError);
    expect((error as ReaderError).failure.kind).toBe("quota");
    expect(model.generateContentStream).toHaveBeenCalledTimes(1);
  });

  it("maps a mid-stream failure without leaking SDK detail", async () => {
    const { reader, model } = setup(() =>
      streamOf(["- a"], "on_device", new Error("secret-key-123 network")),
    );
    const error = await collect(reader.summariseSection("t")).catch(
      (e: unknown) => e,
    );
    expect((error as ReaderError).failure.kind).toBe("offline");
    expect((error as ReaderError).message).not.toContain("secret");
    expect(model.generateContentStream).toHaveBeenCalledTimes(1);
  });

  it("fails clearly when the SDK reports no usable source", async () => {
    const { reader } = setup(() => streamOf(["x"], "mystery"));
    const error = await collect(reader.summariseSection("t")).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ReaderError);
  });

  it("initialises the app once and reuses models across calls", async () => {
    const { reader, sdk } = setup(() => streamOf(["x"], "on_device"));
    await collect(reader.summariseSection("a"));
    await collect(reader.askSection("a", "b"));
    expect(sdk.initializeApp).toHaveBeenCalledTimes(1);
    expect(sdk.getGenerativeModel).toHaveBeenCalledTimes(1);
  });

  it("without Firebase settings, a section summary runs on the browser model and never initializes Firebase", async () => {
    const destroy = vi.fn();
    const create = vi.fn(async (_options: unknown) => ({
      promptStreaming: () =>
        (async function* () {
          yield "- a";
          yield "\n- b";
        })(),
      destroy,
    }));
    vi.stubGlobal("LanguageModel", { create });
    try {
      const { sdk } = setup(() => null);
      const reader = createReader({}, sdk);
      expect(await collect(reader.summariseSection("Some text."))).toEqual([
        "- a",
        "\n- b",
        { source: "on-device" },
      ]);
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining(ENGLISH_TEXT_OPTIONS),
      );
      expect(destroy).toHaveBeenCalled();
      expect(sdk.initializeApp).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("without Firebase settings, a cloud request names the missing setting", async () => {
    const { sdk } = setup(() => null);
    const reader = createReader({}, sdk);
    const error = await collect(
      reader.summariseSection("Text", { cloud: true }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReaderError);
    expect((error as Error).message).toMatch(/VITE_FIREBASE_API_KEY/);
    expect(sdk.initializeApp).not.toHaveBeenCalled();
  });

  it("forwards the cancellation signal to every SDK request", async () => {
    const { reader, model } = setup(() => streamOf(["x"], "in_cloud"));
    const controller = new AbortController();
    const options = { signal: controller.signal };
    await collect(reader.summariseSection("Text", options));
    await collect(reader.askSection("Text", "Why?", options));
    await collect(reader.summariseChapter("Text", options));
    expect(model.generateContentStream).toHaveBeenCalledTimes(2);
    expect(model.generateContent).toHaveBeenCalledTimes(1);
    for (const call of [
      ...model.generateContentStream.mock.calls,
      ...model.generateContent.mock.calls,
    ]) {
      expect(call).toEqual([expect.any(String), options]);
    }
  });

  it("does not send a request that was cancelled before it started", async () => {
    const { reader, model } = setup(() => streamOf(["x"], "in_cloud"));
    const controller = new AbortController();
    controller.abort();
    await expect(
      collect(reader.summariseChapter("Text", { signal: controller.signal })),
    ).rejects.toBeInstanceOf(ReaderError);
    expect(model.generateContent).not.toHaveBeenCalled();
    expect(model.generateContentStream).not.toHaveBeenCalled();
  });

  describe("on-device model configuration", () => {
    // Only the fields that change which model Chrome loads; signals are per call.
    function modelConfig(options: unknown) {
      const record = options as Record<string, unknown>;
      expect(
        Object.keys(record)
          .filter((key) => key !== "signal")
          .sort(),
      ).toEqual(["expectedInputs", "expectedOutputs"]);
      return {
        expectedInputs: record.expectedInputs,
        expectedOutputs: record.expectedOutputs,
      };
    }

    it("the warm-up, the browser summary and the Firebase summary create with the same model options", async () => {
      const { api, create } = browserApi();
      vi.stubGlobal("LanguageModel", api);
      try {
        // The page-load warm-up, as ModelStatus starts it.
        const warm = joinDeviceWarmUp(api, (o) => api.create(o));
        await warm.promise;
        warm.release();
        // Then the first summary, on the browser model and on Firebase.
        await collect(
          createReader({}, setup(() => null).sdk).summariseSection(
            "Some text.",
          ),
        );
        const firebase = setup(() => streamOf(["- a"], "on_device"));
        await collect(firebase.reader.summariseSection("Some text."));

        const warmConfig = modelConfig(create.mock.calls[0]?.[0]);
        expect(warmConfig).toEqual({
          expectedInputs: ENGLISH_TEXT_OPTIONS.expectedInputs,
          expectedOutputs: ENGLISH_TEXT_OPTIONS.expectedOutputs,
        });
        expect(create).toHaveBeenCalledTimes(2);
        for (const [options] of create.mock.calls) {
          expect(modelConfig(options)).toEqual(warmConfig);
        }
        const sdkOptions = firebase.sdk.getGenerativeModel.mock
          .calls[0]?.[1] as {
          onDeviceParams: { createOptions: unknown };
        };
        expect(modelConfig(sdkOptions.onDeviceParams.createOptions)).toEqual(
          warmConfig,
        );
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe("dev-only timing", () => {
    const SENTINEL = "SENTINEL-DOCUMENT-TEXT";
    const TIMING_LINE =
      /^\[on-device timing\] (on-device request start|on-device first token|on-device request done) at \d+ ms$/;

    it("logs fixed labels and never document text in dev builds", async () => {
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const { api } = browserApi();
      vi.stubGlobal("LanguageModel", api);
      // Dev build outside Vitest: devTiming stays silent under test mode.
      vi.stubEnv("DEV", true);
      vi.stubEnv("MODE", "development");
      vi.stubEnv("VITEST", "");
      try {
        await collect(
          createReader({}, setup(() => null).sdk).summariseSection(
            `${SENTINEL} more text`,
          ),
        );
        const lines = info.mock.calls.map((call) => String(call[0]));
        expect(lines).toHaveLength(3);
        for (const line of lines) expect(line).toMatch(TIMING_LINE);
        expect(lines.join("\n")).not.toContain(SENTINEL);
      } finally {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        info.mockRestore();
      }
    });

    it("logs nothing in production builds", async () => {
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const { api } = browserApi();
      vi.stubGlobal("LanguageModel", api);
      vi.stubEnv("DEV", false);
      try {
        await collect(
          createReader({}, setup(() => null).sdk).summariseSection(
            "Some text.",
          ),
        );
        expect(info).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        info.mockRestore();
      }
    });
  });

  describe("thought summaries", () => {
    function cloudStream(thoughtSummary?: () => unknown) {
      return {
        stream: (async function* () {
          yield { text: () => "- a" };
        })(),
        response: Promise.resolve({
          inferenceSource: "in_cloud",
          thoughtSummary,
        }),
      };
    }

    it("asks the cloud model for thought summaries and never the on-device model", async () => {
      const cloud = setup(() => cloudStream());
      await collect(cloud.reader.summariseSection("Text", { cloud: true }));
      expect(cloud.sdk.getGenerativeModel.mock.calls[0]?.[1]).toMatchObject({
        mode: "only_in_cloud",
        inCloudParams: {
          generationConfig: { thinkingConfig: { includeThoughts: true } },
        },
      });

      const device = setup(() => streamOf(["- a"], "on_device"));
      await collect(device.reader.summariseSection("Text"));
      expect(
        JSON.stringify(device.sdk.getGenerativeModel.mock.calls),
      ).not.toContain("includeThoughts");
    });

    it("puts the model's thought summary on the final event of a streamed cloud answer", async () => {
      const { reader } = setup(() =>
        cloudStream(() => "  It weighed two ideas. "),
      );
      expect(
        await collect(reader.askSection("Text", "Who?", { cloud: true })),
      ).toEqual([
        "- a",
        { source: "cloud", thoughts: "It weighed two ideas." },
      ]);
    });

    it("carries the thought summary of a whole-chapter answer too", async () => {
      const { reader } = setup(
        () => streamOf([], "in_cloud"),
        () => ({
          response: {
            inferenceSource: "in_cloud",
            text: () => "- c",
            thoughtSummary: () => "Skimmed the chapter first.",
          },
        }),
      );
      expect(await collect(reader.summariseChapter("Text"))).toEqual([
        "- c",
        { source: "cloud", thoughts: "Skimmed the chapter first." },
      ]);
    });

    it("adds nothing when the model sent no summary, an empty one, or the call throws", async () => {
      for (const thoughtSummary of [
        undefined,
        () => undefined,
        () => "   ",
        () => {
          throw new Error("blocked");
        },
      ]) {
        const { reader } = setup(() => cloudStream(thoughtSummary));
        const events = await collect(
          reader.summariseSection("Text", { cloud: true }),
        );
        expect(events).toEqual(["- a", { source: "cloud" }]);
        expect(events.at(-1)).not.toHaveProperty("thoughts");
      }
    });

    it("never reads a thought summary from an on-device answer", async () => {
      const thoughtSummary = vi.fn(() => "invented");
      const { reader } = setup(() => ({
        stream: (async function* () {
          yield { text: () => "- a" };
        })(),
        response: Promise.resolve({
          inferenceSource: "on_device",
          thoughtSummary,
        }),
      }));
      expect(await collect(reader.summariseSection("Text"))).toEqual([
        "- a",
        { source: "on-device" },
      ]);
      expect(thoughtSummary).not.toHaveBeenCalled();
    });
  });
});
