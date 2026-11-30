// Seven reader paths, run through the real App, AiPanel, reader and error
// classifier against a mocked Firebase SDK boundary.
// Mocked tests cannot prove Gemini Nano works: they only show our code handles
// the answers the SDK gives. Real-device checks (the On device and Cloud
// labels on real hardware) are recorded in docs/demo.md.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { createFirebaseReader } from "./ai/firebase";

// Stub only the SDK boundary: the reader, classifier and UI stay real.
const sdk = vi.hoisted(() => ({
  initializeApp: vi.fn(() => ({})),
  initializeAppCheck: vi.fn(() => ({})),
  getAI: vi.fn(() => ({})),
  getGenerativeModel: vi.fn(),
  initializeDeviceModel: vi.fn<() => Promise<unknown>>(),
  generateContentStream: vi.fn<(prompt: string) => Promise<unknown>>(),
  // The whole-chapter summary is non-streaming (#62).
  generateContent: vi.fn<(prompt: string) => Promise<unknown>>(),
}));

vi.mock("firebase/app", () => ({ initializeApp: sdk.initializeApp }));
vi.mock("firebase/app-check", () => ({
  ReCaptchaEnterpriseProvider: class {},
  initializeAppCheck: sdk.initializeAppCheck,
}));
vi.mock("firebase/ai", () => ({
  GoogleAIBackend: class {},
  getAI: sdk.getAI,
  getGenerativeModel: sdk.getGenerativeModel,
}));

const SUMMARY = "- Alice falls into a rabbit hole.";
const QUESTION = "Who is the narrator talking to?";
const RAW_DETAIL = "internal-request-detail";

function answer(source: "on_device" | "in_cloud", text = SUMMARY) {
  return {
    stream: (async function* () {
      yield { text: () => text };
    })(),
    response: Promise.resolve({ inferenceSource: source }),
  };
}

// App-level tests load the whole page; a busy machine can pass the 5 s default.
// Local to this file: the global default in vite.config.ts stays as it is.
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("FIREBASE_APPCHECK_DEBUG_TOKEN", undefined);
  window.localStorage.clear();
  sdk.initializeApp.mockReturnValue({});
  sdk.initializeAppCheck.mockReturnValue({});
  sdk.getAI.mockReturnValue({});
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  sdk.initializeDeviceModel.mockResolvedValue(undefined);
  sdk.generateContentStream.mockImplementation(async () => answer("on_device"));
  sdk.getGenerativeModel.mockReturnValue({
    initializeDeviceModel: sdk.initializeDeviceModel,
    generateContentStream: sdk.generateContentStream,
    generateContent: sdk.generateContent,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openBook(availability = "available") {
  const reader = createFirebaseReader({
    VITE_FIREBASE_API_KEY: "test-value",
    VITE_FIREBASE_PROJECT_ID: "test-value",
    VITE_FIREBASE_APP_ID: "test-value",
    VITE_APPCHECK_SITE_KEY: "test-value",
  });
  await act(async () => {
    render(
      <App
        reader={reader}
        languageModel={{ availability: async () => availability }}
      />,
    );
  });
  await click("Try the sample book");
}

async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

async function goToSecondSection() {
  await click("Next section");
  expect(position()).toMatch(/^Section 2 of \d+$/);
}

function position() {
  return screen.getByRole("heading", { name: /^Section \d+ of \d+$/ })
    .textContent;
}

function typeQuestion() {
  const input = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Ask about this section",
  });
  fireEvent.change(input, { target: { value: QUESTION } });
  return input;
}

/** The badge must equal the source the stub reported, in data and in words. */
function expectBadge(region: HTMLElement, source: "on-device" | "cloud") {
  const badge = within(region).getByTestId("source-badge");
  expect(badge.getAttribute("data-source")).toBe(source);
  expect(badge.textContent).toBe(source === "cloud" ? "Cloud" : "On device");
}

/** A failure shows one card, no badge, and the reader has lost nothing. */
function expectFailure(
  title: string,
  before: string | null,
  input: HTMLInputElement,
) {
  const card = screen.getByTestId("problem-card");
  expect(within(card).getByRole("heading").textContent).toBe(title);
  expect(within(card).getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(card.textContent).not.toContain(RAW_DETAIL);
  expect(screen.queryByTestId("source-badge")).toBeNull();
  expect(position()).toBe(before);
  expect(input.value).toBe(QUESTION);
}

describe("reader hybrid paths", () => {
  it("on-device section summary is labelled On device", async () => {
    sdk.generateContentStream.mockResolvedValue(answer("on_device"));
    await openBook();
    await click("Summarise this section");
    const result = screen.getByTestId("section-summary");
    expect(
      within(result).getByText("Alice falls into a rabbit hole."),
    ).toBeTruthy();
    expectBadge(result, "on-device");
    expect(screen.getByRole("status").textContent).toBe(
      "Section summary ready (On device).",
    );
    expect(sdk.getGenerativeModel.mock.calls[0]?.[1]).toMatchObject({
      mode: "only_on_device",
    });
  });

  it("on-device unavailable offers the cloud and sends nothing until confirmed", async () => {
    sdk.initializeDeviceModel.mockRejectedValue(new Error("unavailable"));
    sdk.generateContentStream.mockRejectedValueOnce(new Error("unavailable"));
    await openBook("unsupported");
    await click("Summarise this section");
    expect(screen.getByTestId("unavailable-offer").textContent).toContain(
      "free tier may use the text",
    );
    expect(screen.queryByTestId("section-summary")).toBeNull();
    expect(sdk.generateContentStream).toHaveBeenCalledTimes(1);

    sdk.generateContentStream.mockResolvedValueOnce(answer("in_cloud"));
    await click("Send section to Google");
    expectBadge(screen.getByTestId("section-summary"), "cloud");
    expect(sdk.generateContentStream).toHaveBeenCalledTimes(2);
    expect(sdk.getGenerativeModel.mock.calls[1]?.[1]).toMatchObject({
      mode: "only_in_cloud",
    });
  });

  it("a model still downloading offers the cloud instead of using it silently", async () => {
    // The download never finishes: the request must not wait for it.
    sdk.initializeDeviceModel.mockReturnValue(new Promise(() => {}));
    sdk.generateContentStream.mockRejectedValueOnce(
      new Error("model not ready: downloading"),
    );
    await openBook("downloading");
    expect(screen.getByText(/Downloading on-device model/)).toBeTruthy();
    await click("Summarise this section");
    expect(screen.getByTestId("unavailable-offer")).toBeTruthy();
    expect(screen.queryByTestId("section-summary")).toBeNull();
    expect(sdk.generateContentStream).toHaveBeenCalledTimes(1);
  });

  it("a whole chapter goes to the cloud after the notice and is labelled Cloud", async () => {
    sdk.generateContent.mockResolvedValue({
      response: {
        text: () => "- The whole chapter.",
        inferenceSource: "in_cloud",
      },
    });
    await openBook();
    await click("Summarise whole chapter");
    // Nothing is sent before the reader confirms.
    expect(sdk.generateContent).not.toHaveBeenCalled();
    await click("Send chapter to Google");
    expectBadge(screen.getByTestId("chapter-summary"), "cloud");
    expect(sdk.getGenerativeModel.mock.calls[0]?.[1]).toMatchObject({
      mode: "only_in_cloud",
    });
    expect(sdk.generateContent).toHaveBeenCalledTimes(1);
    expect(sdk.generateContentStream).not.toHaveBeenCalled();
  });

  it("cloud quota exhausted keeps the reading position and the question", async () => {
    sdk.generateContentStream.mockRejectedValue({
      code: "fetch-error",
      status: 429,
      message: `resource-exhausted ${RAW_DETAIL}`,
    });
    await openBook();
    await goToSecondSection();
    const before = position();
    const input = typeQuestion();
    await click("Ask");
    expectFailure("Cloud quota used up", before, input);
    expect(screen.getByTestId("problem-card").textContent).toContain(
      "No upgrade is needed",
    );
  });

  it("App Check denied keeps the reading position and the question", async () => {
    sdk.generateContentStream.mockRejectedValue(
      new Error(`AppCheck token rejected ${RAW_DETAIL}`),
    );
    await openBook();
    await goToSecondSection();
    const before = position();
    const input = typeQuestion();
    await click("Ask");
    expectFailure("App Check rejected the request", before, input);
    expect(screen.getByTestId("problem-card").textContent).toContain(
      "App Check",
    );
  });

  it("offline keeps the reading position and the question, then Retry recovers", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    sdk.generateContentStream.mockRejectedValueOnce(
      new Error(`Failed to fetch ${RAW_DETAIL}`),
    );
    await openBook();
    await goToSecondSection();
    const before = position();
    const input = typeQuestion();
    await click("Ask");
    expectFailure("You are offline", before, input);

    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    sdk.generateContentStream.mockResolvedValueOnce(
      answer("in_cloud", "Her sister."),
    );
    await click("Retry");
    expectBadge(screen.getByTestId("answer"), "cloud");
    expect(screen.queryByTestId("problem-card")).toBeNull();
    expect(position()).toBe(before);
    expect(input.value).toBe(QUESTION);
  });
});
