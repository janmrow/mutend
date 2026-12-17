import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:4175",
  },
  webServer: {
    command: "node server.mjs",
    url: "http://127.0.0.1:4175/",
    reuseExistingServer: false,
    stdout: "ignore",
    stderr: "ignore",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
