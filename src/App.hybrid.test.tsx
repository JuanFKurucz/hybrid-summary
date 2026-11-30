// App-level failure handling with a stub reader (no SDK): what the reader keeps
// when a request fails, and that nothing is shown as a result.
// Mocked tests cannot prove Gemini Nano works: see src/hybrid-paths.test.tsx.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { ReaderError, type ReaderEvent } from "./ai/reader";
import type { ReaderApi } from "./components/AiPanel";

// App-level tests load the whole page; a busy machine can pass the 5 s default.
// Local to this file: the global default in vite.config.ts stays as it is.
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// biome-ignore lint/correctness/useYield: a stream that fails before any text
async function* failWith(error: unknown): AsyncGenerator<ReaderEvent> {
  throw error;
}

async function* ok(
  text: string,
  source: "on-device" | "cloud",
): AsyncGenerator<ReaderEvent> {
  yield text;
  yield { source };
}

function readerWith(overrides: Partial<ReaderApi>): ReaderApi {
  return {
    summariseSection: () => ok("- ok", "on-device"),
    askSection: () => ok("ok", "on-device"),
    summariseChapter: () => ok("- ok", "cloud"),
    ...overrides,
  };
}

async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

async function openSampleAtSecondSection(reader: ReaderApi) {
  await act(async () => {
    render(
      <App
        reader={reader}
        languageModel={{ availability: async () => "available" }}
      />,
    );
  });
  await click("Try the sample book");
  await click("Next section");
  return screen.getByRole("heading", { name: /^Section 2 of \d+$/ })
    .textContent;
}

it("an unknown error shows the generic card and keeps position, text and question", async () => {
  const reader = readerWith({
    summariseSection: () => failWith(new Error("boom with internal detail")),
    askSection: () => failWith(new Error("boom with internal detail")),
  });
  const before = await openSampleAtSecondSection(reader);
  const reading = screen.getByTestId("section-text").textContent;
  const input = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Ask about this section",
  });
  fireEvent.change(input, { target: { value: "Why the rabbit?" } });

  await click("Summarise this section");
  let card = screen.getByTestId("problem-card");
  expect(within(card).getByRole("heading").textContent).toBe(
    "That did not work",
  );
  expect(card.textContent).not.toContain("internal detail");
  expect(screen.queryByTestId("section-summary")).toBeNull();

  await click("Ask");
  card = screen.getByTestId("problem-card");
  expect(card.textContent).not.toContain("internal detail");
  expect(screen.queryByTestId("answer")).toBeNull();

  expect(
    screen.getByRole("heading", { name: /^Section 2 of/ }).textContent,
  ).toBe(before);
  expect(screen.getByTestId("section-text").textContent).toBe(reading);
  expect(input.value).toBe("Why the rabbit?");
  // The failure is announced in the live region, not only drawn.
  expect(screen.getByRole("status").textContent).toBe(
    "Answering failed. Press Retry to try again.",
  );
});

it("a refused over-long selection says why and offers Retry without losing the question", async () => {
  const message =
    "The section is 13,000 characters; at most 12,000 fit. Select a shorter piece.";
  const reader = readerWith({
    askSection: () => failWith(new ReaderError({ kind: "other", message })),
  });
  await openSampleAtSecondSection(reader);
  const input = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Ask about this section",
  });
  fireEvent.change(input, { target: { value: "  Who speaks?  " } });
  await click("Ask");
  expect(screen.getByTestId("problem-card").textContent).toContain(message);
  expect(input.value).toBe("  Who speaks?  ");
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

it("Retry runs the same request again and a new failure replaces the old card", async () => {
  const summarise = vi
    .fn<ReaderApi["summariseSection"]>()
    .mockImplementationOnce(() => failWith(new Error("x")))
    .mockImplementationOnce(() => failWith(new Error("y")))
    .mockImplementation(() => ok("- Finally.", "on-device"));
  const before = await openSampleAtSecondSection(
    readerWith({ summariseSection: summarise }),
  );
  await click("Summarise this section");
  await click("Retry");
  expect(screen.getAllByTestId("problem-card")).toHaveLength(1);
  await click("Retry");
  expect(screen.queryByTestId("problem-card")).toBeNull();
  expect(summarise).toHaveBeenCalledTimes(3);
  const result = screen.getByTestId("section-summary");
  expect(
    within(result).getByTestId("source-badge").getAttribute("data-source"),
  ).toBe("on-device");
  expect(
    screen.getByRole("heading", { name: /^Section 2 of/ }).textContent,
  ).toBe(before);
});
