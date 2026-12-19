import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.test.jsonc" },
      miniflare: {
        // Fake values for tests only. Real secrets live in Cloudflare.
        bindings: {
          ALLOWED_GITHUB_LOGIN: "test-owner",
          GARMIN_API_KEY: "test-garmin-key",
          GITHUB_CLIENT_ID: "test-client",
          GITHUB_CLIENT_SECRET: "test-secret",
          SESSION_SECRET: "test-session-secret-that-is-at-least-32-chars",
        },
      },
    }),
  ],
  test: { include: ["test/**/*.test.ts"] },
});
