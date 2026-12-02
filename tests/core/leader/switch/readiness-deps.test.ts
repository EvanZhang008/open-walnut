/**
 * The readiness check's production parts that need no other machine (core/leader/switch/readiness-deps.ts): a switch
 * running from this home (its job's lock held by a live process, or its record mid-way) holds the check back from the
 * standby; a lock of a process that is gone, a record before its handover or after its end, do not. And the whole
 * check's deadline leaves room for the candidate's check and the catch-up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-readiness-deps'))

import { readinessDeadlineMs, switchUnderWayAt } from '../../../../src/core/leader/switch/readiness-deps.js'
import { switchLockFile } from '../../../../src/core/leader/switch/records.js'
import { switchStateFile } from '../../../../src/core/leader/switch/flow.js'

let home = ''
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'readiness-deps-'))
  fs.mkdirSync(path.dirname(switchLockFile(home)), { recursive: true })
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

describe('a switch under way on this home', () => {
  it('none: no lock, no record', () => {
    expect(switchUnderWayAt(home)).toBeNull()
  })

  it('the job\'s lock held by a live process holds the check back; a lock whose process is gone does not', () => {
    fs.writeFileSync(switchLockFile(home), JSON.stringify({ pid: process.pid }))
    expect(switchUnderWayAt(home)).toContain(`process ${process.pid}`)
    // A pid no process has (above the kernel's pid range).
    fs.writeFileSync(switchLockFile(home), JSON.stringify({ pid: 2 ** 31 - 2 }))
    expect(switchUnderWayAt(home)).toBeNull()
  })

  it('a record mid-way holds it back; one at preflight, done or rolled back does not', () => {
    const at = (step: string) => fs.writeFileSync(switchStateFile(home), JSON.stringify({ id: 'sw-1', step, log: [] }))
    for (const step of ['handover', 'stop-source', 'wait-target', 'hand-off', 'cancel', 'restore', 'start-source']) {
      at(step)
      expect(switchUnderWayAt(home), step).toContain(`switch sw-1 is at its ${step} step`)
    }
    for (const step of ['preflight', 'done', 'rolled-back']) {
      at(step)
      expect(switchUnderWayAt(home), step).toBeNull()
    }
  })
})

describe('the whole check\'s deadline', () => {
  it('the candidate\'s 150 s, the commit window for the catch-up, and a minute', () => {
    expect(readinessDeadlineMs(300_000)).toBe(510_000)
    expect(readinessDeadlineMs(30_000)).toBe(240_000)
  })
})
