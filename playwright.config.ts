import { defineConfig, devices } from "@playwright/test"

// The wrapper owns the backend and app servers. Never fall back to shared config.
if (
  process.env.E2E_ISOLATED !== "1" ||
  process.env.PUBLIC_CONVEX_URL !== "http://127.0.0.1:33210" ||
  process.env.PUBLIC_CONVEX_SITE_URL !== "http://127.0.0.1:33211"
) {
  throw new Error("Ejecuta pnpm e2e para usar un Convex desechable")
}

const WEB_PORT = 4327
const BUSINESS_PORT = 4328
const webURL = `http://localhost:${WEB_PORT}`
const businessURL = `http://localhost:${BUSINESS_PORT}`

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  // Dev servers compile routes on first hit, so keep the per-test budget generous.
  timeout: 90_000,
  expect: { timeout: 15_000 },
  use: {
    trace: "off",
    screenshot: "off",
    video: "off",
  },
  webServer: [
    {
      command: `PUBLIC_BUSINESS_URL=${businessURL} pnpm --filter web exec astro dev --ignore-lock --port ${WEB_PORT}`,
      url: webURL,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `pnpm --filter business exec astro dev --ignore-lock --port ${BUSINESS_PORT}`,
      url: `${businessURL}/register`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
  projects: [
    {
      name: "web",
      testDir: "./e2e/web",
      use: { ...devices["Desktop Chrome"], baseURL: webURL },
    },
    {
      name: "business",
      testDir: "./e2e/business",
      use: { ...devices["Desktop Chrome"], baseURL: businessURL },
    },
  ],
})
