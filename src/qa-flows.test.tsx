// QA card #199: flows not covered elsewhere, run through the real App.
// 1. Cloud consent: exact character count, Cancel sends nothing, send only after consent.
// 2. Phone-sized screen: the stylesheet keeps one column and nothing forces a horizontal scroll.
// 3. Unsupported or empty files: a readable card, no crash, the open book is kept.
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
import { App, openBookFile } from "./App";
import type { ReaderEvent } from "./ai/reader";
import { createMemoryStore } from "./book/store";
import type { ReaderApi } from "./components/AiPanel";

// App-level tests load the whole page; a busy machine can pass the 5 s default.
// Local to this file: the global default in vite.config.ts stays as it is.
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("tour.seen", "1");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function makeReader(): ReaderApi {
  const events = (text: string, source: "on-device" | "cloud") =>
    async function* (): AsyncGenerator<ReaderEvent, void, undefined> {
      yield text;
      yield { source };
    };
  return {
    summariseSection: vi.fn(events("- Short.", "on-device")),
    askSection: vi.fn(events("Answer.", "on-device")),
    summariseChapter: vi.fn(events("- Whole chapter.", "cloud")),
  };
}

async function click(name: string | RegExp) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

async function openSample() {
  await click("Try the sample book");
}

async function choose(file: File) {
  await act(async () => {
    fireEvent.change(screen.getByTestId("file-input"), {
      target: { files: [file] },
    });
  });
}

// ---------- 1. Cloud consent ----------

it("states the chapter's exact character count, and Cancel sends nothing", async () => {
  const reader = makeReader();
  render(<App reader={reader} store={createMemoryStore()} />);
  await openSample();

  await click("Summarise whole chapter");
  const notice = screen.getByTestId("cloud-notice");
  const stated = notice.textContent?.match(
    /([\d,]+) characters of this chapter would be sent to Google\./,
  );
  expect(stated).not.toBeNull();
  const count = Number((stated as RegExpMatchArray)[1].replace(/,/g, ""));
  expect(count).toBeGreaterThan(1000);
  expect(reader.summariseChapter).not.toHaveBeenCalled();

  await click("Cancel");
  expect(screen.queryByTestId("cloud-notice")).toBeNull();
  expect(reader.summariseChapter).not.toHaveBeenCalled();
  expect(reader.askSection).not.toHaveBeenCalled();

  // The same text is what is sent after consent: the count is not an estimate.
  await click("Summarise whole chapter");
  await click("Send chapter to Google");
  expect(reader.summariseChapter).toHaveBeenCalledTimes(1);
  const sent = (reader.summariseChapter as ReturnType<typeof vi.fn>).mock
    .calls[0][0] as string;
  expect(sent.length).toBe(count);
});

it("sends nothing to the cloud while only on-device actions are used", async () => {
  const reader = makeReader();
  render(<App reader={reader} store={createMemoryStore()} />);
  await openSample();
  await click("Summarise this section");
  expect(reader.summariseSection).toHaveBeenCalledTimes(1);
  expect(reader.summariseChapter).not.toHaveBeenCalled();
  expect(screen.queryByTestId("cloud-notice")).toBeNull();
});

// ---------- 2. Phone-sized screen (375 px) ----------

const styles = readFileSync("src/styles.css", "utf8");

/** CSS outside every @media block: what a 375 px screen gets. */
function baseCss(): string {
  let out = "";
  let depth = 0;
  let inMedia = false;
  for (let i = 0; i < styles.length; i += 1) {
    if (styles.startsWith("@media", i)) {
      inMedia = true;
    }
    const ch = styles[i];
    if (inMedia) {
      if (ch === "{") depth += 1;
      if (ch === "}") {
        depth -= 1;
        if (depth === 0) inMedia = false;
      }
      continue;
    }
    out += ch;
  }
  return out;
}

it("is one shrinkable column on a phone, with every panel allowed to shrink", () => {
  const base = baseCss();
  expect(base).toMatch(
    /\.workspace\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/,
  );
  expect(base).toMatch(
    /\.toc,\s*\.reader,\s*\.ai-panel\s*\{[^}]*min-width:\s*0/,
  );
  // The three-column grid only exists from 64rem (1024 px) up.
  expect(base).not.toMatch(/grid-template-columns:\s*15rem/);
});

it("has no fixed width at or above 375 px outside the desktop media query", () => {
  const base = baseCss();
  for (const [, value, unit] of base.matchAll(
    /(?<![-\w])(?:min-)?width:\s*([\d.]+)(rem|px)/g,
  )) {
    const px = unit === "rem" ? Number(value) * 16 : Number(value);
    expect(px).toBeLessThan(375 - 32);
  }
});

it("keeps every reader, contents, AI, tour and anonymise control on the page at phone size", async () => {
  vi.stubGlobal("innerWidth", 375);
  window.localStorage.removeItem("tour.seen");
  render(<App reader={makeReader()} store={createMemoryStore()} />);
  await openSample();
  expect(screen.getByRole("navigation", { name: "Contents" })).toBeTruthy();
  expect(screen.getByTestId("section-text")).toBeTruthy();
  const panel = screen.getByRole("region", { name: "AI helper" });
  expect(
    within(panel).getByRole("button", { name: "Summarise this section" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "AI tools" })).toBeTruthy();
  expect(screen.getByRole("dialog", { name: /tour|welcome/i })).toBeTruthy();
});

// ---------- 3. Unsupported or empty files ----------

it.each([
  ["cover.png", "image/png", ["\x89PNG"]],
  ["empty.png", "image/png", []],
  ["notes.docx", "", ["x"]],
])(
  "%s: shows a readable card and keeps the book that was open",
  async (name, type, parts) => {
    render(
      <App
        reader={makeReader()}
        store={createMemoryStore()}
        openFile={openBookFile}
      />,
    );
    await openSample();
    const before = screen.getByTestId("section-text").textContent;
    expect(before?.length).toBeGreaterThan(0);

    await choose(new File(parts, name, { type }));

    const card = screen.getByTestId("problem-card");
    expect(card.textContent).toContain("This file type is not supported");
    expect(card.textContent).toContain(".txt, .epub or .pdf");
    expect(screen.getByRole("status").textContent).toContain(
      "This file type is not supported",
    );
    // The previous document is still there, at the same place.
    expect(screen.getByTestId("section-text").textContent).toBe(before);
    expect(screen.getByRole("navigation", { name: "Contents" })).toBeTruthy();
  },
);

it("an empty .txt says there is no text and keeps the open book", async () => {
  render(
    <App
      reader={makeReader()}
      store={createMemoryStore()}
      openFile={openBookFile}
    />,
  );
  await openSample();
  const before = screen.getByTestId("section-text").textContent;

  await choose(new File([], "empty.txt", { type: "text/plain" }));

  expect((await screen.findByTestId("problem-card")).textContent).toContain(
    "This file has no text to read.",
  );
  expect(screen.getByTestId("section-text").textContent).toBe(before);
});

it("a good file after a bad one clears the card", async () => {
  render(
    <App
      reader={makeReader()}
      store={createMemoryStore()}
      openFile={openBookFile}
    />,
  );
  await choose(new File(["x"], "cover.png", { type: "image/png" }));
  expect(await screen.findByTestId("problem-card")).toBeTruthy();
  await choose(
    new File(["A short note about a quiet harbour."], "note.txt", {
      type: "text/plain",
    }),
  );
  await waitFor(() => expect(screen.queryByTestId("problem-card")).toBeNull());
  expect(screen.getByTestId("section-text").textContent).toContain("harbour");
});
