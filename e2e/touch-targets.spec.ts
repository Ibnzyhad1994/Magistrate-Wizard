// Runs in CI only (the authenticated Playwright smokes job, against local
// Supabase and its seed). It is not part of the local test loop, and nobody
// is expected to run it on a developer machine.
import { expect, test } from "@playwright/test";
import { signInAsSeedAdmin } from "./helpers";
import { expectTouchTargets, PHONE } from "./touch-target-audit";

test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

test.describe("touch targets at 390 x 844", () => {
  test.beforeEach(async ({ page }) => {
    await signInAsSeedAdmin(page);
  });

  test("home", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("main")).toBeVisible({ timeout: 30_000 });
    await expectTouchTargets(page);
  });

  test("docket list and a matter", async ({ page }) => {
    await page.goto("/docket");
    await expect(page.getByRole("heading", { level: 1, name: /Docket/ })).toBeVisible({
      timeout: 30_000,
    });
    await expectTouchTargets(page);

    // The seeded matter opens from its card; its page has the stage grid,
    // tabs and actions a magistrate uses on a phone.
    // Asserted, not skipped when absent: the densest phone page must be measured.
    const matter = page.getByRole("link", { name: /GEO-2026-001/ }).first();
    await expect(matter).toBeVisible({ timeout: 30_000 });
    await matter.click();
    await page.waitForURL(/\/docket\/[0-9a-f-]{36}/, { timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });
    await expectTouchTargets(page);
  });

  test("judgments", async ({ page }) => {
    await page.goto("/judgments");
    await expect(page.getByRole("heading", { level: 1, name: /Judgments/ })).toBeVisible({
      timeout: 30_000,
    });
    await expectTouchTargets(page);
  });

  test("case law", async ({ page }) => {
    await page.goto("/case-law");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });
    await expectTouchTargets(page);
  });
});
