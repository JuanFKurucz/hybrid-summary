// Fails when .env.production.local would ship the App Check debug provider.
// Usage: npm run deploy:check
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = ".env.production.local";

/** Returns an error message, or null when the env text is safe to deploy. */
export function checkEnv(text) {
  let value = "";
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(
      /^\s*(?:export\s+)?VITE_APPCHECK_DEBUG\s*=\s*(.*?)\s*$/,
    );
    if (!m) continue;
    // Match dotenv (what Vite uses): a quoted value ends at its closing quote,
    // an unquoted one ends at the first "#", with or without a space before it.
    const q = m[1].match(/^(["'`])(.*?)\1/);
    value = q ? q[2] : m[1].replace(/#.*$/, "").trim();
  }
  if (value.toLowerCase() === "true") {
    return `${FILE} sets VITE_APPCHECK_DEBUG=true. Leave it empty before building for production, or the deployed app ships the App Check debug provider.`;
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const error = existsSync(FILE) ? checkEnv(readFileSync(FILE, "utf8")) : null;
  if (error) {
    console.error(`deploy:check failed: ${error}`);
    process.exit(1);
  }
  console.log("deploy:check ok: the App Check debug flag is not set to true.");
}
