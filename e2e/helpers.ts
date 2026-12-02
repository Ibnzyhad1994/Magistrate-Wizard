import type { Page } from "@playwright/test";

export const SEED_ADMIN_EMAIL = "admin@magistrate-wizard.local";
export const SEED_ADMIN_PASSWORD = "password123";

export async function skipWalkthroughIfPresent(page: Page) {
  const skip = page.getByRole("button", { name: "Skip" });
  // isVisible() does not wait (its timeout is ignored), so a tour that opens
  // a moment after the page would be missed; wait for it, briefly.
  await skip.waitFor({ state: "visible", timeout: 4000 }).then(
    () => skip.click(),
    () => {},
  );
}

export async function signInAsSeedAdmin(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").click();
  await page.getByLabel("Email").pressSequentially(SEED_ADMIN_EMAIL, { delay: 15 });
  await page.getByLabel("Password", { exact: true }).click();
  await page
    .getByLabel("Password", { exact: true })
    .pressSequentially(SEED_ADMIN_PASSWORD, { delay: 15 });
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.includes("/login"), { timeout: 30_000 });
  await skipWalkthroughIfPresent(page);
}
