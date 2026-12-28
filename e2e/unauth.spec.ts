import { expect, test } from "@playwright/test";

test.describe("unauthenticated smokes", () => {
  test("login page shows Sign In and credential fields", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  });

  test("bad credentials stay on login and say why", async ({ page }) => {
    // The job's Supabase URL is a dead port, so answer the sign-in as GoTrue
    // does for a wrong password; otherwise this only proves a network error
    // does not navigate.
    await page.route("**/auth/v1/token**", (route) =>
      route.request().method() === "OPTIONS"
        ? route.fulfill({
            status: 204,
            headers: {
              "access-control-allow-origin": "*",
              "access-control-allow-headers": "*",
              "access-control-allow-methods": "POST,OPTIONS",
            },
          })
        : route.fulfill({
            status: 400,
            contentType: "application/json",
            headers: { "access-control-allow-origin": "*" },
            body: JSON.stringify({
              code: 400,
              error_code: "invalid_credentials",
              msg: "Invalid login credentials",
            }),
          }),
    );
    await page.goto("/login");
    await page.getByLabel("Email").click();
    await page.getByLabel("Email").pressSequentially("nobody@example.test", { delay: 15 });
    await page.getByLabel("Password", { exact: true }).click();
    await page
      .getByLabel("Password", { exact: true })
      .pressSequentially("wrong-password", { delay: 15 });
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page.getByText(/Invalid login credentials/i)).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
  });

  test("unknown route shows not-found", async ({ page }) => {
    await page.goto("/this-page-does-not-exist");
    await expect(page.getByRole("heading", { name: "Lost your way?" })).toBeVisible();
  });
});
