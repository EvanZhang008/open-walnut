/**
 * The thread close motion specs judge frames, so they run on the built page the user runs (the
 * development build's renders are several times slower), in every engine and on every machine: this
 * config builds the SPA before the test server starts and serves it (PW_BUILT_SPA), as
 * agent-text.config.ts does. The main config leaves these specs out (side-config-specs.ts).
 *
 *   Chromium:       bun x playwright test --config tests/e2e/browser/thread-close-motion.config.ts --project chromium --retries=0
 *   WebKit (Linux): walnut-dev webkit --config tests/e2e/browser/thread-close-motion.config.ts <the two specs>
 *   WebKit (macOS): walnut-dev webkit --mac --config tests/e2e/browser/thread-close-motion.config.ts <the two specs>
 */
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig } from '@playwright/test'
import base from '../../../playwright.config'
import { bunCommand } from '../../helpers/bun-runtime'
import { CHROMIUM_SILENT } from './pw-silence.js'
import './pw-webkit-paint.js'
// A context that records gets a video the size of its page (pw-video.ts).
import './pw-video.js'
import { testMatchNames } from './side-config-specs.js'

// Importing pw-silence silences every page of this run; the Chromium projects come from the base config.
void CHROMIUM_SILENT

const root = path.resolve(import.meta.dirname, '../../..')
process.env.PW_BUILT_SPA = '1'
process.env.WALNUT_WEB_STATIC_DIR = path.join(root, 'dist/web/static')

// The main config leaves every side config's specs out, and the projects it hands down carry that
// list: this config's own specs come off it, or none would run here.
const own = new Set(testMatchNames(fs.readFileSync(import.meta.filename, 'utf8')).map((name) => `**/${name}`))
const withoutOwn = (ignore: unknown) => (Array.isArray(ignore) ? ignore.filter((glob) => !own.has(String(glob))) : ignore)

export default defineConfig({
  ...base,
  testIgnore: withoutOwn(base.testIgnore) as typeof base.testIgnore,
  // A base project with a testMatch of its own (the host-fixture ones) would run those specs here: none
  // of this config's specs uses the host fixture, so they are left out.
  projects: base.projects
    ?.filter((project) => !project.testMatch)
    .map((project) => ({ ...project, testIgnore: withoutOwn(project.testIgnore) as typeof project.testIgnore })),
  testDir: import.meta.dirname,
  testMatch: ['thread-close-motion.spec.ts', 'thread-close-motion-surfaces.spec.ts'],
  fullyParallel: false,
  workers: 1,
  webServer: {
    ...base.webServer,
    cwd: root,
    command: `${bunCommand()} x --cwd web vite build && ${bunCommand()} tests/e2e/browser/test-server.ts`,
  },
})
