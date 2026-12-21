import { defineConfig } from "@playwright/test";

const PORT = Number(process.env.PW_PORT ?? 3310);
const READY_PORT = Number(process.env.PW_READY_PORT ?? 3311);
export const BASE = `http://localhost:${PORT}`;

// Headed browser tests against an isolated demo stack (fake OFMAPI + fake AI + in-process Postgres).
// npm run test:browser          → visible browser, slowed down slightly so you can watch
// npm run test:browser:headless → no window (CI)
export default defineConfig({
  testDir: "./specs",
  outputDir: "../../test-results/browser",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: BASE,
    headless: true, // `--headed` (npm run test:browser) overrides this
    actionTimeout: 10_000,
    navigationTimeout: 60_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: { slowMo: process.env.PW_SLOWMO ? Number(process.env.PW_SLOWMO) : 0 },
  },
  webServer: {
    command: "node --conditions=react-server tests/browser/server.ts",
    cwd: "../..",
    url: `http://localhost:${READY_PORT}/ready`,
    reuseExistingServer: false,
    timeout: 180_000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    stdout: "pipe",
    stderr: "pipe",
  },
});
