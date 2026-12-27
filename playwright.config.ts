import { defineConfig, devices } from "@playwright/test";

const useDist = process.env.PLAYWRIGHT_MODE === "dist";
const port = process.env.PLAYWRIGHT_PORT ?? (useDist ? "5174" : "5173");
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./e2e",
  outputDir: useDist ? "./test-results/playground-dist" : "./test-results/playground-source",
  metadata: { playgroundMode: useDist ? "dist" : "source" },
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  webServer: {
    command: `pnpm run ${useDist ? "play:dist" : "play"} --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: !process.env.CI && !useDist,
    timeout: 120_000,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
