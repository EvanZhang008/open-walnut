import { describe, expect, it } from 'vitest'
import { compactRow, leanForRow, type ListedJob } from '../../../src/ops/trigger-list-rows.js'

// `GET /routines?view=row` leaves out what a short row never shows. This fails the day a short row
// comes to read a field the lean routine dropped.

const long = 'w'.repeat(4000)
const at = Date.parse('2026-12-30T00:00:00Z')

function trigger(over: Partial<ListedJob> = {}): ListedJob & Record<string, unknown> {
  return {
    id: 'rt-1', name: 'Build watch', description: `Watches a build. ${long}`, enabled: true, ownWork: true, updatedAtMs: at - 9e6,
    schedule: { kind: 'every', everyMs: 300_000 },
    check: { run: 'bash check.sh', host: 'devbox', cwd: '/tmp', timeoutSeconds: 30 },
    executor: { type: 'session', config: { target: 'task-1', prompt: long, instructions: long } as never },
    payload: { kind: 'agentTurn', message: long },
    state: {
      lastCheck: { atMs: at, outcome: 'error', error: 'exit 1', durationMs: 20_000, limitSeconds: 30 },
      nextRunAtMs: at + 300_000, fireCount: 7, consecutiveErrors: 1,
      checkLog: [
        { atMs: at, outcome: 'error', error: 'exit 1' },
        { atMs: at - 1000, outcome: 'fired', items: 3, injected: long, delivery: { status: 'ok', text: long } as never },
      ],
      fireLog: Array.from({ length: 10 }, (_, i) => ({
        atMs: at - 2000 - i, outcome: 'fired', items: 1, coalesced: 2, answer: 'ack', injected: long, delivery: { status: 'ok', sessionId: 's-1', summary: long, text: long } as never,
      })),
      dueFired: [long], runLog: [{ text: long }],
    } as never,
    ...over,
  }
}

describe('a routine as a short row reads it', () => {
  const cases: Array<[string, ListedJob]> = [
    ['a trigger', trigger()],
    ['a paused trigger', trigger({ enabled: false, state: { pausedAtMs: at, fireCount: 0 } })],
    ['a trigger whose fire was held for its task\'s move', trigger({ state: { fireLog: [{ atMs: at, outcome: 'fired', items: 1, delivery: { status: 'ok', sessionId: 's-1', heldMessageId: 'qm-1' } }] } })],
    ['a trigger with no state yet', trigger({ state: undefined })],
    ['a timed routine', trigger({ check: undefined, schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'UTC' }, state: { lastRunAtMs: at } })],
    ['a routine with no executor', trigger({ executor: undefined })],
  ]
  it.each(cases)('%s: the same short row, without the long text', (_name, job) => {
    const lean = leanForRow(job)
    expect(compactRow(lean)).toEqual(compactRow(job))
    const { description: _d, ...rest } = lean
    expect(JSON.stringify(rest)).not.toContain(long)
  })

  it('leaves the routine it was given as it was', () => {
    const job = trigger()
    const before = structuredClone(job)
    leanForRow(job)
    expect(job).toEqual(before)
  })
})

describe('a trigger nobody hears from', () => {
  const job = { id: 'j', name: 'n', enabled: true, schedule: { everyMs: 60_000 }, check: { run: 'x', host: 'pod-larch' }, state: { nextRunAtMs: 5 } } as ListedJob
  it('says that it is not checking in place of a next check that will not come, in the short row made from the lean one too', () => {
    expect(compactRow(job)).toHaveProperty('nextCheckAt')
    const asleep = compactRow(leanForRow({ ...job, away: { sinceMs: 0, asleep: true } }))
    expect(asleep.notChecking).toBe('its pod sleeps since 1970-01-01T00:00:00.000Z: no check until a message to its task wakes it')
    expect(asleep).not.toHaveProperty('nextCheckAt')
    expect(compactRow({ ...job, away: { sinceMs: 0 } }).notChecking).toContain('out of reach')
  })
})
