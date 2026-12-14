/**
 * Browser test files that must meet the Vite dev server rather than the build every other spec
 * runs on (test-spa.ts), each with why. None today: a spec that reaches the app's own modules does
 * so through page-modules.ts, which works on both. Listing one needs a project that runs it on the
 * dev server too (fixture-front.ts on ports of its own): tests/scripts/browser-spa-guard.test.ts
 * fails while the list names a file and no such project exists.
 */
export const DEV_SPA_SPECS: Record<string, string> = {}
