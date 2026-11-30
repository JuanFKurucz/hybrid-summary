// Shared helpers that src/ai/reader.ts and ModelStatus depend on.
import { beforeEach, describe, expect, it, vi } from "vitest";
import envExample from "../../.env.example?raw";
import gitignore from "../../.gitignore?raw";
import {
  ENGLISH_TEXT_OPTIONS,
  WARM_UP_PROMPT,
  chunkText,
  isAsyncIterable,
  isRecord,
  joinDeviceWarmUp,
  readConfiguration,
  warmUpDeviceModel,
  resetDeviceWarmForTests,
  KEEP_ALIVE_MS,
  noteDeviceActivity,
} from "./hybrid";

function environment(): Record<string, unknown> {
  return {
    VITE_FIREBASE_API_KEY: "test-value",
    VITE_FIREBASE_PROJECT_ID: "test-value",
    VITE_FIREBASE_APP_ID: "test-value",
    VITE_APPCHECK_SITE_KEY: "test-value",
  };
}

describe("readConfiguration", () => {
  it("commits empty env placeholders and ignores local configuration", () => {
    const lines = envExample.trim().split(/\r?\n/);
    expect(lines).toHaveLength(8);
    for (const line of lines) expect(line).toMatch(/^VITE_[A-Z_]+=$/);
    expect(gitignore.split(/\r?\n/)).toContain(".env.local");
  });

  it("returns only the configured Firebase fields", () => {
    expect(
      readConfiguration({
        ...environment(),
        VITE_FIREBASE_AUTH_DOMAIN: "auth.example.test",
        VITE_APPCHECK_DEBUG: "true",
      }),
    ).toEqual({
      config: {
        apiKey: "test-value",
        projectId: "test-value",
        appId: "test-value",
        authDomain: "auth.example.test",
      },
      siteKey: "test-value",
      debug: true,
    });
  });

  it.each([
    "VITE_FIREBASE_API_KEY",
    "VITE_FIREBASE_PROJECT_ID",
    "VITE_FIREBASE_APP_ID",
    "VITE_APPCHECK_SITE_KEY",
  ])("requires %s and names it in the error", (name) => {
    for (const value of [undefined, "", 42, " x "]) {
      expect(() =>
        readConfiguration({ ...environment(), [name]: value }),
      ).toThrow(name);
    }
  });

  it.each([
    "VITE_FIREBASE_AUTH_DOMAIN",
    "VITE_FIREBASE_STORAGE_BUCKET",
    "VITE_FIREBASE_MESSAGING_SENDER_ID",
  ])("validates the optional field %s", (name) => {
    expect(() => readConfiguration({ ...environment(), [name]: {} })).toThrow(
      name,
    );
  });

  it.each(["invalid", " true ", true, 1])(
    "rejects malformed debug flag %j",
    (flag) => {
      expect(() =>
        readConfiguration({ ...environment(), VITE_APPCHECK_DEBUG: flag }),
      ).toThrow("VITE_APPCHECK_DEBUG");
    },
  );
});

describe("warmUpDeviceModel", () => {
  beforeEach(() => resetDeviceWarmForTests());

  it("creates one English text session, runs one tiny prompt and keeps it open so Chrome keeps the model loaded", async () => {
    const destroy = vi.fn();
    const prompt = vi.fn(async (_text: string, _options?: unknown) => "OK");
    const create = vi.fn(async (_options: unknown) => ({ destroy, prompt }));
    const controller = new AbortController();
    await warmUpDeviceModel(create, controller.signal);
    expect(create).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith({
      ...ENGLISH_TEXT_OPTIONS,
      signal: controller.signal,
    });
    expect(prompt).toHaveBeenCalledOnce();
    expect(prompt.mock.calls[0]?.[0]).toBe(WARM_UP_PROMPT);
    expect(destroy).not.toHaveBeenCalled();
  });

  it("keeps only one session: a later warm-up closes the one kept before", async () => {
    const first = { destroy: vi.fn(), prompt: vi.fn(async () => "OK") };
    const second = { destroy: vi.fn(), prompt: vi.fn(async () => "OK") };
    await warmUpDeviceModel(async () => first);
    await warmUpDeviceModel(async () => second);
    expect(first.destroy).toHaveBeenCalledOnce();
    expect(second.destroy).not.toHaveBeenCalled();
  });

  it("destroys the session when the warm-up was aborted after it answered", async () => {
    const controller = new AbortController();
    const destroy = vi.fn();
    const prompt = vi.fn(async () => {
      controller.abort();
      return "OK";
    });
    await warmUpDeviceModel(
      async () => ({ destroy, prompt }),
      controller.signal,
    );
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("destroys the session even when the prompt fails", async () => {
    const destroy = vi.fn();
    const prompt = vi.fn(async () => {
      throw new Error("no answer");
    });
    await expect(
      warmUpDeviceModel(async () => ({ destroy, prompt })),
    ).rejects.toThrow("no answer");
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("joins a warm-up already running instead of starting a second, and sends nothing to the cloud", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    let answer: ((value: string) => void) | undefined;
    const prompt = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          answer = resolve;
        }),
    );
    const create = vi.fn(async () => ({ prompt }));
    const owner = {};
    const first = joinDeviceWarmUp(owner, create);
    const second = joinDeviceWarmUp(owner, create);
    expect(second.promise).toBe(first.promise);
    await vi.waitFor(() => expect(prompt).toHaveBeenCalled());
    answer?.("OK");
    await first.promise;
    expect(create).toHaveBeenCalledOnce();
    expect(prompt).toHaveBeenCalledOnce();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("aborts only when every holder has released", async () => {
    let signal: AbortSignal | undefined;
    const create = vi.fn(async (options: { signal?: AbortSignal }) => {
      signal = options.signal;
      return new Promise<never>(() => {});
    });
    const owner = {};
    const first = joinDeviceWarmUp(owner, create);
    const second = joinDeviceWarmUp(owner, create);
    first.release();
    expect(signal?.aborted).toBe(false);
    second.release();
    expect(signal?.aborted).toBe(true);
  });

  it("rejects a session that cannot be prompted and passes failures on", async () => {
    await expect(warmUpDeviceModel(async () => ({}))).rejects.toThrow(
      "did not answer",
    );
    await expect(
      warmUpDeviceModel(async () => {
        throw new Error("blocked");
      }),
    ).rejects.toThrow("blocked");
  });
});

/** Pretends to be a dev build outside Vitest: the test-run guard must be off too. */
function stubDevBuild() {
  vi.stubEnv("DEV", true);
  vi.stubEnv("MODE", "development");
  vi.stubEnv("VITEST", "");
}

describe("warm-up timing", () => {
  const TIMING_LINE = /^\[on-device timing\] [a-z -]+ at \d+ ms$/;

  it("prints no timing lines during a Vitest run, even in a dev-flagged build", async () => {
    // Plain Vitest: MODE is "test" and VITEST is set, so the guard must hold.
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubEnv("DEV", true);
    try {
      await warmUpDeviceModel(async () => ({
        destroy: vi.fn(),
        prompt: async () => "OK",
      }));
      expect(info).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      info.mockRestore();
    }
  });

  it("stays quiet when only VITEST is set, outside test mode", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    stubDevBuild();
    vi.stubEnv("VITEST", "true");
    try {
      await warmUpDeviceModel(async () => ({
        destroy: vi.fn(),
        prompt: async () => "OK",
      }));
      expect(info).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      info.mockRestore();
    }
  });

  it("marks the warm-up start and done in dev builds, with no prompt text", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    stubDevBuild();
    try {
      await warmUpDeviceModel(async () => ({
        destroy: vi.fn(),
        prompt: async () => "OK",
      }));
      const lines = info.mock.calls.map((call) => String(call[0]));
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatch(TIMING_LINE);
      expect(lines[0]).toContain("warm-up start");
      expect(lines[1]).toContain("warm-up done");
      expect(lines.join("\n")).not.toContain(WARM_UP_PROMPT);
    } finally {
      vi.unstubAllEnvs();
      info.mockRestore();
    }
  });

  it("marks a failed warm-up and passes the failure on", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    stubDevBuild();
    try {
      await expect(
        warmUpDeviceModel(async () => {
          throw new Error("blocked");
        }),
      ).rejects.toThrow("blocked");
      expect(
        info.mock.calls.map((call) => String(call[0])).join("\n"),
      ).toContain("warm-up failed");
    } finally {
      vi.unstubAllEnvs();
      info.mockRestore();
    }
  });

  it("logs nothing in production builds", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubEnv("DEV", false);
    try {
      await warmUpDeviceModel(async () => ({
        destroy: vi.fn(),
        prompt: async () => "OK",
      }));
      expect(info).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      info.mockRestore();
    }
  });
});

describe("stream helpers", () => {
  it("recognises records and async iterables", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isAsyncIterable({ async *[Symbol.asyncIterator]() {} })).toBe(true);
    expect(isAsyncIterable({})).toBe(false);
    expect(isAsyncIterable(null)).toBe(false);
  });

  it("reads chunk text and rejects malformed chunks", () => {
    expect(chunkText({ text: () => "- a" })).toBe("- a");
    for (const bad of [null, {}, { text: "x" }, { text: () => 3 }]) {
      expect(() => chunkText(bad)).toThrow("invalid text response");
    }
  });

  it("asks Chrome for English text only", () => {
    expect(ENGLISH_TEXT_OPTIONS.expectedInputs).toEqual([
      { type: "text", languages: ["en"] },
    ]);
    expect(ENGLISH_TEXT_OPTIONS.expectedOutputs).toEqual([
      { type: "text", languages: ["en"] },
    ]);
  });
});

describe("keep-alive", () => {
  beforeEach(() => resetDeviceWarmForTests());

  function keptWithClone() {
    const clonePrompt = vi.fn(async () => "OK");
    const cloneDestroy = vi.fn();
    const kept = {
      destroy: vi.fn(),
      prompt: vi.fn(async () => "OK"),
      clone: vi.fn(async () => ({
        prompt: clonePrompt,
        destroy: cloneDestroy,
      })),
    };
    return { kept, clonePrompt, cloneDestroy };
  }

  it("pings a throwaway clone of the kept session while the page is visible, and nothing else", async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const { kept, clonePrompt, cloneDestroy } = keptWithClone();
      await warmUpDeviceModel(async () => kept);
      await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS);
      expect(kept.clone).toHaveBeenCalledOnce();
      expect(clonePrompt).toHaveBeenCalledWith(WARM_UP_PROMPT);
      expect(cloneDestroy).toHaveBeenCalledOnce();
      expect(kept.destroy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("does not ping right after an on-device request", async () => {
    vi.useFakeTimers();
    try {
      const { kept } = keptWithClone();
      await warmUpDeviceModel(async () => kept);
      await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS - 1_000);
      noteDeviceActivity();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(kept.clone).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not ping while the tab is hidden", async () => {
    vi.useFakeTimers();
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    try {
      const { kept } = keptWithClone();
      await warmUpDeviceModel(async () => kept);
      await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS * 3);
      expect(kept.clone).not.toHaveBeenCalled();
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it("stops when the test state is reset", async () => {
    vi.useFakeTimers();
    try {
      const { kept } = keptWithClone();
      await warmUpDeviceModel(async () => kept);
      resetDeviceWarmForTests();
      await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS * 2);
      expect(kept.clone).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
