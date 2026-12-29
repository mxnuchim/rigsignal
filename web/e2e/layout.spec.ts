import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const PAGES = ["/", "/app", "/app/pumps", "/app/pumps/S02/P01", "/app/pumps/S02/P01?view=table", "/app/alarms", "/app/alarms?alarm=62", "/app/stations", "/app/data", "/app/results"];

// Every page, five widths, both themes: nothing wider than the screen, no
// console noise, and no accessibility problem that a scan can find.
for (const theme of ["light", "dark"] as const)
  for (const width of [375, 768, 1024, 1280, 1920])
    test(`${width}px ${theme}`, async ({ browser, baseURL }) => {
      test.setTimeout(90_000);
      const context = await browser.newContext({ viewport: { width, height: width < 700 ? 812 : 900 }, colorScheme: theme, reducedMotion: "reduce", timezoneId: "UTC", baseURL });
      const page = await context.newPage();
      const noise: string[] = [];
      page.on("console", (m) => ["error", "warning"].includes(m.type()) && noise.push(m.text()));
      page.on("pageerror", (e) => noise.push(e.message));
      for (const p of PAGES) {
        await page.goto(p);
        await page.getByRole("heading", { level: p.includes("alarm=") ? 2 : 1 }).first().waitFor();
        await page.waitForLoadState("networkidle");
        expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${p} fits`).toBeLessThanOrEqual(0);
        const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
        expect.soft(violations.map((v) => `${p}: ${v.id}: ${v.nodes.slice(0, 2).map((n) => `${n.target} ${n.failureSummary?.split("\n")[1] ?? ""}`).join(" | ")}`)).toEqual([]);
      }
      expect(noise).toEqual([]);
      await context.close();
    });
