/**
 * A person's message another machine delivered while this server was away reads in the delivery ledger
 * as every other one does: sent, queued, written, read, and how its turn ended.
 *
 * The leader did not write its line, so no row of it says which line that was: the CLI's word names the
 * line's uuid alone. Such a message stayed `written` for ever though its session had answered it. The
 * record of it now carries the uuid its line goes under, and the read is matched by it, whichever of
 * the two reaches the ledger first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-delivery-away-send'))

const { fate, target } = vi.hoisted(() => ({ fate: vi.fn(async (): Promise<unknown> => null), target: { to: 'server' } }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({ getConnectedDaemonConnection: () => ({ connected: true }), readDaemonLineFate: fate }))
vi.mock('../../../src/core/sessions/session-command-gate.js', async (original) => ({
  ...(await original<typeof import('../../../src/core/sessions/session-command-gate.js')>()), sessionCommandTarget: () => target,
}))
vi.mock('../../../src/core/session-tracker.js', async (original) => ({
  ...(await original<typeof import('../../../src/core/session-tracker.js')>()), getSessionByClaudeId: async () => ({ host: 'marina' }),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { EventNames, bus } from '../../../src/core/event-bus.js'
import { _resetDeliveryTurns, deliveryLedgerWritten, onDeliveryEvent, readDeliveryLines, recordDelivery, trailsOf, turnFailureOf } from '../../../src/core/sessions/delivery-ledger.js'
import { readAwaySend } from '../../../src/core/sessions/away-send-read.js'
import { deliveryTrailOf, recordPersonSentAway, type PersonSendReached } from '../../../src/core/sessions/delivery-ledger-one.js'
import { lineUuidFor } from '../../../src/providers/batch-uuid.js'

const SID = 'cccccccc-3333-4333-8333-333333333333'
const ID = 'qm-mobile-away00000001'
const LINE = lineUuidFor([{ id: ID }])
const sentAt = Date.now() - 600_000

const heard = (reached: PersonSendReached = 'cli') => recordPersonSentAway({ id: ID, sessionId: SID, source: 'mobile', at: sentAt, via: 'companion-send-direct', reached })
const event = (name: string, data: Record<string, unknown>) => onDeliveryEvent({ name, data: { sessionId: SID, ...data }, source: 'session-runner', timestamp: Date.now() } as never)
/** The CLI's own word: the line, and no row of a message this server never wrote. */
const read = () => event(EventNames.SESSION_USER_LINE, { uuid: LINE })
const ended = (over: Record<string, unknown> = {}) => event(EventNames.SESSION_RESULT, { isError: false, ...over })

/** Both readers of a message: by its id, and among every kept line. */
async function trail() {
  await deliveryLedgerWritten()
  const one = await deliveryTrailOf(ID)
  expect(trailsOf(await readDeliveryLines(2)).find((t) => t.id === ID) ?? null).toEqual(one && { ...one, waitingMin: undefined })
  return one
}
const steps = async () => (await trail())?.steps.map((s) => s.step)

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); _resetDeliveryTurns(); fate.mockReset().mockResolvedValue(null); target.to = 'server' })
afterEach(() => { bus.clear() })

describe('a message another machine wrote into its session', () => {
  it('is read and answered once its line is, whichever the ledger hears first', async () => {
    await heard(); await read(); await ended()
    expect(await steps()).toEqual(['sent', 'queued', 'written', 'read', 'turn_ok'])
    expect((await trail())?.state).toBe('read')
  })

  it('and when the session answered before this server heard who sent it', async () => {
    await read(); await ended(); await heard(); await heard()
    const t = await trail()
    expect(t?.state).toBe('read')
    expect(t?.steps.map((s) => s.step).sort()).toEqual(['queued', 'read', 'sent', 'turn_ok', 'written'])
  })

  it('waits for a clean turn when the turn that took it failed', async () => {
    await heard(); await read(); await ended({ isError: true, result: 'overloaded' })
    expect((await trail())?.state).toBe('turn_failed')
  })

  it('another line of the session is not its read', async () => {
    await heard(); await event(EventNames.SESSION_USER_LINE, { uuid: lineUuidFor([{ id: 'qm-mobile-away00000002' }]) }); await ended()
    expect(await steps()).toEqual(['sent', 'queued', 'written'])
  })
})

describe('read while this server was away: its machine is asked', () => {
  const ask = () => readAwaySend({ id: ID, sessionId: SID, lineUuid: LINE }, [0, 1])
  const says = (...answers: unknown[]) => { for (const a of answers) fate.mockResolvedValueOnce(a as never) }

  it.each([
    [{ fate: 'ran', state: 'completed' }, ['read', 'turn_ok']],
    [{ fate: 'ran', state: 'started', answer: 'yes' }, ['read', 'turn_ok']],
    [{ fate: 'unanswered', state: 'started' }, ['read']],
  ])('taken, its turn over or not known to run (%o): read, answered when the machine says so, and no later turn of the session is blamed for it', async (said, then) => {
    says(null, said)
    await heard(); await ask()
    expect(await steps()).toEqual(['sent', 'queued', 'written', ...then])
    await ended({ isError: true, result: 'overloaded' })
    expect((await trail())?.state).toBe('read')
  })

  it('its turn still runs: read, and that turn\'s end is its own', async () => {
    says(null, { fate: 'ran', state: 'started', answer: 'pending' })
    await heard(); await ask(); await ended()
    expect(await steps()).toEqual(['sent', 'queued', 'written', 'read', 'turn_ok'])
  })

  it('still waiting, dropped, or a machine that cannot say: left as it is, asked again', async () => {
    says(null, { fate: 'waiting' }, null)
    await heard(); await ask()
    expect(fate).toHaveBeenCalledTimes(3)
    expect((await trail())?.state).toBe('written')
  })

  it('a read the stream told already is not asked for, nor one a host judges', async () => {
    await heard()
    await vi.waitFor(() => expect(fate).toHaveBeenCalledTimes(1))
    await read(); fate.mockClear()
    await ask()
    target.to = 'host'
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await ask()
    expect(fate).not.toHaveBeenCalled()
  })
})

describe('one line id for a message, wherever its line is written', () => {
  it('a send named after its own uuid goes under it here as on a host, and a batch or any other id does not', () => {
    const own = '12345678-1234-4123-8123-123456789abc'
    expect(lineUuidFor([{ id: `qm-u-${own}` }])).toBe(own)
    expect(lineUuidFor([{ id: `qm-u-${own}` }, { id: ID }])).not.toBe(own)
    const host = readFileSync(path.resolve(import.meta.dirname, '../../../src/providers/daemon-standalone.ts'), 'utf-8')
    const rule = readFileSync(path.resolve(import.meta.dirname, '../../../src/providers/batch-uuid.ts'), 'utf-8')
    const pattern = /\/\^qm-u-.*?\$\//
    expect(rule.match(pattern)?.[0]).toBe(host.match(pattern)?.[0])
  })
})

describe('hearing of it late moves nothing back', () => {
  it('its host said it is written, or its turn failed: it is not queued again', async () => {
    await recordDelivery({ step: 'written', id: ID, sessionId: SID })
    await heard('host-queue')
    expect(await trail()).toMatchObject({ state: 'written' })
    await recordDelivery({ step: 'read', sessionId: SID, lineUuid: LINE, ids: [ID] })
    await ended({ isError: true, result: 'overloaded' })
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await recordDelivery({ step: 'turn_failed', sessionId: SID, lineUuids: [LINE], ids: [ID], why: 'overloaded' })
    await heard('host-queue')
    expect(await trail()).toMatchObject({ state: 'turn_failed', from: 'person' })
    expect(turnFailureOf(ID)).not.toBeNull()
  })

  it('in its host\'s queue it is queued, and one whose write broke off is only sent', async () => {
    await heard('host-queue')
    expect(await steps()).toEqual(['sent', 'queued'])
    expect((await trail())?.state).toBe('queued')
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await heard('unsure')
    expect(await steps()).toEqual(['sent'])
  })
})
