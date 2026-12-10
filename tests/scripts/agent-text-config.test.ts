/**
 * A built-page Playwright config (agent-text, which also runs the thread close motion's specs) names
 * its specs in a testMatch so the main config leaves them out (side-config-specs.ts). The projects it
 * takes from the main config carry that same list as their testIgnore, so unless it takes its own specs
 * off, none of them runs under it ("No tests found": the first review of the agent-text config ran nothing).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PlaywrightTestConfig } from '@playwright/test'
import { sideConfigSpecs, testMatchNames } from '../e2e/browser/side-config-specs'

const DIR = path.resolve(__dirname, '../e2e/browser')
const CONFIGS: Record<string, () => Promise<{ default: PlaywrightTestConfig }>> = {
  'agent-text.config.ts': () => import('../e2e/browser/agent-text.config'),
  'complete-task-close.config.ts': () => import('../e2e/browser/complete-task-close.config'),
}
/** The configs that serve the built page (vite build before the fixture). */
const BUILT_PAGE = new Set(['agent-text.config.ts'])

for (const [name, load] of Object.entries(CONFIGS)) {
  describe(`the ${name} Playwright config`, () => {
    const own = testMatchNames(fs.readFileSync(path.join(DIR, name), 'utf8')).map((spec) => `**/${spec}`)

    it('names specs that exist', () => {
      expect(own.length).toBeGreaterThan(0)
      for (const glob of own) expect(fs.existsSync(path.join(DIR, glob.slice(3))), glob).toBe(true)
    })

    it('leaves none of its own specs in a testIgnore, top level or project', async () => {
      const config = (await load()).default
      const ignores = [config.testIgnore, ...(config.projects ?? []).map((project) => project.testIgnore)]
      expect(ignores.length).toBeGreaterThan(1)
      for (const ignore of ignores) {
        const globs = (Array.isArray(ignore) ? ignore : ignore ? [ignore] : []).map(String)
        for (const glob of own) expect(globs, glob).not.toContain(glob)
      }
    })

    it('runs only its own specs: no project brings a testMatch of its own (the host-fixture projects)', async () => {
      const config = (await load()).default
      expect((config.projects ?? []).length).toBeGreaterThan(0)
      for (const project of config.projects ?? []) expect(project.testMatch, project.name).toBeUndefined()
    })

    it.runIf(BUILT_PAGE.has(name))('serves the built page, one worker, the base gate kept', async () => {
      const config = (await load()).default
      expect(process.env.PW_BUILT_SPA).toBe('1')
      expect(config.workers).toBe(1)
      expect(String((config.webServer as { command?: string } | undefined)?.command)).toMatch(/vite build && .*test-server\.ts/)
      const text = fs.readFileSync(path.join(DIR, name), 'utf8')
      for (const brake of ['PW_IGNORE_LOAD', 'PW_NO_GATE', 'PW_TEST_PORT']) expect(text, `${name} turns ${brake}`).not.toContain(brake)
    })

    it('is left out of the main config, which still ignores every other side config', () => {
      const left = sideConfigSpecs(DIR)
      for (const glob of own) expect(left, glob).toContain(glob)
    })
  })
}

// The completed-task close spec's own data and switch (complete-task-close-fixture.ts): only under its
// config, so the shared fixture every other spec boots is what it was without them.
describe('the complete-task-close.config.ts Playwright config', () => {
  it('turns its switch on, one worker, boots its own fixture, the base gate kept', async () => {
    const config = (await CONFIGS['complete-task-close.config.ts']!()).default
    expect(process.env.PW_COMPLETE_TASK_CLOSES).toBe('1')
    expect(config.workers).toBe(1)
    expect((config.webServer as { reuseExistingServer?: boolean } | undefined)?.reuseExistingServer).toBe(false)
    const text = fs.readFileSync(path.join(DIR, 'complete-task-close.config.ts'), 'utf8')
    for (const brake of ['PW_IGNORE_LOAD', 'PW_NO_GATE', 'PW_TEST_PORT']) expect(text, brake).not.toContain(brake)
  })

  it('the shared fixture seeds the task and runs the closes only behind that switch', () => {
    const server = fs.readFileSync(path.join(DIR, 'test-server.ts'), 'utf8').split('\n')
    const uses = server.filter((l) => /\b(completeClose\w*|writeCompleteCloseTranscript|WALNUT_EPHEMERAL_COMPLETE_CLOSES)\b/.test(l) && !/^\s*(import|\/\/)/.test(l))
    expect(uses.length).toBeGreaterThanOrEqual(4)
    for (const l of uses) expect(l, l.trim()).toMatch(/\bcompleteTaskCloses\b/)
    expect(server.some((l) => /^const completeTaskCloses = process\.env\.PW_COMPLETE_TASK_CLOSES === '1'$/.test(l))).toBe(true)
  })
})
