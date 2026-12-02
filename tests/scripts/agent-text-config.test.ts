/**
 * The built-page Playwright configs (agent-text, thread close motion) name their specs in a
 * testMatch so the main config leaves them out (side-config-specs.ts). The projects they take from
 * the main config carry that same list as their testIgnore, so unless each takes its own specs off,
 * none of them runs under it ("No tests found": the first review of the agent-text config ran nothing).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PlaywrightTestConfig } from '@playwright/test'
import { sideConfigSpecs, testMatchNames } from '../e2e/browser/side-config-specs'

const DIR = path.resolve(__dirname, '../e2e/browser')
const CONFIGS: Record<string, () => Promise<{ default: PlaywrightTestConfig }>> = {
  'agent-text.config.ts': () => import('../e2e/browser/agent-text.config'),
  'thread-close-motion.config.ts': () => import('../e2e/browser/thread-close-motion.config'),
}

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

    it('serves the built page, one worker, the base gate kept', async () => {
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
