/**
 * How long a page is disconnected across a production-style restart (restart-handover-measure.spec.ts):
 * its own fixture (restart-handover-measure-server.ts), the real service launcher keeping a real
 * production-mode server, restarted the way a deploy restarts the Mac's.
 *
 *   RESTART_MEASURE_HANDOVER=0 PW_VIDEO=1 ./node_modules/.bin/playwright test -c tests/e2e/browser/restart-handover-measure.config.ts --project=chromium
 *   RESTART_MEASURE_HANDOVER=1 PW_VIDEO=1 ./node_modules/.bin/playwright test -c tests/e2e/browser/restart-handover-measure.config.ts --project=chromium
 * (it needs the built web app: bun run build && (cd web && bun x vite build)). Each writes its numbers
 * to RESTART_MEASURE_OUT (default /tmp/restart-handover-measure/<off|on>.json).
 */
import os from 'node:os'
import path from 'node:path'
import { defineConfig, devices } from '@playwright/test'
import { engageGate } from './pw-gate.js'
// Every test browser is silent: an init script in every frame, and Chromium's own mute.
import { CHROMIUM_SILENT } from './pw-silence.js'
// Linux WebKit paints on the CPU: its GL painting threads crash the page on software GL.
import './pw-webkit-paint.js'
// Proof videos: recorded at the page's own size, with a pointer, encoded to MP4.
import { VIDEO_USE, withVideoReporter } from './pw-video.js'
// The fixture server runs on bun; only the Playwright runner stays on Node.
import { bunCommand } from '../../helpers/bun-runtime.js'

const port = Number(process.env.RESTART_MEASURE_PORT ?? process.env.PW_TEST_PORT ?? 3561)
if (port === 3456) throw new Error('Production port is forbidden')
engageGate(port)
process.env.RESTART_MEASURE_PORT = String(port)
process.env.RESTART_MEASURE_MANIFEST ??= path.join(os.tmpdir(), `walnut-restart-measure-${port}.json`)

export default defineConfig({
  testDir: '.',
  testMatch: ['restart-handover-measure.spec.ts'],
  // Out of the shared test-results/, which other agents' runs wipe mid-run.
  outputDir: path.join(os.tmpdir(), `walnut-restart-measure-results-${port}`),
  workers: 1,
  retries: 0,
  timeout: 3_600_000,
  reporter: withVideoReporter('list'),
  use: {
    baseURL: `http://localhost:${port}`,
    viewport: { width: 1280, height: 800 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: VIDEO_USE,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: { args: CHROMIUM_SILENT }, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 } },
  ],
  webServer: [{
    command: `${bunCommand()} tests/e2e/browser/restart-handover-measure-server.ts`,
    cwd: path.resolve(import.meta.dirname, '../../..'),
    url: `http://localhost:${port}/api/config`,
    reuseExistingServer: false,
    timeout: 600_000,
    stdout: 'pipe',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 60_000 },
  }],
})
