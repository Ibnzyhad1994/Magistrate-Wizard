// The only SDK functions the app uses, re-exported so the lazy import in
// sentry.ts is tree-shaken: `import("@sentry/react")` itself would keep the
// whole package (about 490 kB) in its chunk.
export { captureException, init, setUser } from "@sentry/react";
