import { expectTouchTargets, PHONE } from "../touch-target-audit";
import { ACTIVE_MATTER_ID, DRAFT_JUDGMENT_ID, FINAL_JUDGMENT_ID } from "./support/fixtures";
import { expect, settle, test } from "./support/test";

/**
 * The 44px touch-target rule (docs/ui-conventions.md, "Touch targets") on
 * the signed-in routes at 390 x 844, with no Supabase.
 *
 * `e2e/touch-targets.spec.ts` checks five pages in the authenticated job
 * only. This runs in the Vite-only job and on a developer machine, and
 * covers every main route, so an undersized control is caught before the
 * slower job starts.
 */
const ROUTES = [
  "/",
  "/dashboard",
  "/docket",
  `/docket/${ACTIVE_MATTER_ID}`,
  "/docket/callovers",
  "/judgments",
  `/judgments/${DRAFT_JUDGMENT_ID}`,
  `/judgments/${FINAL_JUDGMENT_ID}`,
  "/case-law",
  "/legislation",
  "/bench-notes",
  "/quick-codes",
  "/bookmarks",
  "/search",
  "/calendar",
  "/notifications",
  "/court-assignments",
  "/settings",
];

test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

for (const path of ROUTES) {
  test(`${path} has no control under 44px at 390 x 844`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 30_000 });
    await settle(page);
    await expectTouchTargets(page);
  });
}
