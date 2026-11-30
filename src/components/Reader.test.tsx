import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EVIDENCE_EVENT } from "../ai/reader";
import { Reader, type ReaderProps, readingMinutes } from "./Reader";

afterEach(cleanup);

const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");

function props(overrides: Partial<ReaderProps> = {}): ReaderProps {
  return {
    chapterTitle: "Chapter 1",
    section: { id: "s1", text: `${words(500)}\n\n${words(500)}` },
    sectionNumber: 1,
    sectionCount: 3,
    chapterWords: 3000,
    summary: null,
    wpm: 250,
    onWpmChange: vi.fn(),
    keyPointsFirst: false,
    onKeyPointsFirstChange: vi.fn(),
    scale: 2,
    onScaleChange: vi.fn(),
    ...overrides,
  };
}

it("rounds reading time up to whole minutes, never below one", () => {
  expect(readingMinutes(1000, 250)).toBe(4);
  expect(readingMinutes(1001, 250)).toBe(5);
  expect(readingMinutes(3, 250)).toBe(1);
});

it("estimates reading time for the section and chapter at the chosen speed", () => {
  const { rerender } = render(<Reader {...props()} />);
  expect(screen.getByTestId("reading-time").textContent).toBe(
    "About 4 min for this section, 12 min for the chapter, at 250 words per minute.",
  );
  rerender(<Reader {...props({ wpm: 500 })} />);
  expect(screen.getByTestId("reading-time").textContent).toContain(
    "About 2 min for this section, 6 min",
  );
});

it("accepts only a words-per-minute value in range", () => {
  const onWpmChange = vi.fn();
  render(<Reader {...props({ onWpmChange })} />);
  const input = screen.getByLabelText("Words per minute");
  fireEvent.change(input, { target: { value: "20" } });
  expect(onWpmChange).not.toHaveBeenCalled();
  expect(input.getAttribute("aria-invalid")).toBe("true");
  fireEvent.change(input, { target: { value: "300" } });
  expect(onWpmChange).toHaveBeenCalledWith(300);
});

it("shows the summary above the text only when Key points first is on", () => {
  const summary = { text: "- A short list.", source: "cloud" as const };
  const { rerender } = render(<Reader {...props({ summary })} />);
  expect(
    screen.queryByRole("complementary", { name: "Key points" }),
  ).toBeNull();

  rerender(<Reader {...props({ summary, keyPointsFirst: true })} />);
  const key = screen.getByRole("complementary", { name: "Key points" });
  expect(key.textContent).toContain("- A short list.");
  expect(key.querySelector("[data-source]")?.textContent).toBe("Cloud");
  const text = screen.getByTestId("section-text");
  expect(
    key.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  rerender(<Reader {...props({ keyPointsFirst: true })} />);
  expect(screen.getByTestId("key-points-hint")).toBeTruthy();
});

it("changes text size within limits and focuses the text pane from the keyboard", () => {
  const onScaleChange = vi.fn();
  const { rerender } = render(<Reader {...props({ onScaleChange })} />);
  fireEvent.click(screen.getByRole("button", { name: "Larger text" }));
  expect(onScaleChange).toHaveBeenCalledWith(3);
  rerender(<Reader {...props({ scale: 4 })} />);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Larger text" })
      .disabled,
  ).toBe(true);
  expect(screen.getByTestId("section-text").getAttribute("tabindex")).toBe("0");
});

it("drops the evidence highlight on navigation and does not revive it on return", () => {
  const a = { id: "a", text: "Alpha beta gamma delta." };
  const b = { id: "b", text: "Other section text." };
  const { rerender } = render(<Reader {...props({ section: a })} />);
  act(() => {
    window.dispatchEvent(
      new CustomEvent(EVIDENCE_EVENT, { detail: { quote: "beta gamma" } }),
    );
  });
  expect(screen.getByTestId("evidence-mark").textContent).toBe("beta gamma");
  rerender(<Reader {...props({ section: b })} />);
  expect(screen.queryByTestId("evidence-mark")).toBeNull();
  rerender(<Reader {...props({ section: a })} />);
  expect(screen.queryByTestId("evidence-mark")).toBeNull();
});
