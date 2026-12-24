/**
 * A hearing queued on this device is saved once, however often it is sent.
 *
 * The insert can reach the server and the device never learn of it: the reply
 * is lost, or the app closes before the outbox is written back. The job is
 * then still queued and is sent again. It used to carry no id, so the second
 * send added a second hearing.
 *
 * Runs the real flush and the real Supabase client against an in-memory
 * PostgREST stand-in that keeps what it accepted.
 *
 *   npm run test:offline-double-save
 */
import { createClient } from "@supabase/supabase-js";
import { mergeCalendarRows, mergeMatterEvents } from "@/lib/offline/outbox";
import {
  enqueueQueuedCreate,
  enqueueQueuedUpdate,
  flushPendingHearings,
} from "@/lib/offline/runtime";
import {
  getFailedJobs,
  getOutboxJobs,
  hydrateOfflineStore,
  setFailedJobs,
  setOutboxJobs,
} from "@/lib/offline/store";
import { useAuthStore } from "@/store/auth-store";
import { installSupabaseFromMock } from "../test-support/supabase-stub.mjs";

let failures = 0;
function check(label, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"} — ${label}`);
  if (!pass) {
    console.log("  expected:", JSON.stringify(expected));
    console.log("  actual:  ", JSON.stringify(actual));
    failures += 1;
  }
}

const PROFILE = "user-double";
useAuthStore.setState({
  status: "authenticated",
  session: { access_token: "jwt", user: { id: PROFILE } },
  user: { id: PROFILE, email: "double@example.test" },
});

// --- the device's store ----------------------------------------------------
const disk = new Map();
const kv = {
  get: async (key) => (disk.has(key) ? structuredClone(disk.get(key)) : null),
  set: async (key, value) => void disk.set(key, structuredClone(value)),
  remove: async (key) => void disk.delete(key),
  keys: async () => [...disk.keys()],
};
await hydrateOfflineStore(kv);

// --- the server ------------------------------------------------------------
const server = { rows: [], loseReplies: 0, failReads: 0, refuseInsert: null, clock: 0 };
const stamp = () => `2026-12-24T10:00:00.${String(server.clock++).padStart(6, "0")}+00:00`;
const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const fakeFetch = async (input, init = {}) => {
  const url = new URL(String(input));
  if (url.pathname !== "/rest/v1/docket_events") throw new Error(`unexpected ${url.pathname}`);
  const matching = () =>
    server.rows.filter((row) =>
      ["id", "docket_matter_id", "updated_at"].every((column) => {
        const filter = url.searchParams.get(column);
        return !filter || filter === `eq.${row[column]}`;
      }),
    );
  const one = new Headers(init.headers).get("accept")?.includes("vnd.pgrst.object");
  if (init.method === "POST") {
    if (server.refuseInsert) return json(409, server.refuseInsert);
    const body = JSON.parse(init.body);
    const id = body.id ?? crypto.randomUUID();
    if (server.rows.some((row) => row.id === id)) {
      return json(409, {
        code: "23505",
        details: `Key (id)=(${id}) already exists.`,
        hint: null,
        message: 'duplicate key value violates unique constraint "docket_events_pkey"',
      });
    }
    const now = stamp();
    const row = { ...body, id, created_at: now, updated_at: now };
    server.rows.push(row);
    if (server.loseReplies > 0) {
      server.loseReplies -= 1;
      throw new TypeError("Failed to fetch");
    }
    return json(201, one ? { id } : [{ id }]);
  }
  if (init.method === "PATCH") {
    const rows = matching();
    for (const row of rows) Object.assign(row, JSON.parse(init.body), { updated_at: stamp() });
    return json(200, rows);
  }
  if (server.failReads > 0) {
    server.failReads -= 1;
    return json(500, { message: "upstream unavailable" });
  }
  return json(200, matching());
};
const client = createClient("http://fake.invalid", "anon", {
  global: { fetch: fakeFetch },
  auth: { persistSession: false, autoRefreshToken: false },
});
installSupabaseFromMock((table) => client.from(table));

// --- the person ------------------------------------------------------------
const MATTER = "00000000-0000-4000-8000-0000000000f1";
const payload = (overrides = {}) => ({
  scheduled_date: "2026-12-30",
  scheduled_time: null,
  event_type: "mention",
  location: null,
  stage_at_event: null,
  outcome_at_event: null,
  orders_made_at_event: null,
  notes: null,
  event_status: "completed",
  ...overrides,
});
const start = async () => {
  Object.assign(server, { rows: [], loseReplies: 0, failReads: 0, refuseInsert: null });
  await setOutboxJobs(PROFILE, []);
  await setFailedJobs(PROFILE, []);
};
const addHearing = () =>
  enqueueQueuedCreate({
    matterId: MATTER,
    payload: payload(),
    caseNumber: "GEO-2026-001",
    matterTitle: "Police v. Slow Link",
  });
const sync = () => flushPendingHearings({ background: true });
/** The app closes at once: the last outbox write never reached the disk. */
const syncThenCloseBeforeWriteBack = async () => {
  const before = structuredClone([...disk]);
  await sync();
  disk.clear();
  for (const [key, value] of before) disk.set(key, value);
  await hydrateOfflineStore(kv);
};
const state = () => ({
  hearings: server.rows.length,
  queued: getOutboxJobs(PROFILE).length,
  failed: getFailedJobs(PROFILE).map((item) => item.reason),
});
const SAVED_ONCE = { hearings: 1, queued: 0, failed: [] };

// Safe before and after the fix: the reply arrives.
await start();
await addHearing();
await sync();
await sync();
check("control: with the reply received, one hearing is saved", state(), SAVED_ONCE);

// Trigger 1: the server saves the hearing and its reply is lost.
await start();
await addHearing();
server.loseReplies = 1;
await sync();
check("a lost reply leaves the hearing saved and still queued", state(), {
  hearings: 1,
  queued: 1,
  failed: [],
});
await sync();
check("trigger 1: a hearing whose reply was lost is saved once", state(), SAVED_ONCE);

// Trigger 2: the app closes before the outbox is written back.
await start();
await addHearing();
await syncThenCloseBeforeWriteBack();
check("closing before the write-back leaves the hearing saved and still queued", state(), {
  hearings: 1,
  queued: 1,
  failed: [],
});
await sync();
check("trigger 2: a hearing sent just before the app closed is saved once", state(), SAVED_ONCE);

// The two sends are one hearing; two hearings that merely look alike are not.
await start();
await addHearing();
await addHearing();
await sync();
check("two hearings entered with the same details are both saved", state(), {
  hearings: 2,
  queued: 0,
  failed: [],
});

// Jobs already on people's devices: written by the current version, which
// has no `edited` marker, and read back from disk.
await start();
disk.set(`outbox:${PROFILE}`, [
  {
    kind: "create",
    id: "local:0b0f4c52-7d0e-4a35-9a5e-3f2f1c1d9a77",
    matterId: MATTER,
    payload: payload(),
    caseNumber: "GEO-2026-001",
    matterTitle: "Police v. Slow Link",
    attempts: 2,
  },
]);
await hydrateOfflineStore(kv);
server.loseReplies = 1;
await sync();
await sync();
check("a hearing queued by the previous version is saved once", state(), SAVED_ONCE);

// An edit made while the saved copy waits for its confirmation is not lost.
const saveWithReplyLost = async () => {
  await start();
  const id = await addHearing();
  server.loseReplies = 1;
  await sync();
  return id;
};
const edit = (id) => enqueueQueuedUpdate({ id, matterId: MATTER, patch: { notes: "Mine" } });

await edit(await saveWithReplyLost());
await sync();
check("an edit made after the lost reply reaches the saved hearing", state(), SAVED_ONCE);
check("the saved hearing carries that edit", server.rows[0].notes, "Mine");

await edit(await saveWithReplyLost());
Object.assign(server.rows[0], { notes: "Theirs", updated_at: stamp() });
await sync();
check("an edit to a hearing since changed elsewhere is reported as a conflict", state(), {
  hearings: 1,
  queued: 0,
  failed: ["conflict"],
});
check("and does not overwrite the other change", server.rows[0].notes, "Theirs");

await saveWithReplyLost();
Object.assign(server.rows[0], { event_status: "past", updated_at: stamp() });
await sync();
check("with no edit here, a change made elsewhere is kept without a conflict", state(), SAVED_ONCE);
check("and is not overwritten by the second send", server.rows[0].event_status, "past");

// "Already saved" is only believed for this hearing, once it has been seen.
await saveWithReplyLost();
server.failReads = 1;
await sync();
check("if the saved hearing cannot be read back yet, the job stays queued", state(), {
  hearings: 1,
  queued: 1,
  failed: [],
});
await sync();
check("and is cleared once it can be", state(), SAVED_ONCE);

await saveWithReplyLost();
server.rows[0].docket_matter_id = "00000000-0000-4000-8000-0000000000f2";
await sync();
check("an id clash with a hearing on another matter still fails", state(), {
  hearings: 1,
  queued: 0,
  failed: ["dropped"],
});

await start();
await addHearing();
server.refuseInsert = {
  code: "23505",
  message:
    'duplicate key value violates unique constraint "docket_events_external_calendar_unique_idx"',
};
await sync();
check("a clash on any other key still fails", state(), {
  hearings: 0,
  queued: 0,
  failed: ["dropped"],
});

// Until the second send, the hearing is both queued and in the server's rows.
await saveWithReplyLost();
const jobs = getOutboxJobs(PROFILE);
check(
  "a saved hearing still waiting for its confirmation is listed once on its matter",
  mergeMatterEvents(server.rows, jobs, MATTER).map((row) => row.id),
  [server.rows[0].id],
);
check(
  "and once on the calendar",
  mergeCalendarRows(server.rows, jobs, "2026-12-01", "2026-12-31").map((row) => row.id),
  [server.rows[0].id],
);

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
