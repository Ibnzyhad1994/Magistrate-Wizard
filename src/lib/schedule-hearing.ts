/**
 * The one call to schedule_docket_event_with_capacity(), shared by the
 * hearing dialog and the callover code, so a repeated save and an answer the
 * app does not know are handled the same way in both.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";

type ScheduleFunction = Database["public"]["Functions"]["schedule_docket_event_with_capacity"];

const STATUSES = ["created", "capacity_reached", "conflict"] as const;
type ScheduleStatus = (typeof STATUSES)[number];

export type ScheduleHearingRow = ScheduleFunction["Returns"][number] & { status: ScheduleStatus };

/** PostgREST: no function takes these arguments. The function did not run, so nothing was saved. */
const UNKNOWN_FUNCTION = "PGRST202";

export const SAVE_NOT_CONFIRMED_MESSAGE =
  "The app could not confirm that this hearing was saved. Check the matter's hearings before saving again.";

/**
 * `p_new_event_id` is the id the new hearing will have (0237). A create sent
 * again with the same id is saved once, so callers make it once per hearing
 * and send it on every try. It never goes with `p_event_id`.
 *
 * On a create, `conflict` means an earlier try saved the hearing and the
 * values sent now differ from it: nothing was written.
 */
export async function scheduleHearing(
  client: SupabaseClient<Database>,
  args: ScheduleFunction["Args"],
): Promise<ScheduleHearingRow> {
  const send = (toSend: ScheduleFunction["Args"]) =>
    client.rpc("schedule_docket_event_with_capacity", toSend);

  let { data, error } = await send(args);
  // A database without 0237. Only this code may be sent again without the id:
  // after any other error the hearing may already be saved.
  if (error?.code === UNKNOWN_FUNCTION && args.p_new_event_id) {
    ({ data, error } = await send({ ...args, p_new_event_id: undefined }));
  }
  if (error) throw error;

  const row = data?.[0];
  const status = STATUSES.find((known) => known === row?.status);
  if (!row || !status) throw new Error(SAVE_NOT_CONFIRMED_MESSAGE);
  return { ...row, status };
}
