/**
 * Work saved on this device while a sync is in flight is never dropped (L2).
 *
 * The flush reads the outbox, waits on the network, then writes back what is
 * left of what it read. A hearing queued during that wait used to be
 * overwritten by that write: it never reached the server, and nothing said so.
 * Every outbox writer now waits for a running flush and appends to what it
 * left.
 *
 *   npm run test:offline-flush-race
 */
import { enqueueQueuedCreate, flushPendingHearings } from "@/lib/offline/runtime";
import { getOutboxJobs, hydrateOfflineStore, setOutboxJobs } from "@/lib/offline/store";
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

const PROFILE = "user-race";
useAuthStore.setState({
  status: "authenticated",
  session: { access_token: "jwt", user: { id: PROFILE } },
  user: { id: PROFILE, email: "race@example.test" },
});

const map = new Map();
await hydrateOfflineStore({
  get: async (key) => (map.has(key) ? structuredClone(map.get(key)) : null),
  set: async (key, value) => {
    map.set(key, structuredClone(value));
  },
  remove: async (key) => {
    map.delete(key);
  },
  keys: async () => [...map.keys()],
});

const payload = (date) => ({
  scheduled_date: date,
  scheduled_time: null,
  event_type: "mention",
  location: null,
  stage_at_event: null,
  outcome_at_event: null,
  orders_made_at_event: null,
  notes: null,
  event_status: "held",
});
const tick = () => new Promise((resolve) => setImmediate(resolve));

// Hearing A is queued; the flush starts and hangs on A's insert.
await setOutboxJobs(PROFILE, [
  {
    kind: "create",
    id: "local:a",
    matterId: "mat-1",
    payload: payload("2026-10-20"),
    caseNumber: "GEO-2026-001",
    matterTitle: "Police v. Slow Link",
  },
]);

for (const outcome of ["fails", "succeeds"]) {
  const aId = outcome === "fails" ? "local:a" : "local:a2";
  if (outcome === "succeeds") {
    await setOutboxJobs(PROFILE, [
      {
        kind: "create",
        id: aId,
        matterId: "mat-1",
        payload: payload("2026-10-22"),
        caseNumber: "GEO-2026-001",
        matterTitle: "Police v. Slow Link",
      },
    ]);
  }
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  installSupabaseFromMock(() => {
    const builder = {
      insert: () => builder,
      select: () => builder,
      single: async () => {
        await held;
        if (outcome === "fails") throw new TypeError("Failed to fetch");
        return { data: { id: "server-a" }, error: null };
      },
    };
    return builder;
  });

  const inFlight = flushPendingHearings({ background: true });
  await tick();

  // Hearing B fails on the next file and is queued while A is still in flight.
  const queuedB = enqueueQueuedCreate({
    matterId: "mat-2",
    payload: payload("2026-10-21"),
    caseNumber: "GEO-2026-002",
    matterTitle: "Police v. Second File",
  });
  await tick();
  release();
  await inFlight;
  const bId = await queuedB;

  const left = getOutboxJobs(PROFILE).map((job) => job.id);
  check(
    `when A's send ${outcome}, hearing B queued during the flush is still in the outbox`,
    left.includes(bId),
    true,
  );
  check(
    `when A's send ${outcome}, A is ${outcome === "fails" ? "kept for the next retry" : "gone because it reached the server"}`,
    // The exact id: B's is a random UUID, and one in sixteen also starts "local:a".
    left.includes(aId),
    outcome === "fails",
  );
  check(
    `when A's send ${outcome}, B is on disk too`,
    JSON.stringify(map.get(`outbox:${PROFILE}`) ?? []).includes(bId),
    true,
  );
  await setOutboxJobs(PROFILE, []);
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
