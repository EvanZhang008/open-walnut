/** Which host may take background work (hostStaysOn): the always-on tag as the fleet and the routines read it, on a temp home. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('host-stays-on-test'))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { hostStaysOn } from '../../../src/core/hosts/capability-reader.js'

afterEach(() => { fs.rmSync(WALNUT_HOME, { recursive: true, force: true }) })

it('is yes for a host with the tag alone: no for one whose tag is not known, for a Mac that has it, and for one not in the config', async () => {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  fs.writeFileSync(CONFIG_FILE, [
    'version: 1', 'user:', '  name: Tester', 'hosts:',
    '  server:', '    hostname: server.example.test', '    capabilities: [always-on]',
    '  macbook:', '    hostname: macbook.example.test', '    capabilities: [always-on, macos]',
    '  laptop:', '    hostname: laptop.example.test', '',
  ].join('\n'))
  expect(await hostStaysOn('server')).toBe(true)
  expect(await hostStaysOn('macbook')).toBe(false)
  expect(await hostStaysOn('laptop')).toBe(false)
  expect(await hostStaysOn('gone')).toBe(false)
})
