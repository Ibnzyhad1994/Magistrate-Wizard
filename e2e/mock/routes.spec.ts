import type { Page } from "@playwright/test";
import { DESKTOP, PHONE, TABLET, expect, test } from "./support/test";
import { ACTIVE_MATTER_ID, DRAFT_JUDGMENT_ID, FINAL_JUDGMENT_ID } from "./support/fixtures";

/**
 * Every main route, signed in, at phone, tablet and desktop widths.
 *
 * Each one must reach its own heading and document title (so a lazy chunk
 * that fails to load, or a guard that bounces the route, is caught), throw
 * nothing (the shared `test` fails on any uncaught page error), and fit the
 * viewport: a page that scrolls sideways on a phone is the commonest layout
 * regression and no unit script can see it.
 */
const MAGISTRATE_ROUTES = [
  { path: "/", title: /Home/ },
  { path: "/dashboard", title: /Dashboard/ },
  { path: "/docket", title: /Docket/ },
  { path: `/docket/${ACTIVE_MATTER_ID}`, title: /Police v\. J\. Fictional/ },
  { path: "/docket/callovers", title: /Callover/ },
  { path: "/docket/bin", title: /Bin/ },
  { path: "/judgments", title: /Judgments/ },
  { path: `/judgments/${DRAFT_JUDGMENT_ID}`, title: /Police v\. A\. Example/ },
  { path: `/judgments/${FINAL_JUDGMENT_ID}`, title: /Police v\. L\. Example/ },
  { path: "/case-law", title: /Case Law/ },
  { path: "/legislation", title: /Legislation/ },
  { path: "/bench-notes", title: /Bench Notes/ },
  { path: "/quick-codes", title: /Quick Codes/ },
  { path: "/bookmarks", title: /Bookmarks/ },
  { path: "/search", title: /Search/ },
  { path: "/calendar", title: /Calendar/ },
  { path: "/notifications", title: /Notifications/ },
  { path: "/court-assignments", title: /Court/ },
  { path: "/settings", title: /Settings/ },
];

const ADMIN_ROUTES = [
  { path: "/admin/people", title: /People/ },
  { path: "/admin/court-assignments", title: /Court/ },
  { path: "/admin/clerk-access", title: /Clerk/ },
  { path: "/admin/legal-library", title: /Legal Library/ },
  { path: "/admin/activity", title: /Activity/ },
  { path: "/admin/issue-reports", title: /Issue/ },
  { path: "/admin/operations", title: /Operations/ },
];

const VIEWPORTS = [
  { name: "phone 390", viewport: PHONE, touch: true },
  { name: "tablet 768", viewport: TABLET, touch: true },
  { name: "desktop 1440", viewport: DESKTOP, touch: false },
];

/** How far the page can be scrolled sideways, in CSS px. 0 means it fits. */
function sidewaysOverflow() {
  const root = document.documentElement;
  return Math.max(0, root.scrollWidth - root.clientWidth);
}

async function expectRouteFits(page: Page, path: string, title: RegExp) {
  await page.goto(path);
  // The dev server compiles a route on first request, so the first visit to
  // each one is slow; later ones are not.
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveTitle(title);
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(sidewaysOverflow), "sideways overflow in px").toBe(0);
}

for (const { name, viewport, touch } of VIEWPORTS) {
  test.describe(`routes at ${name}`, () => {
    test.use({ viewport, hasTouch: touch, isMobile: touch });

    for (const { path, title } of MAGISTRATE_ROUTES) {
      test(`${path} renders and fits`, async ({ page }) => {
        await expectRouteFits(page, path, title);
      });
    }

    test.describe("as an administrator", () => {
      test.use({ mock: { role: "admin" } });

      for (const { path, title } of ADMIN_ROUTES) {
        test(`${path} renders and fits`, async ({ page }) => {
          await expectRouteFits(page, path, title);
        });
      }
    });
  });
}
