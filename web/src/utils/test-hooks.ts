/**
 * Whether this build carries the browser specs' hooks (window.__walnut* test handles).
 *
 * The browser specs run on a build of the front end (tests/e2e/browser/test-spa.ts), made with
 * WALNUT_TEST_HOOKS=1, which web/vite.config.ts turns into the constant below; the Vite dev
 * server has them too. The build users get has the constant false, so every branch behind it is
 * left out of their bundle. Never true on a page a person opens from a release.
 */
declare const __WALNUT_TEST_HOOKS__: boolean | undefined

export const TEST_HOOKS: boolean = import.meta.env.DEV
  || (typeof __WALNUT_TEST_HOOKS__ !== 'undefined' && __WALNUT_TEST_HOOKS__ === true)
