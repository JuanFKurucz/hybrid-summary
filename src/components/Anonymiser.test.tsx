import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DocumentAnonymiser } from "../anonymise/anonymise";
import type { Book } from "../book/book";
import { Anonymiser } from "./Anonymiser";
import type { PromptApiLanguageModel } from "./ModelStatus";

const BOOK: Book = {
  title: "Notes of Alice Example",
  chapters: [
    {
      title: "One",
      sections: [
        { id: "a", text: "Alice Example wrote to alice@example.test." },
        { id: "b", text: "Later Alice Example met Bob Sample." },
      ],
    },
    { title: "Two", sections: [{ id: "c", text: "Bob Sample called back." }] },
  ],
};

const ENTITIES = [
  { text: "Alice Example", type: "PERSON" },
  { text: "Bob Sample", type: "PERSON" },
];

function nano(
  answer: () => Promise<string> = async () =>
    JSON.stringify({ entities: ENTITIES }),
  availability = "available",
): PromptApiLanguageModel {
  return {
    availability: async () => availability,
    create: async () => ({ prompt: answer, destroy: () => undefined }),
  };
}

let saved: Blob[] = [];
let names: string[] = [];

beforeEach(() => {
  saved = [];
  names = [];
  vi.stubGlobal("URL", {
    createObjectURL: (blob: Blob) => {
      saved.push(blob);
      return "blob:test";
    },
    revokeObjectURL: () => undefined,
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    names.push(this.download);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup(languageModel: PromptApiLanguageModel = nano()) {
  const onRun = vi.fn();
  const announce = vi.fn();
  const onShow = vi.fn();
  render(
    <Anonymiser
      book={BOOK}
      languageModel={languageModel}
      session={new DocumentAnonymiser(languageModel)}
      showAnonymised={false}
      onShowAnonymisedChange={onShow}
      onRun={onRun}
      announce={announce}
    />,
  );
  return { onRun, announce, onShow };
}

function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

async function press(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

it("has a labelled Show anonymised toggle that reports the change", () => {
  const { onShow } = setup();
  const toggle = screen.getByRole("checkbox", { name: "Show anonymised" });
  fireEvent.click(toggle);
  expect(onShow).toHaveBeenCalledWith(true);
});

it("masks the whole document with one set of masks and downloads a .txt", async () => {
  const { onRun } = setup();
  await press("Download anonymised text");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(names).toEqual(["anonymised.txt"]);
  expect(saved[0].type).toContain("text/plain");
  const text = await blobText(saved[0]);
  expect(text).toBe(
    "Notes of [PERSON_1]\n\n\nOne\n\n[PERSON_1] wrote to [EMAIL_1].\n\nLater [PERSON_1] met [PERSON_2].\n\n\nTwo\n\n[PERSON_2] called back.",
  );
  expect(text).not.toContain("Example");
  expect(onRun).toHaveBeenCalledTimes(1);
  expect(onRun.mock.calls[0][0]).toMatchObject({
    kind: "Anonymise document",
    source: "on-device",
    sentChars: 0,
    maybeChars: 0,
    outcome: "done",
  });
});

it("masks a name in the title and earlier sections even when Nano first finds it later", async () => {
  // Calls 1-3 (book title, chapter title, section a) find nothing; call 4 finds Alice.
  let calls = 0;
  const late = nano(async () => {
    calls += 1;
    return JSON.stringify({
      entities: calls >= 4 ? [{ text: "Alice Example", type: "PERSON" }] : [],
    });
  });
  setup(late);
  await press("Download anonymised text");
  await waitFor(() => expect(saved).toHaveLength(1));
  const text = await blobText(saved[0]);
  expect(text).not.toContain("Alice Example");
  expect(text.startsWith("Notes of [PERSON_1]")).toBe(true);
  expect(text).toContain("[PERSON_1] wrote to [EMAIL_1].");
  // The second pass reuses the cache, so the model ran once per part only.
  expect(calls).toBe(6);
});

it("shows chapter progress with Cancel, and a cancelled run saves nothing", async () => {
  const gates: (() => void)[] = [];
  const slow = nano(
    () =>
      new Promise<string>((resolve) => {
        gates.push(() => resolve(JSON.stringify({ entities: [] })));
      }),
  );
  const { onRun } = setup(slow);
  await press("Download anonymised text");
  await waitFor(() => expect(gates).toHaveLength(1));
  const bar = screen.getByRole("progressbar", { name: "Anonymising progress" });
  expect(bar.getAttribute("aria-valuetext")).toBe("0 of 2 chapters");
  expect(
    screen.getByRole("button", { name: "Download anonymised text" }),
  ).toHaveProperty("disabled", true);
  await press("Cancel");
  await waitFor(() => expect(onRun).toHaveBeenCalledTimes(1));
  expect(onRun.mock.calls[0][0].outcome).toBe("cancelled");
  expect(saved).toHaveLength(0);
  expect(screen.queryByRole("progressbar")).toBeNull();
});

it("cancels a running download when another book replaces this one", async () => {
  const slow = nano(() => new Promise<string>(() => undefined));
  const onRun = vi.fn();
  const props = {
    book: BOOK,
    showAnonymised: false,
    onShowAnonymisedChange: vi.fn(),
    onRun,
    announce: vi.fn(),
  };
  const { rerender } = render(
    <Anonymiser {...props} session={new DocumentAnonymiser(slow)} />,
  );
  await press("Download anonymised text");
  await waitFor(() => expect(screen.getByRole("progressbar")).toBeTruthy());
  rerender(<Anonymiser {...props} session={new DocumentAnonymiser(slow)} />);
  await waitFor(() => expect(onRun).toHaveBeenCalledTimes(1));
  expect(onRun.mock.calls[0][0].outcome).toBe("cancelled");
  expect(saved).toHaveLength(0);
});

it("warns before the run that names, companies and addresses are not masked, and drops the [PERSON_1] promise", async () => {
  setup(nano(undefined, "unavailable"));
  const warning = await screen.findByTestId("pattern-only-warning");
  expect(warning.textContent).toMatch(/only patterns/);
  expect(warning.textContent).toMatch(/Names, companies and addresses/);
  expect(document.body.textContent).not.toContain("[PERSON_1]");
});

it("keeps the [PERSON_1] promise when the model is available", async () => {
  setup();
  await waitFor(() =>
    expect(document.body.textContent).toContain("[PERSON_1]"),
  );
  expect(screen.queryByTestId("pattern-only-warning")).toBeNull();
});

it("asks for confirmation before a pattern-only download, and can back out", async () => {
  setup(nano(undefined, "unavailable"));
  await screen.findByTestId("pattern-only-warning");
  await press("Download anonymised text");
  expect(saved).toHaveLength(0);
  await press("Do not download");
  expect(saved).toHaveLength(0);
  await press("Download anonymised text");
  await press("Download with pattern masking only");
  await waitFor(() => expect(saved).toHaveLength(1));
});

it("falls back to patterns only and says so in the announcement", async () => {
  const { announce } = setup(nano(undefined, "unavailable"));
  await screen.findByTestId("pattern-only-warning");
  await press("Download anonymised text");
  await press("Download with pattern masking only");
  await waitFor(() => expect(saved).toHaveLength(1));
  const text = await blobText(saved[0]);
  expect(text).toContain("[EMAIL_1]");
  expect(text).toContain("Alice Example");
  expect(screen.getByTestId("download-note").textContent).toMatch(
    /pattern masking only/,
  );
  expect(announce).toHaveBeenCalledWith(
    expect.stringContaining("pattern masking only"),
  );
});

it("never uses the network", async () => {
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  setup();
  await press("Download anonymised text");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(fetchSpy).not.toHaveBeenCalled();
});
