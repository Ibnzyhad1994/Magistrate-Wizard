import { expectNoAxeViolations } from "../axe";
import { ACTIVE_MATTER_ID, DRAFT_JUDGMENT_ID, FINAL_JUDGMENT_ID } from "./support/fixtures";
import { DESKTOP, PHONE, expect, test } from "./support/test";

/**
 * axe-core (WCAG 2.x A and AA) over the signed-in routes, with no Supabase.
 *
 * `e2e/a11y.spec.ts` covers five routes in the dark palette at desktop
 * width, and only in the authenticated job. This runs in the Vite-only job
 * and on a developer machine, over more routes, in the dark and the light
 * palette, and at a phone width, where the layout and the contrast pairs
 * differ.
 */
const ROUTES = [
  "/",
  "/dashboard",
  "/docket",
  `/docket/${ACTIVE_MATTER_ID}`,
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

const PASSES = [
  { name: "dark, desktop 1440", viewport: DESKTOP, theme: "dark", touch: false },
  { name: "light, desktop 1440", viewport: DESKTOP, theme: "light", touch: false },
  { name: "dark, phone 390", viewport: PHONE, theme: "dark", touch: true },
  { name: "light, phone 390", viewport: PHONE, theme: "light", touch: true },
] as const;

for (const { name, viewport, theme, touch } of PASSES) {
  test.describe(`axe: ${name}`, () => {
    test.use({ viewport, hasTouch: touch, isMobile: touch, mock: { theme } });

    for (const path of ROUTES) {
      test(`${path} has no WCAG A or AA violations`, async ({ page }) => {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({
          timeout: 30_000,
        });
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page);
      });
    }
  });
}
