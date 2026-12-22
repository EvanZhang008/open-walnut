// First: one fixture server for this one-worker run (pw-one-fixture-server.ts).
import './pw-one-fixture-server.js'
// Then: its specs run on the production build, before the suite's config would make its own test build.
import './agent-text-built-spa.js'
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
process.env.PW_AGENT_TEXT_ENTRIES = '1'

// The main config leaves every side config's specs out (side-config-specs.ts), and the projects it hands
// down carry that list: this config's own specs come off it, or none would run here.
const own = new Set(testMatchNames(fs.readFileSync(import.meta.filename, 'utf8')).map((name) => `**/${name}`))
const withoutOwn = (ignore: unknown) => (Array.isArray(ignore) ? ignore.filter((glob) => !own.has(String(glob))) : ignore)

export default defineConfig({
  ...base,
  testIgnore: withoutOwn(base.testIgnore) as typeof base.testIgnore,
  // A base project with a testMatch of its own (the host-fixture ones) would run those specs here, in this
  // config's fixture: none of this config's specs uses the host fixture, so they are left out.
  projects: base.projects
    ?.filter((project) => !project.testMatch)
    .map((project) => ({ ...project, testIgnore: withoutOwn(project.testIgnore) as typeof project.testIgnore })),
  testDir: import.meta.dirname,
  // Their own built-page fixture (PW_BUILT_SPA, the triage record): the main config leaves them out.
  // The specs that must run on the built page he uses live here too (real-press, the thread close
  // motion's frame measurements): this is the one built-page config the nightly workflow runs.
  //   one spec:       bun x playwright test --config tests/e2e/browser/agent-text.config.ts <spec> --project chromium --retries=0
  //   WebKit (macOS): walnut-dev webkit --mac --config tests/e2e/browser/agent-text.config.ts <spec>
  testMatch: [
    'agent-text-entries.spec.ts', 'agent-text-paths.spec.ts', 'agent-text-source.spec.ts', 'agent-text-mail-group.spec.ts',
    'agent-text-referrer.spec.ts', 'agent-status-source.spec.ts', 'agent-thread-source.spec.ts', 'agent-unknown-source.spec.ts',
    'board-kanban-text-source.spec.ts', 'agent-session-writer-source.spec.ts', 'real-press.spec.ts',
    'thread-close-motion.spec.ts', 'thread-close-motion-surfaces.spec.ts', 'thread-close-motion-density.spec.ts', 'thread-close-motion-folds.spec.ts',
    'thread-close-motion-own-rows.spec.ts', 'thread-card-boxes-close-motion.spec.ts', 'thread-room-lets-go.spec.ts', 'thread-ack-grey-look.spec.ts',
    'thread-hold-pointer-low.spec.ts', 'thread-close-keeps-reader.spec.ts', 'thread-close-keeps-copies.spec.ts', 'thread-ack-stays.spec.ts',
  ],
  fullyParallel: false,
  workers: 1,
  webServer: {
    ...[base.webServer].flat()[0],
    cwd: root,
    command: `${bunCommand()} x --cwd web vite build && ${bunCommand()} tests/e2e/browser/test-server.ts`,
    // The build alone took 1 min 45 s on a busy dev host, most of the base config's 2 minutes.
    timeout: 600_000,
  },
})
