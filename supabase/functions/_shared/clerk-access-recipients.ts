// Who clerk-access-notify emails about a new clerk access request: the
// magistrates can_manage_clerk_access() (0144, 0151) lets review it, pure so
// scripts/tests/test-clerk-access-recipients.mjs can check it without a
// database.

/** A current (ended_at is null) magistrate_courts row at the court. */
export type CourtSeat = {
  profile_id: string;
  can_manage_clerks: boolean;
  assignment_type: string;
};

export type SeatedPerson = {
  id: string;
  email: string | null;
  full_name: string | null;
  is_active: boolean;
};

/**
 * The reviewers among `people` for the court whose current sittings are
 * `seats`: a sitting flagged can_manage_clerks, the sole sitting of any
 * type, or the unique primary (regular), each once and only with an email.
 *
 * As in can_manage_clerk_access(), a reviewer's account must be active
 * (0200), but every current sitting counts toward "sole" and "unique
 * primary": deactivation keeps court assignments (0201), and a departed
 * magistrate must neither get the clerk's details by email nor make a
 * colleague a reviewer by their absence.
 */
export const clerkRequestRecipients = (
  seats: CourtSeat[],
  people: SeatedPerson[],
): (SeatedPerson & { email: string })[] => {
  const regularCount = seats.filter((s) => s.assignment_type === "regular").length;
  const reviewerIds = new Set(
    seats
      .filter(
        (s) =>
          s.can_manage_clerks ||
          seats.length === 1 ||
          (s.assignment_type === "regular" && regularCount === 1),
      )
      .map((s) => s.profile_id),
  );
  return people.filter(
    (p): p is SeatedPerson & { email: string } =>
      reviewerIds.has(p.id) && p.is_active && Boolean(p.email),
  );
};
