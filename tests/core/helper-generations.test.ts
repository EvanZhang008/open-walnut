/** src/core/helper-generations.ts: older builds of the native helpers, with made-up files. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeOldHelpers, type HelperDeps } from '../../src/core/helper-generations.js'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-generations-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const put = (...names: string[]) => { for (const n of names) fs.writeFileSync(path.join(dir, n), 'x') }
const names = () => fs.readdirSync(dir).sort()
const remove = (o: HelperDeps = {}) => removeOldHelpers({ dir, platform: 'darwin', running: async () => '', calendarGranted: async () => false, ...o })

describe('removeOldHelpers', () => {
  it('keeps the newest built version and the one before it, by number, and foreign names', async () => {
    put('walnut-activity-v2', 'walnut-activity-v2.plist', 'walnut-activity-v2.srchash', 'walnut-activity-v9', 'walnut-activity-v9.srchash',
      'walnut-activity-v10', 'walnut-reader-v1', 'walnut-app-fda-ok', 'search.sqlite')
    expect((await remove()).files).toBe(3)
    expect(names()).toEqual(['search.sqlite', 'walnut-activity-v10', 'walnut-activity-v9', 'walnut-activity-v9.srchash', 'walnut-app-fda-ok', 'walnut-reader-v1'])
  })

  it('a version that is not built yet (its plist only) makes nothing go', async () => {
    put('walnut-activity-v1', 'walnut-activity-v2', 'walnut-activity-v3.plist')
    expect((await remove()).files).toBe(0)
  })

  it('a version whose program runs stays, and nothing goes when the processes cannot be read', async () => {
    put('walnut-activity-v1', 'walnut-activity-v1.plist', 'walnut-activity-v2', 'walnut-activity-v3', 'walnut-activity-v4')
    expect((await remove({ running: async () => null })).files).toBe(0)
    expect((await remove({ running: async () => `/bin/sh\n${path.join(dir, 'walnut-activity-v1')} watch\n` })).files).toBe(1)
    expect(names()).toEqual(['walnut-activity-v1', 'walnut-activity-v1.plist', 'walnut-activity-v3', 'walnut-activity-v4'])
  })

  it('an old calendar helper goes only once the current one holds the permission', async () => {
    put('walnut-calendar-v4', 'walnut-calendar-v5', 'walnut-calendar-v6')
    expect((await remove()).files).toBe(0)
    expect((await remove({ calendarGranted: async () => { throw new Error('no answer') } })).files).toBe(0)
    expect((await remove({ calendarGranted: async () => true })).files).toBe(1)
    expect(names()).toEqual(['walnut-calendar-v5', 'walnut-calendar-v6'])
  })

  it('asks nothing when there is nothing old, or on another system', async () => {
    put('walnut-calendar-v5', 'walnut-calendar-v6')
    const running = vi.fn(async () => '')
    const calendarGranted = vi.fn(async () => true)
    await remove({ running, calendarGranted })
    put('walnut-calendar-v7')
    await remove({ running, calendarGranted, platform: 'linux' })
    expect(running).not.toHaveBeenCalled()
    expect(calendarGranted).not.toHaveBeenCalled()
  })
})
