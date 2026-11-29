/**
 * Specs that change something the fixture server has only one of. Every spec file runs
 * against the same server, in parallel workers, so two specs of one group running at once
 * change that thing under each other. Each group runs in a project of its own with one
 * worker (playwright.config.ts), while every other spec stays parallel. A group is found by
 * what its specs call, so a new spec joins its group by itself.
 *
 * - The host fixture (POST /api/test/host-fixture): one spec loads its hosts while another's
 *   test reads them (2026-10-29: banner-placement-round4 N3-2 failed 2 of 3 runs beside
 *   system-attention :267).
 * - The sign-in state (sign-in-state.ts): the server's one tunnel (config.yaml's `expose`)
 *   and the browsers signed in with a code. A spec that turned the tunnel on again or off
 *   moved it to a new address under another spec's open phones, and "Sign out all browsers"
 *   signs out every browser on the server (2026-11-18: browser-access-tunnel's removed-phone
 *   test and phone-settings C75 failed together in the browser gate, ERR_CONNECTION_REFUSED
 *   through a tunnel the other file had restarted). A spec that serves its page's phone
 *   links reads that state: the page makes a new link whenever any browser signs in on the
 *   server (2026-11-19: browser-access-addresses counted a third link, made when
 *   browser-access-tunnel signed a phone in beside it).
 * - The engine setup on the server's own host (fake-agy-fixture.ts): its one Antigravity CLI,
 *   which a spec removes to test the install, and the one sign-in it holds per host. Two tests of
 *   one such spec in two workers ended each other's sign-in and found the CLI gone (2026-11-29:
 *   the picker's Install test failed once in the deep test; a repeated run showed two workers
 *   starting and finishing sign-ins on the same host at once).
 */
import fs from 'node:fs'
import path from 'node:path'

/** A spec that swaps the server's one host fixture. */
export const HOST_FIXTURE_CALL = /\b(?:loadFixture|hostFixture|resetServerHostFixture)\(/

/** A spec that drives the server's tunnel, signs a browser in, or serves its page's phone links (sign-in-state.ts). */
export const SIGN_IN_CALL = /\b(?:useServerTunnel|startServerTunnel|mintBrowserCode|serveBrowserCodes)\(/

/** A spec that removes or puts back the server host's engine CLI, or signs that engine in there. */
export const ENGINE_SETUP_CALL = /\b(?:uninstallFakeAgy|reinstallFakeAgy)\(|\/api\/engines\/[a-z-]+\/sign-(?:in|out)/

/** `**\/<spec>` globs of the specs in `dir` whose source matches `call`. */
export function specsCalling(dir: string, call: RegExp): string[] {
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.spec.ts') && call.test(fs.readFileSync(path.join(dir, f), 'utf8')))
    .map((f) => `**/${f}`)
}
