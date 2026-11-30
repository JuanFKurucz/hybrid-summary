import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  server: {
    watch: {
      ignored: ["**/dist/**"],
    },
  },
  test: {
    environment: "jsdom",
    environmentMatchGlobs: [["scripts/**", "node"]],
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.{mjs,js,ts}"],
  },
});
