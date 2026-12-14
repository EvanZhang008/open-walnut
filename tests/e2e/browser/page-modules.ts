/**
 * A browser spec reaches the app's own modules from inside the page through
 * `window.__walnutPageModules['/src/...']()` (web/src/test-hooks/page-modules.ts): the module the
 * app runs, on the build the specs run on (test-spa.ts) as on the dev server. In a function passed
 * to page.evaluate, cast the window to this type; in code passed as a string, call it as it is.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PageModuleWindow = Window & { __walnutPageModules: Record<string, () => Promise<any>> }
