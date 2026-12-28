import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { getErrorMessage } from "@/lib/utils";
import {
  calloverMatterKeys,
  listCalloverMatter,
  scheduleCalloverAppearance,
  type CapacityReached,
  type ListCalloverMatterInput,
  type ScheduleCalloverAppearanceInput,
} from "@/lib/callover-schedule";
import type { TablesInsert, TablesUpdate } from "@/types/database.types";

export const calloverKeys = {
  all: ["callovers"] as const,
  list: (courtId: string | null) => ["callovers", "list", courtId] as const,
  detail: (id: string | undefined) => ["callovers", "detail", id] as const,
  items: (calloverId: string | undefined) => ["callovers", "items", calloverId] as const,
  matterKeys: (from: string, to: string) => ["callovers", "matter-keys", from, to] as const,
  listed: (date: string | undefined, matterIds: readonly string[]) =>
    ["callovers", "listed", date, matterIds] as const,
};

/**
 * Callover sittings the caller can see. RLS (can_access_court on the
 * callover's own court, or is_admin) does the filtering — there is no
 * client-side access check layered on top. `courtId` narrows to one
 * court; null spans every court the caller currently sits.
 */
export function useCallovers(courtId: string | null, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: calloverKeys.list(courtId),
    enabled: options?.enabled,
    queryFn: async () => {
      let query = supabase
        .from("docket_callovers")
        .select("*, courts(name), docket_callover_items(id, called_at)")
        .order("callover_date", { ascending: false });
      if (courtId) query = query.eq("court_id", courtId);
      const { data, error } = await query;
      if (error) throw error;
      return data;
    },
  });
}

export function useCallover(id: string | undefined) {
  return useQuery({
    queryKey: calloverKeys.detail(id),
    enabled: Boolean(id),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("docket_callovers")
        .select("*, courts(id, name, district_id)")
        .eq("id", id as string)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });
}

/**
 * The running sheet's rows, each with the matter identity and current
 * board position it needs. `docket_matters` is embedded through the
 * single FK on this table, so the relationship is unambiguous.
 */
export function useCalloverItems(calloverId: string | undefined) {
  return useQuery({
    queryKey: calloverKeys.items(calloverId),
    enabled: Boolean(calloverId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("docket_callover_items")
        .select(
          `*, docket_matters(
            id, case_number, matter_title, charge_or_issue, status, procedure_stage,
            category_id, brought_forward_from
          )`,
        )
        .eq("callover_id", calloverId as string)
        .order("sort_order", { ascending: true })
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data;
    },
  });
}

function invalidateCallover(queryClient: ReturnType<typeof useQueryClient>, calloverId?: string) {
  void queryClient.invalidateQueries({ queryKey: calloverKeys.all });
  if (calloverId) {
    void queryClient.invalidateQueries({ queryKey: calloverKeys.items(calloverId) });
  }
}

export function useCreateCallover() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (values: TablesInsert<"docket_callovers">) => {
      const { data, error } = await supabase
        .from("docket_callovers")
        .insert(values)
        .select()
        .single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Callover created.");
      invalidateCallover(queryClient);
    },
    meta: { silent: true },
    onError: (err) => toast.error(getErrorMessage(err)),
  });
}

export function useUpdateCallover(id: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (values: TablesUpdate<"docket_callovers">) => {
      const { data, error } = await supabase
        .from("docket_callovers")
        .update(values)
        .eq("id", id as string)
        .select()
        .single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => invalidateCallover(queryClient, id),
    meta: { silent: true },
    onError: (err) => toast.error(getErrorMessage(err)),
  });
}

export function useDeleteCallover() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("docket_callovers").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Draft callover deleted.");
      invalidateCallover(queryClient);
    },
    meta: { silent: true },
    onError: (err) => toast.error(getErrorMessage(err)),
  });
}

/**
 * Fills the sheet from the day's own list in one round trip. The RPC is
 * SECURITY INVOKER and idempotent — re-running only adds what is missing,
 * so it is safe to press twice.
 */
export function usePopulateCallover(calloverId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (date: string | null) => {
      const { data, error } = await supabase.rpc("populate_callover_from_date", {
        p_callover_id: calloverId as string,
        p_date: date ?? undefined,
      });
      if (error) throw error;
      return data ?? 0;
    },
    onSuccess: (added) => {
      toast.success(
        added === 0
          ? "No further matters listed for that date."
          : `${added} matter${added === 1 ? "" : "s"} added to the callover.`,
      );
      invalidateCallover(queryClient, calloverId);
    },
    meta: { silent: true },
    onError: (err) => toast.error(getErrorMessage(err)),
  });
}

/**
 * Quiet by design — the running sheet saves row-by-row as the magistrate
 * works, and a toast per keystroke-settled field would be noise. Errors
 * still surface through the mutation cache subscriber.
 */
export function useUpdateCalloverItem(calloverId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      values,
    }: {
      id: string;
      values: TablesUpdate<"docket_callover_items">;
    }) => {
      const { data, error } = await supabase
        .from("docket_callover_items")
        .update(values)
        .eq("id", id)
        .select()
        .single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => invalidateCallover(queryClient, calloverId),
  });
}

export function useRemoveCalloverItem(calloverId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("docket_callover_items").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Removed from the callover.");
      invalidateCallover(queryClient, calloverId);
    },
    meta: { silent: true },
    onError: (err) => toast.error(getErrorMessage(err)),
  });
}

/**
 * Which matters sit on a callover on which day, as calloverMatterKey()
 * strings, so the Calendar and the Docket day list can mark them. RLS
 * scopes it to the courts the caller sits, exactly like the sheets.
 */
export function useCalloverMatterKeys(from: string, to: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: calloverKeys.matterKeys(from, to),
    enabled: options?.enabled,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("docket_callovers")
        .select("callover_date, docket_callover_items(docket_matter_id)")
        .gte("callover_date", from)
        .lte("callover_date", to);
      if (error) throw error;
      return calloverMatterKeys(data ?? []);
    },
    meta: { silent: true },
  });
}

/** The sheet's matters that already have an appearance on the callover date. */
export function useCalloverListedMatters(date: string | undefined, matterIds: readonly string[]) {
  return useQuery({
    queryKey: calloverKeys.listed(date, matterIds),
    enabled: Boolean(date) && matterIds.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("docket_events")
        .select("docket_matter_id")
        .eq("scheduled_date", date as string)
        .in("docket_matter_id", [...matterIds])
        .neq("event_status", "entered_in_error");
      if (error) throw error;
      return new Set((data ?? []).map((row) => row.docket_matter_id));
    },
  });
}

/**
 * Everything a change to a hearing date can move: callover sheets, the
 * calendar, the board's next date, the matter's events, capacity and the
 * dashboard. Shared by every scheduling write so none of them leaves a view
 * showing the old date.
 */
export function invalidateSchedule(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: calloverKeys.all });
  void queryClient.invalidateQueries({ queryKey: ["calendar-events"] });
  void queryClient.invalidateQueries({ queryKey: ["docket-matters"] });
  void queryClient.invalidateQueries({ queryKey: ["docket-events"] });
  void queryClient.invalidateQueries({ queryKey: ["docket-capacity-snapshot"] });
  void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
}

/**
 * A new callover matter: listed on the sitting day, then put on that
 * day's sheet. A capacity_reached result comes back to the caller for the
 * shared override prompt, with nothing written yet. The schedule is
 * refreshed after a failure too: the hearing may be saved when a later step
 * is not.
 */
export function useListCalloverMatter() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ListCalloverMatterInput) => listCalloverMatter(supabase, input),
    onSettled: () => invalidateSchedule(queryClient),
    meta: { silent: true },
    onError: (err) => toast.error(getErrorMessage(err)),
  });
}

/**
 * Lists sheet rows that never reached the day's schedule, one appearance
 * each. Partial success is intended, as for bulk adjourn: rows the
 * capacity check refuses are returned for one override prompt covering
 * them all, and the rows already listed stay listed. `alreadySaved` counts
 * rows an earlier try saved with other values, which are left as they were.
 */
export function useListCalloverItemsOnSchedule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (rows: readonly ScheduleCalloverAppearanceInput[]) => {
      let listed = 0;
      let alreadySaved = 0;
      const refused: ScheduleCalloverAppearanceInput[] = [];
      let capacity: CapacityReached | null = null;
      for (const row of rows) {
        const result = await scheduleCalloverAppearance(supabase, row);
        if (result.status === "capacity_reached") {
          refused.push(row);
          capacity ??= result;
        } else if (result.status === "conflict") {
          alreadySaved += 1;
        } else {
          listed += 1;
        }
      }
      return { listed, alreadySaved, refused, capacity };
    },
    onSettled: () => invalidateSchedule(queryClient),
    meta: { silent: true },
    onError: (err) => toast.error(getErrorMessage(err)),
  });
}
