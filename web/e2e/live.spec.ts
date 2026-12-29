import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";

const sql = (q: string) => execFileSync("docker", ["compose", "exec", "-T", "timescaledb", "psql", "-U", "rig", "-d", "rigsignal", "-Atc", q], { cwd: "..", encoding: "utf8" }).trim();

test("figures on screen match the database", async ({ page }) => {
  await page.goto("/app");
  await expect(page.getByText(/Last reading (just now|\d+ s ago)/).first()).toBeVisible();
  const figure = async (name: RegExp) => (await page.getByRole("link", { name }).locator(".figures").innerText()).replace(/\D/g, "");
  expect(await figure(/Alarms raised, last 24 h/)).toBe(sql("SELECT count(*) FROM alarms WHERE raised_at > now() - interval '24 hours'"));
  expect(await figure(/Alarms to acknowledge/)).toBe(sql("SELECT count(*) FROM alarms WHERE state IN ('unacknowledged','returned')"));
  await page.goto("/app/alarms");
  await expect(page.getByText(`of ${sql("SELECT count(*) FROM alarms")} alarms`)).toBeVisible();
});

test("acknowledging an alarm reaches the detector and the database", async ({ page }) => {
  const id = sql("SELECT id FROM alarms WHERE state IN ('unacknowledged','returned') ORDER BY id LIMIT 1");
  test.skip(!id, "no alarm is waiting to be acknowledged");
  await page.goto(`/app/alarms?alarm=${id}`);
  await page.getByLabel("Your name").fill("Browser test");
  await page.getByRole("button", { name: "Acknowledge" }).click();
  await expect(page.getByText("Acknowledged by Browser test").first()).toBeVisible({ timeout: 15_000 });
  expect(sql(`SELECT acked_by FROM alarms WHERE id = ${id}`)).toBe("Browser test");
});
