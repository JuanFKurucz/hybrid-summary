import { readFileSync } from "node:fs";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import type { ReaderEvent } from "./ai/reader";
import type { Book } from "./book/book";
import { type BookStore, createMemoryStore } from "./book/store";
import type { ReaderApi } from "./components/AiPanel";

// App-level tests load the whole page; a busy machine can pass the 5 s default.
// Local to this file: the global default in vite.config.ts stays as it is.
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
  window.localStorage.clear();
  // Returning reader: the first-visit tour is tested in its own cases below.
  window.localStorage.setItem("tour.seen", "1");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function events(text: string, source: "on-device" | "cloud") {
  return async function* (): AsyncGenerator<ReaderEvent, void, undefined> {
    yield text;
    yield { source };
  };
}

function makeReader(): ReaderApi {
  return {
    summariseSection: vi.fn(events("- Alice falls.", "on-device")),
    askSection: vi.fn(events("Into a rabbit hole.", "cloud")),
    summariseChapter: vi.fn(events("- Whole chapter.", "cloud")),
  };
}

/** Keyboard use: the control must be focusable, then Enter activates it. */
async function activate(control: HTMLElement) {
  control.focus();
  expect(document.activeElement).toBe(control);
  await act(async () => {
    fireEvent.keyDown(control, { key: "Enter" });
    fireEvent.click(control);
  });
}

function status() {
  return screen.getByRole("status").textContent;
}

it("shows the page with a polite live region and no book yet", () => {
  render(<App reader={makeReader()} />);
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
    "Hybrid Summary",
  );
  expect(screen.getByRole("status").getAttribute("aria-live")).toBe("polite");
  expect(screen.getByRole("button", { name: "Open document" })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Try the sample book" }),
  ).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "Contents" })).toBeNull();
});

it("puts Chat with your book beside the reader and lets the agent move the reader", async () => {
  const e = (x: Record<string, unknown>) => x as never;
  const agent = {
    run: async function* () {
      yield e({
        type: "TOOL_CALL_START",
        toolCallId: "t",
        toolCallName: "navigate_to",
      });
      yield e({
        type: "TOOL_CALL_ARGS",
        toolCallId: "t",
        delta: JSON.stringify({ chapter: 2, section: 1 }),
      });
      yield e({ type: "TOOL_CALL_END", toolCallId: "t" });
    },
  };
  render(
    <App reader={makeReader()} agent={agent} store={createMemoryStore()} />,
  );
  expect(
    screen.queryByRole("region", { name: "Chat with your book" }),
  ).toBeNull();
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Try the sample book" }),
    );
  });
  const chat = screen.getByRole("region", { name: "Chat with your book" });
  const titleBefore = screen
    .getAllByRole("region")
    .find((r) => r.classList.contains("reader"))
    ?.querySelector(".reader-kicker")?.textContent;
  fireEvent.change(within(chat).getByLabelText("Message"), {
    target: { value: "go to chapter 2" },
  });
  await act(async () => {
    fireEvent.click(within(chat).getByRole("button", { name: "Send message" }));
  });
  expect(within(chat).getByTestId("jump-note").textContent).toMatch(
    /Jumped to/,
  );
  // The Reader heading follows the jump to Chapter 2.
  const reader = document.querySelector(".reader");
  const titleAfter = reader?.querySelector(".reader-kicker")?.textContent;
  expect(titleBefore).toBeTruthy();
  expect(titleAfter).toBeTruthy();
  expect(titleAfter).not.toBe(titleBefore);
  expect(within(chat).getByTestId("jump-note").textContent).toContain(
    titleAfter as string,
  );
});

it("has one sample button, and the start card points to it", async () => {
  render(<App reader={makeReader()} store={createMemoryStore()} />);
  const card = screen.getByRole("region", { name: "Start with a document" });
  expect(within(card).queryByRole("button")).toBeNull();
  expect(
    screen.getAllByRole("button", { name: "Try the sample book" }),
  ).toHaveLength(1);
  expect(
    screen.queryByRole("button", { name: "Read the sample book" }),
  ).toBeNull();
  await activate(screen.getByRole("button", { name: "Try the sample book" }));
  expect(status()).toMatch(/Opened the sample book/);
  expect(
    screen.queryByRole("region", { name: "Start with a document" }),
  ).toBeNull();
});

it("explains the hybrid story and both badges before a book is opened", () => {
  render(<App reader={makeReader()} />);
  expect(
    screen.getByText(
      "Summaries and answers for books, reports and contracts run on your device with Gemini Nano. Longer passages use Google's cloud, and only after you confirm.",
    ),
  ).toBeTruthy();
  const legend = screen.getByRole("region", { name: "What the badges mean" });
  expect(within(legend).getByText("On device").className).toContain(
    "badge-on-device",
  );
  expect(legend.textContent).toContain("stayed on this computer");
  expect(within(legend).getByText("Cloud").className).toContain("badge-cloud");
  expect(legend.textContent).toContain("sent to Google after you confirmed");
});

it("drops the hybrid line once a book is open", async () => {
  render(<App reader={makeReader()} store={createMemoryStore()} />);
  await activate(screen.getByRole("button", { name: "Try the sample book" }));
  expect(
    screen.queryByText(
      /Summaries and answers for books, reports and contracts/,
    ),
  ).toBeNull();
});

it("shows the Where it ran log at the top of the AI column once a book is open", async () => {
  render(<App reader={makeReader()} store={createMemoryStore()} />);
  await activate(screen.getByRole("button", { name: "Try the sample book" }));
  const log = screen.getByRole("region", { name: "Where it ran" });
  const panel = screen.getByRole("region", { name: "AI helper" });
  expect(log.parentElement).toBe(panel.parentElement);
  expect(
    log.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("offers an AI tools button only once a book is open, and it moves focus to the AI panel", async () => {
  render(<App reader={makeReader()} store={createMemoryStore()} />);
  expect(screen.queryByRole("button", { name: "AI tools" })).toBeNull();
  await activate(screen.getByRole("button", { name: "Try the sample book" }));
  const jump = screen.getByRole("button", { name: "AI tools" });
  const panel = screen.getByRole("region", { name: "AI helper" });
  await activate(jump);
  expect(document.activeElement).toBe(panel);
  expect(
    within(panel).getByRole("button", { name: "Summarise this section" }),
  ).toBeTruthy();
});

const styles = readFileSync("src/styles.css", "utf8");

function pixels(value: string, unit: string): number {
  return unit === "rem" ? Number(value) * 16 : Number(value);
}

it("never sets text smaller than 13px", () => {
  const sizes = [...styles.matchAll(/font-size:\s*([\d.]+)(rem|px)/g)];
  expect(sizes.length).toBeGreaterThan(0);
  for (const [, value, unit] of sizes) {
    expect(pixels(value, unit)).toBeGreaterThanOrEqual(13);
  }
});

it("shows the AI tools button on phones only, and leaves the desktop grid as it was", () => {
  expect(styles).toMatch(/\.ai-jump\s*\{[^}]*position:\s*fixed;/);
  expect(styles).toMatch(
    /@media \(min-width: 64rem\) \{\s*\.ai-jump \{\s*display: none;/,
  );
  expect(styles).toMatch(
    /@media \(min-width: 64rem\) \{\s*\.workspace \{\s*grid-template-columns: 15rem minmax\(0, 1fr\) 21rem;/,
  );
});

it("reserves no more than one line for the idle AI status area", () => {
  const slot = styles.match(/\.busy-slot\s*\{[^}]*min-height:\s*([\d.]+)rem/);
  expect(slot).not.toBeNull();
  expect(Number(slot?.[1])).toBeLessThanOrEqual(1.5);
});

it("works from the keyboard: open the sample, move to a section, summarise it, ask a question", async () => {
  const reader = makeReader();
  render(<App reader={reader} />);

  await activate(screen.getByRole("button", { name: "Try the sample book" }));
  expect(status()).toMatch(/Opened the sample book/);
  const toc = screen.getByRole("navigation", { name: "Contents" });
  const sections = within(toc).getAllByRole("button");
  expect(sections.length).toBeGreaterThan(1);
  expect(sections[0].getAttribute("aria-current")).toBe("true");

  await activate(sections[1]);
  expect(sections[1].getAttribute("aria-current")).toBe("true");
  const sectionText = screen.getByTestId("section-text").textContent ?? "";
  expect(sectionText.length).toBeGreaterThan(100);

  await activate(
    screen.getByRole("button", { name: "Summarise this section" }),
  );
  expect(reader.summariseSection).toHaveBeenCalledTimes(1);
  const summary = screen.getByTestId("section-summary");
  expect(summary.textContent).toContain("Alice falls.");
  expect(within(summary).getByTestId("source-badge").textContent).toBe(
    "On device",
  );
  expect(status()).toBe("Section summary ready (On device).");

  const question = screen.getByLabelText("Ask about this section");
  question.focus();
  fireEvent.change(question, { target: { value: "Where does she fall?" } });
  await act(async () => {
    fireEvent.submit(question.closest("form") as HTMLFormElement);
  });
  expect(reader.askSection).toHaveBeenCalledWith(
    expect.any(String),
    "Where does she fall?",
    { signal: expect.any(AbortSignal) },
  );
  const answer = screen.getByTestId("answer");
  expect(answer.textContent).toContain("Into a rabbit hole.");
  expect(within(answer).getByTestId("source-badge").textContent).toBe("Cloud");
  expect(status()).toBe("Answer ready (Cloud).");
});

it("keeps the badge text equal to the source of every result", async () => {
  const reader = makeReader();
  reader.summariseSection = vi.fn(events("- Cloud fallback.", "cloud"));
  render(<App reader={reader} />);
  await activate(screen.getByRole("button", { name: "Try the sample book" }));

  await activate(
    screen.getByRole("button", { name: "Summarise this section" }),
  );
  await activate(
    screen.getByRole("button", { name: "Summarise whole chapter" }),
  );
  await activate(
    screen.getByRole("button", { name: "Send chapter to Google" }),
  );
  for (const id of ["section-summary", "chapter-summary"]) {
    const badge = within(screen.getByTestId(id)).getByTestId("source-badge");
    expect(badge.textContent).toBe("Cloud");
    expect(badge.getAttribute("data-source")).toBe("cloud");
  }
});

it("shows key points above the text and remembers the read-aloud speed", async () => {
  render(<App reader={makeReader()} />);
  await activate(screen.getByRole("button", { name: "Try the sample book" }));
  await activate(
    screen.getByRole("button", { name: "Summarise this section" }),
  );

  fireEvent.click(screen.getByLabelText("Key points first"));
  expect(
    screen.getByRole("complementary", { name: "Key points" }),
  ).toBeTruthy();

  cleanup();
  vi.stubGlobal("speechSynthesis", {
    speak: vi.fn(),
    cancel: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  });
  render(<App reader={makeReader()} />);
  await activate(screen.getByRole("button", { name: "Try the sample book" }));
  fireEvent.change(screen.getByLabelText(/speed/i), {
    target: { value: "2" },
  });
  expect(window.localStorage.getItem("reader.rate")).toBe("2");
  cleanup();
  render(<App reader={makeReader()} />);
  await activate(screen.getByRole("button", { name: "Try the sample book" }));
  expect((screen.getByLabelText(/speed/i) as HTMLInputElement).value).toBe("2");
});

it("saves the chosen words per minute and uses it for reading time", async () => {
  render(<App reader={makeReader()} />);
  await activate(screen.getByRole("button", { name: "Try the sample book" }));
  expect(screen.getByTestId("reading-time").textContent).toMatch(/250 words/);
  fireEvent.change(screen.getByLabelText("Words per minute"), {
    target: { value: "400" },
  });
  expect(screen.getByTestId("reading-time").textContent).toMatch(/400 words/);
  expect(window.localStorage.getItem("reader.wpm")).toBe("400");
});

function chosen(name: string) {
  const input = screen.getByTestId("file-input") as HTMLInputElement;
  fireEvent.change(input, {
    target: { files: [new File(["x"], name)] },
  });
}

it("opens a chosen file and reports it politely", async () => {
  const book: Book = {
    title: "Tiny",
    chapters: [{ title: "One", sections: [{ id: "a", text: "Hello there." }] }],
  };
  const openFile = vi.fn(async () => book);
  render(<App reader={makeReader()} openFile={openFile} />);
  await act(async () => chosen("tiny.txt"));
  expect(openFile).toHaveBeenCalledTimes(1);
  expect(status()).toBe("Opened Tiny. Nothing was sent.");
  expect(screen.getByTestId("section-text").textContent).toBe("Hello there.");
});

it("shows reading times in Contents and updates them with wpm", async () => {
  const text = Array.from({ length: 1000 }, () => "word").join(" ");
  const book: Book = {
    title: "Timed",
    chapters: [{ title: "One", sections: [{ id: "s1", text }] }],
  };
  render(<App reader={makeReader()} openFile={async () => book} />);
  await act(async () => chosen("timed.txt"));
  const toc = screen.getByRole("navigation", { name: "Contents" });
  expect(within(toc).getByRole("button").textContent).toContain("4 min");
  fireEvent.change(screen.getByLabelText("Words per minute"), {
    target: { value: "500" },
  });
  expect(within(toc).getByRole("button").textContent).toContain("2 min");
});

it.each([
  ["UnsupportedFile", "This file type is not supported"],
  ["NoTextLayer", "This PDF has no readable text"],
  ["InvalidPdf", "This PDF could not be read"],
])("shows a card with Retry for %s", async (name, title) => {
  const error = Object.assign(new Error("Details here."), { name });
  const openFile = vi.fn(async (): Promise<Book> => {
    throw error;
  });
  render(<App reader={makeReader()} openFile={openFile} />);
  await act(async () => chosen("scan.pdf"));
  const card = screen.getByTestId("problem-card");
  expect(card.textContent).toContain(title);
  expect(status()).toContain(title);

  await activate(within(card).getByRole("button", { name: "Retry" }));
  expect(openFile).toHaveBeenCalledTimes(2);
});

it("does not carry AI answers or chapter summaries from one book to the next", async () => {
  const book = (title: string, text: string): Book => ({
    title,
    chapters: [{ title: "One", sections: [{ id: "chapter-1-s1", text }] }],
  });
  const books = [
    book("First", "The first book describes a red planet."),
    book("Second", "The second book describes a blue ocean."),
  ];
  let opened = 0;
  render(
    <App
      reader={makeReader()}
      openFile={async () => books[opened++] as Book}
    />,
  );
  const input = screen.getByTestId("file-input") as HTMLInputElement;
  const open = async () => {
    await act(async () => {
      fireEvent.change(input, {
        target: { files: [new File(["x"], "b.txt", { type: "text/plain" })] },
      });
    });
  };

  await open();
  fireEvent.change(screen.getByLabelText("Ask about this section"), {
    target: { value: "What does this book describe?" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  });
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise whole part" }),
    );
  });
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Send part to Google" }),
    );
  });
  expect(screen.getByTestId("answer")).toBeTruthy();
  expect(screen.getByTestId("chapter-summary")).toBeTruthy();

  await open();
  expect(screen.getByText(/second book describes/)).toBeTruthy();
  expect(screen.queryByTestId("answer")).toBeNull();
  expect(screen.queryByTestId("chapter-summary")).toBeNull();
});

it("drops a section summary that finishes after another book was opened", async () => {
  const book = (title: string, text: string): Book => ({
    title,
    chapters: [{ title: "One", sections: [{ id: "chapter-1-s1", text }] }],
  });
  const books = [book("First", "Red planet."), book("Second", "Blue ocean.")];
  let finish: () => void = () => undefined;
  const reader = makeReader();
  reader.summariseSection = vi.fn(async function* () {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    yield "- Red planet.";
    yield { source: "on-device" as const };
  });
  let opened = 0;
  render(
    <App reader={reader} openFile={async () => books[opened++] as Book} />,
  );
  const input = screen.getByTestId("file-input") as HTMLInputElement;
  const open = async () => {
    await act(async () => {
      fireEvent.change(input, {
        target: { files: [new File(["x"], "b.txt", { type: "text/plain" })] },
      });
    });
  };

  await open();
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise this section" }),
    );
  });
  await open();
  expect(screen.getByText(/Blue ocean/)).toBeTruthy();
  await act(async () => {
    finish();
  });
  expect(screen.queryByTestId("section-summary")).toBeNull();
  expect(screen.queryByText(/Red planet/)).toBeNull();
  expect(status()).not.toMatch(/ready/);
});

it("drops a request that finishes after the reader moves to another section", async () => {
  const book: Book = {
    title: "One book",
    chapters: [
      {
        title: "One",
        sections: [
          { id: "s1", text: "First section about a red planet." },
          { id: "s2", text: "Second section about a blue ocean." },
        ],
      },
    ],
  };
  let release: () => void = () => undefined;
  const reader = makeReader();
  reader.summariseSection = vi.fn(async function* () {
    yield "- Red";
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    yield " planet.";
    yield { source: "on-device" as const };
  });
  render(<App reader={reader} openFile={async () => book} />);
  await act(async () => {
    fireEvent.change(screen.getByTestId("file-input"), {
      target: { files: [new File(["x"], "b.txt", { type: "text/plain" })] },
    });
  });

  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise this section" }),
    );
  });
  expect(screen.getByTestId("partial").textContent).toContain("Red");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Next section" }));
  });
  expect(screen.getByText(/blue ocean/)).toBeTruthy();
  expect(screen.queryByTestId("partial")).toBeNull();
  expect(screen.queryByText(/elapsed/)).toBeNull();
  expect(
    (
      screen.getByRole("button", {
        name: "Summarise this section",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);

  await act(async () => {
    release();
  });
  expect(screen.queryByTestId("section-summary")).toBeNull();
  expect(status()).not.toMatch(/ready/);
});

it("keeps each chapter summary in all its sections without another cloud call", async () => {
  const book: Book = {
    title: "Test book",
    chapters: [
      {
        title: "One",
        sections: [
          { id: "s1", text: "Red planet." },
          { id: "s2", text: "Blue ocean." },
          { id: "s3", text: "Green forest." },
        ],
      },
      { title: "Two", sections: [{ id: "s4", text: "Silver moon." }] },
    ],
  };
  const reader = makeReader();
  reader.summariseChapter = vi
    .fn()
    .mockImplementationOnce(events("- First chapter.", "cloud"))
    .mockImplementationOnce(events("- Second chapter.", "cloud"));
  render(<App reader={reader} openFile={async () => book} />);
  await act(async () => chosen("book.txt"));

  const summarise = async () => {
    await activate(
      screen.getByRole("button", { name: "Summarise whole part" }),
    );
    await activate(screen.getByRole("button", { name: "Send part to Google" }));
  };
  await summarise();
  expect(reader.summariseChapter).toHaveBeenCalledWith(
    "Red planet.\n\nBlue ocean.\n\nGreen forest.",
    { signal: expect.any(AbortSignal) },
  );
  for (let section = 0; section < 3; section++) {
    expect(screen.getByTestId("chapter-summary").textContent).toContain(
      "First chapter.",
    );
    expect(reader.summariseChapter).toHaveBeenCalledTimes(1);
    await activate(screen.getByRole("button", { name: "Next section" }));
  }
  expect(screen.queryByTestId("chapter-summary")).toBeNull();
  await summarise();
  expect(screen.getByTestId("chapter-summary").textContent).toContain(
    "Second chapter.",
  );
  for (let section = 0; section < 3; section++) {
    await activate(screen.getByRole("button", { name: "Previous section" }));
    expect(screen.getByTestId("chapter-summary").textContent).toContain(
      "First chapter.",
    );
  }
  expect(reader.summariseChapter).toHaveBeenCalledTimes(2);
});

it.each(["section", "chapter", "answer"] as const)(
  "aborts a pending %s request on navigation and drops late results",
  async (kind) => {
    const book: Book = {
      title: "Test book",
      chapters: [
        {
          title: "One",
          sections: [
            { id: "s1", text: "Red planet." },
            { id: "s2", text: "Blue ocean." },
          ],
        },
      ],
    };
    let release: () => void = () => undefined;
    const pending = vi.fn(async function* () {
      yield "Partial result";
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      yield "Late result";
      yield { source: "cloud" as const };
    });
    const reader = makeReader();
    if (kind === "section") reader.summariseSection = pending;
    else if (kind === "chapter") reader.summariseChapter = pending;
    else reader.askSection = pending;
    render(<App reader={reader} openFile={async () => book} />);
    await act(async () => chosen("book.txt"));

    if (kind === "answer") {
      fireEvent.change(screen.getByLabelText("Ask about this section"), {
        target: { value: "What happens?" },
      });
      await activate(screen.getByRole("button", { name: "Ask" }));
    } else {
      await activate(
        screen.getByRole("button", {
          name:
            kind === "chapter"
              ? "Summarise whole part"
              : "Summarise this section",
        }),
      );
      if (kind === "chapter") {
        await activate(
          screen.getByRole("button", { name: "Send part to Google" }),
        );
      }
    }
    // Each method receives its request options as the final argument.
    const method =
      kind === "answer"
        ? "askSection"
        : kind === "chapter"
          ? "summariseChapter"
          : "summariseSection";
    const args: unknown[] = vi.mocked(reader[method]).mock.calls[0];
    const signal = (args.at(-1) as { signal: AbortSignal }).signal;
    expect(signal.aborted).toBe(false);
    expect(screen.getByTestId("partial").textContent).toBe("Partial result");

    await activate(screen.getByRole("button", { name: "Next section" }));
    expect(signal.aborted).toBe(true);
    await act(async () => release());
    expect(screen.queryByTestId("partial")).toBeNull();
    expect(screen.queryByTestId("section-summary")).toBeNull();
    expect(screen.queryByTestId("chapter-summary")).toBeNull();
    expect(screen.queryByTestId("answer")).toBeNull();
    expect(screen.queryByTestId("problem-card")).toBeNull();
    expect(status()).not.toMatch(/ready/);
    await activate(screen.getByRole("button", { name: "Previous section" }));
    expect(screen.queryByTestId("chapter-summary")).toBeNull();
  },
);

// Saved reading: a reload is a fresh <App> over the same store.
const twoSections: Book = {
  title: "Saved",
  chapters: [
    {
      title: "One",
      sections: [
        { id: "chapter-1-s1", text: "First part of the saved book." },
        { id: "chapter-1-s2", text: "Second part of the saved book." },
      ],
    },
  ],
};

async function openTwoSections(store: BookStore, book: Book = twoSections) {
  const view = render(
    <App reader={makeReader()} store={store} openFile={async () => book} />,
  );
  await act(async () => {
    fireEvent.change(screen.getByTestId("file-input"), {
      target: { files: [new File(["x"], "b.txt", { type: "text/plain" })] },
    });
  });
  return view;
}

it("reopens the last book at the same section with its results and original badges", async () => {
  const store = createMemoryStore();
  const first = await openTwoSections(store);
  await activate(screen.getByRole("button", { name: "Next section" }));
  await activate(
    screen.getByRole("button", { name: "Summarise this section" }),
  ); // On device
  fireEvent.change(screen.getByLabelText("Ask about this section"), {
    target: { value: "Where?" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  }); // Cloud
  first.unmount();

  await act(async () => {
    render(<App reader={makeReader()} store={store} />);
  });
  expect(status()).toMatch(/Reopened Saved where you left off/);
  expect(screen.getByTestId("section-text").textContent).toBe(
    "Second part of the saved book.",
  );
  const summary = screen.getByTestId("section-summary");
  expect(within(summary).getByTestId("source-badge").textContent).toBe(
    "On device",
  );
  const answer = screen.getByTestId("answer");
  expect(answer.textContent).toContain("Where?");
  expect(within(answer).getByTestId("source-badge").textContent).toBe("Cloud");
  expect(screen.queryByRole("note")).toBeNull();
});

it("never shows another book's saved results", async () => {
  const store = createMemoryStore();
  const first = await openTwoSections(store);
  await activate(
    screen.getByRole("button", { name: "Summarise this section" }),
  );
  first.unmount();

  await openTwoSections(store, {
    title: "Other",
    chapters: [
      {
        title: "One",
        // Same section ids as the first book, different text.
        sections: [{ id: "chapter-1-s1", text: "A different book entirely." }],
      },
    ],
  });
  expect(screen.getByTestId("section-text").textContent).toBe(
    "A different book entirely.",
  );
  expect(screen.queryByTestId("section-summary")).toBeNull();
});

it("does not count restored results as sent in this visit, and keeps the log across books", async () => {
  const store = createMemoryStore();
  const first = await openTwoSections(store);
  await activate(
    screen.getByRole("button", { name: "Summarise this section" }),
  ); // On device
  expect(screen.getByTestId("run-log-privacy").textContent).toContain(
    "Nothing was sent to Google",
  );
  first.unmount();

  await act(async () => {
    render(<App reader={makeReader()} store={store} />);
  });
  expect(screen.getByTestId("section-summary")).toBeTruthy();
  expect(screen.getByTestId("run-log-privacy").textContent).toContain(
    "Nothing has been sent",
  );
  expect(
    screen.queryByRole("listitem", { name: /Section summary/ }),
  ).toBeNull();
});

it("a failed on-device section request is reported as not sent", async () => {
  const reader: ReaderApi = {
    ...makeReader(),
    summariseSection: () =>
      (async function* () {
        yield "- partial";
        throw new Error("stream broke");
      })(),
  };
  render(
    <App
      reader={reader}
      store={createMemoryStore()}
      openFile={async () => twoSections}
    />,
  );
  await act(async () => {
    fireEvent.change(screen.getByTestId("file-input"), {
      target: { files: [new File(["x"], "b.txt", { type: "text/plain" })] },
    });
  });
  await activate(
    screen.getByRole("button", { name: "Summarise this section" }),
  );
  const line = screen.getByTestId("run-log-privacy").textContent;
  // Default section requests run on-device only, so a failure never reached Google.
  expect(line).toContain("Nothing was sent to Google");
  expect(line).not.toContain("may have been sent");
});

it("logs a cloud answer with its characters and keeps it when another book opens", async () => {
  const store = createMemoryStore();
  await openTwoSections(store);
  fireEvent.change(screen.getByLabelText("Ask about this section"), {
    target: { value: "Where?" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  });
  const expected = `${"First part of the saved book.".length + "Where?".length}`;
  expect(screen.getByTestId("run-log-privacy").textContent).toContain(
    `sending ${expected} characters`,
  );
  await act(async () => {
    fireEvent.change(screen.getByTestId("file-input"), {
      target: { files: [new File(["x"], "c.txt", { type: "text/plain" })] },
    });
  });
  expect(screen.getByTestId("run-log-privacy").textContent).toContain(
    `sending ${expected} characters`,
  );
});

it("forgets the book, its position and its results", async () => {
  const store = createMemoryStore();
  const first = await openTwoSections(store);
  await activate(
    screen.getByRole("button", { name: "Summarise this section" }),
  );
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Forget this document" }),
    );
  });
  expect(status()).toMatch(/Forgot this document/);
  expect(screen.queryByTestId("section-text")).toBeNull();
  expect(await store.loadLast()).toBeNull();
  first.unmount();

  await act(async () => {
    render(<App reader={makeReader()} store={store} />);
  });
  expect(screen.queryByTestId("section-text")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Forget this document" }),
  ).toBeNull();
  // Opening the same book again starts clean.
  cleanup();
  await openTwoSections(store);
  expect(screen.queryByTestId("section-summary")).toBeNull();
});

it("keeps working and says once that nothing can be saved when storage fails", async () => {
  const failing = () => Promise.reject(new Error("full"));
  const store: BookStore = {
    loadLast: failing,
    loadState: failing,
    saveBook: failing,
    saveState: failing,
    forget: failing,
  };
  await openTwoSections(store);
  await activate(screen.getByRole("button", { name: "Next section" }));
  await activate(
    screen.getByRole("button", { name: "Summarise this section" }),
  );
  expect(screen.getByTestId("section-summary")).toBeTruthy();
  expect(screen.getAllByRole("note")).toHaveLength(1);
  expect(screen.getByRole("note").textContent).toMatch(
    /would not save your place/,
  );
});

it("Catch me up recaps saved summaries without any AI request, and summarises the current section through the helper", async () => {
  const reader = makeReader();
  render(<App reader={reader} store={createMemoryStore()} />);
  await activate(screen.getByRole("button", { name: "Try the sample book" }));

  const toc = screen.getByRole("navigation", { name: "Contents" });
  const sections = within(toc).getAllByRole("button");
  await activate(
    screen.getByRole("button", { name: "Summarise this section" }),
  );
  expect(reader.summariseSection).toHaveBeenCalledTimes(1);

  await activate(sections[1]);
  await activate(screen.getByRole("button", { name: "Catch me up" }));
  const recap = screen.getByRole("region", { name: "Catch me up" });
  const items = Array.from(
    within(recap).getByRole("list", { name: "Summaries so far" }).children,
  ) as HTMLElement[];
  expect(items).toHaveLength(2);
  expect(
    within(items[0]).getByTestId("source-badge").getAttribute("data-source"),
  ).toBe("on-device");
  expect(within(items[1]).getByText("Not summarised yet")).toBeTruthy();
  // Opening the recap sent nothing.
  expect(reader.summariseSection).toHaveBeenCalledTimes(1);
  expect(reader.askSection).not.toHaveBeenCalled();
  expect(reader.summariseChapter).not.toHaveBeenCalled();

  await activate(
    within(recap).getByRole("button", { name: "Summarise sections so far" }),
  );
  await waitFor(() =>
    expect(within(recap).queryByText("Not summarised yet")).toBeNull(),
  );
  // Only the one missing section was summarised; the saved one was kept.
  expect(reader.summariseSection).toHaveBeenCalledTimes(2);
  expect(
    within(recap)
      .getAllByTestId("source-badge")
      .map((b) => b.getAttribute("data-source")),
  ).toEqual(["on-device", "on-device"]);
  const log = screen.getByRole("region", { name: "Where it ran" });
  expect(within(log).getAllByText("Section summary")).toHaveLength(2);
});

it("offers the tour once on a first visit and not again after Skip", () => {
  window.localStorage.clear();
  const first = render(
    <App reader={makeReader()} store={createMemoryStore()} />,
  );
  const dialog = screen.getByRole("dialog", { name: "Take a 30-second tour?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Skip" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  first.unmount();
  render(<App reader={makeReader()} store={createMemoryStore()} />);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("replays the tour from the header and returns focus to the Tour button", () => {
  render(<App reader={makeReader()} store={createMemoryStore()} />);
  const opener = screen.getByRole("button", { name: "Tour" });
  opener.focus();
  fireEvent.click(opener);
  expect(screen.getByRole("dialog").textContent).toContain(
    "Open a document or try a sample",
  );
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

const NANO_ENTITIES = JSON.stringify({
  entities: [
    { text: "Alice Example", type: "PERSON" },
    { text: "Bob Sample", type: "PERSON" },
  ],
});

function stubNano() {
  return {
    availability: async () => "available",
    create: async () => ({
      prompt: async () => NANO_ENTITIES,
      destroy: () => undefined,
    }),
  };
}

const ANON_BOOK: Book = {
  title: "Synthetic Notes",
  chapters: [
    {
      title: "First",
      sections: [
        { id: "s1", text: "Alice Example wrote to alice@example.test." },
        { id: "s2", text: "Later Alice Example thanked Bob Sample." },
      ],
    },
  ],
};

async function openAnonBook(reader = makeReader()) {
  render(
    <App
      reader={reader}
      languageModel={stubNano()}
      store={createMemoryStore()}
      openFile={async () => ANON_BOOK}
    />,
  );
  await act(async () => {
    fireEvent.change(screen.getByTestId("file-input"), {
      target: {
        files: [new File(["x"], "notes.txt", { type: "text/plain" })],
      },
    });
  });
  await screen.findByTestId("section-text");
  return reader;
}

function sectionText() {
  return screen.getByTestId("section-text").textContent;
}

function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

it("has no separate anonymiser view or entry point any more", async () => {
  await openAnonBook();
  expect(screen.queryByRole("button", { name: "Anonymise a text" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Try the anonymiser" }),
  ).toBeNull();
  expect(screen.queryByLabelText("Text to anonymise")).toBeNull();
  expect(
    screen.getByRole("checkbox", { name: "Show anonymised" }),
  ).toBeTruthy();
});

it("anonymises this section from the AI panel and logs it on device with 0 characters sent", async () => {
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  const reader = await openAnonBook();
  const panel = screen.getByRole("region", { name: "AI helper" });
  await activate(
    within(panel).getByRole("button", { name: "Anonymise this section" }),
  );
  const result = await within(panel).findByTestId("masked-result");
  expect(
    (within(result).getByLabelText("Masked text") as HTMLTextAreaElement).value,
  ).toBe("[PERSON_1] wrote to [EMAIL_1].");
  expect(within(result).getByTestId("source-badge").textContent).toBe(
    "On device",
  );
  expect(result.textContent).toContain("People: 1");
  expect(result.textContent).toContain("Emails: 1");
  const log = screen.getByRole("region", { name: "Where it ran" });
  expect(log.textContent).toContain("Anonymise section");
  expect(within(log).getByTestId("run-detail").textContent).not.toMatch(
    /characters sent/,
  );
  expect(within(log).getByTestId("run-log-privacy").textContent).toBe(
    "Nothing was sent to Google in this visit.",
  );
  expect(log.textContent).not.toContain("Alice");
  expect(reader.summariseSection).not.toHaveBeenCalled();
  expect(reader.askSection).not.toHaveBeenCalled();
  expect(reader.summariseChapter).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("Show anonymised masks each section as you move, with the same masks", async () => {
  await openAnonBook();
  expect(sectionText()).toContain("Alice Example wrote");
  await activate(screen.getByRole("checkbox", { name: "Show anonymised" }));
  await waitFor(() =>
    expect(sectionText()).toBe("[PERSON_1] wrote to [EMAIL_1]."),
  );
  await activate(screen.getByRole("button", { name: "Next section" }));
  await waitFor(() =>
    expect(sectionText()).toBe("Later [PERSON_1] thanked [PERSON_2]."),
  );
  await activate(screen.getByRole("button", { name: "Previous section" }));
  await waitFor(() =>
    expect(sectionText()).toBe("[PERSON_1] wrote to [EMAIL_1]."),
  );
  await activate(screen.getByRole("checkbox", { name: "Show anonymised" }));
  expect(sectionText()).toContain("Alice Example wrote");
});

it("downloads the whole document anonymised as a .txt, on device", async () => {
  const saved: Blob[] = [];
  vi.stubGlobal("URL", {
    createObjectURL: (blob: Blob) => {
      saved.push(blob);
      return "blob:test";
    },
    revokeObjectURL: () => undefined,
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
    () => undefined,
  );
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  const reader = await openAnonBook();
  await activate(
    screen.getByRole("button", { name: "Download anonymised text" }),
  );
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(await blobText(saved[0])).toBe(
    "Synthetic Notes\n\n\nFirst\n\n[PERSON_1] wrote to [EMAIL_1].\n\nLater [PERSON_1] thanked [PERSON_2].",
  );
  const log = screen.getByRole("region", { name: "Where it ran" });
  expect(log.textContent).toContain("Anonymise document");
  expect(within(log).getByTestId("run-log-privacy").textContent).toBe(
    "Nothing was sent to Google in this visit.",
  );
  expect(reader.summariseChapter).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("uses neutral wording and generic prompts for a document the reader opened", async () => {
  const contract: Book = {
    title: "Service contract",
    chapters: [
      {
        title: "Document",
        sections: [{ id: "c-1", text: "The supplier delivers the service." }],
      },
    ],
  };
  await openTwoSections(createMemoryStore(), contract);
  // The button that opens the sample novel is the one place that may still say book.
  const page = (document.body.textContent ?? "").replace(
    "Try the sample book",
    "",
  );
  expect(page.toLowerCase()).not.toMatch(/(^|[^a-z])(book|chapter)/);
  expect(page).not.toContain("Alice");
  expect(
    screen.getByRole("button", { name: "Forget this document" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("region", { name: "Chat with your document" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Summarise whole part" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", {
      name: "Ask the chat: Summarise this section",
    }),
  ).toBeTruthy();
  expect(
    screen.getByLabelText("Message").getAttribute("placeholder"),
  ).not.toMatch(/Alice/);
});

it("shows the sample-book prompts only while the sample book is open", async () => {
  render(<App reader={makeReader()} store={createMemoryStore()} />);
  expect(screen.queryByText("Go to where Alice shrinks")).toBeNull();
  await activate(screen.getByRole("button", { name: "Try the sample book" }));
  expect(screen.getByText("Go to where Alice shrinks")).toBeTruthy();
});
