/**
 * The shared fixture (test-server.ts) with a completed task's answered-thread closes turned on, for
 * thread-complete-task-closes.spec.ts only (src/core/org/thread-complete-close-run.ts,
 * threads_complete_task_closes). PW_COMPLETE_TASK_CLOSES=1 seeds its completed task, session and
 * transcript (complete-task-close-fixture.ts) and lets the closes run on this ephemeral server; every
 * other run's fixture is as it was without it. The main config leaves this config's spec out
 * (side-config-specs.ts).
 *
 *   bun x playwright test --config tests/e2e/browser/complete-task-close.config.ts --project chromium --retries=0
 */
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig } from '@playwright/test'
import base from '../../../playwright.config'
import { CHROMIUM_SILENT } from './pw-silence.js'
import './pw-webkit-paint.js'
// A context that records gets a video the size of its page (pw-video.ts).
import './pw-video.js'
import { testMatchNames } from './side-config-specs.js'

// Importing pw-silence silences every page of this run; the Chromium projects come from the base config.
void CHROMIUM_SILENT

process.env.PW_COMPLETE_TASK_CLOSES = '1'

// The main config leaves every side config's specs out, and the projects it hands down carry that list:
// this config's own spec comes off it, or it would not run here.
const own = new Set(testMatchNames(fs.readFileSync(import.meta.filename, 'utf8')).map((name) => `**/${name}`))
const withoutOwn = (ignore: unknown) => (Array.isArray(ignore) ? ignore.filter((glob) => !own.has(String(glob))) : ignore)

export default defineConfig({
  ...base,
  testIgnore: withoutOwn(base.testIgnore) as typeof base.testIgnore,
  // A base project with a testMatch of its own (the host-fixture ones) would run those specs here.
  projects: base.projects
    ?.filter((project) => !project.testMatch)
    .map((project) => ({ ...project, testIgnore: withoutOwn(project.testIgnore) as typeof project.testIgnore })),
  testDir: import.meta.dirname,
  testMatch: ['thread-complete-task-closes.spec.ts'],
  fullyParallel: false,
  workers: 1,
  // Never attach to a fixture another run left up without the switch: this run boots its own (from the repo root,
  // where the base config's command is written from).
  webServer: { ...base.webServer, cwd: path.resolve(import.meta.dirname, '../../..'), reuseExistingServer: false },
})
