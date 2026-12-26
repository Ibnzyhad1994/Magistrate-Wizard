import type { BrowserContext, Page } from "@playwright/test";
import { expect, settle, test } from "./support/test";
import { ACTIVE_MATTER_ID, type Row } from "./support/fixtures";

/**
 * A hearing recorded on a bad connection is saved once.
 *
 * The server can save the hearing while the device never hears back. The
 * device then sends it again, and must not add a second hearing.
 */
type Link = "up" | "down" | "reply lost" | "reply never comes";

/** `docket_events` as a table that keeps what it accepted and refuses a repeated id. */
async function hearingsTable(context: BrowserContext) {
  const table = { rows: [] as Row[], link: "up" as Link };
  await context.route(/\/rest\/v1\/docket_events(\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fallback();
    if (table.link === "down") return route.abort("internetdisconnected");
    const headers = { "access-control-allow-origin": "*" };
    const id = new URL(request.url()).searchParams.get("id")?.replace(/^eq\./, "");
    const one = (request.headers()["accept"] ?? "").includes("vnd.pgrst.object");
    if (request.method() !== "POST") {
      const rows = id ? table.rows.filter((row) => row.id === id) : table.rows;
      if (request.method() === "PATCH") {
        for (const row of rows) Object.assign(row, request.postDataJSON());
      }
      return route.fulfill({ headers, json: one ? rows[0] : rows });
    }
    const body = request.postDataJSON() as Row;
    if (table.rows.some((row) => row.id === body.id)) {
      const message = 'duplicate key value violates unique constraint "docket_events_pkey"';
      return route.fulfill({ status: 409, headers, json: { code: "23505", message } });
    }
    const now = new Date().toISOString();
    const row = { id: crypto.randomUUID(), ...body, created_at: now, updated_at: now };
    table.rows.push(row);
    if (table.link === "reply lost") return route.abort("connectionreset");
    if (table.link === "reply never comes") return;
    return route.fulfill({ status: 201, headers, json: one ? row : [row] });
  });
  return table;
}

async function openMatter(page: Page) {
  await page.goto(`/docket/${ACTIVE_MATTER_ID}`);
  await settle(page);
}

async function recordHearing(page: Page, nextDate?: string) {
  await page.getByRole("button", { name: "Record hearing progress" }).click();
  await page.getByLabel(/Proceedings notes/).fill("Two witnesses heard.");
  if (nextDate) await page.getByLabel("Next date", { exact: true }).fill(nextDate);
  await page.getByRole("button", { name: "Record progress" }).click();
}

const editButtons = (page: Page) =>
  page.getByRole("button", { name: /^Edit hearing progress for/ });
const reconnect = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("online")));

/** Everything queued has been sent and the list shows what the server holds. */
async function expectSavedOnce(page: Page, table: { rows: Row[] }) {
  await expect(page.getByText(/pending|on this device/i)).toHaveCount(0);
  await openMatter(page);
  await expect(editButtons(page)).toHaveCount(1);
  expect(table.rows).toHaveLength(1);
}

test("a hearing recorded offline is saved once when the first reply is lost", async ({
  page,
  context,
}) => {
  const table = await hearingsTable(context);
  await openMatter(page);
  table.link = "down";
  await recordHearing(page);
  await expect(page.getByText("Saved on this device.")).toBeVisible();
  expect(table.rows).toHaveLength(0);

  table.link = "reply lost";
  await reconnect(page);
  await expect.poll(() => table.rows.length).toBe(1);
  table.link = "up";
  await reconnect(page);
  await expectSavedOnce(page, table);
});

test("a hearing sent just before the app closed is saved once", async ({ page, context }) => {
  const table = await hearingsTable(context);
  await openMatter(page);
  table.link = "down";
  await recordHearing(page);
  await expect(page.getByText("Saved on this device.")).toBeVisible();

  table.link = "reply never comes";
  await reconnect(page);
  await expect.poll(() => table.rows.length).toBe(1);
  await page.close();
  table.link = "up";
  const reopened = await context.newPage();
  await openMatter(reopened);
  await expectSavedOnce(reopened, table);
});

test("a hearing whose online save lost its reply is saved once", async ({ page, context }) => {
  const table = await hearingsTable(context);
  await openMatter(page);
  table.link = "reply lost";
  await recordHearing(page);
  await expect(page.getByText("Saved on this device.")).toBeVisible();
  table.link = "up";
  await reconnect(page);
  await expectSavedOnce(page, table);
});

/**
 * Here the browser itself reports no network (`navigator.onLine` is false),
 * unlike "down" above, where it believes it is connected and requests fail.
 */
test("a hearing and next date recorded with no network survive closing the app", async ({
  page,
  context,
  backend,
}) => {
  const table = await hearingsTable(context);
  await openMatter(page);
  await context.setOffline(true);
  await recordHearing(page, "01/02/2027");
  await expect(page.getByText("Saved on this device.")).toBeVisible();
  await expect(page.getByText("Next date saved on this device, not yet synced.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(editButtons(page)).toHaveCount(1);
  expect(table.rows).toHaveLength(0);

  await page.close();
  await context.setOffline(false);
  const reopened = await context.newPage();
  await openMatter(reopened);
  await expectSavedOnce(reopened, table);
  expect(table.rows[0]?.notes).toBe("Two witnesses heard.");
  expect(backend.requests.filter((r) => r.includes("set_docket_matter_next_date"))).toHaveLength(1);
});

test("a hearing edited with no network keeps the edit and sends it later", async ({
  page,
  context,
}) => {
  const table = await hearingsTable(context);
  await openMatter(page);
  await recordHearing(page);
  await expect(editButtons(page)).toHaveCount(1);
  await context.setOffline(true);
  await editButtons(page).click();
  await page.getByLabel(/Proceedings notes/).fill("Three witnesses heard.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved on this device.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(table.rows[0]?.notes).toBe("Two witnesses heard.");

  await context.setOffline(false);
  await expect.poll(() => table.rows[0]?.notes).toBe("Three witnesses heard.");
  await expectSavedOnce(page, table);
});

test("a board change made with no network is queued and sent later", async ({
  page,
  context,
  backend,
}) => {
  const sent = () => backend.requests.filter((r) => r.startsWith("PATCH /rest/v1/docket_matters"));
  const banner = page.getByText(/not yet synced/);
  const outcome = page.getByRole("button", { name: /^Outcome:/ });
  await page.goto("/docket?view=list");
  await settle(page);
  await context.setOffline(true);
  await outcome.first().click();
  await page.getByRole("menuitemradio", { name: "Completed" }).click();
  await expect(banner).toBeVisible();
  expect(sent()).toHaveLength(0);

  await context.setOffline(false);
  await expect.poll(() => sent().length).toBe(1);
  await expect(banner).toHaveCount(0);
});
