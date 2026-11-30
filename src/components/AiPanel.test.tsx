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
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ReaderError, type ReaderEvent, ReaderTimeout } from "../ai/reader";
import type { Section } from "../book/book";
import {
  AiPanel,
  type AiResult,
  CLOUD_STATUS_LINES,
  DEVICE_STATUS_LINES,
  NO_ENGLISH_VOICE,
  NO_LOCAL_VOICE_ONLINE,
  NO_REASONING_NOTE,
  type ReaderApi,
  TIPS,
  VOICES_NOT_READY,
  chapterNotice,
  sectionCloudNotice,
} from "./AiPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const SECTION: Section = { id: "s1", text: "Alice fell down the hole." };

function events(text: string, source: "on-device" | "cloud") {
  return async function* (): AsyncGenerator<ReaderEvent, void, undefined> {
    yield text;
    yield { source };
  };
}

function makeReader(overrides: Partial<ReaderApi> = {}): ReaderApi {
  return {
    summariseSection: vi.fn(events("- A fall.", "on-device")),
    askSection: vi.fn(events("Down a hole.", "on-device")),
    summariseChapter: vi.fn(events("- Whole chapter.", "cloud")),
    ...overrides,
  };
}

function panel(reader: ReaderApi, announce = vi.fn()) {
  const onSummary = vi.fn();
  const onRateChange = vi.fn();
  const onAnswer = vi.fn();
  function TestPanel() {
    const [chapterSummary, setChapterSummary] = useState<AiResult | null>(null);
    return (
      <AiPanel
        reader={reader}
        section={SECTION}
        chapterId="c1"
        chapterText="Whole chapter text."
        chapterSummary={chapterSummary}
        onChapterSummary={(_id, result) => setChapterSummary(result)}
        summary={null}
        onSummary={onSummary}
        onAnswer={onAnswer}
        rate={1.5}
        onRateChange={onRateChange}
        announce={announce}
      />
    );
  }
  render(<TestPanel />);
  return { announce, onSummary, onRateChange, onAnswer };
}

function stubSpeech(voices: SpeechSynthesisVoice[] = []) {
  const synth = {
    speak: vi.fn(),
    cancel: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    getVoices: () => voices,
  };
  class Utterance {
    rate = 1;
    voice: SpeechSynthesisVoice | null = null;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly text: string) {}
  }
  vi.stubGlobal("speechSynthesis", synth);
  vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
  return synth;
}

it("reads aloud with speechSynthesis at the chosen speed, pauses, resumes and stops", () => {
  const synth = stubSpeech([stubVoice("Plain Local", true, "plain")]);
  const { onRateChange, announce } = panel(makeReader());

  fireEvent.click(screen.getByRole("button", { name: "Read aloud" }));
  expect(synth.speak).toHaveBeenCalledTimes(1);
  const spoken = synth.speak.mock.calls[0][0];
  expect(spoken.text).toBe(SECTION.text);
  expect(spoken.rate).toBe(1.5);

  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  expect(synth.pause).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  expect(synth.resume).toHaveBeenCalledTimes(1);

  // cancel() may also run before speak(), so assert Stop itself adds a call.
  const cancelsBeforeStop = synth.cancel.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(synth.cancel).toHaveBeenCalledTimes(cancelsBeforeStop + 1);
  expect(screen.getByRole("button", { name: "Read aloud" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Stop" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(announce).toHaveBeenCalledWith("Stopped reading.");

  const slider = screen.getByLabelText(/speed/i);
  expect(slider.getAttribute("min")).toBe("1");
  expect(slider.getAttribute("max")).toBe("2.5");
  fireEvent.change(slider, { target: { value: "2.5" } });
  expect(onRateChange).toHaveBeenCalledWith(2.5);
});

function stubVoice(
  name: string,
  localService: boolean,
  voiceURI: string,
): SpeechSynthesisVoice {
  return {
    name,
    lang: "en-US",
    localService,
    default: false,
    voiceURI,
  } as SpeechSynthesisVoice;
}

it("reads with the on-device Natural voice by default, never an online one", () => {
  const google = stubVoice("Google US English", false, "google-us");
  const natural = stubVoice("Microsoft Aria Natural", true, "aria");
  const synth = stubSpeech([google, natural]);
  panel(makeReader());
  expect(screen.getByLabelText("Voice")).toHaveProperty("value", "aria");

  fireEvent.click(screen.getByRole("button", { name: "Read aloud" }));
  expect(synth.speak.mock.calls[0][0].voice).toBe(natural);
});

it("uses an online voice only after the reader confirms it, and remembers that", () => {
  const google = stubVoice("Google US English", false, "google-us");
  const natural = stubVoice("Microsoft Aria Natural", true, "aria");
  const synth = stubSpeech([google, natural]);
  panel(makeReader());

  fireEvent.change(screen.getByLabelText("Voice"), {
    target: { value: "google-us" },
  });
  expect(screen.getByText(/Google US English is online/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Read aloud" }));
  expect(synth.speak.mock.calls[0][0].voice).toBe(natural);
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  cleanup();

  panel(makeReader());
  fireEvent.click(screen.getByRole("button", { name: "Read aloud" }));
  expect(synth.speak.mock.calls[1][0].voice).toBe(natural);
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  fireEvent.change(screen.getByLabelText("Voice"), {
    target: { value: "google-us" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Use online voice" }));
  fireEvent.click(screen.getByRole("button", { name: "Read aloud" }));
  expect(synth.speak.mock.calls[2][0].voice).toBe(google);
});

it("never falls back to an online browser default without a confirm", () => {
  window.localStorage.clear();
  const online = {
    ...stubVoice("Online English", false, "online"),
    default: true,
  } as SpeechSynthesisVoice;
  const synth = stubSpeech([online]);
  const announce = vi.fn();
  panel(makeReader(), announce);

  fireEvent.click(screen.getByRole("button", { name: "Read aloud" }));
  expect(synth.speak).not.toHaveBeenCalled();
  expect(screen.getByTestId("no-local-voice").textContent).toBe(
    NO_LOCAL_VOICE_ONLINE,
  );
  expect(announce).toHaveBeenCalledWith(NO_LOCAL_VOICE_ONLINE);
  expect(screen.getByText(/Online English is online/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Use online voice" }));
  fireEvent.click(screen.getByRole("button", { name: "Read aloud" }));
  expect(synth.speak).toHaveBeenCalledTimes(1);
  expect(synth.speak.mock.calls[0][0].voice).toBe(online);
  expect(screen.queryByTestId("no-local-voice")).toBeNull();
});

it("makes zero speech calls from an empty voice list until the online voice is confirmed", () => {
  window.localStorage.clear();
  const online = {
    ...stubVoice("Online English", false, "online"),
    default: true,
  } as SpeechSynthesisVoice;
  const list: SpeechSynthesisVoice[] = [];
  const handlers: Array<() => void> = [];
  const synth = {
    ...stubSpeech(list),
    addEventListener: (_: string, fn: () => void) => handlers.push(fn),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal("speechSynthesis", synth);
  const announce = vi.fn();
  panel(makeReader(), announce);

  const play = () =>
    fireEvent.click(screen.getByRole("button", { name: "Read aloud" }));
  play();
  expect(synth.speak).not.toHaveBeenCalled();
  expect(announce).toHaveBeenCalledWith(VOICES_NOT_READY);

  list.push(online);
  act(() => {
    for (const fn of handlers) fn();
  });
  play();
  expect(synth.speak).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Use online voice" }));
  expect(synth.speak).not.toHaveBeenCalled();
  play();
  expect(synth.speak).toHaveBeenCalledTimes(1);
  expect(synth.speak.mock.calls[0][0].voice).toBe(online);
});

it("says so and reads nothing when no English voice exists", () => {
  window.localStorage.clear();
  const french = {
    ...stubVoice("Amélie", true, "fr"),
    lang: "fr-FR",
  } as SpeechSynthesisVoice;
  const synth = stubSpeech([french]);
  panel(makeReader());
  fireEvent.click(screen.getByRole("button", { name: "Read aloud" }));
  expect(synth.speak).not.toHaveBeenCalled();
  expect(screen.getByTestId("no-local-voice").textContent).toBe(
    NO_ENGLISH_VOICE,
  );
});

it("still pauses, resumes and stops with a chosen voice", () => {
  const natural = stubVoice("Microsoft Aria Natural", true, "aria");
  const plain = stubVoice("Plain Local", true, "plain");
  const synth = stubSpeech([natural, plain]);
  panel(makeReader());
  fireEvent.change(screen.getByLabelText("Voice"), {
    target: { value: "plain" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Read aloud" }));
  expect(synth.speak.mock.calls[0][0].voice).toBe(plain);
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  expect(synth.pause).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  expect(synth.resume).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(screen.getByRole("button", { name: "Read aloud" })).toBeTruthy();
});

it("goes back to Read aloud when the utterance ends by itself", () => {
  stubSpeech([stubVoice("Plain Local", true, "plain")]);
  panel(makeReader());
  fireEvent.click(screen.getByRole("button", { name: "Read aloud" }));
  const synth = window.speechSynthesis as unknown as {
    speak: ReturnType<typeof vi.fn>;
  };
  act(() => synth.speak.mock.calls[0][0].onend());
  expect(screen.getByRole("button", { name: "Read aloud" })).toBeTruthy();
});

it("says so when the browser has no speech synthesis", () => {
  vi.stubGlobal("speechSynthesis", undefined);
  panel(makeReader());
  expect(screen.getByText(/Read aloud is not available/)).toBeTruthy();
});

it("shows the cloud notice first and sends nothing until the reader confirms", async () => {
  stubSpeech();
  const reader = makeReader();
  const { announce } = panel(reader);

  fireEvent.click(
    screen.getByRole("button", { name: "Summarise whole chapter" }),
  );
  const notice = screen.getByTestId("cloud-notice");
  expect(notice.textContent).toMatch(/sent to Google/);
  // The exact count is shown before anything is sent: "Whole chapter text." is 19 characters.
  expect(notice.textContent).toContain(
    "19 characters of this chapter would be sent to Google.",
  );
  expect(reader.summariseChapter).not.toHaveBeenCalled();
  expect(announce).toHaveBeenCalledWith(
    expect.stringContaining("19 characters of this chapter"),
  );

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByTestId("cloud-notice")).toBeNull();
  expect(reader.summariseChapter).not.toHaveBeenCalled();

  fireEvent.click(
    screen.getByRole("button", { name: "Summarise whole chapter" }),
  );
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Send chapter to Google" }),
    );
  });
  expect(reader.summariseChapter).toHaveBeenCalledWith("Whole chapter text.", {
    signal: expect.any(AbortSignal),
  });
  const result = await screen.findByTestId("chapter-summary");
  expect(result.querySelector("[data-source]")?.textContent).toBe("Cloud");

  // After the first confirmation the next request goes straight through.
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise whole chapter" }),
    );
  });
  expect(reader.summariseChapter).toHaveBeenCalledTimes(2);
});

it("moves focus into the consent notice and back to the trigger on Cancel", () => {
  stubSpeech();
  panel(makeReader());
  fireEvent.click(
    screen.getByRole("button", { name: "Summarise whole chapter" }),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Send chapter to Google" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Summarise whole chapter" }),
  );
});

it("shows the config message and no cloud offer when setup is missing", async () => {
  stubSpeech();
  const summariseSection = vi.fn<ReaderApi["summariseSection"]>(
    async function* () {
      yield* [];
      throw new ReaderError({
        kind: "config",
        message: "Firebase setup is missing.",
      });
    },
  );
  panel(makeReader({ summariseSection }));
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise this section" }),
    );
  });
  const card = await screen.findByTestId("problem-card");
  expect(card.textContent).toContain("Cloud setup is missing");
  expect(card.textContent).toContain("Firebase setup is missing.");
  expect(screen.queryByTestId("unavailable-offer")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Send section to Google" }),
  ).toBeNull();
});

it("shows a card with Retry for offline, quota and App Check failures", async () => {
  stubSpeech();
  const cases = [
    ["offline", "You appear to be offline.", "You are offline"],
    ["quota", "The cloud quota is used up.", "Cloud quota used up"],
    [
      "app-check",
      "App Check token rejected.",
      "App Check rejected the request",
    ],
  ] as const;
  for (const [kind, message, title] of cases) {
    const fail = vi.fn(async function* (): AsyncGenerator<
      ReaderEvent,
      void,
      undefined
    > {
      yield "";
      throw new ReaderError({ kind, message });
    });
    const reader = makeReader({ summariseSection: fail });
    const { announce } = panel(reader);
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Summarise this section" }),
      );
    });
    const card = await screen.findByTestId("problem-card");
    expect(card.textContent).toContain(title);
    expect(card.textContent).toContain(message);
    expect(announce).toHaveBeenLastCalledWith(message);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    await waitFor(() => expect(fail).toHaveBeenCalledTimes(2));
    cleanup();
  }
});

it("names the action in the error, enables the buttons again and Retry re-runs the same call", async () => {
  stubSpeech();
  const askSection = vi.fn<ReaderApi["askSection"]>(
    async function* (_text, question) {
      if (askSection.mock.calls.length === 1) throw new ReaderTimeout();
      yield `Answer to ${question}`;
      yield { source: "on-device" };
    },
  );
  panel(makeReader({ askSection }));
  fireEvent.change(screen.getByLabelText("Ask about this section"), {
    target: { value: "Who fell?" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  });
  const card = await screen.findByTestId("problem-card");
  expect(card.textContent).toContain("Answering failed.");
  expect(card.textContent).not.toContain("Summarising");
  expect(card.textContent).toContain("nothing new for 120 seconds");
  const retry = within(card).getByRole("button", { name: "Retry" });
  expect(
    (screen.getByRole("button", { name: "Ask" }) as HTMLButtonElement).disabled,
  ).toBe(false);
  expect(
    (
      screen.getByRole("button", {
        name: "Summarise this section",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);

  await act(async () => {
    fireEvent.click(retry);
  });
  await waitFor(() => expect(askSection).toHaveBeenCalledTimes(2));
  expect(askSection.mock.calls[1]?.[1]).toBe("Who fell?");
  expect((await screen.findByTestId("answer")).textContent).toContain(
    "Answer to Who fell?",
  );
  expect(screen.queryByTestId("problem-card")).toBeNull();
});

it("offers the cloud at once when the on-device request fails, and sends only on confirm", async () => {
  stubSpeech();
  const summariseSection = vi.fn<ReaderApi["summariseSection"]>(
    async function* (_text, options) {
      if (!options?.cloud) {
        throw new ReaderError({ kind: "other", message: "Did not work." });
      }
      yield "- In the cloud.";
      yield { source: "cloud" };
    },
  );
  const { onSummary } = panel(makeReader({ summariseSection }));
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise this section" }),
    );
  });
  const offer = screen.getByTestId("unavailable-offer");
  expect(offer.textContent).toContain("Use the cloud instead?");
  expect(offer.textContent).toContain(
    "free tier may use the text to improve its products",
  );
  expect(summariseSection).toHaveBeenCalledTimes(1);
  expect(onSummary).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Send section to Google" }),
    );
  });
  expect(summariseSection).toHaveBeenCalledTimes(2);
  expect(summariseSection.mock.calls[1][1]).toMatchObject({ cloud: true });
  expect(onSummary).toHaveBeenCalledWith("s1", {
    text: "- In the cloud.",
    source: "cloud",
  });
  expect(screen.queryByTestId("unavailable-offer")).toBeNull();
});

it("offers the cloud for a failed question and sends the submitted question", async () => {
  stubSpeech();
  const askSection = vi.fn<ReaderApi["askSection"]>(
    async function* (_text, _question, options) {
      if (!options?.cloud) {
        throw new ReaderError({ kind: "model-downloading", message: "Wait." });
      }
      yield "Her sister.";
      yield { source: "cloud" };
    },
  );
  panel(makeReader({ askSection }));
  fireEvent.change(
    screen.getByRole("textbox", { name: "Ask about this section" }),
    { target: { value: "Who?" } },
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  });
  // The section (25 characters) plus the question (4) is what the cloud request sends and logs.
  expect(screen.getByTestId("unavailable-offer").textContent).toContain(
    "sends 29 characters to Google.",
  );
  expect(askSection).toHaveBeenCalledTimes(1);
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Send section to Google" }),
    );
  });
  expect(askSection.mock.calls[1][2]).toMatchObject({ cloud: true });
  expect(askSection.mock.calls[1][1]).toBe("Who?");
});

it("formats character counts with thousands separators in both notices", () => {
  expect(chapterNotice(11224)).toContain(
    "11,224 characters of this chapter would be sent to Google.",
  );
  expect(sectionCloudNotice(5004)).toContain(
    "sends 5,004 characters to Google.",
  );
});

it("cancels an active request on unmount without announcing an error", async () => {
  const summariseSection = vi.fn<ReaderApi["summariseSection"]>(
    async function* (_text, options) {
      yield "Partial result";
      await new Promise<void>((_resolve, reject) => {
        options?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Cancelled", "AbortError")),
          { once: true },
        );
      });
      yield { source: "cloud" };
    },
  );
  const { announce, onSummary } = panel(makeReader({ summariseSection }));
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise this section" }),
    );
  });
  expect(screen.getByTestId("partial").textContent).toBe("Partial result");
  const signal = summariseSection.mock.calls[0][1]?.signal;
  expect(signal?.aborted).toBe(false);
  const announcements = announce.mock.calls.length;
  await act(async () => cleanup());
  expect(signal?.aborted).toBe(true);
  expect(announce).toHaveBeenCalledTimes(announcements);
  expect(onSummary).not.toHaveBeenCalled();
});

function hangs() {
  return vi.fn<ReaderApi["summariseSection"]>(async function* (_text, options) {
    if (options?.cloud) {
      yield "- Section in the cloud.";
      yield { source: "cloud" };
      return;
    }
    await new Promise<void>((_resolve, reject) => {
      options?.signal?.addEventListener(
        "abort",
        () => reject(new DOMException("Cancelled", "AbortError")),
        { once: true },
      );
    });
    yield { source: "on-device" };
  });
}

it("Cancel aborts a never-ending request, frees the buttons and announces it", async () => {
  stubSpeech();
  const summariseSection = hangs();
  const { announce, onSummary } = panel(makeReader({ summariseSection }));
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise this section" }),
    );
  });
  const summarise = screen.getByRole("button", {
    name: "Summarise this section",
  });
  expect(summarise).toHaveProperty("disabled", true);
  const signal = summariseSection.mock.calls[0][1]?.signal;

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  });
  expect(signal?.aborted).toBe(true);
  expect(announce).toHaveBeenLastCalledWith("Cancelled.");
  expect(summarise).toHaveProperty("disabled", false);
  expect(screen.getByRole("button", { name: "Ask" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(screen.queryByTestId("problem-card")).toBeNull();
  expect(onSummary).not.toHaveBeenCalled();
});

it("counts whole seconds from the start time and offers the cloud after 45 s", async () => {
  stubSpeech();
  vi.useFakeTimers();
  try {
    const reader = makeReader({ summariseSection: hangs() });
    const { announce, onSummary } = panel(reader);
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Summarise this section" }),
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.getByTestId("elapsed").textContent).toBe("(30s elapsed)");
    expect(screen.queryByTestId("slow-offer")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    const offer = screen.getByTestId("slow-offer");
    expect(offer.textContent).toContain(
      "This is taking long on this device. Use the cloud instead?",
    );
    expect(offer.textContent).toContain("Google");
    expect(announce).toHaveBeenCalledWith(
      expect.stringContaining("taking long on this device"),
    );
    expect(reader.summariseChapter).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Send section to Google" }),
      );
    });
    expect(reader.summariseSection).toHaveBeenLastCalledWith(SECTION.text, {
      signal: expect.any(AbortSignal),
      cloud: true,
    });
    expect(reader.summariseChapter).not.toHaveBeenCalled();
    expect(screen.queryByTestId("slow-offer")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(onSummary).toHaveBeenCalledWith("s1", {
      text: "- Section in the cloud.",
      source: "cloud",
    });
  } finally {
    vi.useRealTimers();
  }
});

function hangsAsk() {
  return vi.fn<ReaderApi["askSection"]>(
    async function* (_text, _question, options) {
      if (options?.cloud) {
        yield "Alice did.";
        yield { source: "cloud" };
        return;
      }
      await new Promise<void>((_resolve, reject) => {
        options?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Cancelled", "AbortError")),
          { once: true },
        );
      });
      yield { source: "on-device" };
    },
  );
}

const TRAINING = "free tier may use the text to improve its products";

it("offers the cloud for Ask after 45 s and sends nothing until confirmed", async () => {
  stubSpeech();
  vi.useFakeTimers();
  try {
    const reader = makeReader({ askSection: hangsAsk() });
    panel(reader);
    fireEvent.change(screen.getByLabelText("Ask about this section"), {
      target: { value: "Who fell?" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(44_000);
    });
    expect(screen.queryByTestId("slow-offer")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    const offer = screen.getByTestId("slow-offer");
    expect(offer.textContent).toContain("Use the cloud instead?");
    expect(offer.textContent).toContain("Nothing is sent until you confirm");
    expect(offer.textContent).toContain(TRAINING);
    expect(reader.summariseChapter).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Send section to Google" }),
      );
    });
    expect(reader.askSection).toHaveBeenLastCalledWith(
      SECTION.text,
      "Who fell?",
      {
        signal: expect.any(AbortSignal),
        cloud: true,
      },
    );
    expect(reader.summariseChapter).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.getByTestId("answer").textContent).toContain("Alice did.");
  } finally {
    vi.useRealTimers();
  }
});

it("a cloud answer is saved and sends the submitted question, not the live box", async () => {
  stubSpeech();
  vi.useFakeTimers();
  try {
    const reader = makeReader({ askSection: hangsAsk() });
    const { onAnswer } = panel(reader);
    const box = screen.getByLabelText("Ask about this section");
    fireEvent.change(box, { target: { value: "Who fell?" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    });
    fireEvent.change(box, { target: { value: "" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Send section to Google" }),
      );
    });
    expect(reader.askSection).toHaveBeenLastCalledWith(
      SECTION.text,
      "Who fell?",
      {
        signal: expect.any(AbortSignal),
        cloud: true,
      },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(onAnswer).toHaveBeenCalledWith("s1", {
      text: "Alice did.",
      source: "cloud",
      question: "Who fell?",
    });
  } finally {
    vi.useRealTimers();
  }
});

it("an empty question shows a message, focuses the box and sends nothing", () => {
  const reader = makeReader();
  panel(reader);
  const box = screen.getByLabelText("Ask about this section");
  fireEvent.change(box, { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  expect(
    screen.getByText("Type a question about this section first."),
  ).toBeTruthy();
  expect(document.activeElement).toBe(box);
  expect(box.getAttribute("aria-describedby")).toBeTruthy();
  expect(reader.askSection).not.toHaveBeenCalled();
});

it("shows a visible Cancelled line after Cancel", async () => {
  panel(makeReader({ summariseSection: hangs() }));
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise this section" }),
    );
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  });
  expect(screen.getByTestId("cancelled-line").textContent).toBe("Cancelled.");
});

it("renders dash lines of an answer as a real list", async () => {
  const reader = makeReader({
    askSection: vi.fn(events("Intro\n- One\n- Two", "on-device")),
  });
  panel(reader);
  fireEvent.change(screen.getByLabelText("Ask about this section"), {
    target: { value: "What?" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  });
  const answer = await screen.findByTestId("answer");
  const items = [...answer.querySelectorAll("ul > li")].map(
    (li) => li.textContent,
  );
  expect(items).toEqual(["One", "Two"]);
  expect(answer.textContent).not.toContain("- ");
});

it("titles the chapter summary and lists its bullets", async () => {
  stubSpeech();
  panel(makeReader());
  fireEvent.click(
    screen.getByRole("button", { name: "Summarise whole chapter" }),
  );
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Send chapter to Google" }),
    );
  });
  const result = await screen.findByTestId("chapter-summary");
  expect(result.querySelector("h4")?.textContent).toBe("Chapter summary");
  expect(result.querySelectorAll("ul li")).toHaveLength(1);
});

it("every cloud notice carries the free-tier training warning", async () => {
  stubSpeech();
  panel(makeReader());
  expect(screen.getByTestId("chapter-hint").textContent).toContain(TRAINING);
  fireEvent.click(
    screen.getByRole("button", { name: "Summarise whole chapter" }),
  );
  expect(screen.getByTestId("cloud-notice").textContent).toContain(TRAINING);
});

it("always renders the status area, idle or busy", async () => {
  panel(makeReader({ summariseSection: hangs() }));
  expect(screen.getByTestId("status-area")).toBeTruthy();
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise this section" }),
    );
  });
  expect(screen.getByTestId("status-area")).toBeTruthy();
});

it("says in plain words that a cloud result was sent to Google, next to its badge", async () => {
  stubSpeech();
  panel(makeReader());
  fireEvent.click(
    screen.getByRole("button", { name: "Summarise whole chapter" }),
  );
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Send chapter to Google" }),
    );
  });
  const result = await screen.findByTestId("chapter-summary");
  const badge = result.querySelector("[data-source]");
  expect(badge?.textContent).toBe("Cloud");
  expect(badge?.nextElementSibling?.textContent).toBe(
    "Sent to Google: you confirmed",
  );
});

it("says in plain words that a device answer stayed private, next to its badge", async () => {
  stubSpeech();
  panel(makeReader());
  fireEvent.change(screen.getByLabelText("Ask about this section"), {
    target: { value: "Where did she fall?" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  });
  const answer = await screen.findByTestId("answer");
  const badge = answer.querySelector("[data-source]");
  expect(badge?.textContent).toBe("On device");
  expect(badge?.nextElementSibling?.textContent).toBe(
    "Private: stayed on this device",
  );
});

it("keeps the idle status area empty and asks a plain question in the box", () => {
  stubSpeech();
  panel(makeReader());
  expect(screen.getByTestId("status-area").childElementCount).toBe(0);
  expect(
    screen.getByLabelText("Ask about this section").getAttribute("placeholder"),
  ).toBe("Ask a question about this section");
});

it("tells the reader to send only text they have the right to share", () => {
  stubSpeech();
  panel(makeReader());
  expect(screen.getByTestId("chapter-hint").textContent).toContain(
    "only send public-domain text or text you have the right to share",
  );
});

it("shows a progress bar and the calm line during on-device work, with a skeleton before the first words", async () => {
  stubSpeech();
  panel(makeReader({ summariseSection: hangs() }));
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise this section" }),
    );
  });
  expect(
    screen.getByRole("progressbar", { name: "Summarising this section" }),
  ).toBeTruthy();
  expect(screen.getByTestId("calm-line").textContent).toBe(
    "Working on your device. Nothing is being sent.",
  );
  expect(screen.getByTestId("skeleton")).toBeTruthy();
});

it("shows a progress bar for a question and a chapter, and no calm line during cloud work", async () => {
  stubSpeech();
  const never = () =>
    async function* (): AsyncGenerator<ReaderEvent, void, undefined> {
      await new Promise(() => undefined);
    };
  panel(makeReader({ summariseChapter: never(), askSection: never() }));
  fireEvent.change(screen.getByLabelText("Ask about this section"), {
    target: { value: "Who fell?" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  });
  expect(screen.getByRole("progressbar")).toBeTruthy();
  expect(screen.getByTestId("calm-line")).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  });
  expect(screen.queryByRole("progressbar")).toBeNull();

  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise whole chapter" }),
    );
  });
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Send chapter to Google" }),
    );
  });
  expect(
    screen.getByRole("progressbar", { name: "Summarising the chapter" }),
  ).toBeTruthy();
  expect(screen.queryByTestId("calm-line")).toBeNull();
});

it("fades streamed text in line by line without changing its text", async () => {
  stubSpeech();
  let release: (() => void) | undefined;
  const reader = makeReader({
    summariseSection: () =>
      (async function* (): AsyncGenerator<ReaderEvent, void, undefined> {
        yield "- One\n- Two";
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        yield { source: "on-device" };
      })(),
  });
  panel(reader);
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise this section" }),
    );
  });
  const partial = screen.getByTestId("partial");
  expect(partial.textContent).toBe("- One\n- Two");
  expect(partial.querySelectorAll(".line-in")).toHaveLength(2);
  expect(screen.queryByTestId("skeleton")).toBeNull();
  await act(async () => release?.());
});

it("turns every animation off under prefers-reduced-motion", () => {
  const css = readFileSync("src/styles.css", "utf8");
  const block = css.slice(css.indexOf("@media (prefers-reduced-motion"));
  expect(block).toContain("animation: none !important");
  expect(block).toContain("transition: none !important");
  // The bar stays visible; only the movement stops.
  expect(block).toContain(".progress-fill.indeterminate");
});

it("disables the AI buttons with a reason when AI is not set up, and keeps Read aloud", () => {
  render(
    <AiPanel
      aiConfigured={false}
      reader={makeReader()}
      section={SECTION}
      chapterId="c1"
      chapterText="Whole chapter text."
      chapterSummary={null}
      onChapterSummary={vi.fn()}
      summary={null}
      onSummary={vi.fn()}
      rate={1}
      onRateChange={vi.fn()}
      announce={vi.fn()}
    />,
  );
  // The status line at the top owns the explanation; the panel only says why.
  expect(screen.queryByText("AI is not set up here")).toBeNull();
  expect(screen.queryByRole("link", { name: /README/ })).toBeNull();
  const reason = screen.getByTestId("ai-off-reason");
  for (const name of [
    "Summarise this section",
    "Ask",
    "Summarise whole chapter",
  ]) {
    const button = screen.getByRole("button", { name });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.getAttribute("aria-describedby")).toBe(reason.id);
  }
  expect(screen.getAllByText(/Read aloud/).length).toBeGreaterThan(0);
});

it("does not offer the cloud on a summariseSection config error", async () => {
  stubSpeech();
  const summariseSection = vi.fn<ReaderApi["summariseSection"]>(
    async function* () {
      yield* [];
      throw new ReaderError({
        kind: "config",
        message: "VITE_FIREBASE_API_KEY is missing.",
      });
    },
  );
  panel(makeReader({ summariseSection }));
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise this section" }),
    );
  });
  const card = await screen.findByTestId("problem-card");
  expect(card.textContent).toContain("Cloud setup is missing");
  expect(card.textContent).toContain("VITE_FIREBASE_API_KEY is missing.");
  expect(screen.queryByTestId("unavailable-offer")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Send section to Google" }),
  ).toBeNull();
});

it("does not offer the cloud on an askSection config error", async () => {
  stubSpeech();
  const askSection = vi.fn<ReaderApi["askSection"]>(async function* () {
    yield* [];
    throw new ReaderError({
      kind: "config",
      message: "VITE_APPCHECK_DEBUG is invalid.",
    });
  });
  panel(makeReader({ askSection }));
  fireEvent.change(
    screen.getByRole("textbox", { name: "Ask about this section" }),
    { target: { value: "Who?" } },
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  });
  const card = await screen.findByTestId("problem-card");
  expect(card.textContent).toContain("Cloud setup is missing");
  expect(card.textContent).toContain("VITE_APPCHECK_DEBUG is invalid.");
  expect(screen.queryByTestId("unavailable-offer")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Send section to Google" }),
  ).toBeNull();
});

it("moves focus into the chapter notice and back on Cancel", () => {
  stubSpeech();
  panel(makeReader());
  fireEvent.click(
    screen.getByRole("button", { name: "Summarise whole chapter" }),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Send chapter to Google" }),
  );
  fireEvent.click(
    within(screen.getByTestId("cloud-notice")).getByRole("button", {
      name: "Cancel",
    }),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Summarise whole chapter" }),
  );
});

it("focuses status area when chapter Cancel runs while busy", async () => {
  stubSpeech();
  panel(makeReader({ summariseSection: hangs() }));
  fireEvent.click(
    screen.getByRole("button", { name: "Summarise whole chapter" }),
  );
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Summarise this section" }),
    );
  });
  const notice = screen.getByTestId("cloud-notice");
  expect(
    within(notice).getByRole("button", { name: "Send chapter to Google" }),
  ).toHaveProperty("disabled", true);
  fireEvent.click(within(notice).getByRole("button", { name: "Cancel" }));
  expect(
    screen.getByRole("button", { name: "Summarise whole chapter" }),
  ).toHaveProperty("disabled", true);
  expect(document.activeElement).toBe(screen.getByTestId("status-area"));
});

it("moves focus to the status area when confirming chapter send", async () => {
  stubSpeech();
  panel(makeReader());
  fireEvent.click(
    screen.getByRole("button", { name: "Summarise whole chapter" }),
  );
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Send chapter to Google" }),
    );
  });
  expect(document.activeElement).toBe(screen.getByTestId("status-area"));
});

/** A stream the test feeds by hand, so each step of a request can be checked. */
function controlled() {
  const queue: ReaderEvent[] = [];
  let wake: (() => void) | undefined;
  return {
    push(event: ReaderEvent) {
      queue.push(event);
      wake?.();
    },
    stream: async function* (): AsyncGenerator<ReaderEvent, void, undefined> {
      for (;;) {
        while (queue.length === 0) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        const next = queue.shift() as ReaderEvent;
        yield next;
        if (typeof next !== "string") return;
      }
    },
  };
}

function livePanel(reader: ReaderApi, announce = vi.fn()) {
  function Live() {
    const [summary, setSummary] = useState<AiResult | null>(null);
    const [chapterSummary, setChapterSummary] = useState<AiResult | null>(null);
    return (
      <AiPanel
        reader={reader}
        section={SECTION}
        chapterId="c1"
        chapterText="Whole chapter text."
        chapterSummary={chapterSummary}
        onChapterSummary={(_id, result) => setChapterSummary(result)}
        summary={summary}
        onSummary={(_id, result) => setSummary(result)}
        rate={1}
        onRateChange={vi.fn()}
        announce={announce}
      />
    );
  }
  render(<Live />);
  return { announce };
}

function steps(): string[] {
  return within(screen.getByTestId("steps"))
    .getAllByRole("listitem")
    .map((item) => item.textContent ?? "");
}

async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

const FELL = "Reading this section (5 words)";

it("walks the on-device steps through real states and keeps the finished list", async () => {
  stubSpeech();
  const feed = controlled();
  livePanel(makeReader({ summariseSection: () => feed.stream() }));
  await click("Summarise this section");

  expect(steps()).toEqual([
    `${FELL} (done)`,
    "Running on this device (Gemini Nano) (in progress)",
    "Writing the summary (waiting)",
    "Done, nothing sent (waiting)",
  ]);
  expect(screen.getByTestId("no-reasoning-note").textContent).toBe(
    NO_REASONING_NOTE,
  );

  await act(async () => feed.push("- A fall."));
  expect(steps()).toEqual([
    `${FELL} (done)`,
    "Running on this device (Gemini Nano) (done)",
    "Writing the summary (in progress)",
    "Done, nothing sent (waiting)",
  ]);

  await act(async () => feed.push({ source: "on-device" }));
  await screen.findByTestId("section-summary");
  expect(steps().every((step) => step.endsWith("(done)"))).toBe(true);
  expect(steps().at(-1)).toBe("Done, nothing sent (done)");
  expect(screen.getByTestId("status-area").getAttribute("aria-busy")).toBe(
    "false",
  );
});

it("uses answer wording for a question and drops the steps on Cancel", async () => {
  stubSpeech();
  livePanel(makeReader({ askSection: () => controlled().stream() }));
  fireEvent.change(screen.getByLabelText("Ask about this section"), {
    target: { value: "Who fell?" },
  });
  await click("Ask");
  expect(steps()[2]).toBe("Writing the answer (waiting)");
  await click("Cancel");
  expect(screen.queryByTestId("steps")).toBeNull();
});

it("hides the checklist and word count of a request that outlives navigation", async () => {
  stubSpeech();
  const feed = controlled();
  const props = {
    reader: makeReader({ summariseSection: () => feed.stream() }),
    chapterId: "c1",
    chapterText: "Whole chapter text.",
    chapterSummary: null,
    onChapterSummary: vi.fn(),
    summary: null,
    onSummary: vi.fn(),
    rate: 1,
    onRateChange: vi.fn(),
    announce: vi.fn(),
  };
  const { rerender } = render(<AiPanel {...props} section={SECTION} />);
  await click("Summarise this section");
  expect(steps()[0]).toBe(`${FELL} (done)`);

  rerender(<AiPanel {...props} section={{ ...SECTION, id: "other" }} />);
  expect(screen.queryByTestId("steps")).toBeNull();

  rerender(<AiPanel {...props} section={SECTION} />);
  expect(steps()[0]).toBe(`${FELL} (done)`);
});

it("drops the steps and shows the problem when a request fails", async () => {
  stubSpeech();
  livePanel(
    makeReader({
      summariseSection: async function* () {
        yield* [] as ReaderEvent[];
        throw new ReaderError({ kind: "other", message: "Nope." });
      },
    }),
  );
  await click("Summarise this section");
  expect(screen.getByTestId("problem-card").textContent).toContain("Nope.");
  expect(screen.queryByTestId("steps")).toBeNull();
});

it("walks the cloud steps for a whole chapter and shows the model's thought summary only when it sent one", async () => {
  stubSpeech();
  const feed = controlled();
  livePanel(makeReader({ summariseChapter: () => feed.stream() }));
  await click("Summarise whole chapter");
  await click("Send chapter to Google");

  expect(steps()).toEqual([
    "You confirmed sending (done)",
    "Sending 19 characters to Google (done)",
    "Google's model is thinking (in progress)",
    "Done (waiting)",
  ]);
  expect(screen.queryByTestId("no-reasoning-note")).toBeNull();

  await act(async () => feed.push("- Whole."));
  await act(async () =>
    feed.push({ source: "cloud", thoughts: "Looked at the opening first." }),
  );
  const result = await screen.findByTestId("chapter-summary");
  expect(steps().at(-1)).toBe("Done (done)");

  const box = within(result).getByTestId("thoughts") as HTMLDetailsElement;
  expect(box.open).toBe(false);
  expect(box.querySelector("summary")?.textContent).toBe(
    "How the model approached it",
  );
  expect(box.textContent).toContain("The cloud model's own summary");
  expect(box.textContent).toContain("Looked at the opening first.");
});

it("shows nothing for thinking when a cloud answer comes without a summary", async () => {
  stubSpeech();
  livePanel(makeReader());
  await click("Summarise whole chapter");
  await click("Send chapter to Google");
  await screen.findByTestId("chapter-summary");
  expect(screen.queryByTestId("thoughts")).toBeNull();
  expect(screen.queryByText("How the model approached it")).toBeNull();
});

it("never shows a thought summary on an on-device result, even if one arrives", async () => {
  stubSpeech();
  livePanel(
    makeReader({
      summariseSection: async function* () {
        yield "- A fall.";
        yield { source: "on-device", thoughts: "Should never be shown." };
      },
    }),
  );
  await click("Summarise this section");
  await screen.findByTestId("section-summary");
  expect(screen.queryByTestId("thoughts")).toBeNull();
  expect(screen.queryByText(/Should never be shown/)).toBeNull();
});

it("runs a confirmed cloud section with a writing step and keeps its thought summary", async () => {
  stubSpeech();
  const feed = controlled();
  const summariseSection = vi.fn<ReaderApi["summariseSection"]>(
    (_text, options) =>
      options?.cloud
        ? feed.stream()
        : (async function* (): AsyncGenerator<ReaderEvent, void, undefined> {
            yield* [] as ReaderEvent[];
            throw new ReaderError({ kind: "other", message: "No device." });
          })(),
  );
  livePanel(makeReader({ summariseSection }));
  await click("Summarise this section");
  await click("Send section to Google");

  expect(summariseSection).toHaveBeenLastCalledWith(SECTION.text, {
    signal: expect.any(AbortSignal),
    cloud: true,
  });
  expect(steps()).toEqual([
    "You confirmed sending (done)",
    "Sending 25 characters to Google (done)",
    "Google's model is thinking (in progress)",
    "Writing the summary (waiting)",
    "Done (waiting)",
  ]);
  await act(async () => feed.push("- A fall."));
  expect(steps()[3]).toBe("Writing the summary (in progress)");
  await act(async () =>
    feed.push({ source: "cloud", thoughts: "It kept to five lines." }),
  );
  const result = await screen.findByTestId("section-summary");
  expect(within(result).getByTestId("thoughts").textContent).toContain(
    "It kept to five lines.",
  );
});

it("announces once when the request starts and once when it ends, never per step, status line or tip", async () => {
  stubSpeech();
  vi.useFakeTimers();
  try {
    const feed = controlled();
    const { announce } = livePanel(
      makeReader({ summariseSection: () => feed.stream() }),
    );
    await click("Summarise this section");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    feed.push("- A fall.");
    await flush();
    expect(announce.mock.calls).toEqual([["Summarising this section..."]]);

    feed.push({ source: "on-device" });
    await flush();
    expect(announce.mock.calls).toEqual([
      ["Summarising this section..."],
      ["Section summary ready (On device)."],
    ]);

    const area = screen.getByTestId("status-area");
    expect(area.querySelector("[aria-live], [role=status], [role=alert]")).toBe(
      null,
    );
  } finally {
    vi.useRealTimers();
  }
});

for (const [name, random, low, high] of [
  ["the shortest delay", 0, 6_000, 8_000],
  ["a middle delay", 0.5, 8_000, 10_000],
  ["the longest delay", 0.999, 9_996, 11_996],
] as const) {
  it(`swaps the status line and the tip after their random delay (${name}), then stops at the first text`, async () => {
    stubSpeech();
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(random);
    try {
      const feed = controlled();
      livePanel(makeReader({ summariseSection: () => feed.stream() }));
      await click("Summarise this section");

      const status = () => screen.getByTestId("status-text").textContent;
      const tip = () => screen.getByTestId("tip-line").textContent;
      expect(status()).toBe(DEVICE_STATUS_LINES[0]);
      expect(status()).toMatch(/\(on your device\)$/);
      expect(screen.getByText("Status")).toBeTruthy();
      const firstTip = tip();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(low - 1);
      });
      expect(status()).toBe(DEVICE_STATUS_LINES[0]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(status()).toBe(DEVICE_STATUS_LINES[1]);
      expect(status()).toMatch(/\(on your device\)$/);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(high - low);
      });
      expect(tip()).not.toBe(firstTip);

      feed.push("- First words.");
      await flush();
      expect(screen.queryByTestId("status-text")).toBeNull();
      expect(screen.queryByTestId("tip-line")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(screen.queryByTestId("status-text")).toBeNull();
      expect(screen.queryByTestId("tip-line")).toBeNull();
      expect(screen.getByTestId("partial").textContent).toBe("- First words.");

      feed.push({ source: "on-device" });
      await flush();
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
}

it("rotates cloud status lines that fit the cloud steps and never claim to be the model's reasoning", async () => {
  stubSpeech();
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  try {
    livePanel(makeReader({ summariseChapter: () => controlled().stream() }));
    await click("Summarise whole chapter");
    await click("Send chapter to Google");
    const status = () => screen.getByTestId("status-text").textContent;
    expect(status()).toBe(CLOUD_STATUS_LINES[0]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000);
    });
    expect(status()).toBe(CLOUD_STATUS_LINES[1]);
    for (const line of CLOUD_STATUS_LINES) expect(line).toMatch(/cloud/);
    expect(screen.queryByTestId("thoughts")).toBeNull();
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it("shows every tip once, in a random order, before any repeats", async () => {
  stubSpeech();
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  try {
    livePanel(makeReader({ summariseSection: () => controlled().stream() }));
    await click("Summarise this section");
    const shown = [screen.getByTestId("tip-line").textContent];
    for (let i = 1; i < TIPS.length; i++) {
      // Random 0.5 makes the delay exactly 10 s, so each step is one tip.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      shown.push(screen.getByTestId("tip-line").textContent);
    }
    expect(new Set(shown).size).toBe(TIPS.length);
    for (const tip of shown) expect(TIPS).toContain(tip);
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it("keeps tips in one list of distinct, plainly worded lines", () => {
  expect(new Set(TIPS).size).toBe(TIPS.length);
  for (const tip of TIPS) expect(tip).toMatch(/^Tip: .+\.$/);
  expect(TIPS.some((tip) => tip.includes("2.5x"))).toBe(true);
});

it("animates the status line only through CSS that reduced motion switches off", () => {
  const css = readFileSync("src/styles.css", "utf8");
  const block = css.slice(css.lastIndexOf("@media (prefers-reduced-motion"));
  expect(css).toMatch(/\.status-text \{[^}]*animation:/);
  expect(css).toMatch(/\.step-active \.step-mark \{[^}]*animation:/);
  expect(block).toContain("animation: none !important");
  expect(block).not.toContain(".status-text");
});

function anonymisePanel(
  onAnonymise: NonNullable<Parameters<typeof AiPanel>[0]["onAnonymise"]>,
) {
  const announce = vi.fn();
  render(
    <AiPanel
      reader={makeReader()}
      section={{ id: "s1", text: "Alice Example wrote to alice@example.test." }}
      chapterId="c1"
      chapterText="x"
      chapterSummary={null}
      onChapterSummary={vi.fn()}
      summary={null}
      onSummary={vi.fn()}
      rate={1}
      onRateChange={vi.fn()}
      announce={announce}
      onAnonymise={onAnonymise}
    />,
  );
  return announce;
}

const MASKED = {
  text: "[PERSON_1] wrote to [EMAIL_1].",
  counts: { PERSON: 1, EMAIL: 1 },
  nano: true,
  note: "",
};

async function pressAnonymise() {
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Anonymise this section" }),
    );
  });
}

it("anonymises this section with the badge, counts and Copy", async () => {
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const onAnonymise = vi.fn(
    async (_section: Section, _signal: AbortSignal) => MASKED,
  );
  anonymisePanel(onAnonymise);
  await pressAnonymise();
  const result = await screen.findByTestId("masked-result");
  expect(onAnonymise.mock.calls[0][0].id).toBe("s1");
  expect(
    (screen.getByLabelText("Masked text") as HTMLTextAreaElement).value,
  ).toBe(MASKED.text);
  expect(result.querySelector("[data-testid=source-badge]")?.textContent).toBe(
    "On device",
  );
  const counts = screen.getByRole("list", { name: "Masked items by type" });
  expect(counts.textContent).toContain("People: 1");
  expect(counts.textContent).toContain("Emails: 1");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  });
  expect(writeText).toHaveBeenCalledWith(MASKED.text);
  expect(screen.getByTestId("copy-note").textContent).toBe(
    "Copied the masked text.",
  );
});

it("labels a pattern-only result and says why", async () => {
  anonymisePanel(async () => ({
    ...MASKED,
    nano: false,
    note: "Gemini Nano is not available in this browser, so names were not masked.",
  }));
  await pressAnonymise();
  await screen.findByTestId("masked-result");
  expect(screen.getByTestId("anon-mode").textContent).toBe(
    "Pattern masking only (Nano unavailable)",
  );
  expect(screen.getByTestId("anon-note").textContent).toMatch(/not available/);
});

it("cancels a running anonymise", async () => {
  let aborted = false;
  const announce = anonymisePanel(
    (_section, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          aborted = true;
          reject(signal.reason);
        });
      }),
  );
  await pressAnonymise();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Cancel anonymising" }));
  });
  expect(aborted).toBe(true);
  expect(announce).toHaveBeenCalledWith("Cancelled. Nothing was sent.");
  expect(screen.queryByTestId("masked-result")).toBeNull();
});

it("shows an alert when anonymising fails", async () => {
  anonymisePanel(async () => {
    throw new Error("boom");
  });
  await pressAnonymise();
  expect((await screen.findByRole("alert")).textContent).toBe(
    "This section could not be anonymised. Try again.",
  );
});
