// @live-db  opens a real Supabase connection: `npm test` skips it, `npm run test:live` includes it
/**
 * A hearing saved through "Log appearance" is saved once, however often the
 * save is sent (0237), on a real database.
 *
 * Replays the three ways one save became two hearings, over real HTTP:
 *
 *   A  the server saves the hearing, the reply is lost, the person saves again;
 *   B  no lost reply: a callover matter's hearing is saved, a later callover
 *      step fails, and the person tries again;
 *   C  A on a full day, where the repeat also wrote a second override record.
 *
 * With p_new_event_id a repeat returns the hearing already saved. The rest
 * holds the limits: changed values are a conflict and never look saved, an id
 * from another matter is refused without detail, permission is checked first,
 * simultaneous sends save one hearing, two real hearings stay possible, and
 * callers that omit the parameter behave as before.
 *
 * Creates its own district, courts, users and rows (all carrying the fixture
 * mark) and removes them afterwards, pass or fail. The two accounts stay when
 * the append-only audit log names them.
 *
 *   npm run db:start && npm run test:docket-appearance-double-save
 */
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { assertLocalSupabase } from "../test-support/assert-local-supabase.mjs";
import { listCalloverMatter } from "../../src/lib/callover-schedule.ts";

const URL = process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:56321";
assertLocalSupabase(URL, "test-docket-appearance-double-save");
const ANON =
  process.env.VITE_SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const SERVICE =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";
const RACE_TRIALS = Number(process.env.RACE_TRIALS ?? 20);

let failures = 0;
function check(label, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"} - ${label}`);
  if (!pass) {
    console.log("  expected:", JSON.stringify(expected));
    console.log("  actual:  ", JSON.stringify(actual));
    failures += 1;
  }
}
const must = ({ data, error }, label) => {
  if (error) throw new Error(`${label}: ${error.message}`);
  return data;
};
const statusOf = (r) => (r.error ? `error: ${r.error.message}` : r.data?.[0]?.status);

// ---------- the network fault ----------
// "reply lost": the request reaches the server and its reply is thrown away.
// "not sent": the request never leaves the device. Applies until cleared,
// because the client retries reads by itself.
let fault = null;
async function faultyFetch(input, init) {
  const path = String(input).split("/v1/")[1]?.split("?")[0];
  const hit = fault?.path === path && (!fault.method || fault.method === init?.method);
  if (!hit) return fetch(input, init);
  if (fault.kind === "reply lost") await (await fetch(input, init)).text();
  throw new TypeError("fetch failed");
}
async function during(nextFault, run) {
  fault = nextFault;
  try {
    return await run();
  } finally {
    fault = null;
  }
}
const SCHEDULE = "rpc/schedule_docket_event_with_capacity";
const REPLY_LOST = { kind: "reply lost", path: SCHEDULE };

const noSession = { auth: { autoRefreshToken: false, persistSession: false } };
const admin = createClient(URL, SERVICE, noSession);
const MARK = `APP-FIX-${Date.now() % 1_000_000}`;
const PASSWORD = "Appearance-fixture-123!";
const created = { users: [], courts: [], districtId: null };

async function seatedMagistrate(name, courtId) {
  const user = must(
    await admin.auth.admin.createUser({
      email: `${MARK.toLowerCase()}-${name}@example.test`,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { full_name: `${MARK} ${name}` },
    }),
    `create ${name}`,
  ).user;
  created.users.push(user.id);
  must(
    await admin.from("magistrate_courts").insert({ profile_id: user.id, court_id: courtId }),
    `seat ${name}`,
  );
  const client = createClient(URL, ANON, { ...noSession, global: { fetch: faultyFetch } });
  must(await client.auth.signInWithPassword({ email: user.email, password: PASSWORD }), "sign in");
  return client;
}

/** A fresh far-future Monday per call, so cases never share a day. */
let week = 0;
const freshDay = () => new Date(Date.UTC(2033, 0, 3 + 7 * week++)).toISOString().slice(0, 10);

async function main() {
  // ---------- fixtures ----------
  const district = must(
    await admin
      .from("magisterial_districts")
      .insert({ name: `${MARK} District` })
      .select()
      .single(),
    "district",
  );
  created.districtId = district.id;
  const court = async (suffix) => {
    const row = must(
      await admin
        .from("courts")
        .insert({
          name: `${MARK} ${suffix}`,
          jurisdiction: "Test",
          district_id: district.id,
          is_active: true,
        })
        .select()
        .single(),
      `court ${suffix}`,
    );
    created.courts.push(row.id);
    return row.id;
  };
  const courtA = await court("Court A");
  const courtB = await court("Court B");
  const M1 = await seatedMagistrate("m1", courtA);
  const M2 = await seatedMagistrate("m2", courtB);
  const [LIABILITY, OTHER_CATEGORY] = must(
    await admin
      .from("docket_matter_categories")
      .select("id, name")
      .in("name", ["Liability matter", "Protection order matter"])
      .order("name"),
    "categories",
  ).map((c) => c.id);

  let seq = 0;
  const newMatter = async (client = M1, courtId = courtA) =>
    must(
      await client
        .from("docket_matters")
        .insert({
          court_id: courtId,
          case_number: `${MARK}-${(seq += 1)}`,
          matter_title: `Police v. ${MARK} accused ${seq}`,
          category_id: LIABILITY,
        })
        .select()
        .single(),
      "create matter",
    ).id;
  const save = (client, matterId, date, extra = {}) =>
    client.rpc("schedule_docket_event_with_capacity", {
      p_docket_matter_id: matterId,
      p_scheduled_date: date,
      p_event_status: "scheduled",
      p_event_type: "Hearing",
      p_category_id: LIABILITY,
      ...extra,
    });
  const setCapacity = async (dailyCapacity) =>
    must(
      await M1.from("docket_capacity_settings").upsert(
        { category_id: LIABILITY, daily_capacity: dailyCapacity },
        { onConflict: "owner_id,category_id" },
      ),
      "capacity setting",
    );
  const rowsOf = async (table, matterId) =>
    must(
      await admin.from(table).select("*").eq("docket_matter_id", matterId).order("created_at"),
      table,
    );
  const hearings = (matterId) => rowsOf("docket_events", matterId);
  const overrides = (matterId) => rowsOf("docket_capacity_overrides", matterId);
  const tally = async (matterId) => ({
    hearings: (await hearings(matterId)).length,
    overrides: (await overrides(matterId)).length,
  });
  await setCapacity(50);

  // ---------- callers that omit the parameter ----------
  {
    const matter = await newMatter();
    const day = freshDay();
    const first = await save(M1, matter, day);
    check("older caller: a save without the new parameter is created", statusOf(first), "created");
    check(
      "older caller: a second save is still a second hearing, as before",
      [statusOf(await save(M1, matter, day)), await tally(matter)],
      ["created", { hearings: 2, overrides: 0 }],
    );
    check(
      "older caller: an edit still works",
      statusOf(
        await save(M1, matter, day, { p_event_id: first.data?.[0]?.event_id, p_notes: "Edited" }),
      ),
      "created",
    );
    const anon = createClient(URL, ANON, noSession);
    check(
      "a caller who is not signed in cannot call it",
      (await save(anon, matter, day)).error?.code,
      "42501",
    );
  }

  // ---------- A: the reply is lost and the person saves again ----------
  {
    const matter = await newMatter();
    const day = freshDay();
    const id = { p_new_event_id: randomUUID() };
    const lost = await during(REPLY_LOST, () => save(M1, matter, day, id));
    check("A setup: the person sees an error", Boolean(lost.error), true);
    check("A setup: ... but the hearing is saved", await tally(matter), {
      hearings: 1,
      overrides: 0,
    });
    const before = await hearings(matter);
    const again = await save(M1, matter, day, id);
    check(
      "A: saving again reports the hearing already saved",
      [statusOf(again), again.data?.[0]?.event_id, again.data?.[0]?.scheduled_count],
      ["created", id.p_new_event_id, 1],
    );
    check("A: ... and there is one hearing, untouched", await hearings(matter), before);

    const control = await newMatter();
    const own = randomUUID();
    const reply = await save(M1, control, day, { p_new_event_id: own });
    check(
      "A control: when the reply arrives there is one hearing, under the id sent",
      [statusOf(reply), reply.data?.[0]?.event_id, (await hearings(control)).map((e) => e.id)],
      ["created", own, [own]],
    );

    const unsent = await newMatter();
    const unsentId = { p_new_event_id: randomUUID() };
    await during({ kind: "not sent", path: SCHEDULE }, () => save(M1, unsent, day, unsentId));
    check(
      "A control: a save that never reached the server is saved by the next try",
      [statusOf(await save(M1, unsent, day, unsentId)), await tally(unsent)],
      ["created", { hearings: 1, overrides: 0 }],
    );
  }

  // ---------- B: a callover step after the hearing fails ----------
  for (const [step, stepFault] of [
    ["finding the callover", { kind: "not sent", path: "docket_callovers", method: "GET" }],
    ["starting the callover", { kind: "not sent", path: "docket_callovers", method: "POST" }],
    ["adding the row", { kind: "not sent", path: "docket_callover_items", method: "POST" }],
    ["the reply to adding the row", { kind: "reply lost", path: "docket_callover_items" }],
  ]) {
    const matter = await newMatter();
    const input = { matterId: matter, courtId: courtA, date: freshDay(), categoryId: LIABILITY };
    // The app's own steps in the app's own order, holding one id across tries.
    const id = randomUUID();
    const holdingId = {
      from: (table) => M1.from(table),
      rpc: (fn, args) => M1.rpc(fn, { ...args, p_new_event_id: id }),
    };
    const list = () => listCalloverMatter(holdingId, input).catch((e) => ({ status: e.message }));
    const failed = await during(stepFault, list);
    check(
      `B setup: ${step} fails after the hearing is saved`,
      [failed.status !== "created", (await hearings(matter)).length],
      [true, 1],
    );
    const retried = await list();
    check(
      `B: trying again after ${step} failed leaves one hearing and one callover row`,
      [
        retried.status,
        (await hearings(matter)).map((e) => e.id),
        (await rowsOf("docket_callover_items", matter)).length,
      ],
      ["created", [id], 1],
    );
  }

  // ---------- C: the repeat meets the day's capacity ----------
  {
    await setCapacity(1);
    const day = freshDay();
    const first = await newMatter();
    const id = { p_new_event_id: randomUUID() };
    await during(REPLY_LOST, () => save(M1, first, day, id));
    check(
      "C: a repeat of the save that took the last place is that hearing",
      [statusOf(await save(M1, first, day, id)), await tally(first)],
      ["created", { hearings: 1, overrides: 0 }],
    );

    const over = await newMatter();
    const overId = { p_new_event_id: randomUUID() };
    const addAnyway = {
      ...overId,
      p_acknowledge_override: true,
      p_override_reason: "Directed same-day hearing",
    };
    check(
      "C control: a full day still asks first, and saves nothing",
      [statusOf(await save(M1, over, day, overId)), await tally(over)],
      ["capacity_reached", { hearings: 0, overrides: 0 }],
    );
    await during(REPLY_LOST, () => save(M1, over, day, addAnyway));
    const repeated = await save(M1, over, day, addAnyway);
    check(
      "C: a repeated override is one hearing and one override record",
      [statusOf(repeated), repeated.data?.[0]?.is_over_capacity, await tally(over)],
      ["created", true, { hearings: 1, overrides: 1 }],
    );
    check(
      "C: a plain repeat of a saved override does not ask again",
      [statusOf(await save(M1, over, day, overId)), await tally(over)],
      ["created", { hearings: 1, overrides: 1 }],
    );
    check(
      "C: a repeat with another override reason is a conflict, not a silent drop",
      [
        statusOf(await save(M1, over, day, { ...addAnyway, p_override_reason: "Another reason" })),
        (await overrides(over)).map((o) => o.reason),
      ],
      ["conflict", ["Directed same-day hearing"]],
    );
    await setCapacity(50);
  }

  // ---------- a repeat with changed values never looks saved ----------
  {
    const matter = await newMatter();
    const day = freshDay();
    const full = {
      p_new_event_id: randomUUID(),
      p_scheduled_time: "09:30",
      p_stage_at_event: "Trial",
      p_outcome_at_event: "Part heard",
      p_orders_made_at_event: "Bail continued",
      p_notes: "Two witnesses",
      p_location: "Courtroom 1",
    };
    must(await save(M1, matter, day, full), "first save");
    const before = await hearings(matter);
    check(
      "changed values control: the same full set of values is the saved hearing",
      statusOf(await save(M1, matter, day, full)),
      "created",
    );
    for (const [field, value] of Object.entries({
      p_scheduled_date: freshDay(),
      p_scheduled_time: "10:30",
      p_event_type: "Mention",
      p_stage_at_event: "Sentencing",
      p_outcome_at_event: "Adjourned",
      p_orders_made_at_event: null,
      p_notes: "Three witnesses",
      p_location: "Courtroom 2",
      p_event_status: "completed",
      p_category_id: OTHER_CATEGORY,
    })) {
      const changed = await save(M1, matter, day, { ...full, [field]: value });
      check(
        `changed values: another ${field} is a conflict naming the saved hearing`,
        [statusOf(changed), changed.data?.[0]?.event_id],
        ["conflict", full.p_new_event_id],
      );
    }
    check("changed values: nothing was written by any of them", await hearings(matter), before);

    must(
      await M1.from("docket_events")
        .update({ orders_made_at_event: "Bail revoked" })
        .eq("id", full.p_new_event_id)
        .select("id")
        .single(),
      "a later edit",
    );
    check(
      "changed values: a late repeat does not undo an edit made since",
      [
        statusOf(await save(M1, matter, day, full)),
        (await hearings(matter)).map((e) => e.orders_made_at_event),
      ],
      ["conflict", ["Bail revoked"]],
    );
  }

  // ---------- an id that belongs to another matter ----------
  {
    const day = freshDay();
    const theirs = await newMatter(M2, courtB);
    const theirId = randomUUID();
    must(await save(M2, theirs, day, { p_new_event_id: theirId, p_notes: "Private" }), "theirs");
    const before = await hearings(theirs);
    const mine = await newMatter();
    const mineToo = await newMatter();
    const myId = randomUUID();
    must(await save(M1, mineToo, day, { p_new_event_id: myId }), "mine");

    const hidden = await save(M1, mine, day, { p_new_event_id: theirId, p_notes: "Private" });
    const visible = await save(M1, mine, day, { p_new_event_id: myId });
    const refusal = {
      code: "22023",
      details: null,
      hint: null,
      message: "This hearing could not be saved. Close this form and enter it again.",
    };
    const plain = ({ error }) =>
      error && {
        code: error.code,
        details: error.details,
        hint: error.hint,
        message: error.message,
      };
    check("another matter's id is refused, saying nothing about it", plain(hidden), refusal);
    check("... in the same words when the caller can see that matter", plain(visible), refusal);
    check(
      "... and neither matter is changed",
      [await hearings(theirs), await tally(mine)],
      [before, { hearings: 0, overrides: 0 }],
    );

    const known = await save(M1, theirs, day, { p_new_event_id: theirId, p_notes: "Private" });
    const guessed = await save(M1, theirs, day, { p_new_event_id: theirId, p_notes: "Guess" });
    const unknown = await save(M1, theirs, day, { p_new_event_id: randomUUID() });
    check(
      "permission is checked first: a saved id, right or wrong values, and an unused id get the same refusal",
      [statusOf(known), statusOf(guessed), statusOf(unknown)],
      Array(3).fill("error: Not authorized to schedule Docket Events on this matter."),
    );
  }

  // ---------- two sends at the same moment ----------
  {
    await setCapacity(1);
    let wrong = 0;
    let crossed = 0;
    for (let i = 0; i < RACE_TRIALS; i += 1) {
      const day = freshDay();
      const [filler, matter, a, b] = await Promise.all([1, 2, 3, 4].map(() => newMatter()));
      must(await save(M1, filler, day), "fill the day");
      const over = { p_new_event_id: randomUUID(), p_acknowledge_override: true };
      const sends = await Promise.all([1, 2, 3].map(() => save(M1, matter, day, over)));
      const total = await tally(matter);
      if (sends.some((r) => statusOf(r) !== "created")) wrong += 1;
      else if (total.hearings !== 1 || total.overrides !== 1) wrong += 1;

      // One id sent for two matters at once: one is saved, one refused.
      const shared = { p_new_event_id: randomUUID(), p_category_id: null };
      const pair = await Promise.all([a, b].map((m) => save(M1, m, day, shared)));
      const saved = (await hearings(a)).length + (await hearings(b)).length;
      const codes = pair.map((r) => r.error?.code ?? statusOf(r)).sort();
      if (saved !== 1 || codes.join() !== "22023,created") crossed += 1;
    }
    check(`three sends at once are one hearing and one override (${RACE_TRIALS} races)`, wrong, 0);
    check(`one id sent for two matters at once is saved once (${RACE_TRIALS} races)`, crossed, 0);
    await setCapacity(50);
  }

  // ---------- what must stay possible, and what the id is not for ----------
  {
    const matter = await newMatter();
    const day = freshDay();
    check(
      "two real hearings with equal values on one day are two hearings",
      [
        statusOf(await save(M1, matter, day, { p_new_event_id: randomUUID() })),
        statusOf(await save(M1, matter, day, { p_new_event_id: randomUUID() })),
        await tally(matter),
      ],
      ["created", "created", { hearings: 2, overrides: 0 }],
    );

    const moved = await newMatter();
    const eventId = must(await save(M1, moved, day), "hearing to adjourn")[0].event_id;
    check(
      "the id is refused on an edit",
      statusOf(await save(M1, moved, day, { p_event_id: eventId, p_new_event_id: randomUUID() })),
      "error: p_new_event_id is only for creating a Docket Event, not for editing one.",
    );
    const [opened] = await hearings(moved);
    const adjourn = { p_event_id: eventId, p_expected_updated_at: opened.updated_at };
    const later = freshDay();
    await during(REPLY_LOST, () => save(M1, moved, later, adjourn));
    check(
      "an adjournment whose reply is lost is not repeated (0163's conflict)",
      [
        statusOf(await save(M1, moved, later, adjourn)),
        (await hearings(moved)).map((e) => [e.scheduled_date, e.event_status]),
      ],
      [
        "conflict",
        [
          [day, "completed"],
          [later, "scheduled"],
        ],
      ],
    );
  }

  console.log(failures > 0 ? `\n${failures} failure(s).` : "\nA hearing is saved once.");
}

async function cleanup() {
  try {
    if (created.users.length > 0) {
      await admin.from("notifications").delete().in("user_id", created.users);
    }
    for (const courtId of created.courts) {
      const { data } = await admin.from("docket_matters").select("id").eq("court_id", courtId);
      const ids = (data ?? []).map((r) => r.id);
      await admin.from("docket_callover_items").delete().in("docket_matter_id", ids);
      await admin.from("docket_callovers").delete().eq("court_id", courtId);
      await admin.from("docket_capacity_overrides").delete().in("docket_matter_id", ids);
      await admin.from("docket_events").delete().in("docket_matter_id", ids);
      await admin.from("docket_matters").delete().in("id", ids);
      await admin.from("magistrate_courts").delete().eq("court_id", courtId);
      await admin.from("courts").delete().eq("id", courtId);
    }
    if (created.districtId)
      await admin.from("magisterial_districts").delete().eq("id", created.districtId);
    for (const userId of created.users) await admin.auth.admin.deleteUser(userId);
    console.log("Cleanup complete.");
  } catch (err) {
    console.error("Cleanup encountered an error (some fixtures may need manual removal):", err);
  }
}

try {
  await main();
} catch (err) {
  console.error("Test run threw:", err);
  failures += 1;
} finally {
  await cleanup();
}

process.exit(failures > 0 ? 1 : 0);
