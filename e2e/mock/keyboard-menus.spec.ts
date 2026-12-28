import type { Locator, Page, Request } from "@playwright/test";
import { expectNoAxeViolations } from "../axe";
import {
  ACTIVE_MATTER_ID,
  defaultRpc,
  DRAFT_JUDGMENT_ID,
  USER_ID,
  type Row,
} from "./support/fixtures";
import { DESKTOP, expect, settle, test } from "./support/test";

/**
 * The shared Select and the controls that live inside menus, driven by the
 * keyboard alone. The axe pass over the routes never opens a popup, so it
 * cannot see any of this.
 */
const NOW = "2026-09-23T09:00:00.000Z";

const notice = (id: string, title: string): Row => ({
  id: `00000000-0000-4000-8000-0000000000${id}`,
  user_id: USER_ID,
  type: "court_assigned",
  title,
  body: null,
  link: `/docket/${ACTIVE_MATTER_ID}`,
  read_at: null,
  created_at: NOW,
});

const quickCode = (id: string, codeWord: string, content: string): Row => ({
  id: `00000000-0000-4000-8000-0000000000${id}`,
  owner_id: USER_ID,
  code_word: codeWord,
  title: null,
  category: null,
  description: null,
  content,
  created_at: NOW,
  updated_at: NOW,
});

const [matterRow] = defaultRpc().list_docket_matters as Row[];
const civilRow: Row = {
  ...matterRow,
  workflow_protocol: "civil_summons",
  category_name: "Maintenance matter",
  stage_adjournments: {},
};

test.use({
  viewport: DESKTOP,
  mock: {
    tables: {
      notifications: [
        notice("e1", "Assigned to an invented court"),
        notice("e2", "Assigned to another invented court"),
      ],
      quick_codes: [
        quickCode("e3", ".adjourn", "The matter stands adjourned."),
        quickCode("e4", ".bail", "Bail is granted on invented terms."),
      ],
    },
    rpc: { list_docket_matters: [civilRow] },
  },
});

test.beforeEach(async ({ page }) => {
  // Popups fade in; axe would otherwise measure contrast half way through.
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 30_000 });
  await settle(page);
}

async function pressOn(target: Locator, key: string) {
  await target.focus();
  await target.press(key);
}

/** The value the browser hands to assistive technology for a named combobox. */
async function exposedValue(page: Page, name: string): Promise<unknown> {
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  await cdp.detach();
  return nodes.find((node) => node.role?.value === "combobox" && node.name?.value === name)?.value
    ?.value;
}

const patchTo =
  (table: string) =>
  (request: Request): boolean =>
    request.method() === "PATCH" && new URL(request.url()).pathname.endsWith(`/rest/v1/${table}`);

test.describe("Select", () => {
  test("exposes its name, its value and the chosen option", async ({ page }) => {
    await open(page, "/bench-notes");
    const status = page.getByRole("combobox", { name: "Filter by status" });
    await expect(status).toHaveText("All statuses");
    expect(await exposedValue(page, "Filter by status")).toBe("All statuses");

    await pressOn(status, "Enter");
    const list = page.getByRole("listbox", { name: "Filter by status" });
    await expect(list.getByRole("option", { selected: true })).toHaveText("All statuses");
    await expect(list.getByRole("option", { name: "All statuses" })).toBeFocused();
    await expectNoAxeViolations(page, '[role="listbox"]');

    await page.keyboard.press("ArrowDown");
    await expect(list.getByRole("option", { name: "Draft" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(list).toBeHidden();
    await expect(status).toBeFocused();
    await expect(status).toHaveText("Draft");
    expect(await exposedValue(page, "Filter by status")).toBe("Draft");

    await pressOn(status, "Enter");
    await expect(list.getByRole("option", { selected: true })).toHaveText("Draft");
  });

  test("keeps the headings of grouped options", async ({ page }) => {
    await open(page, "/settings");
    await pressOn(page.getByRole("combobox", { name: "Theme" }), "Enter");
    const list = page.getByRole("listbox", { name: "Theme" });
    await expect(list.getByRole("group", { name: "Appearance" })).toBeVisible();
    await expect(list.getByRole("group", { name: "Accessible" })).toBeVisible();
    await expect(list.getByRole("option", { selected: true })).toHaveCount(1);
    await expectNoAxeViolations(page, '[role="listbox"]');
  });

  test("takes its name from the label of a form field", async ({ page }) => {
    await open(page, "/quick-codes");
    await page.getByRole("button", { name: "New Quick Code" }).first().click();
    const category = page.getByRole("combobox", { name: "Category (optional)" });
    await expect(category).toHaveText("No category");
    await pressOn(category, "Enter");
    const list = page.getByRole("listbox", { name: "Category (optional)" });
    await expect(list.getByRole("option", { selected: true })).toHaveText("No category");
    await expectNoAxeViolations(page, '[role="listbox"]');
  });

  test("says when it is invalid", async ({ page }) => {
    // Not open(): the dialog hides the page's heading as soon as it is up.
    await page.goto("/docket?new=1");
    await expect(page.getByRole("dialog", { name: "New docket matter" })).toBeVisible({
      timeout: 30_000,
    });
    await settle(page);
    const classification = page.getByRole("combobox", { name: "Matter classification" });
    await expect(classification).toHaveAttribute("aria-invalid", "false");
    await page.getByRole("button", { name: "Create matter" }).click();
    await expect(classification).toHaveAttribute("aria-invalid", "true");
    await expect(classification).toHaveAccessibleDescription(/Classification is required/);
  });
});

test.describe("notification bell", () => {
  test("every control is reached with the arrow keys", async ({ page }) => {
    await open(page, "/bench-notes");
    await pressOn(page.getByRole("button", { name: "Notifications, 2 unread" }), "Enter");
    const menu = page.getByRole("menu", { name: /^Notifications/ });
    await expect(menu.getByRole("menuitem", { name: "Mark all read" })).toBeFocused();
    await expect(menu.getByRole("menuitem")).toHaveCount(4);
    await expectNoAxeViolations(page, '[role="menu"]');

    await page.keyboard.press("ArrowDown");
    await expect(
      menu.getByRole("menuitem", { name: /Assigned to an invented court/ }),
    ).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(
      menu.getByRole("menuitem", { name: /Assigned to another invented court/ }),
    ).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem", { name: "See all notifications" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/notifications$/);
  });

  test("Enter on a notice marks it read and opens it", async ({ page }) => {
    await open(page, "/bench-notes");
    await pressOn(page.getByRole("button", { name: "Notifications, 2 unread" }), "Enter");
    const first = page.getByRole("menuitem", { name: /Assigned to an invented court/ });
    await expect(first).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(first).toBeFocused();
    const markedRead = page.waitForRequest(patchTo("notifications"));
    await page.keyboard.press("Enter");
    expect((await markedRead).url()).toContain("id=eq.");
    await expect(page).toHaveURL(new RegExp(`/docket/${ACTIVE_MATTER_ID}$`));
  });

  test("Mark all read works from the keyboard and leaves the peek open", async ({ page }) => {
    await open(page, "/bench-notes");
    await pressOn(page.getByRole("button", { name: "Notifications, 2 unread" }), "Enter");
    const menu = page.getByRole("menu", { name: /^Notifications/ });
    await expect(menu.getByRole("menuitem", { name: "Mark all read" })).toBeFocused();
    const markedRead = page.waitForRequest(patchTo("notifications"));
    await page.keyboard.press("Enter");
    expect((await markedRead).url()).not.toContain("id=eq.");
    await expect(menu).toBeVisible();
    // The item is disabled, then removed; focus must not fall out of the menu.
    await expect
      .poll(() => menu.evaluate((element) => element.contains(document.activeElement)))
      .toBe(true);
  });
});

test.describe("docket stage cells", () => {
  test("a decision amount is recorded from the keyboard", async ({ page }) => {
    await open(page, "/docket?view=list");
    const cell = page.getByRole("button", { name: /^Decision:/ });
    await pressOn(cell, "Enter");
    const dialog = page.getByRole("dialog", { name: "Decision" });
    await expect(dialog.getByRole("spinbutton", { name: "Amount ordered" })).toBeFocused();
    await expectNoAxeViolations(page, '[role="dialog"]');

    await page.keyboard.type("1500.50");
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeFocused();
    const saved = page.waitForRequest(patchTo("docket_matters"));
    await page.keyboard.press("Enter");
    expect((await saved).postDataJSON()).toEqual({ decision_amount: 1500.5 });
    await expect(dialog).toBeHidden();
    await expect(cell).toBeFocused();
  });

  test("a stage is adjourned with a reason from the keyboard", async ({ page }) => {
    await open(page, "/docket?view=list");
    const cell = page.getByRole("button", { name: /^summons served:/ });
    await pressOn(cell, "Enter");
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitemradio").first()).toBeFocused();
    await expectNoAxeViolations(page, '[role="menu"]');
    await page.keyboard.press("End");
    await expect(menu.getByRole("menuitem", { name: "Adjourn this stage…" })).toBeFocused();
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog", { name: "Adjourn this stage" });
    await expect(dialog.getByRole("textbox", { name: "Adjournment reason" })).toBeFocused();
    await page.keyboard.type("awaiting invented papers");
    const saved = page.waitForRequest(patchTo("docket_matters"));
    await page.keyboard.press("Enter");
    expect((await saved).postDataJSON()).toEqual({
      stage_adjournments: {
        summons_served: { adjourned: true, reason: "awaiting invented papers" },
      },
    });
    await expect(dialog).toBeHidden();
    await expect(cell).toBeFocused();
  });
});

test("the Quick Code picker is filtered and used from the keyboard", async ({ page }) => {
  await open(page, `/judgments/${DRAFT_JUDGMENT_ID}`);
  await pressOn(page.getByRole("button", { name: "Insert a Quick Code" }), "Enter");
  await expect(page.getByRole("textbox", { name: "Filter Quick Codes" })).toBeFocused();
  await expect(page.getByRole("menuitem")).toHaveCount(2);
  await page.keyboard.type("bail");
  await expect(page.getByRole("menuitem")).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: /\.bail/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Judgment text" })).toContainText(
    "Bail is granted on invented terms.",
  );
});
