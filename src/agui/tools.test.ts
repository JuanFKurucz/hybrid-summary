import { describe, expect, it } from "vitest";
import type { Book } from "../book/book";
import {
  TOOL_RESPONSE_SCHEMA,
  parseConsentRequest,
  parseModelReply,
  parseToolCall,
  sectionLengthBars,
} from "./tools";

const book: Book = {
  title: "B",
  chapters: [
    {
      title: "One",
      sections: [
        { id: "a", text: "x" },
        { id: "b", text: "y" },
      ],
    },
    { title: "Two", sections: [] },
  ],
};

const bad = (raw: unknown) => {
  const r = parseToolCall(raw, book);
  expect(r.ok).toBe(false);
  return r.ok ? "" : r.message;
};

describe("navigate_to", () => {
  it("accepts a chapter and section in the book", () => {
    expect(
      parseToolCall(
        { tool: "navigate_to", args: { chapter: 1, section: 2 } },
        book,
      ),
    ).toEqual({
      ok: true,
      call: { tool: "navigate_to", args: { chapter: 1, section: 2 } },
    });
  });

  it.each([
    [{ chapter: 3, section: 1 }, "not in the book"],
    [{ chapter: 0, section: 1 }, "not in the book"],
    [{ chapter: 1, section: 3 }, "not in the book"],
    [{ chapter: 2, section: 1 }, "not in the book"],
    [{ chapter: 1.5, section: 1 }, "whole number"],
    [{ chapter: "1", section: 1 }, "whole number"],
    [{ chapter: 1 }, "whole number"],
    [{ chapter: 1, section: 1, extra: 1 }, "Unexpected"],
  ])("rejects %j", (args, text) => {
    expect(bad({ tool: "navigate_to", args })).toContain(text);
  });
});

describe("show_chart", () => {
  const ok = {
    title: " T ",
    kind: "bar",
    sections: [
      { chapter: 1, section: 1 },
      { chapter: 1, section: 2 },
    ],
  };

  it("accepts and trims a valid chart", () => {
    const r = parseToolCall({ tool: "show_chart", args: ok }, book);
    expect(r).toMatchObject({ ok: true, call: { args: { title: "T" } } });
  });

  it("accepts exactly 12 items and rejects 13", () => {
    const n = (k: number) => ({
      ...ok,
      sections: Array.from({ length: k }, () => ({ chapter: 1, section: 1 })),
    });
    expect(parseToolCall({ tool: "show_chart", args: n(12) }, book).ok).toBe(
      true,
    );
    expect(bad({ tool: "show_chart", args: n(13) })).toContain("at most 12");
  });

  it.each([
    [{ ...ok, sections: [] }, "no items"],
    [{ ...ok, kind: "pie" }, "bar"],
    [{ ...ok, title: " " }, "title"],
    [{ ...ok, sections: [{ chapter: 1, section: 3 }] }, "not in the book"],
    [{ ...ok, sections: [{ chapter: 2, section: 1 }] }, "not in the book"],
    [{ ...ok, sections: [{ chapter: "1", section: 1 }] }, "whole number"],
    [{ ...ok, sections: [{ chapter: 1, section: 1, n: 5 }] }, "Unexpected"],
    [{ ...ok, sections: "ab" }, "list of sections"],
    [{ ...ok, values: [1, 2] }, "Unexpected"],
    [{ ...ok, labels: ["a", "b"] }, "Unexpected"],
    [{ ...ok, url: "x" }, "Unexpected"],
  ])("rejects %j", (args, text) => {
    expect(bad({ tool: "show_chart", args })).toContain(text);
  });
});

describe("sectionLengthBars", () => {
  const long: Book = {
    title: "B",
    chapters: [
      {
        title: "One",
        sections: [
          { id: "a", text: "hello" },
          { id: "b", text: "é".repeat(7) },
        ],
      },
    ],
  };

  it("counts each referenced section's characters", () => {
    expect(
      sectionLengthBars(long, [
        { chapter: 1, section: 2 },
        { chapter: 1, section: 1 },
      ]),
    ).toEqual({
      labels: ["Chapter 1, section 2", "Chapter 1, section 1"],
      values: [7, 5],
    });
  });

  it("returns nothing for an empty or out-of-book reference", () => {
    expect(sectionLengthBars(long, [])).toBeUndefined();
    expect(
      sectionLengthBars(long, [{ chapter: 1, section: 3 }]),
    ).toBeUndefined();
  });
});

describe("summarise_section and ask_section", () => {
  it("defaults the scope to section", () => {
    expect(parseToolCall({ tool: "summarise_section" }, book)).toEqual({
      ok: true,
      call: { tool: "summarise_section", args: { scope: "section" } },
    });
  });

  it("rejects a bad scope", () => {
    expect(
      bad({ tool: "summarise_section", args: { scope: "book" } }),
    ).toContain("scope");
  });

  it("trims the question and rejects empty or huge ones", () => {
    expect(
      parseToolCall({ tool: "ask_section", args: { question: " hi " } }, book),
    ).toMatchObject({
      call: { args: { question: "hi" } },
    });
    expect(bad({ tool: "ask_section", args: { question: "  " } })).toContain(
      "empty",
    );
    expect(
      bad({ tool: "ask_section", args: { question: "q".repeat(501) } }),
    ).toContain("500");
    expect(bad({ tool: "ask_section", args: {} })).toContain("empty");
  });
});

describe("malformed replies", () => {
  it.each([
    null,
    5,
    [],
    {},
    { tool: 3 },
    { tool: "navigate_to", args: [] },
    { tool: "request_cloud_consent", args: {} },
  ])("rejects %j", (raw) => {
    bad(raw);
  });

  it("never lets the model raise the consent tool itself", () => {
    expect(
      bad({
        tool: "request_cloud_consent",
        args: { reason: "x", characters: 1 },
      }),
    ).toContain("not a tool");
  });

  it("parses model text and reports bad JSON", () => {
    expect(
      parseModelReply('{"tool":"summarise_section","args":{}}', book).ok,
    ).toBe(true);
    expect(parseModelReply("{", book)).toEqual({
      ok: false,
      message: "The model reply was not valid JSON.",
    });
    expect(parseModelReply("", book).ok).toBe(false);
    expect(parseModelReply(undefined, book).ok).toBe(false);
  });
});

describe("consent request and schema", () => {
  it("validates and trims the reason", () => {
    expect(parseConsentRequest({ reason: " why ", characters: 10 })).toEqual({
      reason: "why",
      characters: 10,
    });
    expect(() => parseConsentRequest({ reason: " ", characters: 10 })).toThrow(
      "reason",
    );
    expect(() => parseConsentRequest({ reason: "a", characters: 0 })).toThrow(
      "characters",
    );
    expect(() =>
      parseConsentRequest({ reason: "a", characters: 400_001 }),
    ).toThrow("characters");
  });

  it("offers exactly the four model tools", () => {
    expect(TOOL_RESPONSE_SCHEMA.properties.tool.enum).toEqual([
      "navigate_to",
      "show_chart",
      "summarise_section",
      "ask_section",
    ]);
  });
});
