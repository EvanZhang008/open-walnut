/**
 * The experiment switches' reader (config-manager.ts experimentalConfig) answers what getConfig's
 * `experimental` answers, for every state of config.yaml, while it skips the copy of the whole
 * config: its parse is the kept one (config-file-io.ts parseConfigMapping, shared), read only.
 *
 * Why it skips the copy: one Threads read asks about several switches, and a whole getConfig for each
 * (a copy of the config, its normalising, the SSH hosts merged) adds avoidable time to every read.
 *
 * What's real: config-manager.ts, config-store.ts, config-file-io.ts on a temp home. Mocked: the
 * constants (the home's paths).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import yaml from 'js-yaml'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME, CONFIG_FILE } from '../../src/constants.js'
import { experimentalConfig, getConfig, _configRepairIdleForTest, _resetWriteLockForTest, _setConfigTimingsForTest } from '../../src/core/config-manager.js'
import { cloneYamlData, parseConfigMapping } from '../../src/core/config-file-io.js'

// The reader as a person's install runs it: none of the test runs' defaults (vitest.config.ts WALNUT_EXPERIMENTS_ON).
const runDefault = process.env.WALNUT_EXPERIMENTS_ON

beforeEach(async () => {
  delete process.env.WALNUT_EXPERIMENTS_ON
  _resetWriteLockForTest()
  _setConfigTimingsForTest({ quietMs: 100, settleMs: 50, readRetryMs: 20, lateWriteWatchMs: 100 })
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

afterEach(async () => {
  if (runDefault !== undefined) process.env.WALNUT_EXPERIMENTS_ON = runDefault
  await _configRepairIdleForTest()
  _setConfigTimingsForTest(null)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

const both = async () => ({ reader: (await experimentalConfig()).experimental, getConfig: (await getConfig()).experimental })

describe('the switches\' reader of config.yaml', () => {
  const states: Array<[string, () => Promise<void>]> = [
    ['flags set', () => fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, experimental: { threads_pop_up: true, brief_off: false } }))],
    ['no experimental section', () => fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, user: { name: 'Gardener' } }))],
    ['an empty section', () => fs.writeFile(CONFIG_FILE, 'version: 1\nexperimental:\n')],
    ['every experiment on', () => fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, experimental: { all: true } }))],
    ['no file', async () => { await fs.rm(CONFIG_FILE, { force: true }) }],
    ['a file that does not parse', () => fs.writeFile(CONFIG_FILE, 'version: 1\nexperimental: { threads_pop_up: true\n')],
  ]
  for (const [label, write] of states) {
    it(`answers as getConfig does: ${label}`, async () => {
      await write()
      const got = await both()
      expect(got.reader, label).toEqual(got.getConfig)
      // Read again: the kept parse answers the same.
      const again = await both()
      expect(again.reader, `${label}, read again`).toEqual(again.getConfig)
    })
  }

  it('follows a change of the file at once', async () => {
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, experimental: { threads_pop_up: true } }))
    expect((await experimentalConfig()).experimental).toEqual({ threads_pop_up: true })
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, experimental: { threads_pop_up: false, brief_off: true } }))
    expect((await experimentalConfig()).experimental).toEqual({ threads_pop_up: false, brief_off: true })
  })

  it('what it hands out changes nothing a later reader gets', async () => {
    const text = yaml.dump({ version: 1, experimental: { threads_pop_up: true } })
    await fs.writeFile(CONFIG_FILE, text)
    // The first read after a write parses the text afresh; the reads after it get the kept parse.
    await experimentalConfig()
    expect(parseConfigMapping(text, { shared: true }).doc, 'the reads after the first share one parse').toBe(parseConfigMapping(text, { shared: true }).doc)
    const first = (await experimentalConfig()).experimental!
    const want = cloneYamlData(first)
    first.threads_pop_up = false
    first.brief_off = true
    expect((await experimentalConfig()).experimental).toEqual(want)
    expect((await getConfig()).experimental).toEqual(want)
  })
})
