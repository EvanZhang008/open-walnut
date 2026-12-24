/**
 * Class guard: a real-use alarm says what the calls it counted failed with. Every class the counter
 * counts is read for the note, whatever else the tool answered in between, and a session's own
 * record names one failure by the same code.
 *
 * 2026-12-24 17:19Z: "A tool keeps failing: browser. 5 errors in the last 1 h." with no code. The
 * five were timeouts (`browser_timeout`), the counter counts errors and timeouts, and the note read
 * `error` events only; a busy tool lost its code too, once 20 other answers came after the failure.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeUsageWatchStore, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { MOUNT_OP } from '../../../src/core/usage-watch/counters.js'
import { OWN_FAULT_CLASSES } from '../../../src/core/usage-watch/agg.js'
import { toolErrorCode } from '../../../src/core/usage-watch/normalize.js'
import { _resetUsageRecorderForTesting, recordConfirmedCut, recordHttp, recordOpCall } from '../../../src/core/usage-watch/record.js'
import { alarmLine } from '../../../src/core/usage-watch/runtime.js'
import { USAGE_ALARMS } from '../../../src/core/health-monitor/usage-alarms.js'
import { formatErrorLines } from '../../../src/providers/wn-cli.js'

const NOW = Date.parse('2026-12-24T17:19:00Z')
let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-alarm-codes-'))
  setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
  _resetUsageRecorderForTesting(true)
})
afterEach(() => {
  closeUsageWatchStore()
  setUsageWatchFile(null)
  _resetUsageRecorderForTesting(false)
  fs.rmSync(dir, { recursive: true, force: true })
})

const call = (cls: string, code: string, at: number, op = 'browser') =>
  recordOpCall({ op, client: 'mcp', cls: cls as never, code, size: 100, overLimit: false, ms: 900, now: at })
const line = (id: string, value: number, target: { kind: 'op' | 'http' | 'page'; name: string }) => {
  const def = USAGE_ALARMS.find((d) => d.id === id)!
  return alarmLine({ def, inst: { id: `${id}{x}`, defId: id, value } as never }, target)
}

describe('an alarm names the codes of what it counted', () => {
  it.each(OWN_FAULT_CLASSES.map((c) => [c]))('%s: with designed refusals after it, and not yet on disk', (cls) => {
    for (let i = 0; i < 5; i++) call(cls, 'browser_timeout', NOW - 60_000 + i)
    for (let i = 0; i < 40; i++) call('refused', 'page_held', NOW - 30_000 + i)
    expect(line('usage.errors', 5, { kind: 'op', name: 'browser' })).toBe('5 errors in the last 1 h; error code browser_timeout.')
    expect(line('usage.errors.watched', 5, { kind: 'op', name: 'browser' })).toContain('error code browser_timeout')
  })

  it('several codes are told with their shares, of the counted calls only', () => {
    for (let i = 0; i < 3; i++) call('error', 'old_fault', NOW - 5 * 3_600_000 + i)
    for (let i = 0; i < 4; i++) call('timeout', 'browser_timeout', NOW - 60_000 + i)
    call('timeout', 'hub_timeout', NOW - 10_000)
    expect(line('usage.errors', 5, { kind: 'op', name: 'browser' })).toBe('5 errors in the last 1 h; error codes browser_timeout 4, hub_timeout 1.')
  })

  it('every real-use alarm of a tool or a request says more than its count', () => {
    for (const cls of ['error', 'timeout']) call(cls, 'some_code', NOW - 1_000)
    call('error', 'mount_failed', NOW - 1_000, MOUNT_OP)
    call('bad_args', 'invalid_args', NOW - 1_000)
    recordConfirmedCut('browser', 30_000, 'mcp', NOW - 1_000)
    recordHttp({ method: 'GET', template: '/api/x', status: 500, ms: 9_000, waits: false, now: NOW - 1_000 } as never)
    for (const def of USAGE_ALARMS) {
      // A page error's kind says it all in the alarm's name; its events carry no code.
      if (def.id === 'usage.page') continue
      const target = def.metric.includes('{route=') ? { kind: 'http' as const, name: 'GET /api/x' } : { kind: 'op' as const, name: def.id === 'usage.mount' ? MOUNT_OP : 'browser' }
      expect(line(def.id, 1, target), def.id).toContain('; ')
    }
  })

  it('a session reads the same code the alarm names, for an answer of a 5xx', () => {
    const [first] = formatErrorLines({ code: 'internal', message: 'Walnut API error (504): the page did not answer in time', api: { status: 504, code: 'browser_timeout' } })
    expect(first).toBe('walnut: browser_timeout: Walnut API error (504): the page did not answer in time')
    expect(toolErrorCode(first!)).toBe('browser_timeout')
  })
})
