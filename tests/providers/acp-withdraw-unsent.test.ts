/**
 * A message of an ACP session whose worker is still starting, taken back by an engine switch (claude-code-session.ts
 * withdrawUnsent). Some engines take seconds to start; a switch in that time saw no turn and no waiting message, the
 * stop ended nothing, and the send's own retry started the worker again and had the message answered in a session its
 * task had left. Real: the runner's drain, the queue, AcpSession's send. Stubbed: the worker's start and its socket.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('acp-withdraw-unsent'))
vi.mock('../../src/providers/daemon-connection.js', () => ({ disconnectAllDaemons: vi.fn() }))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))

import { enqueueMessage, getQueue } from '../../src/core/session-message-queue.js'
import { AcpSession, DeliveryWithdrawnError } from '../../src/providers/acp-session.js'
import { harness, probeSetup, probeTeardown, SID, type Harness } from '../helpers/runner-probe-harness.js'

type Internals = { acpSessions: Map<string, unknown>; drainAcpQueue(session: unknown, sid: string): Promise<void> }

let h: Harness
let internals: Internals
let asked: string[]
let started: () => void
let answer: () => void

/** A real AcpSession whose worker starts when `started` is called and answers a prompt when `answer` is. */
function starting() {
  const acp = new AcpSession({ engine: 'opencode', cwd: '/work/repo', runtimeId: `rt-${SID}`, providerSessionId: SID } as never)
  const up = new Promise<void>((r) => { started = r })
  const answered = new Promise<void>((r) => { answer = r })
  const stub = acp as unknown as Record<string, unknown>
  stub.establish = async () => { await up; return SID }
  stub.ensureConn = async () => ({ connected: true, send: async () => ({ ok: true }) })
  stub.ask = async (_c: unknown, cmd: string, p: { walnutMessageId: string }) => { asked.push(`${cmd}:${p.walnutMessageId}`); await answered; return { ok: true, result: {} } }
  stub.commitPromptAcceptance = async () => {}
  internals.acpSessions.set(SID, acp)
  return acp
}
const rows = async () => (await getQueue(SID)).map((m) => `${m.message}:${m.status}`)

beforeEach(async () => {
  await probeSetup()
  h = harness({ running: false, sid: '30000000-0000-4000-8000-0000000000b3' })
  internals = h.runner as unknown as Internals
  asked = []
})
afterEach(async () => {
  started(); answer()
  internals.acpSessions.clear()
  vi.spyOn(h.session, 'detach').mockImplementation(() => {})
  h.runner.destroy()
  vi.restoreAllMocks()
  await probeTeardown()
})

describe('a message taken back while its worker starts', () => {
  it('waits in the queue again at once, and never reaches the worker that comes up later', async () => {
    const acp = starting()
    await enqueueMessage(SID, 'Name one bird.')
    const drain = internals.drainAcpQueue(acp, SID)
    await vi.waitFor(async () => expect(await rows()).toEqual(['Name one bird.:processing']), { timeout: 15_000 })
    expect(await h.runner.withdrawUnsent(SID)).toBe('back')
    expect(await rows()).toEqual(['Name one bird.:pending'])
    // A switch took it along meanwhile: the delivery that ends now puts nothing back.
    const { mutateStore } = await import('../../src/core/session-queue-store.js')
    await mutateStore((s) => { delete s.queues[SID] }, false, true)
    started()
    await drain
    expect(asked).toEqual([])
    expect(await rows()).toEqual([])
  })

  it('sent again (the switch was called off), it goes once', async () => {
    const acp = starting()
    const { id } = await enqueueMessage(SID, 'Name one bird.')
    const first = internals.drainAcpQueue(acp, SID)
    await vi.waitFor(async () => expect(await rows()).toEqual(['Name one bird.:processing']), { timeout: 15_000 })
    await h.runner.withdrawUnsent(SID)
    const again = internals.drainAcpQueue(acp, SID)
    started(); answer()
    await Promise.all([first, again])
    expect(asked).toEqual([`acpSend:${id}`])
    expect(await rows()).toEqual([])
  })

  it('a prompt already with the worker is waited for, and left to it', async () => {
    const acp = starting()
    await enqueueMessage(SID, 'Name one bird.')
    started()
    const drain = internals.drainAcpQueue(acp, SID)
    await vi.waitFor(() => expect(asked).toHaveLength(1))
    const taken = h.runner.withdrawUnsent(SID)
    setTimeout(answer, 60)
    expect(await taken).toBe('gone')
    await drain
    expect(await rows()).toEqual([])
  })

  it('a send with nothing to take back is none', async () => {
    const acp = starting()
    expect(await h.runner.withdrawUnsent(SID)).toBe('none')
    expect(acp.withdrawUnsent()).toEqual([])
    expect(new DeliveryWithdrawnError().message).toContain('taken back')
  })
})
