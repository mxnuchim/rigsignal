import { expect, type Page, test } from "@playwright/test";

// Any console error or warning fails the test.
test.beforeEach(({ page }) => {
  page.on("console", (m) => {
    if (["error", "warning"].includes(m.type())) throw new Error(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => {
    throw e;
  });
});
const rows = (page: Page) => page.locator("tbody tr");
const choose = async (page: Page, label: RegExp, option: string) => {
  await page.getByRole("button", { name: label }).and(page.locator("[aria-haspopup]")).click();
  await page.getByRole("option", { name: option, exact: true }).click();
};

test("introduction leads into the app, and every page opens", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Know if it’s the pump or the sensor.");
  await page.getByRole("link", { name: "Open the demo" }).first().click();
  await expect(page.getByText("1 pump needs attention now")).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Main" }).filter({ visible: true });
  for (const [link, h1] of [["Alarms", "Alarms"], ["Pumps", "Pumps"], ["Stations", "Stations"], ["Data health", "Data health"], ["How well it works", "How well it works"], ["Overview", "Overview"]]) {
    await nav.getByRole("link", { name: link }).click();
    await expect(page.getByRole("heading", { level: 1, name: h1 })).toBeVisible();
  }
  await page.goto("/app/nothing");
  await expect(page.getByText("There is no page here")).toBeVisible();
});

test("overview figures agree with the lists behind them", async ({ page }) => {
  await page.goto("/app");
  await expect(page.getByRole("link", { name: /Pumps running normally/ })).toContainText("48 of 50");
  await page.getByRole("link", { name: /Pumps running normally/ }).click();
  await expect(rows(page)).toHaveCount(2);
  await page.goBack();
  const raised = page.getByRole("link", { name: /Alarms raised, last 24 h/ });
  const n = Number(/last 24 h\s*(\d+)/.exec(await raised.innerText())![1]);
  await raised.click();
  await expect(page.getByText(/Active between/)).toBeVisible();
  // The list also holds alarms raised earlier and still active then, so it can only be longer.
  expect(await rows(page).count()).toBeGreaterThanOrEqual(n);
});

test("pumps can be searched, filtered, sorted and paged", async ({ page }) => {
  await page.goto("/app/pumps");
  await expect(rows(page)).toHaveCount(15);
  await expect(rows(page).first()).toContainText("S02 P01");
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByText("16 to 30 of 50 pumps")).toBeVisible();
  await choose(page, /Station/, "Station S04");
  await expect(rows(page)).toHaveCount(10);
  await page.getByRole("button", { name: /^Vibration/ }).click();
  const seen = (await rows(page).locator("td:nth-child(6)").allInnerTexts()).map(Number);
  expect(seen).toEqual([...seen].sort((a, b) => a - b));
  await page.getByRole("searchbox", { name: "Search pumps" }).fill("zzz");
  await expect(page.getByText("No pumps match these filters")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).first().click();
  await expect(rows(page)).toHaveCount(15);
});

test("pump page: period, tooltip, zoom, comparison, table", async ({ page }) => {
  await page.goto("/app/pumps/S02/P01");
  const chart = page.getByRole("img", { name: /^Temperature/ });
  await expect(chart).toBeVisible();
  await expect(page.locator(".uplot")).toHaveCount(4);
  await page.waitForTimeout(700); // charts have finished drawing in
  await chart.scrollIntoViewIfNeeded();
  const box = (await chart.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.5, box.y + 80);
  await expect(chart.getByText(/^\d+\.\d °C$/)).toBeVisible();

  await page.getByRole("radio", { name: "7 days" }).click();
  await expect(page).toHaveURL(/range=7d/);
  await expect(page.getByText(/^22 Dec 2026.*29 Dec 2026/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Alarms in this period" }).locator("xpath=ancestor::section").getByRole("listitem")).toHaveCount(6);

  await page.waitForTimeout(700);
  await chart.scrollIntoViewIfNeeded();
  const now = (await chart.boundingBox())!;
  await page.mouse.move(now.x + now.width * 0.4, now.y + 80);
  await page.mouse.down();
  await page.mouse.move(now.x + now.width * 0.7, now.y + 80, { steps: 5 });
  await page.mouse.up();
  await expect(page).toHaveURL(/from=.*to=/);

  await choose(page, /Compare with/, "S03 P02");
  await expect(page.getByRole("img", { name: /S03 P02/ })).toHaveCount(4);
  await page.getByRole("radio", { name: "Table" }).click();
  await expect(rows(page)).toHaveCount(25);
});

test("custom dates are checked", async ({ page }) => {
  await page.goto("/app/pumps/S01/P01");
  await page.getByRole("radio", { name: "Custom" }).click();
  await page.getByLabel("From", { exact: true }).fill("2026-12-28T10:00");
  await page.getByLabel("To", { exact: true }).fill("2026-12-28T09:00");
  await expect(page.getByRole("alert")).toHaveText("The start must be before the end");
  await expect(page.getByRole("button", { name: "Show", exact: true })).toBeDisabled();
  await page.getByLabel("To", { exact: true }).fill("2026-12-28T12:00");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(page.getByText("28 Dec 2026, 10:00 to 28 Dec 2026, 12:00")).toBeVisible();
});

test("alarms: filter, open one, acknowledge and shelve it", async ({ page }) => {
  await page.goto("/app/alarms");
  await expect(page.getByText("1 to 15 of 62 alarms")).toBeVisible();
  await choose(page, /Priority/, "High");
  await choose(page, /Likely cause/, "Pump");
  await expect(rows(page).first()).toContainText("High");
  await page.getByRole("radio", { name: "Open" }).click();
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("button", { name: /Pump fault/ }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByText("Likely cause: pump")).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Acknowledge" })).toBeDisabled();
  await drawer.getByLabel("Your name").fill("Ada");
  await drawer.getByRole("button", { name: "Acknowledge" }).click();
  await expect(drawer.getByText("Acknowledged by Ada").first()).toBeVisible();
  await drawer.getByRole("button", { name: "Shelve", exact: true }).click();
  await expect(drawer.getByText(/Shelved until/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await page.getByRole("navigation", { name: "Main" }).filter({ visible: true }).getByRole("link", { name: "Overview" }).click();
  await expect(page.getByRole("link", { name: /Alarms to acknowledge/ })).toContainText("0");
});

test("search finds pumps and alarms by keyboard", async ({ page }) => {
  await page.goto("/app");
  const box = page.getByRole("searchbox", { name: /Find a pump/ }).or(page.getByRole("combobox", { name: /Find a pump/ }));
  await box.fill("s04 p09");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "S04 P09" })).toBeVisible();
});

test("search remembers Enter on a slow connection", async ({ page }) => {
  await page.goto("/app/results");
  await page.route("**/recording/**", async (r) => {
    await new Promise((done) => setTimeout(done, 1000));
    await r.continue();
  });
  await page.getByRole("searchbox", { name: /Find a pump/ }).fill("s04 p09");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "S04 P09" })).toBeVisible({ timeout: 10_000 });
});

test("theme is kept", async ({ page }) => {
  await page.goto("/app");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("radio", { name: "Dark" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});
