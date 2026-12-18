/**
 * A fixture server answers its readiness probe only once its own boot is done.
 *
 * Playwright's webServer (playwright.config.ts) and the specs that start a fixture of their own
 * (plugin-update-fixture.ts, native-plugin.spec.ts, extension-panel-reload.spec.ts) take a fixture
 * as up once GET /api/dashboard answers. The server answers it as soon as it listens: before
 * startServer() returns (its plugins load after the listen) and before test-server.ts seeds what it
 * seeds after that. On the Vite dev server the warm gate (fixture-warm.ts) held every request until
 * all of it was done. Since the specs run on a build (test-spa.ts, 2026-12-14) the server is the
 * page's front itself, so a spec could meet a fixture still booting: plugin-mcp-servers.spec.ts read
 * /api/mcp/servers before the plugin that registers `acme-tools` had loaded, every run.
 *
 * Only the probe waits: the server's own calls to itself while it boots go through as before.
 */
import type { RequestHandler } from 'express'

/** The route every readiness probe of a fixture server asks (tests/web/fixture-ready-gate.test.ts). */
export const READY_PROBE = '/api/dashboard'

export interface ReadyGate {
  /** startServer's `beforeRoutes`: the probe answers 503 (Playwright's "not up yet") until open(). */
  handler: RequestHandler
  /** The fixture's boot is done: called right before its ready line. */
  open(): void
  isOpen(): boolean
}

export function holdProbeUntilBooted(): ReadyGate {
  let booted = false
  return {
    handler: (req, res, next) => {
      if (booted || req.method !== 'GET' || req.path !== READY_PROBE) { next(); return }
      res.status(503).set('retry-after', '1').json({ error: 'the fixture is still booting' })
    },
    open: () => { booted = true },
    isOpen: () => booted,
  }
}
