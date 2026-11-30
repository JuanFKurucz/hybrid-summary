import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ReaderError, type ReaderEvent } from "../ai/reader";
import type { ReaderApi } from "./AiPanel";
import {
  RoutingLog,
  type RunEntry,
  measureReader,
  privacyLine,
} from "./RoutingLog";

afterEach(cleanup);

function stub(make: () => AsyncIterable<ReaderEvent>): ReaderApi {
  return {
    summariseSection: make,
    askSection: make,
    summariseChapter: make,
  };
}

async function drain(stream: AsyncIterable<ReaderEvent>) {
  for await (const _ of stream) {
    // consume
  }
}

function setup(make: () => AsyncIterable<ReaderEvent>) {
  const recorded: Omit<RunEntry, "id">[] = [];
  let tick = 0;
  const reader = measureReader(
    stub(make),
    (entry) => recorded.push(entry),
    () => {
      tick += 1500;
      return tick;
    },
  );
  return { reader, recorded };
}

describe("measureReader", () => {
  it("records an on-device section summary with no characters sent", async () => {
    const { reader, recorded } = setup(async function* () {
      yield "- ok";
      yield { source: "on-device" as const };
    });
    await drain(reader.summariseSection("some text"));
    expect(recorded).toEqual([
      {
        kind: "Section summary",
        source: "on-device",
        sentChars: 0,
        maybeChars: 0,
        ms: 1500,
        outcome: "done",
      },
    ]);
  });

  it("counts a question and its section as sent when the cloud answers", async () => {
    const { reader, recorded } = setup(async function* () {
      yield { source: "cloud" as const };
    });
    await drain(reader.askSection("12345", "why?"));
    expect(recorded[0]).toMatchObject({
      kind: "Answer",
      source: "cloud",
      sentChars: 9,
    });
  });

  it("shows Cloud for a prefer-on-device request that fell back", async () => {
    const { reader, recorded } = setup(async function* () {
      yield "x";
      yield { source: "cloud" as const };
    });
    await drain(reader.summariseSection("abc"));
    expect(recorded[0]).toMatchObject({ source: "cloud", sentChars: 3 });
  });

  it("counts a cloud-only chapter summary by its characters, even if it fails", async () => {
    const { reader, recorded } = setup(async function* () {
      yield "partial";
      throw new Error("offline");
    });
    await expect(
      drain(reader.summariseChapter("a".repeat(40))),
    ).rejects.toThrow("offline");
    expect(recorded[0]).toMatchObject({
      kind: "Chapter summary",
      source: "cloud",
      sentChars: 40,
      outcome: "failed",
    });
  });

  it("counts 0 characters sent when a cloud request fails on config before dispatch", async () => {
    const { reader, recorded } = setup(async function* () {
      yield* [];
      throw new ReaderError({
        kind: "config",
        message: "Cloud setup is missing",
      });
    });
    await expect(
      drain(reader.summariseChapter("a".repeat(5004))),
    ).rejects.toThrow("Cloud setup is missing");
    expect(recorded[0]).toMatchObject({
      source: null,
      sentChars: 0,
      maybeChars: 0,
      outcome: "failed",
    });
    expect(privacyLine([{ ...recorded[0], id: 1 }])).toBe(
      "Nothing was sent to Google in this visit.",
    );
  });

  it("does not count a chapter the reader refuses before any SDK call", async () => {
    const { reader, recorded } = setup(async function* () {
      yield* [];
      throw new Error("too long");
    });
    await expect(
      drain(reader.summariseChapter("a".repeat(400_001))),
    ).rejects.toThrow();
    expect(recorded[0]).toMatchObject({
      source: null,
      sentChars: 0,
      maybeChars: 0,
      outcome: "failed",
    });
    expect(privacyLine([{ ...recorded[0], id: 1 }])).toBe(
      "Nothing was sent to Google in this visit.",
    );
  });

  it("counts a cloud: true section request as cloud-bound and passes options through", async () => {
    const seen: unknown[] = [];
    const reader = measureReader(
      {
        ...stub(async function* () {}),
        summariseSection: (_text, options) => {
          seen.push(options);
          return (async function* () {
            yield "x";
          })();
        },
      },
      () => undefined,
    );
    const options = { cloud: true };
    await drain(reader.summariseSection("abc", options));
    expect(seen).toEqual([options]);
    expect(seen[0]).toBe(options);

    const { reader: r2, recorded } = setup(async function* () {
      yield "x";
      throw new Error("boom");
    });
    await expect(
      drain(r2.summariseSection("abc", { cloud: true })),
    ).rejects.toThrow("boom");
    expect(recorded[0]).toMatchObject({ source: "cloud", sentChars: 3 });
  });

  it("does not count a refused cloud: true request", async () => {
    const { reader, recorded } = setup(async function* () {
      yield* [];
      throw new Error("refused");
    });
    await expect(
      drain(reader.summariseSection("a".repeat(12_001), { cloud: true })),
    ).rejects.toThrow();
    expect(recorded[0]).toMatchObject({
      source: null,
      sentChars: 0,
      maybeChars: 0,
    });
  });

  it("records a failed on-device section request as not sent (no automatic cloud fallback)", async () => {
    const { reader, recorded } = setup(async function* () {
      yield "partial";
      throw new Error("boom");
    });
    await expect(drain(reader.summariseSection("abc"))).rejects.toThrow("boom");
    expect(recorded[0]).toMatchObject({
      source: null,
      sentChars: 0,
      maybeChars: 0,
      outcome: "failed",
    });
    expect(privacyLine([{ ...recorded[0], id: 1 }])).toBe(
      "Nothing was sent to Google in this visit.",
    );
  });

  it("a confirmed cloud section request counts as sent", async () => {
    const { reader, recorded } = setup(async function* () {
      yield "- a";
      yield { source: "cloud" as const };
    });
    await drain(reader.summariseSection("abcd", { cloud: true }));
    expect(recorded[0]).toMatchObject({
      source: "cloud",
      sentChars: 4,
      maybeChars: 0,
      outcome: "done",
    });
  });

  it("records a cancelled request when the caller aborts", async () => {
    const controller = new AbortController();
    const { reader, recorded } = setup(async function* () {
      yield { source: "cloud" as const };
      yield "more";
    });
    for await (const _ of reader.summariseSection("abc", {
      signal: controller.signal,
    })) {
      controller.abort();
      break;
    }
    expect(recorded[0]).toMatchObject({ outcome: "cancelled" });
  });

  it("counts 0 chars for a ReaderError config failure", async () => {
    const { reader, recorded } = setup(async function* () {
      yield* [];
      throw new ReaderError({
        kind: "config",
        message: "VITE_FIREBASE_API_KEY is missing.",
      });
    });
    await expect(
      drain(reader.summariseChapter("chapter text")),
    ).rejects.toThrow(ReaderError);
    await expect(
      drain(reader.summariseSection("section text", { cloud: true })),
    ).rejects.toThrow(ReaderError);
    for (const entry of recorded) {
      expect(entry).toMatchObject({
        source: null,
        sentChars: 0,
        maybeChars: 0,
        outcome: "failed",
      });
    }
    expect(
      privacyLine(recorded.map((entry, i) => ({ ...entry, id: i + 1 }))),
    ).toBe("Nothing was sent to Google in this visit.");
  });

  it("counts 0 chars for unwrapped config errors", async () => {
    const { reader, recorded } = setup(async function* () {
      yield* [];
      throw new Error(
        "Set VITE_FIREBASE_API_KEY in .env.local before summarising.",
      );
    });
    await expect(
      drain(reader.summariseChapter("chapter text")),
    ).rejects.toThrow(/VITE_FIREBASE_API_KEY/);
    expect(recorded[0]).toMatchObject({
      source: null,
      sentChars: 0,
      maybeChars: 0,
      outcome: "failed",
    });
  });

  it("counts 0 chars for non-missing readConfiguration errors", async () => {
    const badWhitespace =
      "VITE_APPCHECK_SITE_KEY must be a string without surrounding whitespace.";
    const errors = [
      new Error("VITE_APPCHECK_DEBUG must be empty, false, or true."),
      new Error(badWhitespace),
    ];
    for (const err of errors) {
      const { reader, recorded } = setup(async function* () {
        yield* [];
        throw err;
      });
      await expect(
        drain(reader.askSection("section", "why?", { cloud: true })),
      ).rejects.toThrow(err.message);
      expect(recorded[0]).toMatchObject({
        source: null,
        sentChars: 0,
        maybeChars: 0,
        outcome: "failed",
      });
    }
  });

  it("counts 0 chars for a pre-aborted cloud request", async () => {
    const controller = new AbortController();
    controller.abort();
    const { signal } = controller;
    const { reader, recorded } = setup(async function* () {
      yield* [];
      throw new ReaderError({ kind: "other", message: "Cancelled" });
    });
    await expect(
      drain(reader.summariseChapter("chapter text", { signal })),
    ).rejects.toThrow(ReaderError);
    await expect(
      drain(reader.summariseSection("section text", { cloud: true, signal })),
    ).rejects.toThrow(ReaderError);
    for (const entry of recorded) {
      expect(entry).toMatchObject({
        source: null,
        sentChars: 0,
        maybeChars: 0,
        outcome: "cancelled",
      });
    }
    expect(
      privacyLine(recorded.map((entry, i) => ({ ...entry, id: i + 1 }))),
    ).toBe("Nothing was sent to Google in this visit.");
  });
});

describe("RoutingLog", () => {
  const cloud: RunEntry = {
    id: 1,
    kind: "Chapter summary",
    source: "cloud",
    sentChars: 1234,
    maybeChars: 0,
    ms: 2500,
    outcome: "done",
  };
  const device: RunEntry = {
    id: 2,
    kind: "Section summary",
    source: "on-device",
    sentChars: 0,
    maybeChars: 0,
    ms: 800,
    outcome: "done",
  };

  it("says nothing was sent when nothing ran", () => {
    render(<RoutingLog entries={[]} />);
    expect(screen.getByTestId("run-log-privacy").textContent).toContain(
      "Nothing has been sent",
    );
    expect(screen.queryByRole("listitem")).toBeNull();
  });

  it("says nothing went to Google when only the device ran", () => {
    expect(privacyLine([device])).toBe(
      "Nothing was sent to Google in this visit.",
    );
  });

  it("totals the characters sent to the cloud", () => {
    render(<RoutingLog entries={[device, cloud]} />);
    expect(screen.getByTestId("run-log-privacy").textContent).toContain(
      "1 request went to the cloud in this visit, sending 1,234 characters",
    );
    expect(
      screen.getAllByTestId("source-badge").map((b) => b.textContent),
    ).toEqual(["On device", "Cloud"]);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("keeps the cloud total honest when some requests may also have been sent", () => {
    const line = privacyLine([
      cloud,
      { ...device, source: null, maybeChars: 50, outcome: "failed" },
    ]);
    expect(line).toContain("sending 1,234 characters");
    expect(line).toContain("up to 50 more characters may have been sent");
    expect(line).not.toContain("Everything else stayed");
  });

  it("puts the chip first, then the label, then the outcome as detail", () => {
    render(<RoutingLog entries={[{ ...device, ms: 1300 }]} />);
    const item = screen.getByRole("listitem");
    expect(item.firstElementChild?.querySelector("[data-source]")).toBeTruthy();
    expect(item.querySelector(".run-label")?.textContent).toBe(
      "Section summary",
    );
    expect(screen.getByTestId("run-detail").textContent).toContain(
      "Done, 1.3 s",
    );
  });

  it("lists a failed request without a badge", () => {
    render(
      <RoutingLog entries={[{ ...device, source: null, outcome: "failed" }]} />,
    );
    expect(screen.queryByTestId("source-badge")).toBeNull();
    expect(screen.getByRole("listitem").textContent).toContain("Failed");
  });
});
