// Regression: signed Storage preview URLs must be frameable/image-loadable.
// Run: node scripts/tests/test-csp.mjs

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { loadConfigFromFile } from "vite";
import {
  buildCsp,
  cspWithInlineScriptHashes,
  shouldInjectMetaCsp,
  supabaseCspOrigin,
  supabaseCspWsOrigin,
} from "../content-security-policy.ts";

let failures = 0;
const check = (label, actual, expected) => {
  const pass = actual === expected;
  console.log(`${pass ? "PASS" : "FAIL"} - ${label}`);
  if (!pass) {
    console.log("  expected:", expected);
    console.log("  actual:  ", actual);
    failures += 1;
  }
};

const production = "https://gipijpeahkznfwitjccy.supabase.co";
const preview = "https://kmfjejfsbtvbhvpoxvhb.supabase.co";
const withSlash = `${production}/`;
const local = "http://127.0.0.1:56321";

check("production URL origin has no trailing slash", supabaseCspOrigin(production), production);
check("trailing slash is stripped to origin", supabaseCspOrigin(withSlash), production);
check("local supabase origin is preserved", supabaseCspOrigin(local), local);
check(
  "https supabase maps to wss for realtime",
  supabaseCspWsOrigin(production),
  production.replace("https://", "wss://"),
);
check("local docker maps to ws for realtime", supabaseCspWsOrigin(local), "ws://127.0.0.1:56321");
check("production Vite builds inject the meta CSP", shouldInjectMetaCsp("production", {}), true);
check("dev mode never injects the meta CSP", shouldInjectMetaCsp("development", {}), false);
check(
  "Vercel builds skip the meta CSP (the HTTP header is the only policy)",
  shouldInjectMetaCsp("production", { VERCEL: "1" }),
  false,
);

const csp = buildCsp(withSlash);
const frameSrc = csp.split("; ").find((d) => d.startsWith("frame-src")) ?? "";
check(
  "frame-src allows the supabase origin (PDF iframe)",
  frameSrc,
  `frame-src 'self' blob: ${production}`,
);
check(
  "img-src allows the supabase origin (image preview)",
  csp.includes(`img-src 'self' blob: data: ${production}`),
  true,
);
check(
  "connect-src still allows the supabase origin",
  csp.includes(`connect-src 'self' ${production} `),
  true,
);
check(
  "connect-src allows wss on the supabase host (not scheme-wide wss:)",
  csp.includes(` ${production.replace("https://", "wss://")} `),
  true,
);
check("connect-src does not allow every websocket", /connect-src[^;]*\bws:/.test(csp), false);
check("object-src stays none", csp.includes("object-src 'none'"), true);
check("a different host is not allowlisted", csp.includes("https://evil.example"), false);

// Fonts are self-hosted through @fontsource (src/main.tsx). The Google
// Fonts origins were the only third-party style/font sources; if either
// creeps back in, a courthouse with no outbound internet gets a
// render-blocking stylesheet request and the native shells a CSP hole.
check("style-src carries no Google Fonts origin", csp.includes("fonts.googleapis.com"), false);
check("font-src carries no Google Fonts origin", csp.includes("fonts.gstatic.com"), false);
check("font-src is self plus data: only", csp.includes("font-src 'self' data:"), true);
check(
  "style-src is self plus 'unsafe-inline' only",
  csp.split("; ").includes("style-src 'self' 'unsafe-inline'"),
  true,
);
check(
  "index.html no longer links Google Fonts",
  readFileSync("index.html", "utf8").includes("fonts.googleapis.com"),
  false,
);

const localCsp = buildCsp(local);
check(
  "local frame-src uses the local origin, not production",
  localCsp.includes(`frame-src 'self' blob: ${local}`),
  true,
);
check(
  "local CSP does not leak the production host",
  localCsp.includes("gipijpeahkznfwitjccy"),
  false,
);

const hostedCsp = buildCsp(production, [preview]);
check(
  "extra hosted origin lands in connect-src",
  hostedCsp.includes(`connect-src 'self' ${production} ${preview} `),
  true,
);
check(
  "extra hosted origin lands in frame-src and img-src",
  hostedCsp.includes(`frame-src 'self' blob: ${production} ${preview}`) &&
    hostedCsp.includes(`img-src 'self' blob: data: ${production} ${preview}`),
  true,
);
check(
  "duplicate extra origin matching the primary is ignored",
  buildCsp(production, [production, `${production}/`]),
  buildCsp(production),
);

// --- inline-script hashing --------------------------------------------------
// index.html carries a pre-paint theme bootstrap. script-src has no
// 'unsafe-inline' (and must never gain one), so that script is allowed by
// sha256 hash instead. If the hash and the script ever diverge the browser
// silently blocks it and the only visible symptom is the theme flash coming
// back -- nothing errors. So assert them against each other here, using the
// real index.html rather than a fixture.

// LF like the served build; a Windows checkout may hand us CRLF.
const indexHtml = readFileSync("index.html", "utf8").replace(/\r\n/g, "\n");
const inlineScripts = [
  ...indexHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g),
].map((m) => m[1]);

check("index.html has exactly one inline script (the theme bootstrap)", inlineScripts.length, 1);
check(
  "that script is the theme bootstrap, not something unexpected",
  inlineScripts[0].includes("magistrate-wizard-theme"),
  true,
);

const hashedCsp = cspWithInlineScriptHashes(buildCsp(production), indexHtml);
const expectedHash = `'sha256-${createHash("sha256").update(inlineScripts[0], "utf8").digest("base64")}'`;
check(
  "the CSP carries a hash matching the real inline script",
  hashedCsp.includes(expectedHash),
  true,
);
// style-src legitimately carries 'unsafe-inline' (Radix and Tailwind
// arbitrary values both emit inline styles), so this has to be scoped to
// script-src rather than checking the whole policy string.
const scriptSrc = hashedCsp.split("; ").find((d) => d.startsWith("script-src")) ?? "";
check(
  "script-src does not gain 'unsafe-inline' — the hash is the whole point",
  scriptSrc.includes("unsafe-inline"),
  false,
);
check(
  "style-src still has 'unsafe-inline' (Radix/Tailwind inline styles)",
  hashedCsp.includes("style-src 'self' 'unsafe-inline'"),
  true,
);
check("'self' survives alongside the hash", hashedCsp.includes("script-src 'self' 'sha256-"), true);
check(
  "wasm-unsafe-eval is preserved (pdf.js/tesseract need it)",
  hashedCsp.includes("'wasm-unsafe-eval'"),
  true,
);

// `vite preview` sends the policy as a header as well as the built page's
// meta tag, and the browser enforces both. A header without the bootstrap's
// hash blocked it on every page, so read the header from the real config.
const { config: viteConfig } = await loadConfigFromFile(
  { command: "serve", mode: "production", isPreview: true },
  "vite.config.ts",
  process.cwd(),
  "silent",
);
const previewCsp = viteConfig.preview?.headers?.["Content-Security-Policy"] ?? "";
check("vite preview sends a CSP header", previewCsp.startsWith("default-src 'self'"), true);
check(
  "the preview header carries the theme bootstrap's hash, as the meta tag does",
  previewCsp.includes(expectedHash),
  true,
);

// A network-exposed Vite server let a request run code on the machine
// (GHSA-p4f5-76q4-ffq7), so both servers stay on loopback with no tunnel host.
check("the dev server listens on loopback only", viteConfig.server?.host, "127.0.0.1");
check("the preview server listens on loopback only", viteConfig.preview?.host, "127.0.0.1");
check("no extra dev server hosts are allowed", viteConfig.server?.allowedHosts, undefined);

// A page with no inline script must come back untouched, so the helper can
// never quietly rewrite a CSP it had no reason to change.
check(
  "html with no inline script leaves the CSP identical",
  cspWithInlineScriptHashes(
    buildCsp(production),
    '<html><body><script src="/a.js"></script></body></html>',
  ),
  buildCsp(production),
);

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
