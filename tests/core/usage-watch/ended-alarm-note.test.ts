/**
 * A note waits up to 4 hours for its turn. 2026-12-29: a tool's share of wrong calls rang at 05:09
 * UTC and was under its line at 05:19, and its note was still due to wake the project's lead at 07:59.
 * The whole way as production runs it (recorder, Walnut Health, router); only who is told is faked.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ended-alarm-note'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { startHealthMonitor, stopHealthMonitor } from '../../../src/core/health-monitor/index.js'
import { badArgsKeptSettled, recordGatewayCall } from '../../../src/core/usage-watch/gateway-record.js'
import { _resetUsageRecorderForTesting, flushUsage, recordConfirmedCut, recordOpCall } from '../../../src/core/usage-watch/record.js'
import { _sendsForTesting, sendDueNotes } from '../../../src/core/usage-watch/route.js'
import { routeDeps } from '../../../src/core/usage-watch/runtime.js'
import { closeUsageWatchStore, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'

const MIN = 60_000
const T0 = Date.parse('2026-11-21T10:00:30Z')
const saved = { ...routeDeps }
const told: string[] = []
let monitor: Awaited<ReturnType<typeof startHealthMonitor>>

beforeEach(async () => {
  expect(WALNUT_HOME.startsWith(os.tmpdir())).toBe(true)
  vi.stubEnv('WALNUT_HEALTH_ACTIONS', '1')
  vi.useFakeTimers({ toFake: ['Date'], now: T0 })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  fs.writeFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\n')
  setUsageWatchFile(path.join(WALNUT_HOME, 'usage-watch.sqlite'))
  _resetUsageRecorderForTesting(true)
  told.length = 0
  Object.assign(routeDeps, {
    enabled: async () => true,
    taskInfo: async (id: string) => (id === 'lead' ? { id, title: 'Lead', complete: false } : null),
    leadOf: async () => ({ id: 'lead', title: 'Lead' }),
    deliver: async (_task: string, text: string) => { told.push(text); return { ok: true, detail: 'told "Lead"' } },
  })
  monitor = await startHealthMonitor({ exitTraceFile: null, notify: () => {}, recover: () => {}, onChange: () => {} })
})

afterEach(async () => {
  stopHealthMonitor()
  await monitor.flushed()
  Object.assign(routeDeps, saved)
  closeUsageWatchStore()
  setUsageWatchFile(null)
  _resetUsageRecorderForTesting(false)
  vi.useRealTimers()
  vi.unstubAllEnvs()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
})

/** Runs `n` minutes as the server does: the recorder's flush, Walnut Health's tick, the notes due. */
async function minutes(n: number): Promise<void> {
  await badArgsKeptSettled()
  for (let i = 0; i < n; i++) {
    vi.setSystemTime(Date.now() + MIN)
    flushUsage(Date.now())
    await monitor.tick()
    await sendDueNotes(routeDeps)
  }
}

function calls(op: string, n: number, cls: 'ok' | 'error' = 'ok'): void {
  for (let i = 0; i < n; i++) recordOpCall({ op, client: 'cli', cls, ...(cls === 'error' ? { code: 'http_500' } : {}), size: 10, overLimit: false, ms: 3 })
}

function wrongCalls(op: string, sessions: number): void {
  for (let s = 0; s < sessions; s++) {
    const caller = { sid: `ab0304cd-0000-4ebb-b45f-05ed25fde${100 + s}`, host: 'devbox', taskOf: async () => undefined }
    for (let i = 0; i < 3; i++) recordGatewayCall(op, 'cli', { ok: false, message: 'bad', status: 400, invalidArgs: true }, 3, false, false, caller as never)
  }
}

it('a share of wrong calls that ended is left out of its note; failures counted in the same hours are told', async () => {
  recordConfirmedCut('first_tool', 30_000, 'cli')
  await minutes(3)
  expect(told).toHaveLength(1)

  wrongCalls('wrong_tool', 5)
  calls('wrong_tool', 20)
  calls('failing_tool', 6, 'error')
  await minutes(10)
  expect(monitor.alarms['usage.bad_args{op=wrong_tool}']?.state).toBe('ALARM')
  calls('wrong_tool', 200)
  await minutes(100)
  expect(monitor.alarms['usage.bad_args{op=wrong_tool}']?.state).toBe('OK')
  expect(monitor.alarms['usage.errors{op=failing_tool}']?.state).toBe('OK')
  expect(told).toHaveLength(1)

  await minutes(140)
  expect(told).toHaveLength(2)
  expect(told[1]).toContain('failing_tool')
  expect(told[1]).not.toContain('wrong_tool')
  expect(_sendsForTesting().at(-1)).toMatchObject({ state: 'sent', detail: 'told "Lead"; 1 left out, over by then' })
}, 60_000)
