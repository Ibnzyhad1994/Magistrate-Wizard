import type { BrowserContext, Route } from "@playwright/test";
import { defaultRpc, defaultTables, profile, SESSION, type MockRole, type Row } from "./fixtures";

/**
 * An in-browser stand-in for Supabase, so a signed-in page can be exercised
 * with nothing but the Vite dev server running.
 *
 * Every request the app sends to a Supabase API path (`/rest/v1`, `/auth/v1`,
 * `/storage/v1`, `/functions/v1`) is answered here from the fictional
 * fixtures, whatever origin `VITE_SUPABASE_URL` names. Requests to the app's
 * own origin pass through, the realtime socket is routed to a no-op, and
 * anything else is aborted, so nothing ever leaves the browser.
 *
 * It is a rendering fixture, not a database: filters other than `id=eq.` are
 * ignored, writes are acknowledged and discarded, and no row-level security
 * is simulated. Anything that depends on those belongs in the authenticated
 * job, against a real local Supabase.
 */
export interface MockBackendOptions {
  /** The app's own origin (Playwright's `baseURL`); its requests pass through. */
  appOrigin: string;
  role?: MockRole;
  /** Rows per table, merged over the defaults. */
  tables?: Record<string, Row[]>;
  /** Bodies per RPC name, merged over the defaults. An RPC that is not listed answers `[]`. */
  rpc?: Record<string, unknown>;
}

export interface MockBackend {
  /** Every mocked request, as `METHOD /path?query`, in arrival order. */
  requests: string[];
}

const API_PATH = /^\/(rest|auth|storage|functions)\/v1\//;

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  // Without this the browser hides `content-range`, PostgREST `count`
  // queries read 0, and the app treats the magistrate as having no court.
  "access-control-expose-headers": "content-range",
};

function fulfilJson(
  route: Route,
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: { ...CORS_HEADERS, ...headers },
    body: JSON.stringify(body),
  });
}

export async function installMockBackend(
  context: BrowserContext,
  options: MockBackendOptions,
): Promise<MockBackend> {
  const role = options.role ?? "magistrate";
  const tables = { ...defaultTables(role), ...options.tables };
  const rpc = { ...defaultRpc(), ...options.rpc };
  const requests: string[] = [];

  await context.routeWebSocket(/\/realtime\/v1\/websocket/, () => {
    // Never connected to a server and never answered.
  });

  // Registered first, so it is consulted last: the API route below wins for
  // an API path, and this one decides everything else.
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === options.appOrigin ? route.continue() : route.abort(),
  );

  await context.route(
    (url) => API_PATH.test(url.pathname) && url.origin !== options.appOrigin,
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;

      if (request.method() === "OPTIONS") {
        return route.fulfill({
          status: 204,
          headers: {
            ...CORS_HEADERS,
            "access-control-allow-headers": "*",
            "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,HEAD,OPTIONS",
          },
        });
      }

      requests.push(`${request.method()} ${path}${url.search}`);

      if (path.startsWith("/auth/v1/user")) return fulfilJson(route, SESSION.user);
      if (path.startsWith("/auth/v1/token")) return fulfilJson(route, SESSION);
      if (path.startsWith("/auth/v1/")) return fulfilJson(route, {});

      if (path.startsWith("/rest/v1/rpc/")) {
        const name = path.slice("/rest/v1/rpc/".length);
        return fulfilJson(route, name in rpc ? rpc[name] : []);
      }

      if (path.startsWith("/rest/v1/")) {
        const table = path.slice("/rest/v1/".length);
        const id = url.searchParams.get("id")?.replace(/^eq\./, "");
        const all = tables[table] ?? [];
        const rows = id ? all.filter((row) => row.id === id) : all;
        const range = { "content-range": `0-${Math.max(rows.length - 1, 0)}/${rows.length}` };

        if (request.method() === "HEAD") {
          return route.fulfill({ status: 200, headers: { ...CORS_HEADERS, ...range } });
        }
        const wantsObject = (request.headers()["accept"] ?? "").includes("vnd.pgrst.object");
        if (wantsObject) {
          if (table === "profiles") return fulfilJson(route, profile(role), 200, range);
          return rows.length
            ? fulfilJson(route, rows[0], 200, range)
            : fulfilJson(route, { code: "PGRST116", message: "no rows" }, 406);
        }
        return fulfilJson(route, rows, 200, range);
      }

      if (path.startsWith("/storage/v1/")) return fulfilJson(route, []);
      return fulfilJson(route, {});
    },
  );

  return { requests };
}

export interface SeedOptions {
  /** `false` seeds the palette only, for the signed-out pages. */
  signedIn?: boolean;
  theme?:
    | "dark"
    | "light"
    | "high-contrast"
    | "high-contrast-light"
    | "colourblind"
    | "colourblind-light";
}

/**
 * Puts a signed-in session (and the palette) in storage before any app
 * script runs. It seeds once per tab, so a spec that signs out stays signed
 * out across the reload that follows.
 */
export async function seedSession(context: BrowserContext, options: SeedOptions = {}) {
  await context.addInitScript(
    ({ session, theme, signedIn }) => {
      if (sessionStorage.getItem("mock-seeded")) return;
      sessionStorage.setItem("mock-seeded", "1");
      localStorage.setItem("magistrate-wizard-theme", theme);
      if (!signedIn) return;
      localStorage.setItem(
        "magistrate-wizard-remember-me",
        JSON.stringify({ rememberMe: true, rememberUntil: Date.now() + 86_400_000 }),
      );
      localStorage.setItem("magistrate-wizard-auth", JSON.stringify(session));
    },
    { session: SESSION, theme: options.theme ?? "dark", signedIn: options.signedIn ?? true },
  );
}
