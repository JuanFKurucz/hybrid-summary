import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Book } from "../book/book";
import type { AiResult } from "./AiPanel";
import { CatchUp } from "./CatchUp";

afterEach(cleanup);

const book: Book = {
  title: "Test book",
  chapters: [
    {
      title: "One",
      sections: [
        { id: "a", text: "first" },
        { id: "b", text: "second" },
      ],
    },
    {
      title: "Two",
      sections: [
        { id: "c", text: "third" },
        { id: "d", text: "fourth" },
      ],
    },
  ],
};

function setup(
  chapterIndex: number,
  sectionIndex: number,
  summaries = {},
  summariseSection = vi.fn(
    async (_text: string, _signal: AbortSignal): Promise<AiResult> => ({
      text: "made",
      source: "on-device",
    }),
  ),
  onSummary = vi.fn(),
) {
  render(
    <CatchUp
      book={book}
      chapterIndex={chapterIndex}
      sectionIndex={sectionIndex}
      summaries={summaries}
      summariseSection={summariseSection}
      onSummary={onSummary}
    />,
  );
  return { summariseSection, onSummary };
}

function openRecap() {
  fireEvent.click(screen.getByRole("button", { name: "Catch me up" }));
}

it("has a heading and starts collapsed with the toggle exposing its state", () => {
  setup(1, 0);
  expect(
    screen.getByRole("heading", { level: 2, name: "Catch me up" }),
  ).toBeTruthy();
  const toggle = screen.getByRole("button", { name: "Catch me up" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("list")).toBeNull();
  fireEvent.click(toggle);
  expect(
    screen
      .getByRole("button", { name: "Hide recap" })
      .getAttribute("aria-expanded"),
  ).toBe("true");
});

it("lists saved summaries from the start up to the current section, in order, with their badges", () => {
  setup(1, 0, {
    a: { text: "- Alpha", source: "on-device" },
    b: { text: "- Beta", source: "cloud" },
    d: { text: "- Later, not shown", source: "cloud" },
  });
  openRecap();
  const list = screen.getByRole("list", { name: "Summaries so far" });
  // Direct children only: summaries may contain their own bullet lists.
  const items = Array.from(list.children) as HTMLElement[];
  expect(items).toHaveLength(3);
  expect(
    items.map(
      (item) => within(item).getByRole("heading", { level: 3 }).textContent,
    ),
  ).toEqual([
    "One, section 1",
    "One, section 2",
    "Two, section 1 (you are here)",
  ]);
  expect(
    within(items[0]).getByTestId("source-badge").getAttribute("data-source"),
  ).toBe("on-device");
  expect(within(items[0]).getByText("Alpha")).toBeTruthy();
  expect(
    within(items[1]).getByTestId("source-badge").getAttribute("data-source"),
  ).toBe("cloud");
  expect(screen.queryByText(/Later, not shown/)).toBeNull();
});

it("says 'Not summarised yet' for sections without a summary", () => {
  setup(0, 1, { a: { text: "Alpha", source: "on-device" } });
  openRecap();
  const items = Array.from(
    screen.getByRole("list", { name: "Summaries so far" }).children,
  ) as HTMLElement[];
  expect(items).toHaveLength(2);
  expect(within(items[0]).queryByText("Not summarised yet")).toBeNull();
  expect(within(items[1]).getByText("Not summarised yet")).toBeTruthy();
});

it("summarises every missing section in order with progress, saving each", async () => {
  const { summariseSection, onSummary } = setup(1, 0, {
    b: { text: "Beta", source: "cloud" },
  });
  openRecap();
  fireEvent.click(
    screen.getByRole("button", { name: "Summarise sections so far" }),
  );
  await waitFor(() => expect(onSummary).toHaveBeenCalledTimes(2));
  expect(summariseSection.mock.calls.map((c) => c[0])).toEqual([
    "first",
    "third",
  ]);
  expect(onSummary.mock.calls.map((c) => c[0])).toEqual(["a", "c"]);
});

it("shows a progress count and Cancel, and stops after the running section", async () => {
  let release: (r: AiResult) => void = () => {};
  const summariseSection = vi.fn(
    (_text: string, _signal: AbortSignal) =>
      new Promise<AiResult>((resolve) => {
        release = resolve;
      }),
  );
  const onSummary = vi.fn();
  setup(0, 1, {}, summariseSection, onSummary);
  openRecap();
  fireEvent.click(
    screen.getByRole("button", { name: "Summarise sections so far" }),
  );
  expect((await screen.findByRole("status")).textContent).toContain("0 of 2");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  release({ text: "late", source: "on-device" });
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
  );
  expect(onSummary).not.toHaveBeenCalled();
  expect(summariseSection).toHaveBeenCalledTimes(1);
  expect(summariseSection.mock.calls[0][1].aborted).toBe(true);
});

it("says where it stopped when a summary fails", async () => {
  const summariseSection = vi
    .fn()
    .mockResolvedValueOnce({ text: "ok", source: "on-device" })
    .mockRejectedValueOnce(new Error("The model is busy."));
  const { onSummary } = setup(0, 1, {}, summariseSection);
  openRecap();
  fireEvent.click(
    screen.getByRole("button", { name: "Summarise sections so far" }),
  );
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Stopped after 1 of 2. The model is busy.");
  expect(onSummary).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole("button", { name: "Summarise sections so far" }),
  ).toBeTruthy();
});

it("disables the summarise button and shows why when AI is unavailable", () => {
  const summariseSection = vi.fn();
  render(
    <CatchUp
      book={book}
      chapterIndex={0}
      sectionIndex={0}
      summaries={{}}
      summariseSection={summariseSection}
      onSummary={vi.fn()}
      unavailableReason="AI is not available here."
    />,
  );
  openRecap();
  const button = screen.getByRole("button", {
    name: "Summarise sections so far",
  }) as HTMLButtonElement;
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  expect(summariseSection).not.toHaveBeenCalled();
  expect(screen.getByText("AI is not available here.")).toBeTruthy();
  expect(button.getAttribute("aria-describedby")).toBe(
    screen.getByText("AI is not available here.").id,
  );
});

it("hides the summarise button when every section already has a summary", () => {
  setup(0, 1, {
    a: { text: "Alpha", source: "cloud" },
    b: { text: "Beta", source: "cloud" },
  });
  openRecap();
  expect(
    screen.queryByRole("button", { name: "Summarise sections so far" }),
  ).toBeNull();
});
