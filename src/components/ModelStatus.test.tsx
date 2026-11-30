import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type PromptTextOptions, resetDeviceWarmForTests } from "../ai/hybrid";
import {
  type DownloadProgressEvent,
  ModelStatus,
  type PromptApiCreateOptions,
  type PromptApiLanguageModel,
  formatElapsed,
  normalizeProgress,
} from "./ModelStatus";

afterEach(() => {
  cleanup();
  resetDeviceWarmForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ModelStatus", () => {
  it("shows a full bar with the stage Ready once the model is ready", () => {
    render(<ModelStatus readiness={{ state: "ready" }} />);
    expect(screen.getByTestId("model-stage").textContent).toBe("Ready");
    const bar = screen.getByRole<HTMLProgressElement>("progressbar");
    expect(bar.value).toBe(100);
  });

  it("shows no bar when there is no warm-up in progress", () => {
    render(<ModelStatus readiness={{ state: "unsupported" }} />);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("gives the anonymiser on-device-only guidance, with no summary or cloud offer", () => {
    for (const state of ["unsupported", "downloadable", "ready"] as const) {
      render(<ModelStatus readiness={{ state }} view="anonymiser" />);
      const text = screen.getByTestId("model-status").textContent ?? "";
      expect(text).toContain("never uses the cloud");
      expect(text).not.toMatch(/Summarise|offered the cloud/);
      cleanup();
    }
  });

  it("keeps the reader's cloud guidance by default", () => {
    render(<ModelStatus readiness={{ state: "unsupported" }} />);
    expect(screen.getByTestId("model-status").textContent).toContain(
      "offered the cloud",
    );
  });

  it("shows available readiness and next step from the Chrome Prompt API", async () => {
    const languageModel: PromptApiLanguageModel = {
      availability: vi.fn(async () => "available"),
    };

    render(<ModelStatus languageModel={languageModel} />);

    await waitFor(() => {
      const status = screen.getByTestId("model-status");
      expect(status.getAttribute("data-state")).toBe("available");
    });

    const status = screen.getByTestId("model-status");
    expect(status.textContent).toContain("On-device model available");
    expect(status.textContent).toContain("Press Summarise this section");
    expect(status.textContent).not.toMatch(/comment/i);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("asks the Prompt API for English text input and output on availability and create", async () => {
    const english = {
      expectedInputs: [{ type: "text", languages: ["en"] }],
      expectedOutputs: [{ type: "text", languages: ["en"] }],
    };
    const availability = vi.fn(
      async (_options?: PromptTextOptions) => "downloading",
    );
    const create = vi.fn(async (_options?: PromptApiCreateOptions) => ({}));
    const languageModel: PromptApiLanguageModel = { availability, create };

    render(<ModelStatus languageModel={languageModel} />);

    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(availability).toHaveBeenCalledWith(english);
    expect(create).toHaveBeenCalledWith(expect.objectContaining(english));
  });

  it("shows downloading readiness with progress when the browser reports it", async () => {
    let listener: ((event: DownloadProgressEvent) => void) | undefined;
    let resolveSession: ((value: unknown) => void) | undefined;
    const destroy = vi.fn();

    const languageModel: PromptApiLanguageModel = {
      availability: vi.fn(async () => "downloading"),
      create: vi.fn((options?: PromptApiCreateOptions) => {
        return new Promise((resolve) => {
          resolveSession = resolve;
          options?.monitor?.({
            addEventListener(_type, callback) {
              listener = callback;
            },
          });
        });
      }),
    };

    render(<ModelStatus languageModel={languageModel} />);

    await waitFor(() => {
      const status = screen.getByTestId("model-status");
      expect(status.getAttribute("data-state")).toBe("downloading");
    });

    const downloadingText = screen.getByTestId("model-status").textContent;
    expect(downloadingText).toContain("Downloading on-device model");
    expect(downloadingText).toContain("Keep Chrome open");
    // No real progress yet: an indeterminate bar, still announced as a bar.
    const waiting = screen.getByRole<HTMLProgressElement>("progressbar");
    expect(waiting.hasAttribute("value")).toBe(false);
    expect(screen.getByTestId("model-stage").textContent).toBe("Downloading");

    act(() => {
      listener?.({ loaded: 0.45, total: 1 });
    });

    const progress = screen.getByRole<HTMLProgressElement>("progressbar", {
      name: "On-device model download progress",
    });
    expect(progress.value).toBe(45);
    expect(progress.max).toBe(100);
    expect(screen.getByTestId("model-status").textContent).toContain("(45%)");

    act(() => {
      listener?.({ loaded: 750, total: 1000 });
    });
    expect(progress.value).toBe(75);
    expect(screen.getByTestId("model-status").textContent).toContain("(75%)");

    await act(async () => {
      resolveSession?.({ destroy });
    });

    await waitFor(() => {
      const status = screen.getByTestId("model-status");
      expect(status.getAttribute("data-state")).toBe("available");
    });
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("does not trigger a download automatically when availability is downloadable", async () => {
    const create = vi.fn(async () => ({}));
    const languageModel: PromptApiLanguageModel = {
      availability: vi.fn(async () => "downloadable"),
      create,
    };

    render(<ModelStatus languageModel={languageModel} />);

    await waitFor(() => {
      const status = screen.getByTestId("model-status");
      expect(status.getAttribute("data-state")).toBe("downloadable");
    });

    expect(create).not.toHaveBeenCalled();
    const text = screen.getByTestId("model-status").textContent;
    expect(text).toContain("ready to download");
    expect(text).toContain("Press Summarise");
  });

  it("shows a distinct unsupported device message with next step when unavailable", async () => {
    const languageModel: PromptApiLanguageModel = {
      availability: vi.fn(async () => "unavailable"),
    };

    render(<ModelStatus languageModel={languageModel} />);

    await waitFor(() => {
      const status = screen.getByTestId("model-status");
      expect(status.getAttribute("data-state")).toBe("unsupported");
    });

    const unsupported = screen.getByTestId("model-status").textContent ?? "";
    expect(unsupported).toContain("unsupported on this device");
    expect(unsupported).toContain("desktop Chrome");

    cleanup();
    render(<ModelStatus readiness={{ state: "downloading" }} />);
    const downloading = screen.getByTestId("model-status").textContent ?? "";
    expect(downloading).not.toBe(unsupported);
  });

  it("falls back to unsupported when the Prompt API is absent or rejects", async () => {
    vi.stubGlobal("LanguageModel", undefined);
    render(<ModelStatus />);

    await waitFor(() => {
      const status = screen.getByTestId("model-status");
      expect(status.getAttribute("data-state")).toBe("unsupported");
    });

    cleanup();
    const failingApi: PromptApiLanguageModel = {
      availability: vi.fn(async () => {
        throw new Error("API blocked");
      }),
    };
    render(<ModelStatus languageModel={failingApi} />);

    await waitFor(() => {
      const status = screen.getByTestId("model-status");
      expect(status.getAttribute("data-state")).toBe("unsupported");
    });
  });

  it("does not call create when availability resolves after cleanup", async () => {
    let resolveAvailability: (value: string) => void = () => undefined;
    const create = vi.fn(async () => ({}));
    const languageModel: PromptApiLanguageModel = {
      availability: () =>
        new Promise<string>((resolve) => {
          resolveAvailability = resolve;
        }),
      create,
    };

    const { unmount } = render(<ModelStatus languageModel={languageModel} />);
    unmount();
    await act(async () => {
      resolveAvailability("downloading");
      await Promise.resolve();
    });

    expect(create).not.toHaveBeenCalled();
  });

  describe("warm-up", () => {
    const english = {
      expectedInputs: [{ type: "text", languages: ["en"] }],
      expectedOutputs: [{ type: "text", languages: ["en"] }],
    };

    afterEach(() => {
      vi.useRealTimers();
    });

    it("warms an available model once, showing preparing with elapsed time, then ready", async () => {
      vi.useFakeTimers();
      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);
      let finish: ((value: unknown) => void) | undefined;
      const destroy = vi.fn();
      const create = vi.fn(
        (_options?: PromptApiCreateOptions) =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const languageModel: PromptApiLanguageModel = {
        availability: vi.fn(async () => "available"),
        create,
      };

      const { rerender } = render(
        <ModelStatus languageModel={languageModel} />,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      const status = screen.getByTestId("model-status");
      expect(status.getAttribute("data-state")).toBe("warming");
      expect(status.textContent).toContain(
        "Getting Gemini Nano ready on this device",
      );
      expect(status.textContent).toContain("Nothing is sent.");
      expect(status.textContent).toContain("Elapsed 0:00");
      expect(status.textContent).toContain("it will be slow");
      expect(screen.getByTestId("model-stage").textContent).toBe("Preparing");
      expect(screen.getByRole("progressbar").hasAttribute("value")).toBe(false);
      expect(create).toHaveBeenCalledOnce();
      expect(create).toHaveBeenCalledWith(expect.objectContaining(english));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(65_000);
      });
      expect(status.textContent).toContain("Elapsed 1:05");

      rerender(<ModelStatus languageModel={languageModel} />);
      expect(create).toHaveBeenCalledOnce();

      // Session created but the tiny prompt has not answered: still warming.
      let answer: ((value: string) => void) | undefined;
      const prompt = vi.fn(
        (_text: string) =>
          new Promise<string>((resolve) => {
            answer = resolve;
          }),
      );
      await act(async () => {
        finish?.({ destroy, prompt });
      });
      expect(prompt).toHaveBeenCalledOnce();
      expect(prompt.mock.calls[0]?.[0]).toBe("Reply with OK.");
      expect(status.getAttribute("data-state")).toBe("warming");
      await act(async () => {
        answer?.("OK");
      });
      expect(status.getAttribute("data-state")).toBe("ready");
      expect(status.textContent).toContain("On-device AI ready");
      expect(status.textContent).not.toContain("Elapsed");
      // Kept open so Chrome does not unload the model while the reader reads.
      expect(destroy).not.toHaveBeenCalled();
      expect(create).toHaveBeenCalledOnce();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("never starts warm-up for an unavailable or downloadable model", async () => {
      for (const availability of ["unavailable", "downloadable"]) {
        const create = vi.fn(async () => ({}));
        render(
          <ModelStatus
            languageModel={{ availability: async () => availability, create }}
          />,
        );
        await waitFor(() =>
          expect(
            screen.getByTestId("model-status").getAttribute("data-state"),
          ).not.toBe("checking"),
        );
        expect(create).not.toHaveBeenCalled();
        cleanup();
      }

      render(
        <ModelStatus
          languageModel={{ availability: async () => "unavailable" }}
        />,
      );
      await waitFor(() =>
        expect(screen.getByTestId("model-status").textContent).toContain(
          "unsupported on this device",
        ),
      );
    });

    it("goes back to the available message when warm-up fails", async () => {
      const languageModel: PromptApiLanguageModel = {
        availability: async () => "available",
        create: async () => {
          throw new Error("blocked");
        },
      };
      render(<ModelStatus languageModel={languageModel} />);
      await waitFor(() =>
        expect(
          screen.getByTestId("model-status").getAttribute("data-state"),
        ).toBe("available"),
      );
      expect(screen.getByTestId("model-status").textContent).toContain(
        "On-device model available",
      );
    });

    it("aborts warm-up when the status goes away", async () => {
      let signal: AbortSignal | undefined;
      const languageModel: PromptApiLanguageModel = {
        availability: async () => "available",
        create: vi.fn((options?: PromptApiCreateOptions) => {
          signal = options?.signal;
          return new Promise(() => {});
        }),
      };
      const { unmount } = render(<ModelStatus languageModel={languageModel} />);
      await waitFor(() => expect(signal).toBeDefined());
      unmount();
      expect(signal?.aborted).toBe(true);
    });
  });

  it("formats elapsed time as minutes and seconds", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(9.9)).toBe("0:09");
    expect(formatElapsed(754)).toBe("12:34");
    expect(formatElapsed(-3)).toBe("0:00");
  });

  it("normalizes fraction and byte progress safely", () => {
    expect(normalizeProgress(0.42)).toBe(42);
    expect(normalizeProgress(250, 1000)).toBe(25);
    expect(normalizeProgress(1200, 1000)).toBe(100);
    expect(normalizeProgress(-1, 100)).toBeNull();
    expect(normalizeProgress(50, 0)).toBeNull();
    expect(normalizeProgress(Number.NaN)).toBeNull();
  });
});
