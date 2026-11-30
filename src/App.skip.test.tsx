import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { createMemoryStore } from "./book/store";
import type { ReaderApi } from "./components/AiPanel";

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("tour.seen", "1");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const reader: ReaderApi = {
  summariseSection: vi.fn(),
  askSection: vi.fn(),
  summariseChapter: vi.fn(),
};

function hrefTarget(link: HTMLElement): HTMLElement | null {
  const id = link.getAttribute("href")?.slice(1) ?? "";
  return document.getElementById(id);
}

it("starts with a skip link whose target exists, even before a book is open", () => {
  const { container } = render(
    <App reader={reader} store={createMemoryStore()} />,
  );
  const link = screen.getByRole("link", { name: "Skip to content" });
  expect(container.querySelector("a, button, input")).toBe(link);
  const target = hrefTarget(link);
  expect(target).not.toBeNull();
  fireEvent.click(link);
  expect(document.activeElement).toBe(target);
  expect(screen.queryByRole("link", { name: "Skip to AI helper" })).toBeNull();
});

it("with a book open, skips to the reader and to the AI helper", async () => {
  render(<App reader={reader} store={createMemoryStore()} />);
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Try the sample book" }),
    );
  });
  const content = screen.getByRole("link", { name: "Skip to content" });
  const reading = hrefTarget(content);
  expect(reading?.classList.contains("reader")).toBe(true);
  fireEvent.click(content);
  expect(document.activeElement).toBe(reading);

  const ai = screen.getByRole("link", { name: "Skip to AI helper" });
  const helper = hrefTarget(ai);
  expect(helper).not.toBeNull();
  expect(helper?.querySelector("#ai-heading")).not.toBeNull();
  fireEvent.click(ai);
  expect(document.activeElement).toBe(helper);
});

it("gives the reading-speed controls accessible names", async () => {
  vi.stubGlobal("speechSynthesis", {
    speak: vi.fn(),
    cancel: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  });
  render(<App reader={reader} store={createMemoryStore()} />);
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Try the sample book" }),
    );
  });
  expect(
    screen.getByRole("spinbutton", { name: "Words per minute" }),
  ).toBeTruthy();
  expect(screen.getByRole("slider", { name: "Speed" })).toBeTruthy();
});
