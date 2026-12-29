import { defineConfig } from "@playwright/test";

// "recorded" needs only a build. "live" needs the whole stack: make demo
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: 3,
  timeout: 30_000,
  use: { channel: "chrome", locale: "en-GB", timezoneId: "UTC", trace: "retain-on-failure" },
  projects: [
    { name: "recorded", testMatch: /(app|layout)\.spec\.ts/, use: { baseURL: "http://localhost:4173" } },
    { name: "live", testMatch: /live\.spec\.ts/, use: { baseURL: "http://localhost:8080" } },
  ],
  webServer: { command: "npx vite preview --mode recorded --port 4173 --strictPort", url: "http://localhost:4173", reuseExistingServer: true },
});
