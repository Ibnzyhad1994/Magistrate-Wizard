import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuthStore } from "@/store/auth-store";
import { ROUTES } from "@/routes/paths";
import type { UserRole } from "@/lib/constants";
import { PageLoader } from "@/components/common/page-loader";
import { FullPageError } from "@/components/common/full-page-error";
import { resolveProtectedRouteGate } from "@/lib/protected-route-gate";
import { useHasApprovedClerkCourt } from "@/hooks/clerk/use-clerk-access";
import { useHasApprovedMagistrateCourt } from "@/hooks/use-magistrate-court-requests";

interface ProtectedRouteProps {
  /**
   * If provided, the signed-in user's profile role must be one of these
   * to render the route. Otherwise they're redirected to /unauthorized.
   */
  allowedRoles?: UserRole[];
  /**
   * Docket routes only: a clerk must additionally have at least one
   * currently-active clerk_courts assignment. A pending clerk (verified,
   * zero approved courts yet) is redirected to /clerk-access instead of
   * /unauthorized — they aren't forbidden, they're just not ready yet.
   * No-op for every other role.
   */
  requireApprovedClerkCourt?: boolean;
  /**
   * A magistrate must additionally have at least one currently-active
   * magistrate_courts assignment. A pending magistrate (brand new
   * signup, awaiting review, or rejected) is redirected to
   * /court-assignments instead of /unauthorized — that page IS their
   * full permitted experience: request status with state tracking, and
   * the ability to request another court. No-op for every other role —
   * in particular, an admin who is also a sitting magistrate is never
   * gated by this, since their platform access is role-based.
   */
  requireApprovedMagistrateCourt?: boolean;
}

/**
 * Gate for authenticated-only routes. Renders a nested <Outlet /> when the
 * user is signed in (and, if `allowedRoles` is set, authorized); otherwise
 * redirects to /login, preserving the attempted location for post-login
 * redirect.
 */
export function ProtectedRoute({
  allowedRoles,
  requireApprovedClerkCourt,
  requireApprovedMagistrateCourt,
}: ProtectedRouteProps) {
  const status = useAuthStore((state) => state.status);
  const profile = useAuthStore((state) => state.profile);
  const location = useLocation();
  const clerkCheck = useHasApprovedClerkCourt();
  const magistrateCheck = useHasApprovedMagistrateCourt();
  const hasApprovedClerkCourt = clerkCheck.data;
  const hasApprovedMagistrateCourt = magistrateCheck.data;
  // Only the check for the signed-in role is enabled; a disabled one is idle and never errors.
  // While a Retry is in flight the gate shows the loader again.
  const approvalCheckFailed = [clerkCheck, magistrateCheck].some(
    (check) => (check.isError && check.fetchStatus === "idle") || check.fetchStatus === "paused",
  );
  const gate = resolveProtectedRouteGate({
    status,
    profile,
    allowedRoles,
    requireApprovedClerkCourt,
    hasApprovedClerkCourt,
    requireApprovedMagistrateCourt,
    hasApprovedMagistrateCourt,
    approvalCheckFailed,
  });

  if (gate === "loading") {
    return <PageLoader />;
  }

  if (gate === "error") {
    const offline = [clerkCheck, magistrateCheck].some((check) => check.fetchStatus === "paused");
    return (
      <FullPageError
        title={offline ? "You're offline" : "Couldn't check your court access"}
        message={
          offline
            ? "Your court access has not been checked on this device yet, so the workspace cannot open offline. Connect to the internet and try again."
            : "Your court access could not be checked. Check your connection and try again."
        }
        onRetry={() => {
          void clerkCheck.refetch();
          void magistrateCheck.refetch();
        }}
      />
    );
  }

  if (gate === "login") {
    return <Navigate to={ROUTES.login} state={{ from: location }} replace />;
  }

  if (gate === "unauthorized") {
    return <Navigate to={ROUTES.unauthorized} replace />;
  }

  if (gate === "pending-clerk") {
    return <Navigate to={ROUTES.clerkAccess} replace />;
  }

  if (gate === "pending-magistrate") {
    return <Navigate to={ROUTES.courtAssignments} replace />;
  }

  return <Outlet />;
}
