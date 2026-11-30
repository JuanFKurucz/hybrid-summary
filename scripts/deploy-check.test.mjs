import assert from "node:assert/strict";
import { checkEnv } from "./deploy-check.mjs";

// Runs under both `node --test` (ci:fast) and vitest, which also collects scripts/**/*.test.mjs.
// Under vitest a node:test file reports "No test suite found", which failed ci:pr on main.
const { test } = process.env.VITEST
  ? await import("vitest")
  : await import("node:test");

test("fails when the debug flag is true", () => {
  assert.match(
    checkEnv("VITE_APPCHECK_DEBUG=true\n"),
    /VITE_APPCHECK_DEBUG=true/,
  );
  assert.ok(checkEnv('A=1\r\nVITE_APPCHECK_DEBUG = "TRUE"\r\n'));
});

test("ignores inline comments like Vite does", () => {
  assert.ok(checkEnv("VITE_APPCHECK_DEBUG=true # production\n"));
  assert.ok(checkEnv('VITE_APPCHECK_DEBUG="true" # production\n'));
  assert.equal(checkEnv("VITE_APPCHECK_DEBUG=false # true\n"), null);
  // Vite reads `true#production` as `true`: no space is needed before the comment.
  assert.ok(checkEnv("VITE_APPCHECK_DEBUG=true#production\n"));
  assert.ok(checkEnv("VITE_APPCHECK_DEBUG=true\t#production\n"));
  assert.equal(checkEnv("VITE_APPCHECK_DEBUG=false#true\n"), null);
});

test("passes when empty, false, absent or commented", () => {
  assert.equal(checkEnv("VITE_APPCHECK_DEBUG=\n"), null);
  assert.equal(checkEnv("VITE_APPCHECK_DEBUG=false"), null);
  assert.equal(checkEnv(""), null);
  assert.equal(checkEnv("# VITE_APPCHECK_DEBUG=true"), null);
});
