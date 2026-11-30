import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  LOCAL_VOICE_LABEL,
  ONLINE_VOICE_LABEL,
  VoicePicker,
  pickDefaultVoice,
  useVoiceChoice,
  useVoices,
} from "./VoicePicker";

interface VoiceStub {
  name: string;
  lang: string;
  localService: boolean;
  default?: boolean;
  voiceURI: string;
}

function voice(stub: VoiceStub): SpeechSynthesisVoice {
  return { default: false, ...stub } as SpeechSynthesisVoice;
}

const LOCAL_PLAIN = voice({
  name: "Plain Local",
  lang: "en-US",
  localService: true,
  voiceURI: "plain",
});
const LOCAL_NATURAL = voice({
  name: "Microsoft Aria Natural",
  lang: "en-US",
  localService: true,
  voiceURI: "aria-natural",
});
const LOCAL_DEFAULT = voice({
  name: "Default Local",
  lang: "en-GB",
  localService: true,
  default: true,
  voiceURI: "default-local",
});
const ONLINE_NATURAL = voice({
  name: "Online Natural",
  lang: "en-US",
  localService: false,
  voiceURI: "online-natural",
});
const GOOGLE_ONLINE = voice({
  name: "Google US English",
  lang: "en-US",
  localService: false,
  voiceURI: "google-us",
});
const FRENCH_LOCAL = voice({
  name: "Amélie",
  lang: "fr-CA",
  localService: true,
  voiceURI: "amelie",
});

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("defaults to an on-device Natural or Neural English voice over the browser default", () => {
  expect(pickDefaultVoice([LOCAL_DEFAULT, LOCAL_PLAIN, LOCAL_NATURAL])).toBe(
    LOCAL_NATURAL,
  );
});

it("falls back to the on-device browser default, then any on-device English voice", () => {
  expect(pickDefaultVoice([LOCAL_PLAIN, LOCAL_DEFAULT])).toBe(LOCAL_DEFAULT);
  expect(pickDefaultVoice([LOCAL_PLAIN])).toBe(LOCAL_PLAIN);
});

it("never defaults to an online voice, even one named Natural or Google", () => {
  expect(pickDefaultVoice([ONLINE_NATURAL, GOOGLE_ONLINE])).toBeNull();
  expect(pickDefaultVoice([ONLINE_NATURAL, GOOGLE_ONLINE, LOCAL_PLAIN])).toBe(
    LOCAL_PLAIN,
  );
});

it("ignores voices in other languages and returns null with none to use", () => {
  expect(pickDefaultVoice([FRENCH_LOCAL])).toBeNull();
  expect(pickDefaultVoice([])).toBeNull();
});

/** Renders the hook the way ReadAloud does, so a remount acts like a reload. */
function Harness({
  voices,
  onVoice,
}: {
  voices: readonly SpeechSynthesisVoice[];
  onVoice: (v: SpeechSynthesisVoice | null) => void;
}) {
  const choice = useVoiceChoice(voices);
  onVoice(choice.voice);
  return (
    <VoicePicker
      voices={voices}
      value={choice.voice}
      pending={choice.pending}
      onChoose={choice.choose}
      onConfirm={choice.confirm}
      onCancel={choice.cancel}
    />
  );
}

function renderHarness(voices: readonly SpeechSynthesisVoice[]) {
  const seen: (SpeechSynthesisVoice | null)[] = [];
  render(<Harness voices={voices} onVoice={(v) => seen.push(v)} />);
  return { current: () => seen[seen.length - 1] };
}

it("labels every English voice on device or online, and lists no other language", () => {
  renderHarness([LOCAL_NATURAL, GOOGLE_ONLINE, FRENCH_LOCAL]);
  const select = screen.getByLabelText("Voice") as HTMLSelectElement;
  const texts = Array.from(select.options).map((o) => o.textContent ?? "");
  expect(texts).toHaveLength(2);
  expect(texts[0]).toContain(LOCAL_VOICE_LABEL);
  expect(texts[1]).toContain(ONLINE_VOICE_LABEL);
  expect(texts.join(" ")).not.toContain("Amélie");
  expect(select.value).toBe("aria-natural");
});

it("says so when no voice list exists yet", () => {
  renderHarness([]);
  expect((screen.getByLabelText("Voice") as HTMLSelectElement).disabled).toBe(
    true,
  );
  expect(screen.getByText(/No on-device English voice was found/)).toBeTruthy();
});

it("asks before the first use of an online voice and keeps the old one until confirmed", () => {
  const harness = renderHarness([LOCAL_NATURAL, GOOGLE_ONLINE]);
  fireEvent.change(screen.getByLabelText("Voice"), {
    target: { value: "google-us" },
  });

  expect(screen.getByText(/Google US English is online/)).toBeTruthy();
  expect(harness.current()?.voiceURI).toBe("aria-natural");
  expect(window.localStorage.getItem("reader.voice")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Use online voice" }));
  expect(harness.current()?.voiceURI).toBe("google-us");
  expect(screen.queryByText(/Google US English is online/)).toBeNull();
});

it("the confirm button takes focus when the notice appears", () => {
  renderHarness([LOCAL_NATURAL, GOOGLE_ONLINE]);
  fireEvent.change(screen.getByLabelText("Voice"), {
    target: { value: "google-us" },
  });
  expect(document.activeElement?.textContent).toBe("Use online voice");
});

it("Keep leaves the current voice and dismisses the notice", () => {
  const harness = renderHarness([LOCAL_NATURAL, GOOGLE_ONLINE]);
  fireEvent.change(screen.getByLabelText("Voice"), {
    target: { value: "google-us" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Keep Microsoft Aria/ }));
  expect(harness.current()?.voiceURI).toBe("aria-natural");
  expect(screen.queryByRole("button", { name: "Use online voice" })).toBeNull();
});

it("remembers a local choice across a reload", () => {
  const first = renderHarness([LOCAL_DEFAULT, LOCAL_NATURAL, LOCAL_PLAIN]);
  fireEvent.change(screen.getByLabelText("Voice"), {
    target: { value: "plain" },
  });
  expect(first.current()?.voiceURI).toBe("plain");
  cleanup();

  const reloaded = renderHarness([LOCAL_DEFAULT, LOCAL_NATURAL, LOCAL_PLAIN]);
  expect(reloaded.current()?.voiceURI).toBe("plain");
});

it("remembers a confirmed online voice across a reload, without asking again", () => {
  renderHarness([LOCAL_NATURAL, GOOGLE_ONLINE]);
  fireEvent.change(screen.getByLabelText("Voice"), {
    target: { value: "google-us" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Use online voice" }));
  cleanup();

  const reloaded = renderHarness([LOCAL_NATURAL, GOOGLE_ONLINE]);
  expect(reloaded.current()?.voiceURI).toBe("google-us");
  expect(screen.queryByRole("button", { name: "Use online voice" })).toBeNull();
});

it("ignores a saved online voice that was never confirmed and uses the local default", () => {
  window.localStorage.setItem("reader.voice", "google-us");
  const harness = renderHarness([LOCAL_NATURAL, GOOGLE_ONLINE]);
  expect(harness.current()?.voiceURI).toBe("aria-natural");
});

it("waits for voiceschanged, then offers the voices the browser reports", () => {
  let voices: SpeechSynthesisVoice[] = [];
  const listeners: (() => void)[] = [];
  vi.stubGlobal("speechSynthesis", {
    getVoices: () => voices,
    addEventListener: (_type: string, fn: () => void) => listeners.push(fn),
    removeEventListener: vi.fn(),
  });
  function Probe() {
    const list = useVoices();
    return <p>{`voices: ${list.length}`}</p>;
  }
  render(<Probe />);
  expect(screen.getByText("voices: 0")).toBeTruthy();

  voices = [LOCAL_NATURAL, GOOGLE_ONLINE];
  act(() => {
    for (const fn of listeners) fn();
  });
  expect(screen.getByText("voices: 2")).toBeTruthy();
});
