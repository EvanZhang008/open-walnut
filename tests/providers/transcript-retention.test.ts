/** How long the CLI keeps transcripts (src/providers/transcript-retention.ts): the lowest a source says, never a guess above it. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cliTranscriptDays } from '../../src/providers/transcript-retention.js'

let dir = ''
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retention-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

it.each<[string, Record<string, unknown>, number | null]>([
  ['nothing set: the CLI default', {}, 30],
  ['the user\'s own setting', { 'user/settings.json': { cleanupPeriodDays: 99999 } }, 99999],
  ['a file that does not name it', { 'user/settings.json': { model: 'x' } }, 30],
  ['a managed file lowers it', { 'user/settings.json': { cleanupPeriodDays: 99999 }, 'managed/managed-settings.json': { cleanupPeriodDays: 30 } }, 30],
  ['a managed drop-in lowers it', { 'user/settings.json': { cleanupPeriodDays: 99999 }, 'managed/managed-settings.d/10-a.json': { cleanupPeriodDays: 7 } }, 7],
  ['the policy the CLI fetched lowers it', { 'user/settings.json': { cleanupPeriodDays: 99999 }, 'user/remote-settings.json': { cleanupPeriodDays: 60 } }, 60],
  ['managed files that leave it alone', { 'user/settings.json': { cleanupPeriodDays: 400 }, 'managed/managed-settings.json': {} }, 400],
  ['a managed value alone is not trusted above the default', { 'managed/managed-settings.json': { cleanupPeriodDays: 400 } }, 30],
  ['a source that cannot be read', { 'user/settings.json': { cleanupPeriodDays: 99999 }, 'managed/managed-settings.json': 'not JSON' }, null],
  ['managed preferences this cannot read', { 'user/settings.json': { cleanupPeriodDays: 99999 }, 'managed.plist': 'bplist00' }, null],
  ['a value that is no number of days', { 'user/settings.json': { cleanupPeriodDays: 'long' } }, null],
])('%s', async (_, files, days) => {
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), typeof body === 'string' ? body : JSON.stringify(body))
  }
  expect(await cliTranscriptDays(fs.promises, path.join(dir, 'user'), [path.join(dir, 'managed')], path.join(dir, 'managed.plist'))).toBe(days)
})
