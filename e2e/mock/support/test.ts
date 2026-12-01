import { expect, test as base, type Page } from "@playwright/test";
import {
  installMockBackend,
  seedSession,
  type MockBackend,
  type MockBackendOptions,
  type SeedOptions,
} from "./mock-backend";

type MockOptions = Omit<MockBackendOptions, "appOrigin"> & SeedOptions;

/**
 * `test` for the mocked specs: every page in the context is signed in as the
 * fictional magistrate and talks to the in-browser backend. Override per file
 * or per describe with `test.use({ mock: { role: "admin" } })`.
 *
 * A test also fails on any uncaught exception in the page, so a route that
 * renders but throws from an effect cannot pass as green.
 */
export const test = base.extend<{ mock: MockOptions; backend: MockBackend; pageErrors: string[] }>({
  mock: [{}, { option: true }],
  backend: [
    async ({ context, baseURL, mock }, provide) => {
      if (!baseURL) throw new Error("The mocked specs need a baseURL in playwright.config.ts.");
      const backend = await installMockBackend(context, {
        ...mock,
        appOrigin: new URL(baseURL).origin,
      });
      await seedSession(context, mock);
      await provide(backend);
    },
    { auto: true },
  ],
  pageErrors: [
    async ({ page }, provide) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await provide(errors);
      expect(errors, "uncaught exceptions in the page").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export const PHONE = { width: 390, height: 844 };
export const TABLET = { width: 768, height: 1024 };
export const DESKTOP = { width: 1440, height: 900 };

/**
 * Waits until the page has stopped loading: the network is idle and no
 * loading region (`aria-busy="true"`, see LoadingRegion) is left, so a
 * check never measures a skeleton and passes vacuously.
 */
export async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 15_000 });
}
