import { useState } from "react";
import { CalendarClock, MapPin, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { statusBadgeVariant } from "@/components/common/status-badge-variant";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/common/empty-state";
import { InlineError } from "@/components/common/inline-error";
import { useDocketEvents } from "@/hooks/docket/use-docket-events";
import { usePendingHearings } from "@/hooks/offline/use-pending-hearings";
import { formatDate, formatTimeOnly, toTitleCase } from "@/lib/utils";
import { useDocketMatterAccess } from "@/hooks/docket/use-docket-matter-access";
import {
  useDocketMatterCategories,
  useDocketCapacitySnapshot,
} from "@/hooks/docket/use-docket-capacity";
import { CapacityIndicator } from "@/pages/docket/capacity-indicator";
import { DocketEventDialog } from "@/pages/docket/event-dialog";
import type { DocketEvent } from "@/types";

/**
 * One event's own category/date utilisation, rendered as a colored chip
 * — react-query dedupes the snapshot query across events sharing the
 * same date, so several appearances on one day cost a single request.
 */
function EventCategoryChip({
  scheduledDate,
  categoryId,
  categoryName,
}: {
  scheduledDate: string;
  categoryId: string;
  categoryName: string;
}) {
  const { data: snapshot } = useDocketCapacitySnapshot(scheduledDate);
  const row = (snapshot ?? []).find((s) => s.category_id === categoryId);
  if (!row) return null;
  return (
    <CapacityIndicator
      categoryName={categoryName}
      scheduledCount={row.scheduled_count}
      dailyCapacity={row.daily_capacity}
      variant="chip"
    />
  );
}

interface EventsSectionProps {
  matterId: string;
}

export function EventsSection({ matterId }: EventsSectionProps) {
  const { data, isPending, isError, error, refetch } = useDocketEvents(matterId);
  const { data: access } = useDocketMatterAccess(matterId);
  const { data: categories } = useDocketMatterCategories();
  const { eventIds: pendingIds } = usePendingHearings();
  const canEdit = access?.canEdit ?? false;
  const [dialogEvent, setDialogEvent] = useState<DocketEvent | "new" | null>(null);
  const categoryName = (id: string | null) => (categories ?? []).find((c) => c.id === id)?.name;

  return (
    <div className="mt-4 space-y-4">
      {canEdit && (
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setDialogEvent("new")}>
            <Plus className="h-4 w-4" />
            Add event
          </Button>
        </div>
      )}

      {isPending ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-20 w-full" />
          ))}
        </div>
      ) : isError ? (
        <InlineError error={error} onRetry={() => void refetch()} />
      ) : !data || data.length === 0 ? (
        <EmptyState
          icon={CalendarClock}
          title="No events yet"
          description="Hearings and other dates for this matter will show here."
          action={
            canEdit ? (
              <Button size="sm" onClick={() => setDialogEvent("new")}>
                <Plus className="h-4 w-4" />
                Add the first event
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-3">
          {data.map((event) => {
            const pending = pendingIds.has(event.id);
            return (
              <Card
                key={event.id}
                className={
                  canEdit ? "cursor-pointer transition-colors hover:bg-muted/40" : undefined
                }
                onClick={canEdit ? () => setDialogEvent(event) : undefined}
              >
                <CardContent className="flex flex-wrap items-start justify-between gap-2 p-4">
                  <div className="min-w-0 space-y-1">
                    <p className="font-medium text-foreground">
                      {/* The card click is a mouse convenience; this is the keyboard path to the same dialog. */}
                      {canEdit ? (
                        <button
                          type="button"
                          aria-haspopup="dialog"
                          className="rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDialogEvent(event);
                          }}
                        >
                          {formatDate(event.scheduled_date)}
                          {event.scheduled_time
                            ? ` at ${formatTimeOnly(event.scheduled_time)}`
                            : ""}
                          {event.event_type ? ` · ${event.event_type}` : ""}
                        </button>
                      ) : (
                        <>
                          {formatDate(event.scheduled_date)}
                          {event.scheduled_time
                            ? ` at ${formatTimeOnly(event.scheduled_time)}`
                            : ""}
                          {event.event_type ? ` · ${event.event_type}` : ""}
                        </>
                      )}
                    </p>
                    {event.stage_at_event && (
                      <p className="text-sm text-muted-foreground">Stage: {event.stage_at_event}</p>
                    )}
                    {event.category_id && categoryName(event.category_id) && (
                      <EventCategoryChip
                        scheduledDate={event.scheduled_date}
                        categoryId={event.category_id}
                        categoryName={categoryName(event.category_id) as string}
                      />
                    )}
                    {event.location && (
                      <p className="flex items-center gap-1 text-sm text-muted-foreground">
                        <MapPin className="h-3.5 w-3.5 shrink-0" />
                        {event.location}
                      </p>
                    )}
                    {event.outcome_at_event && (
                      <p className="text-sm text-muted-foreground">
                        Outcome: {event.outcome_at_event}
                      </p>
                    )}
                    {event.orders_made_at_event && (
                      <p className="text-sm text-muted-foreground">
                        Orders: {event.orders_made_at_event}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {pending ? <Badge variant="outline">On this device</Badge> : null}
                    <Badge variant={statusBadgeVariant(event.event_status)}>
                      {toTitleCase(event.event_status)}
                    </Badge>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {dialogEvent && (
        <DocketEventDialog
          matterId={matterId}
          event={dialogEvent === "new" ? null : dialogEvent}
          onClose={() => setDialogEvent(null)}
        />
      )}
    </div>
  );
}
