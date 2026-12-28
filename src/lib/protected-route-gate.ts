import type { UserRole } from "@/lib/constants";

export type AuthStatus = "loading" | "authenticated" | "unauthenticated" | "locked";

export type ProtectedRouteGate =
  "loading" | "login" | "unauthorized" | "pending-clerk" | "pending-magistrate" | "error" | "ok";

/**
 * Pure gate for ProtectedRoute. Session can restore before the profile
 * row has loaded — admin deep-links must wait, not bounce to /unauthorized.
 *
 * `requireApprovedClerkCourt` additionally gates on the clerk having at
 * least one currently-active clerk_courts assignment (only meaningful for
 * role='clerk' — a no-op for every other role). `hasApprovedClerkCourt`
 * is `undefined` while that check is still loading, which this treats the
 * same as the profile-loading case: wait, never briefly render Docket
 * content before the check resolves, and never bounce a pending clerk to
 * /unauthorized (they belong at the pending-approval experience instead).
 *
 * `requireApprovedMagistrateCourt` is the same pattern for role='magistrate':
 * a magistrate with zero currently-active magistrate_courts assignments
 * (brand new signup, awaiting Court Assignment Administrator review, or
 * rejected and yet to be re-approved) is deliberately kept out of the
 * "full suite" of the application — everything except the Court
 * Assignments status/tracking page itself — until an admin approves a
 * court. A no-op for every other role: an admin who is also a sitting
 * magistrate is gated on ROLE, not on holding a magistrate_courts row, so
 * this never blocks them (they need full access regardless, including to
 * approve their own or others' requests).
 */
export function resolveProtectedRouteGate(args: {
  status: AuthStatus;
  profile: { role: UserRole } | null;
  allowedRoles?: UserRole[];
  requireApprovedClerkCourt?: boolean;
  hasApprovedClerkCourt?: boolean;
  requireApprovedMagistrateCourt?: boolean;
  hasApprovedMagistrateCourt?: boolean;
  /** The approved-court check failed, or is paused offline, with no answer to fall back on. */
  approvalCheckFailed?: boolean;
}): ProtectedRouteGate {
  const waitForApproval = args.approvalCheckFailed ? "error" : "loading";
  if (args.status === "loading") return "loading";
  if (args.status === "unauthenticated") return "login";
  // Idle/JWT lock keeps the current route mounted so drafts survive.
  if (args.allowedRoles && args.allowedRoles.length > 0) {
    if (!args.profile) return "loading";
    if (!args.allowedRoles.includes(args.profile.role)) return "unauthorized";
  }
  if (args.requireApprovedClerkCourt && args.profile?.role === "clerk") {
    if (args.hasApprovedClerkCourt === undefined) return waitForApproval;
    if (!args.hasApprovedClerkCourt) return "pending-clerk";
  }
  if (args.requireApprovedMagistrateCourt && args.profile?.role === "magistrate") {
    if (args.hasApprovedMagistrateCourt === undefined) return waitForApproval;
    if (!args.hasApprovedMagistrateCourt) return "pending-magistrate";
  }
  return "ok";
}

type ApprovalKind = "clerk" | "magistrate";
const approvalKey = (kind: ApprovalKind, profileId: string) =>
  `magistrate-wizard-approved-court:${kind}:${profileId}`;

/**
 * The last answer to the approved-court check on this device, so a cold
 * start offline (or on a failing link) opens the workspace, and its cached
 * docket, instead of waiting on a query that cannot finish. It is only a
 * starting value: the check still runs, and RLS stays the real boundary.
 */
export function readLastApproval(kind: ApprovalKind, profileId: string | undefined) {
  if (!profileId) return undefined;
  try {
    const value = localStorage.getItem(approvalKey(kind, profileId));
    return value === null ? undefined : value === "true";
  } catch {
    return undefined;
  }
}

export function rememberApproval(
  kind: ApprovalKind,
  profileId: string | undefined,
  value: boolean,
) {
  if (!profileId) return;
  try {
    localStorage.setItem(approvalKey(kind, profileId), String(value));
  } catch {
    // Private mode or blocked storage: the check simply runs every start.
  }
}
