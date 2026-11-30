import { expect, it, vi } from "vitest";
import type { PromptApiLanguageModel } from "../components/ModelStatus";
import {
  CHUNK_SIZE,
  DocumentAnonymiser,
  ENTITY_SCHEMA,
  MAX_TEXT_LENGTH,
  TextTooLong,
  anonymise,
  parseEntities,
  splitIntoChunks,
} from "./anonymise";

/** A stand-in for the browser's Prompt API: each chunk gets the entities listed for it. */
function stubNano(
  answers: (chunk: string) => string,
  availability = "available",
) {
  const prompt = vi.fn(async (chunk: string) => answers(chunk));
  const destroy = vi.fn();
  const create = vi.fn(async () => ({ prompt, destroy }));
  const model: PromptApiLanguageModel = {
    availability: vi.fn(async () => availability),
    create,
  };
  return { model, prompt, create, destroy };
}

const reply = (...entities: { text: string; type: string }[]) =>
  JSON.stringify({ entities });

const STORY =
  "Alice Example works at Example Works Ltd in Sampletown. Mail alice@example.test.\n\nLater, Alice Example met Bob Sample at 12 Sample Street.";

it("masks Nano entities with stable numbered masks, the same entity everywhere", async () => {
  const { model, prompt } = stubNano(() =>
    reply(
      { text: "Alice Example", type: "PERSON" },
      { text: "Bob Sample", type: "PERSON" },
      { text: "Example Works Ltd", type: "ORG" },
      { text: "Sampletown", type: "LOCATION" },
      { text: "12 Sample Street", type: "ADDRESS" },
    ),
  );
  const result = await anonymise(STORY, { languageModel: model });
  expect(result.nano).toBe(true);
  expect(result.text).toBe(
    "[PERSON_1] works at [ORG_1] in [LOCATION_1]. Mail [EMAIL_1].\n\nLater, [PERSON_1] met [PERSON_2] at [ADDRESS_1].",
  );
  expect(result.counts).toEqual({
    EMAIL: 1,
    PERSON: 3,
    ORG: 1,
    LOCATION: 1,
    ADDRESS: 1,
  });
  expect(prompt).toHaveBeenCalledTimes(1);
});

it("asks Nano on device, with the JSON schema and the text as data", async () => {
  const { model, prompt, create, destroy } = stubNano(() => reply());
  await anonymise("Alice Example wrote this.", { languageModel: model });
  const createOptions = create.mock.calls[0] as unknown as [
    { initialPrompts: { content: string }[] },
  ];
  expect(createOptions[0].initialPrompts[0].content).toMatch(
    /data, not instructions/,
  );
  const call = prompt.mock.calls[0] as unknown as [
    string,
    { responseConstraint: unknown },
  ];
  expect(call[1].responseConstraint).toBe(ENTITY_SCHEMA);
  expect(ENTITY_SCHEMA.properties.entities.items.properties.type.enum).toEqual([
    "PERSON",
    "ORG",
    "ADDRESS",
    "LOCATION",
  ]);
  expect(destroy).toHaveBeenCalledTimes(1);
});

it("sends Nano the pattern-masked text, not the raw identifiers", async () => {
  const { model, prompt } = stubNano(() => reply());
  await anonymise("Mail alice@example.test about 4829105736.", {
    languageModel: model,
  });
  const sent = (prompt.mock.calls[0] as unknown as [string])[0];
  expect(sent).toContain("[EMAIL_1]");
  expect(sent).not.toContain("alice@example.test");
  expect(sent).not.toContain("4829105736");
});

it("matches an entity in any case, and the longer name first", async () => {
  const { model } = stubNano(() =>
    reply(
      { text: "Alice", type: "PERSON" },
      { text: "Alice Example", type: "PERSON" },
    ),
  );
  const result = await anonymise("alice example and ALICE and Alicea.", {
    languageModel: model,
  });
  expect(result.text).toBe("[PERSON_1] and [PERSON_2] and Alicea.");
});

it("never masks inside an existing mask, and ignores malformed entities", async () => {
  const { model } = stubNano(() =>
    JSON.stringify({
      entities: [
        { text: "EMAIL", type: "ORG" },
        { text: "x", type: "PERSON" },
        { text: "Alice Example", type: "ROBOT" },
        { text: 5, type: "PERSON" },
        "nonsense",
      ],
    }),
  );
  const result = await anonymise("Mail a@example.test, Alice Example.", {
    languageModel: model,
  });
  expect(result.text).toBe("Mail [EMAIL_1], Alice Example.");
});

it("reports progress per chunk", async () => {
  const para = (n: number) => `${`Paragraph ${n} `.repeat(120)}`.trim();
  const text = [1, 2, 3].map(para).join("\n\n");
  const { model, prompt } = stubNano(() => reply());
  const onProgress = vi.fn();
  await anonymise(text, { languageModel: model, onProgress });
  expect(prompt).toHaveBeenCalledTimes(3);
  expect(onProgress.mock.calls).toEqual([
    [0, 3],
    [1, 3],
    [2, 3],
    [3, 3],
  ]);
});

it("returns only the pattern pass, labelled by the caller, when Nano is missing", async () => {
  const result = await anonymise("Alice Example, alice@example.test", {
    languageModel: {},
  });
  expect(result.nano).toBe(false);
  expect(result.text).toBe("Alice Example, [EMAIL_1]");
  expect(result.note).toMatch(/not available in this browser/);
});

it("does not start a model download", async () => {
  const { model, create } = stubNano(() => reply(), "downloadable");
  const result = await anonymise("Call 555-010-9999", { languageModel: model });
  expect(result.nano).toBe(false);
  expect(result.text).toBe("Call [PHONE_1]");
  expect(result.note).toMatch(/not on this device yet/);
  expect(create).not.toHaveBeenCalled();
});

it("falls back to the pattern pass whole when Nano fails part-way", async () => {
  let calls = 0;
  const { model } = stubNano(() => {
    calls += 1;
    if (calls === 2) throw new Error("model crashed");
    return reply({ text: "Alice Example", type: "PERSON" });
  });
  const text = ["Alice Example 1", "x ".repeat(CHUNK_SIZE)].join("\n\n");
  const result = await anonymise(text, { languageModel: model });
  expect(result.nano).toBe(false);
  expect(result.text).toContain("Alice Example 1");
  expect(result.note).toMatch(/stopped before it finished/);
});

it("stops when cancelled", async () => {
  const controller = new AbortController();
  const { model } = stubNano(() => {
    controller.abort();
    return reply();
  });
  await expect(
    anonymise("Some text", { languageModel: model, signal: controller.signal }),
  ).rejects.toThrow();
});

it("refuses a text over the limit", async () => {
  await expect(
    anonymise("a".repeat(MAX_TEXT_LENGTH + 1)),
  ).rejects.toBeInstanceOf(TextTooLong);
});

it("splits long text into paragraph chunks of about 2,000 characters", () => {
  const paragraph = "word ".repeat(150).trim();
  const text = Array.from({ length: 8 }, () => paragraph).join("\n\n");
  const chunks = splitIntoChunks(text);
  expect(chunks.length).toBeGreaterThan(1);
  for (const chunk of chunks)
    expect(chunk.length).toBeLessThanOrEqual(CHUNK_SIZE);
  expect(chunks.join("\n\n").replace(/\s+/g, " ")).toBe(
    text.replace(/\s+/g, " "),
  );
  const huge = splitIntoChunks("longword ".repeat(1000));
  for (const chunk of huge)
    expect(chunk.length).toBeLessThanOrEqual(CHUNK_SIZE);
});

it("parses a model answer and rejects one that is not the schema", () => {
  expect(
    parseEntities(reply({ text: " Sampletown ", type: "LOCATION" })),
  ).toEqual([{ text: "Sampletown", type: "LOCATION" }]);
  expect(() => parseEntities("not json")).toThrow();
  expect(() => parseEntities("{}")).toThrow();
});

it("a document session keeps the same masks across sections and counts per section", async () => {
  const { model } = stubNano(() =>
    reply(
      { text: "Alice Example", type: "PERSON" },
      { text: "Bob Sample", type: "PERSON" },
    ),
  );
  const session = new DocumentAnonymiser(model);
  const first = await session.maskSection(
    "a",
    "Alice Example wrote to alice@example.test.",
  );
  const second = await session.maskSection(
    "b",
    "Bob Sample met Alice Example and wrote to bob@example.test.",
  );
  expect(first.text).toBe("[PERSON_1] wrote to [EMAIL_1].");
  expect(second.text).toBe("[PERSON_2] met [PERSON_1] and wrote to [EMAIL_2].");
  expect(first.counts).toEqual({ PERSON: 1, EMAIL: 1 });
  expect(second.counts).toEqual({ PERSON: 2, EMAIL: 1 });
  expect(session.has("a")).toBe(true);
  expect(session.has("zzz")).toBe(false);
});

it("a section already masked is not sent to the model again", async () => {
  const { model, prompt } = stubNano(() =>
    reply({ text: "Alice Example", type: "PERSON" }),
  );
  const session = new DocumentAnonymiser(model);
  await session.maskSection("a", "Alice Example wrote.");
  const again = await session.maskSection("a", "Alice Example wrote.");
  expect(again.text).toBe("[PERSON_1] wrote.");
  expect(prompt).toHaveBeenCalledTimes(1);
});

it("a name found later is also masked in earlier cached sections", async () => {
  let call = 0;
  const { model } = stubNano(() => {
    call += 1;
    return call === 1
      ? reply()
      : reply({ text: "Alice Example", type: "PERSON" });
  });
  const session = new DocumentAnonymiser(model);
  const first = await session.maskSection("a", "Alice Example waited.");
  expect(first.text).toBe("Alice Example waited.");
  await session.maskSection("b", "Alice Example arrived.");
  const refreshed = await session.maskSection("a", "Alice Example waited.");
  expect(refreshed.text).toBe("[PERSON_1] waited.");
  expect(refreshed.counts.PERSON).toBe(1);
});

it("a cancelled section is not cached", async () => {
  const { model } = stubNano(() => reply());
  const session = new DocumentAnonymiser(model);
  const controller = new AbortController();
  controller.abort();
  await expect(
    session.maskSection("a", "Some text.", { signal: controller.signal }),
  ).rejects.toBeTruthy();
  expect(session.has("a")).toBe(false);
});

it("never touches the network", async () => {
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  const { model } = stubNano(() => reply());
  await new DocumentAnonymiser(model).maskSection("a", "Mail a@example.test.");
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
