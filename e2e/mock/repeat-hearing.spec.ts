import type { BrowserContext, Page } from "@playwright/test";
import {
  ACTIVE_MATTER_ID,
  COURT_ID,
  defaultTables,
  DISMISSED_MATTER_ID,
  type Row,
} from "./support/fixtures";
import { expect, settle, test } from "./support/test";

/**
 * A new hearing is saved once, however many times the person has to save it.
 *
 * The server can save a hearing while the reply is lost, and a callover can
 * save the hearing and then fail on its own row. Saving again must finish the
 * same hearing, not add another.
 */
const CALLOVER_ID = "00000000-0000-4000-8000-0000000000e1";
const CATEGORY = { id: "00000000-0000-4000-8000-0000000000e2", name: "Invented category" };
const CALLOVER_DATE = "2026-12-01";

const matters = defaultTables().docket_matters as Row[];
const sheetRow = (index: number, matterId: string): Row => ({
  id: `00000000-0000-4000-8000-00000000ee0${index}`,
  callover_id: CALLOVER_ID,
  docket_matter_id: matterId,
  sort_order: index,
  called_at: null,
  outcome: null,
  next_date: null,
  notes: null,
  created_at: "2026-09-23T09:00:00.000Z",
  docket_matters: matters.find((matter) => matter.id === matterId),
});

test.use({
  mock: {
    tables: {
      docket_matter_categories: [{ ...CATEGORY, sort_order: 1 }],
      docket_callovers: [
        {
          id: CALLOVER_ID,
          court_id: COURT_ID,
          callover_date: CALLOVER_DATE,
          status: "draft",
          title: "Invented callover",
          courts: defaultTables().courts?.[0],
        },
      ],
    },
  },
});

/**
 * `schedule_docket_event_with_capacity` as migration 0237 treats a create,
 * keeping the hearings it saved, plus the callover sheet's own insert.
 */
async function hearingServer(context: BrowserContext) {
  const server = {
    /** Every body received, in order. */
    sent: [] as Row[],
    hearings: [] as { id: string; values: string }[],
    sheet: [] as Row[],
    /** Saves the hearing, then drops the reply. */
    loseReply: false,
    /** The day is full until the override is acknowledged. */
    full: false,
    /** Lacks 0237, so it does not know `p_new_event_id`. */
    older: false,
    /** Requests for this matter never arrive. */
    unreachableMatter: null as string | null,
    /** The callover row cannot be added. */
    sheetDown: false,
    /** How many times it was refused. */
    sheetRefusals: 0,
  };
  const headers = { "access-control-allow-origin": "*" };

  await context.route(/\/rpc\/schedule_docket_event_with_capacity(\?|$)/, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    const args = route.request().postDataJSON() as Row;
    server.sent.push(args);
    if (args.p_docket_matter_id === server.unreachableMatter) return route.abort("connectionreset");
    if (server.older && "p_new_event_id" in args) {
      const message = "Could not find the function in the schema cache";
      return route.fulfill({ status: 404, headers, json: { code: "PGRST202", message } });
    }
    const reply = (status: string, id: string | null) =>
      route.fulfill({
        headers,
        json: [
          {
            status,
            event_id: id,
            category_id: null,
            category_name: CATEGORY.name,
            configured_capacity: 3,
            scheduled_count: 3,
            is_over_capacity: false,
          },
        ],
      });
    const values = JSON.stringify({ ...args, p_new_event_id: null, p_acknowledge_override: null });
    const saved = server.hearings.find((hearing) => hearing.id === args.p_new_event_id);
    if (saved && saved.values !== values) return reply("conflict", saved.id);
    if (!saved && server.full && !args.p_acknowledge_override) {
      return reply("capacity_reached", null);
    }
    const id = saved?.id ?? String(args.p_new_event_id ?? crypto.randomUUID());
    if (!saved) server.hearings.push({ id, values });
    if (server.loseReply) return route.abort("connectionreset");
    return reply("created", id);
  });

  await context.route(/\/rest\/v1\/docket_callover_items(\?|$)/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    if (server.sheetDown) {
      server.sheetRefusals += 1;
      return route.abort("connectionreset");
    }
    server.sheet.push(route.request().postDataJSON() as Row);
    return route.fulfill({ status: 201, headers, json: [] });
  });
  return server;
}

/** Each request carried an id, and it was the same one. */
function expectOneIdSent(sent: Row[]) {
  const ids = sent.map((args) => args.p_new_event_id);
  expect(ids[0]).toEqual(expect.any(String));
  expect(new Set(ids).size).toBe(1);
}

async function openMatter(page: Page) {
  await page.goto(`/docket/${ACTIVE_MATTER_ID}`);
  await settle(page);
}

/** Records a stage, then takes the "Log appearance" offer that follows it. */
async function openLogAppearance(page: Page) {
  await page.getByRole("button", { name: /^arraignment status:/ }).click();
  await page.getByRole("menuitemradio", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Log appearance" }).click();
  const dialog = page.getByRole("dialog", { name: "Add event" });
  await expect(dialog).toBeVisible();
  return { dialog, save: dialog.getByRole("button", { name: "Add event" }) };
}

const prompt = (page: Page) => page.getByRole("dialog", { name: "Capacity reached" });
const addAnyway = (page: Page) => prompt(page).getByRole("button", { name: "Add Anyway" });

test.describe("Log appearance", () => {
  test("a save repeated after its reply is lost is one hearing", async ({ page, context }) => {
    const server = await hearingServer(context);
    await openMatter(page);
    const { dialog, save } = await openLogAppearance(page);
    server.loseReply = true;
    await save.click();
    await expect.poll(() => server.sent.length).toBe(1);
    await expect(save).toBeEnabled();

    server.loseReply = false;
    await save.click();
    await expect(page.getByText("Event saved.")).toBeVisible();
    await expect(dialog).toBeHidden();
    expect(server.sent).toHaveLength(2);
    expectOneIdSent(server.sent);
    expect(server.hearings).toHaveLength(1);
  });

  test("a field changed before the repeat is never reported as saved", async ({
    page,
    context,
  }) => {
    const server = await hearingServer(context);
    await openMatter(page);
    const { dialog, save } = await openLogAppearance(page);
    server.loseReply = true;
    await save.click();
    await expect.poll(() => server.sent.length).toBe(1);
    await expect(save).toBeEnabled();

    server.loseReply = false;
    await dialog.getByLabel("Notes (optional)").fill("One more witness is expected.");
    await save.click();
    await expect(page.getByText(/already saved by an earlier try/)).toBeVisible();
    await expect(page.getByText("Event saved.")).toHaveCount(0);
    await expect(page.getByText(/changed by someone else/)).toHaveCount(0);
    await expect(dialog).toBeHidden();
    expectOneIdSent(server.sent);
    expect(server.hearings).toHaveLength(1);
  });

  test("Add Anyway sends the first save's id, and again when its reply is lost", async ({
    page,
    context,
  }) => {
    const server = await hearingServer(context);
    server.full = true;
    await openMatter(page);
    const { dialog, save } = await openLogAppearance(page);
    await save.click();
    await expect(prompt(page)).toBeVisible();
    expect(server.hearings).toHaveLength(0);

    server.loseReply = true;
    await addAnyway(page).click();
    await expect.poll(() => server.hearings.length).toBe(1);
    server.loseReply = false;
    await addAnyway(page).click();
    await expect(page.getByText("Event saved.")).toBeVisible();
    await expect(dialog).toBeHidden();
    expect(server.sent).toHaveLength(3);
    expectOneIdSent(server.sent);
    expect(server.hearings).toHaveLength(1);
  });

  test("a form opened again is a new hearing", async ({ page, context }) => {
    const server = await hearingServer(context);
    // No reload in between: the id belongs to the opened form, not to the page.
    await openMatter(page);
    for (const count of [1, 2]) {
      const { dialog, save } = await openLogAppearance(page);
      await save.click();
      await expect(dialog).toBeHidden();
      expect(server.hearings).toHaveLength(count);
    }
  });

  test("a database without the change still saves the hearing", async ({ page, context }) => {
    const server = await hearingServer(context);
    server.older = true;
    await openMatter(page);
    const { dialog, save } = await openLogAppearance(page);
    await save.click();
    await expect(page.getByText("Event saved.")).toBeVisible();
    await expect(dialog).toBeHidden();
    expect(server.sent.map((args) => "p_new_event_id" in args)).toEqual([true, false]);
    expect(server.hearings).toHaveLength(1);
  });
});

test.describe("Callover", () => {
  /** Enters a matter on the sheet for a day that is already full. */
  async function addMatterToFullDay(page: Page) {
    await page.goto(`/docket/callovers/${CALLOVER_ID}`);
    await settle(page);
    await page.getByRole("button", { name: "Add a matter not on the system" }).click();
    const form = page.getByRole("dialog", { name: "Add a callover matter" });
    await form.getByLabel("Case number", { exact: true }).fill("RMC-CR-2026-0099");
    await form.getByLabel("Matter title", { exact: true }).fill("Police v. M. Fictional");
    await form.getByLabel("Matter classification").click();
    await page
      .locator('[role="menuitem"], [role="option"]')
      .filter({ hasText: CATEGORY.name })
      .click();
    await form.getByRole("button", { name: "Create matter" }).click();
    await expect(prompt(page)).toBeVisible();
  }

  test("a callover row that failed is finished without a second hearing", async ({
    page,
    context,
  }) => {
    const server = await hearingServer(context);
    server.full = true;
    server.sheetDown = true;
    await addMatterToFullDay(page);
    await addAnyway(page).click();
    // Not "the hearing is saved": the row is sent after that, and must still fail.
    await expect.poll(() => server.sheetRefusals).toBe(1);
    expect(server.hearings).toHaveLength(1);
    await expect(addAnyway(page)).toBeEnabled();
    expect(server.sheet).toHaveLength(0);

    server.sheetDown = false;
    await addAnyway(page).click();
    await expect(page.getByText("Listed on 1 Dec 2026.")).toBeVisible();
    await expect(prompt(page)).toBeHidden();
    expectOneIdSent(server.sent);
    expect(server.hearings).toHaveLength(1);
    expect(server.sheet).toHaveLength(1);
  });

  test("a reason changed before the repeat adds the row and does not claim a save", async ({
    page,
    context,
  }) => {
    const server = await hearingServer(context);
    server.full = true;
    server.sheetDown = true;
    await addMatterToFullDay(page);
    await addAnyway(page).click();
    // Not "the hearing is saved": the row is sent after that, and must still fail.
    await expect.poll(() => server.sheetRefusals).toBe(1);
    expect(server.hearings).toHaveLength(1);
    await expect(addAnyway(page)).toBeEnabled();

    server.sheetDown = false;
    await prompt(page).getByLabel("Reason for override (optional)").fill("Directed today");
    await addAnyway(page).click();
    await expect(page.getByText(/your latest details were not saved/)).toBeVisible();
    await expect(page.getByText(/^Listed on/)).toHaveCount(0);
    await expect(prompt(page)).toBeHidden();
    expect(server.hearings).toHaveLength(1);
    expect(server.sheet).toHaveLength(1);
  });

  test("Cancel says whether the matter may already be listed", async ({ page, context }) => {
    const server = await hearingServer(context);
    server.full = true;
    server.sheetDown = true;
    const cancel = prompt(page).getByRole("button", { name: /^Cancel/ });
    await addMatterToFullDay(page);
    await cancel.click();
    await expect(page.getByText(/saved but not listed on 1 Dec 2026/)).toBeVisible();

    await addMatterToFullDay(page);
    await addAnyway(page).click();
    await expect.poll(() => server.sheetRefusals).toBe(1);
    await cancel.click();
    await expect(page.getByText(/may already be listed on 1 Dec 2026/)).toBeVisible();
  });

  test.describe("putting sheet rows on the schedule", () => {
    test.beforeEach(async ({ context }) => {
      await context.route(/\/rest\/v1\/docket_callover_items\?/, (route) =>
        route.request().method() === "GET"
          ? route.fulfill({
              headers: { "access-control-allow-origin": "*" },
              json: [sheetRow(1, ACTIVE_MATTER_ID), sheetRow(2, DISMISSED_MATTER_ID)],
            })
          : route.fallback(),
      );
    });

    // The list of what is on the day never refreshes here, as on a bad
    // connection, so the second press sends the row that was already saved.
    test("when one row fails, pressing again does not repeat the others", async ({
      page,
      context,
    }) => {
      const server = await hearingServer(context);
      server.unreachableMatter = DISMISSED_MATTER_ID;
      await page.goto(`/docket/callovers/${CALLOVER_ID}`);
      await settle(page);
      const add = page.getByRole("button", { name: "Add to the schedule" });
      await add.click();
      await expect.poll(() => server.sent.length).toBe(2);
      await expect(add).toBeEnabled();
      expect(server.hearings).toHaveLength(1);

      server.unreachableMatter = null;
      await add.click();
      await expect(page.getByText("2 matters added to the 1 Dec 2026 schedule.")).toBeVisible();
      expect(server.sent).toHaveLength(4);
      for (const id of [ACTIVE_MATTER_ID, DISMISSED_MATTER_ID]) {
        expectOneIdSent(server.sent.filter((args) => args.p_docket_matter_id === id));
      }
      expect(server.hearings).toHaveLength(2);
    });

    test("when one row fails on a full day, Add Anyway again does not repeat the others", async ({
      page,
      context,
    }) => {
      const server = await hearingServer(context);
      server.full = true;
      await page.goto(`/docket/callovers/${CALLOVER_ID}`);
      await settle(page);
      await page.getByRole("button", { name: "Add to the schedule" }).click();
      await expect(prompt(page)).toBeVisible();

      server.unreachableMatter = DISMISSED_MATTER_ID;
      await addAnyway(page).click();
      // Two rows refused for the full day, then both sent again, the second in vain.
      await expect.poll(() => server.sent.length).toBe(4);
      expect(server.hearings).toHaveLength(1);
      await expect(addAnyway(page)).toBeEnabled();
      server.unreachableMatter = null;
      await addAnyway(page).click();
      await expect(page.getByText("2 matters added to the 1 Dec 2026 schedule.")).toBeVisible();
      await expect(prompt(page)).toBeHidden();
      expect(server.hearings).toHaveLength(2);
    });
  });
});
