import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { useAuthStore } from "@/store/auth-store";
import { ROUTES } from "@/routes/paths";
import { toast } from "sonner";
import { clearDeviceWorkForProfile } from "@/lib/offline/sign-out-guard";
import { recordAuthEvent } from "@/lib/record-auth-event";
import { withTimeout } from "@/lib/async-timeout";
import { setRememberMeFlag } from "@/lib/auth/session-storage";
import { authRedirectUrl } from "@/lib/auth/auth-redirect";
import { detectOAuthPlatform } from "@/lib/google-calendar/platform";

interface SignInParams {
  email: string;
  password: string;
  rememberMe?: boolean;
}

interface SignUpParams {
  email: string;
  password: string;
  fullName: string;
  /**
   * The only signal that can ever change the provisioned role away from
   * the safe "magistrate" default -- and only to "clerk" (handle_new_user(),
   * 0086, hardcodes this as the sole recognized literal; anything else,
   * including an attempt to request "admin", is ignored server-side).
   */
  requestedRole?: "clerk";
  requestedCourtIds?: string[];
  staffId?: string;
  note?: string;
}

/**
 * Where an Auth email returns to: this origin on the web, the app's own
 * scheme in the Android, iOS and desktop shells, so the link reopens the
 * app that holds the PKCE code verifier (auth-redirect.ts).
 */
function authReturnUrl(path: string) {
  return authRedirectUrl(path, {
    native: detectOAuthPlatform() !== "web",
    origin: window.location.origin,
  });
}

/**
 * Primary auth API surface for the app. Reads reactive state from
 * `useAuthStore` (kept in sync by `AuthProvider`) and exposes mutations
 * for sign in / sign up / sign out / password reset. Components should
 * use this hook rather than calling `supabase.auth.*` directly so auth
 * side effects (navigation, toasts, cache clearing) stay centralized.
 */
export function useAuth() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const status = useAuthStore((state) => state.status);
  const session = useAuthStore((state) => state.session);
  const user = useAuthStore((state) => state.user);
  const profile = useAuthStore((state) => state.profile);

  const signInMutation = useMutation({
    mutationKey: ["auth", "signIn"],
    mutationFn: async ({ email, password, rememberMe = false }: SignInParams) => {
      // Preference must land before GoTrue persists the session blob.
      setRememberMeFlag(rememberMe);
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      if (error) {
        void recordAuthEvent("login_failed", email);
        throw error;
      }
      void recordAuthEvent("login_success", email);
      return data;
    },
    onSuccess: () => {
      toast.success("Welcome back.");
    },
  });

  const reauthenticateMutation = useMutation({
    mutationKey: ["auth", "reauthenticate"],
    mutationFn: async (password: string) => {
      const email = user?.email ?? profile?.email;
      if (!email) {
        throw new Error("Your session has no email to verify.");
      }
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      if (error) {
        void recordAuthEvent("login_failed", email);
        throw error;
      }
      void recordAuthEvent("login_success", email);
      return data;
    },
    onSuccess: () => {
      toast.success("Session restored. Saving queued work, then refreshing.");
    },
  });

  const signUpMutation = useMutation({
    mutationKey: ["auth", "signUp"],
    mutationFn: async ({
      email,
      password,
      fullName,
      requestedRole,
      requestedCourtIds,
      staffId,
      note,
    }: SignUpParams) => {
      setRememberMeFlag(false);
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          // Without this, Supabase falls back to the project's static
          // Site URL for the confirmation link, regardless of which
          // environment (dev preview vs. production) the signup actually
          // came from -- this is the "always goes to localhost" bug.
          // Explicit per-request redirectTo makes the confirmation link
          // land back on whichever origin the user actually signed up
          // from. Must also be present in that project's Auth redirect
          // allow-list, or Supabase silently ignores it and falls back
          // to Site URL anyway.
          emailRedirectTo: authReturnUrl(ROUTES.login),
          data: {
            full_name: fullName,
            ...(requestedRole ? { requested_role: requestedRole } : {}),
            ...(requestedCourtIds && requestedCourtIds.length > 0
              ? { requested_court_ids: requestedCourtIds }
              : {}),
            ...(staffId ? { staff_id: staffId } : {}),
            ...(note ? { note } : {}),
          },
        },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data) => {
      if (!data.session) {
        toast.success("Check your email to confirm your account.");
        navigate(ROUTES.login);
        return;
      }
      toast.success("Account created.");
      navigate(ROUTES.home);
    },
  });

  const signOutMutation = useMutation({
    mutationKey: ["auth", "signOut"],
    mutationFn: async () => {
      const profileId = user?.id;
      // Deletes this profile's unsynced work, so callers go through
      // useGuardedSignOut, which asks first when there is any. Awaited and
      // done first, while the person is still on the page: the login page
      // only appears once storage holds nothing of this profile. A
      // fire-and-forget wipe after it raced the next sign-in.
      if (profileId) await clearDeviceWorkForProfile(profileId);
      // Leave `locked` before GoTrue SIGNED_OUT so AuthProvider does not
      // ignore the event and keep the overlay up.
      useAuthStore.getState().clearForSignOut();
      // Best effort and bounded: a hung audit write must not hold the
      // tokens in storage while the screen already says signed out.
      await withTimeout(recordAuthEvent("logout"), 3_000, "auth event timed out").catch(() => {});
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
    },
    onSuccess: () => {
      navigate(ROUTES.login);
    },
    // Settled, not success: GoTrue drops the local session even when the
    // sign-out request fails, so the cache must not outlive it either.
    onSettled: () => {
      queryClient.clear();
    },
  });

  const resetPasswordMutation = useMutation({
    mutationKey: ["auth", "resetPassword"],
    mutationFn: async (email: string) => {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        // Security-audit finding: this used to redirect to /login, which
        // auto-authenticated the user from the recovery link and left the
        // "forgotten" password untouched -- nothing in the app ever called
        // updateUser(). ResetPasswordPage is the form that actually does.
        redirectTo: authReturnUrl(ROUTES.resetPassword),
      });
      if (error) throw error;
      void recordAuthEvent("password_reset_requested", email);
    },
    onSuccess: () => {
      toast.success("Password reset email sent.");
    },
  });

  const confirmPasswordResetMutation = useMutation({
    mutationKey: ["auth", "confirmPasswordReset"],
    mutationFn: async (password: string) => {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      // Sign out rather than drop the user straight into the app: the
      // session on this page came from a one-time recovery link, not a
      // real login, and AuthProvider deliberately never promoted it to
      // `authenticated` (see the PASSWORD_RECOVERY branch there) -- so
      // there's no app session to continue into anyway. A clean sign-in
      // with the new password is the correct next step, not a surprise
      // one on a page that never looked logged in.
      // Global scope: a password change must also end every other session
      // that may be holding the old credential (0154 audit, §3.3).
      await supabase.auth.signOut({ scope: "global" });
    },
    onSuccess: () => {
      toast.success("Password updated. Sign in with your new password.");
      navigate(ROUTES.login);
    },
  });

  const hasRole = useCallback(
    (...roles: Array<NonNullable<typeof profile>["role"]>) =>
      profile ? roles.includes(profile.role) : false,
    [profile],
  );

  return {
    status,
    session,
    user,
    profile,
    isAuthenticated: status === "authenticated" || status === "locked",
    isLocked: status === "locked",
    isLoading: status === "loading",
    hasRole,
    signIn: signInMutation.mutateAsync,
    isSigningIn: signInMutation.isPending,
    reauthenticate: reauthenticateMutation.mutateAsync,
    isReauthenticating: reauthenticateMutation.isPending,
    signUp: signUpMutation.mutateAsync,
    isSigningUp: signUpMutation.isPending,
    signOut: signOutMutation.mutateAsync,
    isSigningOut: signOutMutation.isPending,
    resetPassword: resetPasswordMutation.mutateAsync,
    isResettingPassword: resetPasswordMutation.isPending,
    confirmPasswordReset: confirmPasswordResetMutation.mutateAsync,
    isConfirmingPasswordReset: confirmPasswordResetMutation.isPending,
  };
}
