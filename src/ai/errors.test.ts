import { afterEach, expect, it, vi } from "vitest";
import { classifyFailure } from "./errors";

afterEach(() => {
  vi.unstubAllEnvs();
});

it("maps each failure kind to its own message", () => {
  const cases = [
    [{ code: "firebase/app-check/token-rejected" }, true, "app-check"],
    [{ code: "AI/quota-exceeded", message: "429" }, true, "quota"],
    [new TypeError("Failed to fetch"), true, "offline"],
    [new Error("anything"), false, "offline"],
    [
      new Error("On-device model is still downloading"),
      true,
      "model-downloading",
    ],
    [new Error("boom"), true, "other"],
    [{ code: "AI/parse-failed" }, true, "cut-off"],
  ] as const;
  const messages = new Set<string>();
  for (const [error, online, kind] of cases) {
    const failure = classifyFailure(error, online);
    expect(failure.kind).toBe(kind);
    messages.add(failure.message);
  }
  expect(messages.size).toBe(6);
});

it("gives a cut-off stream its own readable message", () => {
  const failure = classifyFailure(
    Object.assign(new Error("Failed to parse stream"), {
      code: "AI/parse-failed",
    }),
    true,
  );
  expect(failure.kind).toBe("cut-off");
  expect(failure.message).toBe("The cloud answer was cut off. Press Retry.");
  expect(failure.message).not.toMatch(/parse|AI\//);
  expect(classifyFailure(new Error("Failed to parse stream"), true).kind).toBe(
    "cut-off",
  );
});

it("reports offline before a parse failure when the device is offline", () => {
  expect(classifyFailure({ code: "AI/parse-failed" }, false).kind).toBe(
    "offline",
  );
});

it("never echoes the raw error text", () => {
  const secret = "AIzaSECRETKEY project-id-123 token=abc";
  for (const error of [
    new Error(secret),
    { code: "app-check/x", message: secret },
    { code: "quota", message: secret },
  ]) {
    expect(classifyFailure(error, true).message).not.toContain("SECRET");
    expect(classifyFailure(error, true).message).not.toContain("project-id");
  }
});

it("keeps the reader's length-limit message", () => {
  const text =
    "The section is 12,500 characters; at most 12,000 fit. Select a shorter piece.";
  const failure = classifyFailure(new Error(text), true);
  expect(failure.kind).toBe("other");
  expect(failure.message).toBe(text);
});

it("names the missing setting and says to restart the dev server", () => {
  const failure = classifyFailure(
    new Error("Set VITE_APPCHECK_SITE_KEY in .env.local before summarising."),
    true,
  );
  expect(failure.kind).toBe("config");
  expect(failure.message).toContain("VITE_APPCHECK_SITE_KEY");
  expect(failure.message).toContain("restart npm run dev");
});

it("hides the developer hint on a production build", () => {
  vi.stubEnv("PROD", true);
  const failure = classifyFailure(
    new Error("Set VITE_APPCHECK_SITE_KEY in .env.local before summarising."),
    true,
  );
  expect(failure.kind).toBe("config");
  expect(failure.message).toBe("This copy of the app isn't configured yet.");
  expect(failure.message).not.toMatch(/\.env|npm run|VITE_/);
});

it("gives every required setting the config message", () => {
  for (const name of [
    "VITE_FIREBASE_API_KEY",
    "VITE_FIREBASE_PROJECT_ID",
    "VITE_FIREBASE_APP_ID",
    "VITE_APPCHECK_SITE_KEY",
  ]) {
    const failure = classifyFailure(
      new Error(`Set ${name} in .env.local before summarising.`),
      false,
    );
    expect(failure.kind).toBe("config");
    expect(failure.message).toContain(name);
  }
});

it("does not treat other text as a setting name", () => {
  const text = "Set token=abc in .env.local before summarising.";
  const failure = classifyFailure(new Error(text), true);
  expect(failure.kind).toBe("other");
  expect(failure.message).not.toContain("abc");
});

it("classifies invalid VITE_APPCHECK_DEBUG as a config error", () => {
  for (const online of [true, false]) {
    const failure = classifyFailure(
      new Error("VITE_APPCHECK_DEBUG must be empty, false, or true."),
      online,
    );
    expect(failure.kind).toBe("config");
    expect(failure.message).toContain("VITE_APPCHECK_DEBUG");
    expect(failure.message).toContain("restart npm run dev");
  }
});

it("classifies surrounding-whitespace setting errors as config errors", () => {
  for (const name of [
    "VITE_FIREBASE_API_KEY",
    "VITE_APPCHECK_SITE_KEY",
    "VITE_FIREBASE_AUTH_DOMAIN",
  ]) {
    const failure = classifyFailure(
      new Error(`${name} must be a string without surrounding whitespace.`),
      false,
    );
    expect(failure.kind).toBe("config");
    expect(failure.message).toContain(name);
    expect(failure.message).toContain("restart npm run dev");
  }
  const secret = classifyFailure(
    new Error("token=abc must be a string without surrounding whitespace."),
    true,
  );
  expect(secret.kind).toBe("other");
  expect(secret.message).not.toContain("abc");
});
