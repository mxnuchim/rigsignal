import { defineConfig } from "@playwright/test";

// "recorded" needs only a build, or HOSTED_URL=https://... to test a deployed copy. "live" needs the whole stack: make demo
const hosted = process.env.HOSTED_URL;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: 3,
  retries: 1, // Chrome sometimes hangs while starting, before any page opens. Retried tests are still reported as flaky.
  timeout: 30_000,
  use: { channel: "chrome", locale: "en-GB", timezoneId: "UTC", trace: "retain-on-failure" },
  projects: [
    { name: "recorded", testMatch: /(app|layout)\.spec\.ts/, use: { baseURL: hosted ?? "http://localhost:4173" } },
    { name: "live", testMatch: /live\.spec\.ts/, use: { baseURL: "http://localhost:8080" } },
  ],
  webServer: hosted ? undefined : { command: "npx vite preview --mode recorded --port 4173 --strictPort", url: "http://localhost:4173", reuseExistingServer: true },
});
