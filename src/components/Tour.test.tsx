import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TOUR_SEEN_KEY, Tour } from "./Tour";

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

function Page({ targets }: { targets: string[] }) {
  return (
    <>
      <button type="button">Opener</button>
      {targets.map((t) => (
        <div key={t} className={t} />
      ))}
    </>
  );
}

const ALL = ["open-bar", "toc", "ai-panel", "run-log"];

function setup(targets = ALL, offer = true) {
  const onClose = vi.fn();
  render(
    <>
      <Page targets={targets} />
      <Tour open offer={offer} onClose={onClose} />
    </>,
  );
  return { onClose };
}

const targetOutlined = (cls: string) =>
  document.querySelector(`.${cls}`)?.classList.contains("tour-target");

it("offers Start and Skip, labelled as a dialog", () => {
  setup();
  expect(
    screen.getByRole("dialog", { name: "Take a 30-second tour?" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Skip" })).toBeTruthy();
});

it("intro count equals the M in 'Step 1 of M'", () => {
  const words = ["No", "One", "Two", "Three", "Four", "Five"];
  for (const targets of [ALL, ["open-bar", "toc"]]) {
    cleanup();
    setup(targets);
    const intro = screen.getByText(/short\s+steps? shows?/).textContent ?? "";
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const m = /of (\d+)$/.exec(
      screen.getByText(/^Step 1 of \d+$/).textContent ?? "",
    );
    expect(intro.startsWith(words[Number(m?.[1])] as string)).toBe(true);
  }
});

it("Skip closes and remembers it", () => {
  const { onClose } = setup();
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(window.localStorage.getItem(TOUR_SEEN_KEY)).toBe("1");
});

it("walks Next and Back and ends with Done; outlines the target", () => {
  const { onClose } = setup(["open-bar", "toc"], false);
  expect(screen.getByText("Step 1 of 2")).toBeTruthy();
  expect(targetOutlined("open-bar")).toBe(true);
  expect(
    screen.getByRole("button", { name: "Back" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByText("Step 2 of 2")).toBeTruthy();
  expect(targetOutlined("open-bar")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByText("Step 1 of 2")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("skips steps whose target is missing", () => {
  setup(["open-bar", "run-log"], false);
  expect(screen.getByText("Step 1 of 2")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByText(/Where it ran/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
});

it("closes at once when no target exists", () => {
  const { onClose } = setup([], false);
  expect(onClose).toHaveBeenCalled();
});

it("Escape closes", () => {
  const { onClose } = setup(ALL, false);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("returns focus to the element that had it before opening", () => {
  const { rerender } = render(<Page targets={ALL} />);
  screen.getByRole("button", { name: "Opener" }).focus();
  rerender(
    <>
      <Page targets={ALL} />
      <Tour open offer onClose={() => {}} />
    </>,
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Start" }),
  );
  fireEvent.keyDown(document, { key: "Escape" });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Opener" }),
  );
});

it("keeps Tab inside the card", () => {
  setup();
  screen.getByRole("button", { name: "Skip" }).focus();
  fireEvent.keyDown(document, { key: "Tab" });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Start" }),
  );
});
