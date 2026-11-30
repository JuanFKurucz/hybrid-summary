import { describe, expect, it } from "vitest";
import config from "../vite.config.ts";

describe("vitest configuration for scripts", () => {
  it("discovers scripts/*.test.mjs in the node environment", () => {
    const include = config.test?.include ?? [];
    const envGlobs = config.test?.environmentMatchGlobs ?? [];
    expect(typeof globalThis.window).toBe("undefined");
    expect(include).toContain("src/**/*.test.{ts,tsx}");
    expect(include).toContain("scripts/**/*.test.{mjs,js,ts}");
    expect(envGlobs).toContainEqual(["scripts/**", "node"]);
  });
});
