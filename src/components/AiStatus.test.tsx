// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  AI_STATUS_MESSAGE,
  AiStatus,
  type AiStatusValue,
  deriveAiStatus,
} from "./AiStatus";
import type { ModelReadiness } from "./ModelStatus";

afterEach(cleanup);

const CASES: [AiStatusValue, ModelReadiness, boolean][] = [
  ["ready", { state: "ready" }, true],
  ["ready", { state: "available" }, true],
  ["preparing", { state: "checking" }, true],
  ["preparing", { state: "warming" }, true],
  ["preparing", { state: "downloading", progress: 10 }, true],
  ["preparing", { state: "downloadable" }, true],
  ["unavailable", { state: "unsupported" }, true],
  ["needs-setup", { state: "ready" }, false],
  ["needs-setup", { state: "unsupported" }, false],
];

describe("AiStatus", () => {
  it.each(CASES)("%s: derives from one value", (status, readiness, ok) => {
    expect(deriveAiStatus(readiness, ok)).toBe(status);
  });

  it.each(CASES)(
    "%s (%j, configured=%s) renders exactly one message",
    (status, readiness, ok) => {
      render(<AiStatus readiness={readiness} aiConfigured={ok} />);
      const root = screen.getByTestId("ai-status");
      expect(root.getAttribute("data-status")).toBe(status);
      const shown = Object.values(AI_STATUS_MESSAGE).filter((message) =>
        root.textContent?.includes(message),
      );
      expect(shown).toEqual([AI_STATUS_MESSAGE[status]]);
    },
  );

  it("keeps jargon out of the main line and behind Technical details", () => {
    for (const message of Object.values(AI_STATUS_MESSAGE)) {
      expect(message).not.toMatch(/firebase|gemini|nano/i);
    }
    render(<AiStatus readiness={{ state: "ready" }} aiConfigured={false} />);
    const details = screen.getByText("Technical details").closest("details");
    expect(details?.textContent).toMatch(/Firebase/);
    expect(details?.hasAttribute("open")).toBe(false);
    expect(
      screen.getByRole("link", { name: /README/ }).getAttribute("href"),
    ).toContain("#set-up-firebase");
  });
});
