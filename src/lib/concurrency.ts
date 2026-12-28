/**
 * Optimistic-concurrency guard reused across docket_matters and
 * docket_events mutations.
 * Reuses the table's existing `updated_at` column as the version marker
 * — no new schema needed. A mutation includes `.eq("updated_at",
 * expectedUpdatedAt)` alongside `.eq("id", id)`; if another authorized
 * user changed the row since it was read, zero rows match and the
 * conditional update becomes a safe no-op instead of a silent overwrite
 * — the caller distinguishes that case via this error type and shows the
 * conflict, never auto-merges.
 */
export class ConcurrentEditError extends Error {
  constructor(
    message = "This matter was updated by another user while you were editing. Review the latest information before saving.",
  ) {
    super(message);
    this.name = "ConcurrentEditError";
  }
}

export const HEARING_CONFLICT_MESSAGE =
  "This hearing was changed by someone else while you were editing. Reopen it to see the latest before saving.";

/** A new hearing saved by an earlier try, then sent again with other values (0237). */
export const HEARING_ALREADY_SAVED_MESSAGE =
  "This hearing was already saved by an earlier try. Your latest changes were not saved. Open the hearing to make them.";

export function isConcurrentEditError(error: unknown): error is ConcurrentEditError {
  return error instanceof ConcurrentEditError;
}
