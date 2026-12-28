/**
 * Saving a new hearing: one id on every try, and no answer mistaken for a save.
 *
 * Regression for: when the reply to a save was lost, saving again added a
 * second hearing, and the callover code reported every answer except "the day
 * is full" as saved.
 *
 * scheduleHearing() is the only place the app calls
 * schedule_docket_event_with_capacity(). Here it talks to a client that
 * answers from a list; test-docket-appearance-double-save.mjs proves the
 * database's side, and e2e/mock/repeat-hearing.spec.ts the screens.
 *
 *   node scripts/test-support/run-all.mjs --filter schedule-hearing
 */
import { SAVE_NOT_CONFIRMED_MESSAGE, scheduleHearing } from "../../src/lib/schedule-hearing.ts";
import { listCalloverMatter, scheduleCalloverAppearance } from "../../src/lib/callover-schedule.ts";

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

const ID = "00000000-0000-4000-8000-00000000abcd";
const answer = (status, eventId = ID) => ({
  data: [{ status, event_id: eventId }],
  error: null,
});
const refusal = (code, message = "refused") => ({ data: null, error: { code, message } });
/** What supabase-js returns when the request or its reply is lost. */
const NO_REPLY = refusal("", "TypeError: fetch failed");
const NO_SUCH_FUNCTION = refusal("PGRST202", "Could not find the function");

/** Answers each call from `answers` in turn, and keeps each body as it goes over the wire. */
function clientAnswering(...answers) {
  const sent = [];
  return {
    sent,
    rpc: async (_fn, args) => {
      sent.push(JSON.parse(JSON.stringify(args)));
      return answers.shift() ?? refusal("TEST", "one call too many");
    },
  };
}
const outcome = (promise) =>
  promise.then(
    (row) => ({ status: row.status, eventId: row.event_id ?? row.eventId }),
    (error) => ({ thrown: error.code ?? error.message }),
  );

const args = {
  p_docket_matter_id: "m1",
  p_scheduled_date: "2026-10-16",
  p_event_status: "scheduled",
  p_notes: undefined,
};
const withId = { ...args, p_new_event_id: ID };
const wire = (value) => JSON.parse(JSON.stringify(value));

// --- the answers -------------------------------------------------------------

for (const status of ["created", "capacity_reached", "conflict"]) {
  const client = clientAnswering(answer(status));
  check(`"${status}" comes back as itself`, await outcome(scheduleHearing(client, withId)), {
    status,
    eventId: ID,
  });
  check(`"${status}" is one call, carrying the id`, client.sent, [wire(withId)]);
}

for (const [label, reply] of [
  ["a status the app does not know", answer("queued")],
  ["a missing status", answer(null)],
  ["an empty answer", { data: [], error: null }],
  ["no answer body", { data: null, error: null }],
]) {
  const client = clientAnswering(reply);
  check(`${label} is an error, not a save`, await outcome(scheduleHearing(client, withId)), {
    thrown: SAVE_NOT_CONFIRMED_MESSAGE,
  });
  check(`${label} is not sent again`, client.sent.length, 1);
}

// --- a database without the new argument --------------------------------------

{
  const client = clientAnswering(NO_SUCH_FUNCTION, answer("created", "e-old"));
  check(
    "a database without the argument still saves the hearing",
    await outcome(scheduleHearing(client, withId)),
    { status: "created", eventId: "e-old" },
  );
  check("the second call is the first without the id", client.sent, [wire(withId), wire(args)]);
}
{
  const client = clientAnswering(NO_SUCH_FUNCTION);
  check(
    "PGRST202 when no id was sent is an ordinary error",
    [await outcome(scheduleHearing(client, args)), client.sent.length],
    [{ thrown: "PGRST202" }, 1],
  );
}
{
  const client = clientAnswering(NO_SUCH_FUNCTION, NO_SUCH_FUNCTION);
  check(
    "the call without the id is tried once only",
    [await outcome(scheduleHearing(client, withId)), client.sent.length],
    [{ thrown: "PGRST202" }, 2],
  );
}
{
  const client = clientAnswering(NO_SUCH_FUNCTION, NO_REPLY);
  check(
    "a lost reply to the call without the id is not sent a third time",
    [await outcome(scheduleHearing(client, withId)), client.sent.length],
    [{ thrown: "" }, 2],
  );
}
// Any of these may follow a save, so none may be sent again without the id.
for (const [label, reply] of [
  ["a lost reply", NO_REPLY],
  ["an ambiguous function (PGRST203)", refusal("PGRST203")],
  ["an expired sign-in (PGRST301)", refusal("PGRST301")],
  ["a missing function inside the database (42883)", refusal("42883")],
  ["an id used on another matter (22023)", refusal("22023")],
  ["a refusal (P0001)", refusal("P0001")],
  ["no permission (42501)", refusal("42501")],
  ["a timeout (57014)", refusal("57014")],
  ["PGRST202 only in the message", refusal("500", "PGRST202 Could not find the function")],
]) {
  const client = clientAnswering(reply, answer("created"));
  check(
    `${label} is not sent again without the id`,
    [await outcome(scheduleHearing(client, withId)), client.sent],
    [{ thrown: reply.error.code }, [wire(withId)]],
  );
}

// --- the callover code, with a server that keeps what it saved ----------------

/** The hearing function as 0237 defines a repeat, and a callover sheet that can be made to fail. */
function calloverServer() {
  const server = { hearings: new Map(), sheet: [], sheetDown: false, sent: [] };
  const valuesOf = ({ p_new_event_id: id, ...values }) => [id, JSON.stringify(values)];
  server.rpc = async (_fn, body) => {
    const [id, values] = valuesOf(wire(body));
    server.sent.push(wire(body));
    const key = id ?? `made by the database ${server.hearings.size + 1}`;
    if (!server.hearings.has(key)) server.hearings.set(key, values);
    return answer(server.hearings.get(key) === values ? "created" : "conflict", key);
  };
  server.from = () => ({
    select: () => ({ eq: async () => ({ count: 0, error: null }) }),
    insert: async (row) => {
      if (server.sheetDown) return NO_REPLY;
      if (server.sheet.some((saved) => saved.docket_matter_id === row.docket_matter_id)) {
        return refusal("23505", "duplicate");
      }
      server.sheet.push(row);
      return { error: null };
    },
  });
  return server;
}
const listing = {
  newEventId: ID,
  matterId: "m1",
  courtId: "c1",
  calloverId: "co1",
  date: "2026-10-16",
  categoryId: null,
  stageAtEvent: null,
  acknowledgeOverride: true,
  overrideReason: "Directed same-day hearing",
};

{
  const server = calloverServer();
  server.sheetDown = true;
  check(
    "a callover step that fails is reported, though the hearing is saved",
    [await outcome(listCalloverMatter(server, listing)), server.hearings.size, server.sheet.length],
    [{ thrown: "" }, 1, 0],
  );
  server.sheetDown = false;
  check(
    "running it again finishes the callover with one hearing",
    [await outcome(listCalloverMatter(server, listing)), server.hearings.size, server.sheet.length],
    [{ status: "created", eventId: ID }, 1, 1],
  );
  check("both tries sent the same body", server.sent[0], server.sent[1]);
  check(
    "fields with no value are left out every time",
    ["p_category_id", "p_stage_at_event", "p_outcome_at_event"].filter((k) => k in server.sent[0]),
    [],
  );
}
{
  const server = calloverServer();
  server.sheetDown = true;
  await outcome(listCalloverMatter(server, listing));
  server.sheetDown = false;
  check(
    "with another reason, the row is added and the answer is conflict, never created",
    [
      await outcome(listCalloverMatter(server, { ...listing, overrideReason: "Changed" })),
      server.hearings.size,
      server.sheet.length,
    ],
    [{ status: "conflict", eventId: ID }, 1, 1],
  );
}
{
  const client = clientAnswering(answer("conflict"));
  check(
    "a sheet row already saved with other values is a conflict, not a save",
    await outcome(scheduleCalloverAppearance(client, listing)),
    { status: "conflict", eventId: ID },
  );
}
{
  const server = calloverServer();
  server.rpc = async () => answer("queued");
  check(
    "an unknown status stops the callover before the row",
    [await outcome(listCalloverMatter(server, listing)), server.sheet.length],
    [{ thrown: SAVE_NOT_CONFIRMED_MESSAGE }, 0],
  );
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll hearing save checks passed.");
