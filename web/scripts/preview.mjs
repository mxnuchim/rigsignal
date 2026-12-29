// Takes the pictures of the app used on the introduction page and in the README.
// Run against a preview of the recorded build, so they can be repeated:
//   npm run build:recorded && npx vite preview --mode recorded
import { chromium } from "@playwright/test";
const base = process.argv[2] ?? "http://localhost:4173";
const out = new URL("../src/assets/", import.meta.url).pathname;
const b = await chromium.launch({ channel: "chrome" });
await Promise.all(["light", "dark"].map(async (theme) => {
  const page = await b.newPage({ viewport: { width: 1440, height: 850 }, deviceScaleFactor: 2, colorScheme: theme, timezoneId: "UTC" });
  await page.goto(`${base}/app`);
  await page.getByText("Every pump").waitFor();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${out}app-${theme}.png` });
}));
await b.close();
