import { EventType } from "@ag-ui/core";
import type { BaseEvent } from "@ag-ui/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentInput } from "../agui/agent";
import type { Book } from "../book/book";
import { BookChat, type ChatAgent } from "./BookChat";

afterEach(cleanup);

const book: Book = {
  title: "Test",
  chapters: [
    { title: "Chapter I", sections: [{ id: "a", text: "one" }] },
    {
      title: "Chapter II",
      sections: [
        { id: "b", text: "two" },
        { id: "c", text: "three" },
      ],
    },
  ],
} as unknown as Book;

type Ev = Record<string, unknown>;
const ev = (e: Ev) => e as unknown as BaseEvent;

function tool(id: string, name: string, args: unknown): BaseEvent[] {
  return [
    ev({ type: EventType.TOOL_CALL_START, toolCallId: id, toolCallName: name }),
    ev({
      type: EventType.TOOL_CALL_ARGS,
      toolCallId: id,
      delta: JSON.stringify(args),
    }),
    ev({ type: EventType.TOOL_CALL_END, toolCallId: id }),
  ];
}

function stub(
  script: (input: AgentInput) => AsyncGenerator<BaseEvent>,
): ChatAgent & { run: ReturnType<typeof vi.fn> } {
  return { run: vi.fn(script) };
}

function setup(agent: ChatAgent, onNavigate = vi.fn()) {
  render(
    <BookChat
      agent={agent}
      book={book}
      chapterIndex={0}
      sectionIndex={0}
      onNavigate={onNavigate}
    />,
  );
  return onNavigate;
}

async function send(text: string) {
  fireEvent.change(screen.getByLabelText("Message"), {
    target: { value: text },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  });
}

it("moves the reader on navigate_to, says so, and can undo", async () => {
  const agent = stub(async function* () {
    yield* tool("t1", "navigate_to", { chapter: 2, section: 1 });
  });
  const onNavigate = setup(agent);
  await send("go to the pool");
  await waitFor(() => expect(onNavigate).toHaveBeenCalledWith(1, 0));
  const note = screen.getByTestId("jump-note");
  expect(note.textContent).toMatch(/Jumped to Chapter II, section 1/);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  });
  expect(onNavigate).toHaveBeenLastCalledWith(0, 0);
  expect(screen.getByTestId("jump-note").textContent).toMatch(/Went back/);
});

it("ignores a navigate_to that is not in the book", async () => {
  const agent = stub(async function* () {
    yield* tool("t1", "navigate_to", { chapter: 9, section: 9 });
  });
  const onNavigate = setup(agent);
  await send("go");
  await waitFor(() => expect(agent.run).toHaveBeenCalled());
  expect(onNavigate).not.toHaveBeenCalled();
});

it("draws show_chart as an SVG with a table fallback", async () => {
  const agent = stub(async function* () {
    yield* tool("t1", "show_chart", {
      title: "Section lengths",
      kind: "bar",
      sections: [
        { chapter: 2, section: 1 },
        { chapter: 2, section: 2 },
      ],
    });
  });
  setup(agent);
  await send("chart section lengths");
  await screen.findByRole("img", { name: "Section lengths" });
  expect(screen.getByRole("table", { hidden: true })).toBeTruthy();
});

it("charts the real character counts even when the model supplies other numbers", async () => {
  const agent = stub(async function* () {
    yield* tool("t1", "show_chart", {
      title: "Lengths",
      kind: "bar",
      sections: [
        { chapter: 2, section: 1 },
        { chapter: 2, section: 2 },
      ],
      labels: ["x", "y"],
      values: [999, 1],
    });
  });
  setup(agent);
  await send("chart");
  await screen.findByRole("img", { name: "Lengths" });
  const cells = screen
    .getAllByRole("cell", { hidden: true })
    .map((c) => c.textContent);
  expect(cells).toEqual(["3", "5"]);
  const rows = screen
    .getAllByRole("rowheader", { hidden: true })
    .map((c) => c.textContent);
  expect(rows).toEqual(["Chapter 2, section 1", "Chapter 2, section 2"]);
});

it("streams text, lists steps, and badges each message with its source", async () => {
  const agent = stub(async function* (input) {
    const id = input.message.includes("cloud") ? "m2" : "m1";
    const source = id === "m2" ? "cloud" : "on-device";
    yield ev({ type: EventType.STEP_STARTED, stepName: "act" });
    yield ev({ type: EventType.TEXT_MESSAGE_START, messageId: id });
    yield ev({
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: id,
      delta: "Hello ",
    });
    yield ev({
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: id,
      delta: "there",
    });
    yield ev({ type: EventType.TEXT_MESSAGE_END, messageId: id });
    yield ev({ type: EventType.CUSTOM, name: "source", value: source });
    yield ev({ type: EventType.STEP_FINISHED, stepName: "act" });
  });
  setup(agent);
  await send("hi");
  await send("hi cloud");
  const messages = await screen.findAllByTestId("assistant-message");
  expect(messages.map((m) => m.textContent)).toEqual([
    expect.stringContaining("Hello there"),
    expect.stringContaining("Hello there"),
  ]);
  const badges = screen.getAllByTestId("source-badge");
  expect(badges.map((b) => b.getAttribute("data-source"))).toEqual([
    "on-device",
    "cloud",
  ]);
  expect(messages[0].textContent).toMatch(/On device/);
  expect(messages[1].textContent).toMatch(/Cloud/);
  expect(screen.getByRole("list", { name: "Steps" }).textContent).toMatch(
    /Doing it ✓/,
  );
});

it("sends nothing to the cloud until Send is pressed on the consent card", async () => {
  const cloud = vi.fn();
  const agent = stub(async function* (input) {
    yield* tool("c1", "request_cloud_consent", {
      reason: "The chapter is long.",
      characters: 1234,
    });
    const allowed = await input.awaitConsent("c1", {
      reason: "",
      characters: 1,
    });
    if (allowed) {
      cloud();
      yield ev({ type: EventType.TEXT_MESSAGE_START, messageId: "m" });
      yield ev({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "m",
        delta: "Summary",
      });
      yield ev({ type: EventType.TEXT_MESSAGE_END, messageId: "m" });
      yield ev({ type: EventType.CUSTOM, name: "source", value: "cloud" });
    }
  });
  setup(agent);
  await send("summarise the chapter");
  const card = await screen.findByTestId("consent-card");
  expect(card.textContent).toMatch(/Send to Google\?/);
  expect(card.textContent).toMatch(/1,234 characters/);
  await act(async () => {
    await Promise.resolve();
  });
  expect(cloud).not.toHaveBeenCalled();
  expect(screen.queryByTestId("assistant-message")).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });
  await screen.findByTestId("assistant-message");
  expect(cloud).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("source-badge").getAttribute("data-source")).toBe(
    "cloud",
  );
});

it("does not continue when the reader declines", async () => {
  const cloud = vi.fn();
  const agent = stub(async function* (input) {
    yield* tool("c1", "request_cloud_consent", {
      reason: "Long.",
      characters: 10,
    });
    if (await input.awaitConsent("c1", { reason: "", characters: 1 })) cloud();
  });
  setup(agent);
  await send("summarise the chapter");
  await screen.findByTestId("consent-card");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Don't send" }));
  });
  expect(cloud).not.toHaveBeenCalled();
  expect(screen.getByTestId("consent-card").textContent).toMatch(
    /Nothing left this device/,
  );
});

it("runs an example prompt chip and shows a run error as an alert", async () => {
  const agent = stub(async function* () {
    yield ev({ type: EventType.RUN_ERROR, message: "Could not act on that." });
  });
  setup(agent);
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", {
        name: "Ask the chat: Go to where Alice shrinks",
      }),
    );
  });
  expect(agent.run.mock.calls[0][0].message).toBe("Go to where Alice shrinks");
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Could not act on that.",
  );
});

it("draws no chart when a section is outside the book or none is named", async () => {
  const agent = stub(async function* (input) {
    if (input.message === "short") {
      yield* tool("t1", "show_chart", {
        title: "A",
        sections: [{ chapter: 9, section: 1 }],
      });
    } else {
      yield* tool("t2", "show_chart", { title: "B", sections: [] });
    }
  });
  setup(agent);
  await send("short");
  await send("nan");
  await waitFor(() => expect(agent.run).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("img")).toBeNull();
});

it("Stop aborts the run and shows no error alert", async () => {
  let signal: AbortSignal | undefined;
  const agent = stub(async function* (input) {
    signal = input.signal;
    yield ev({ type: EventType.STEP_STARTED, stepName: "act" });
    await new Promise<void>((resolve) =>
      input.signal?.addEventListener("abort", () => resolve()),
    );
    yield ev({ type: EventType.RUN_ERROR, message: "Aborted." });
  });
  setup(agent);
  await send("hello");
  await act(async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
  });
  expect(signal?.aborted).toBe(true);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull(),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

it("unmounting aborts the run and answers an open consent card no", async () => {
  let signal: AbortSignal | undefined;
  let answer: boolean | undefined;
  const agent = stub(async function* (input) {
    signal = input.signal;
    yield* tool("c1", "request_cloud_consent", {
      reason: "Long.",
      characters: 5,
    });
    answer = await input.awaitConsent("c1", { reason: "", characters: 1 });
  });
  setup(agent);
  await send("summarise the chapter");
  await screen.findByTestId("consent-card");
  cleanup();
  expect(signal?.aborted).toBe(true);
  await waitFor(() => expect(answer).toBe(false));
});

it("does not send an empty message", () => {
  setup(stub(async function* () {}));
  const button = screen.getByRole("button", { name: "Send message" });
  expect((button as HTMLButtonElement).disabled).toBe(true);
});
