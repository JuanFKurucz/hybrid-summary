import { EventType } from "@ag-ui/core";
import type { BaseEvent } from "@ag-ui/core";
import { EventSchemas } from "@ag-ui/core/schemas";
import { describe, expect, it, vi } from "vitest";
import { ENGLISH_TEXT_OPTIONS } from "../ai/hybrid";
import { ReaderError, type ReaderEvent } from "../ai/reader";
import type { Book } from "../book/book";
import {
  type AgentInput,
  type AgentReader,
  TOOL_PICKER_MODEL_OPTIONS,
  createAgent,
  createToolPicker,
  toolPickerFromModel,
} from "./agent";
import { TOOL_RESPONSE_SCHEMA } from "./tools";

const book: Book = {
  title: "B",
  chapters: [
    {
      title: "One",
      sections: [
        { id: "a", text: "alpha" },
        { id: "b", text: "beta" },
      ],
    },
    { title: "Two", sections: [{ id: "c", text: "gamma" }] },
  ],
};

async function* stream(...events: ReaderEvent[]) {
  for (const e of events) yield e;
}

function stubReader() {
  return {
    summariseSection: vi.fn(() =>
      stream("- a", " b", { source: "on-device" as const }),
    ),
    askSection: vi.fn(() => stream("yes", { source: "on-device" as const })),
    summariseChapter: vi.fn(() => stream("- c", { source: "cloud" as const })),
  } satisfies AgentReader;
}

function setup(reply: unknown, consent = true) {
  const reader = stubReader();
  const pickTool = vi.fn(async () =>
    typeof reply === "string" ? reply : JSON.stringify(reply),
  );
  const awaitConsent = vi.fn(async () => consent);
  let n = 0;
  const input: AgentInput = {
    threadId: "t",
    runId: "r",
    message: "do it",
    book,
    chapterIndex: 0,
    sectionIndex: 0,
    awaitConsent,
    newId: () => `id${++n}`,
  };
  const agent = createAgent({ reader, pickTool });
  const run = async (override: Partial<AgentInput> = {}) => {
    const events: BaseEvent[] = [];
    for await (const e of agent.run({ ...input, ...override })) events.push(e);
    return events;
  };
  return { reader, pickTool, awaitConsent, run };
}

const types = (events: BaseEvent[]) => events.map((e) => e.type);

function expectValid(events: BaseEvent[]) {
  for (const e of events) {
    expect(EventSchemas.safeParse(e).success, JSON.stringify(e)).toBe(true);
  }
}

describe("agent events", () => {
  it("navigates with a validated tool call and a valid sequence", async () => {
    const { run, reader } = setup({
      tool: "navigate_to",
      args: { chapter: 2, section: 1 },
    });
    const events = await run({ message: "take me to gamma" });
    expect(types(events)).toEqual([
      EventType.RUN_STARTED,
      EventType.STEP_STARTED,
      EventType.STEP_FINISHED,
      EventType.TOOL_CALL_START,
      EventType.TOOL_CALL_ARGS,
      EventType.TOOL_CALL_END,
      EventType.STEP_STARTED,
      EventType.STEP_FINISHED,
      EventType.RUN_FINISHED,
    ]);
    expectValid(events);
    expect(events[4]).toMatchObject({ delta: '{"chapter":2,"section":1}' });
    expect(events[3]).toMatchObject({ toolCallName: "navigate_to" });
    expect(reader.summariseSection).not.toHaveBeenCalled();
  });

  it("picks the passage-backed section among identical chapter titles", async () => {
    const twin: Book = {
      title: "T",
      chapters: [
        { title: "Same", sections: [{ id: "a", text: "rivers and fog" }] },
        {
          title: "Same",
          sections: [
            { id: "b", text: "x" },
            { id: "c", text: "a lighthouse keeper" },
          ],
        },
      ],
    };
    const { run } = setup({
      tool: "navigate_to",
      args: { chapter: 1, section: 1 },
    });
    const events = await run({
      book: twin,
      message: "where is the lighthouse keeper?",
    });
    expect(
      events.find((e) => e.type === EventType.TOOL_CALL_ARGS),
    ).toMatchObject({ delta: '{"chapter":2,"section":2}' });
  });

  it("stays put and says so when no passage matches", async () => {
    const { run } = setup({
      tool: "navigate_to",
      args: { chapter: 2, section: 1 },
    });
    const events = await run({ message: "take me to the dragon" });
    expectValid(events);
    expect(types(events)).not.toContain(EventType.TOOL_CALL_START);
    expect(types(events)).toContain(EventType.TEXT_MESSAGE_CONTENT);
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  });

  it("emits a chart tool call", async () => {
    const { run } = setup({
      tool: "show_chart",
      args: {
        title: "T",
        kind: "bar",
        sections: [{ chapter: 1, section: 1 }],
      },
    });
    const events = await run();
    expectValid(events);
    expect(events[3]).toMatchObject({ toolCallName: "show_chart" });
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  });

  it("streams a section summary as text message events, on device", async () => {
    const { run, reader } = setup({ tool: "summarise_section", args: {} });
    const events = await run();
    expectValid(events);
    expect(types(events)).toContain(EventType.TEXT_MESSAGE_START);
    expect(
      events.filter((e) => e.type === EventType.TEXT_MESSAGE_CONTENT),
    ).toHaveLength(2);
    expect(reader.summariseSection).toHaveBeenCalledWith("alpha", {
      signal: undefined,
    });
    expect(events.find((e) => e.type === EventType.CUSTOM)).toMatchObject({
      value: "on-device",
    });
  });

  it("answers a question about the open section", async () => {
    const { run, reader } = setup({
      tool: "ask_section",
      args: { question: " why? " },
    });
    const events = await run({ sectionIndex: 1 });
    expectValid(events);
    expect(reader.askSection).toHaveBeenCalledWith("beta", "why?", {
      signal: undefined,
    });
  });
});

describe("rejection", () => {
  it.each([
    [
      "out-of-book chapter",
      { tool: "navigate_to", args: { chapter: 9, section: 1 } },
    ],
    ["unknown tool", { tool: "delete_book", args: {} }],
    ["not JSON", "oops"],
    [
      "chart section outside the book",
      {
        tool: "show_chart",
        args: {
          title: "T",
          kind: "bar",
          sections: [{ chapter: 9, section: 1 }],
        },
      },
    ],
  ])("ends with RUN_ERROR and acts on nothing: %s", async (_name, reply) => {
    const { run, reader, awaitConsent } = setup(reply);
    const events = await run();
    expectValid(events);
    expect(events.at(-1)?.type).toBe(EventType.RUN_ERROR);
    expect(types(events)).not.toContain(EventType.TOOL_CALL_START);
    expect(types(events)).not.toContain(EventType.RUN_FINISHED);
    expect(reader.summariseSection).not.toHaveBeenCalled();
    expect(awaitConsent).not.toHaveBeenCalled();
  });

  it("rejects an empty or huge request before asking the model", async () => {
    const { run, pickTool } = setup({ tool: "summarise_section", args: {} });
    for (const message of ["  ", "x".repeat(1001)]) {
      const events = await run({ message });
      expect(events.at(-1)?.type).toBe(EventType.RUN_ERROR);
    }
    expect(pickTool).not.toHaveBeenCalled();
  });

  it("maps a picker failure to RUN_ERROR", async () => {
    const reader = stubReader();
    const agent = createAgent({
      reader,
      pickTool: async () => {
        throw new Error("boom");
      },
    });
    const events: BaseEvent[] = [];
    for await (const e of agent.run({
      threadId: "t",
      runId: "r",
      message: "hi",
      book,
      chapterIndex: 0,
      sectionIndex: 0,
      awaitConsent: async () => false,
    })) {
      events.push(e);
    }
    expectValid(events);
    expect(events.at(-1)?.type).toBe(EventType.RUN_ERROR);
  });

  it("maps a reader failure mid-run to RUN_ERROR with its message", async () => {
    const { run, reader } = setup({ tool: "summarise_section", args: {} });
    reader.summariseSection.mockImplementation(() =>
      (async function* () {
        yield "partial";
        throw new ReaderError({ kind: "other", message: "Nope." });
      })(),
    );
    const events = await run();
    expect(events.at(-1)).toMatchObject({
      type: EventType.RUN_ERROR,
      message: "Nope.",
    });
  });

  it("stops when the signal is already aborted", async () => {
    const { run, pickTool } = setup({ tool: "summarise_section", args: {} });
    const controller = new AbortController();
    controller.abort();
    const events = await run({ signal: controller.signal });
    expect(events.at(-1)?.type).toBe(EventType.RUN_ERROR);
    expect(pickTool).not.toHaveBeenCalled();
  });
});

describe("cloud consent", () => {
  const chapterCall = { tool: "summarise_section", args: { scope: "chapter" } };

  it("asks first and calls the cloud only after a yes", async () => {
    const { run, reader, awaitConsent } = setup(chapterCall, true);
    const events = await run();
    expectValid(events);
    const consentStart = events.findIndex(
      (e) =>
        (e as { toolCallName?: string }).toolCallName ===
        "request_cloud_consent",
    );
    expect(consentStart).toBeGreaterThan(-1);
    expect(awaitConsent).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ characters: "alpha\n\nbeta".length }),
    );
    expect(reader.summariseChapter).toHaveBeenCalledWith("alpha\n\nbeta", {
      signal: undefined,
    });
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  });

  it("sends nothing to the cloud after a no", async () => {
    const { run, reader } = setup(chapterCall, false);
    const events = await run();
    expectValid(events);
    expect(reader.summariseChapter).not.toHaveBeenCalled();
    expect(
      events.find((e) => e.type === EventType.TOOL_CALL_RESULT),
    ).toMatchObject({
      content: "no",
    });
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  });

  it("never passes cloud:true for section work", async () => {
    const { run, reader, awaitConsent } = setup({
      tool: "summarise_section",
      args: {},
    });
    await run();
    expect(awaitConsent).not.toHaveBeenCalled();
    expect(reader.summariseSection.mock.calls[0]).toEqual([
      "alpha",
      { signal: undefined },
    ]);
  });
});

describe("createToolPicker", () => {
  it("builds the model on device only, constrained to the tool schema", async () => {
    const generateContent = vi.fn(async () => ({
      response: { text: () => '{"tool":"navigate_to"}' },
    }));
    const getGenerativeModel = vi.fn((_ai: string, _options: unknown) => ({
      generateContent,
    }));
    const pick = createToolPicker({ getGenerativeModel }, "ai");
    expect(getGenerativeModel).toHaveBeenCalledTimes(1);
    expect(getGenerativeModel).toHaveBeenCalledWith("ai", {
      mode: "only_on_device",
      onDeviceParams: {
        createOptions: ENGLISH_TEXT_OPTIONS,
        promptOptions: { responseConstraint: TOOL_RESPONSE_SCHEMA },
      },
    });
    expect(TOOL_PICKER_MODEL_OPTIONS.mode).toBe("only_on_device");
    expect(await pick("p")).toBe('{"tool":"navigate_to"}');
    expect(getGenerativeModel).toHaveBeenCalledTimes(1);
  });
});

describe("toolPickerFromModel", () => {
  it("returns the model text and rejects a malformed response", async () => {
    const good = toolPickerFromModel({
      generateContent: async () => ({ response: { text: () => "{}" } }),
    });
    expect(await good("p")).toBe("{}");
    const bad = toolPickerFromModel({ generateContent: async () => ({}) });
    await expect(bad("p")).rejects.toThrow("invalid reply");
  });
});
