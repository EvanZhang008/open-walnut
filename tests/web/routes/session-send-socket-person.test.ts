/**
 * The console's `session:send` and `session:start` RPCs frame words as the person's only from the
 * person's own socket (`client.person`, decided at the upgrade by person-caller.ts isPersonCaller;
 * the dispatcher scopes each call with ws/rpc-caller.ts). A local process that opened `/ws` with no
 * proof of his client sends as an agent, as its HTTP send does (2026-11-28 review: the RPC was
 * `sentBy: 'person'` whatever the socket). Same harness as session-hints-send.test.ts: the handler
 * is captured by stubbing `registerMethod`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-socket-person') }
})

const { methods, registerMethod, broadcastEvent } = vi.hoisted(() => {
  const methods = new Map<string, (payload: unknown, client: unknown) => Promise<unknown>>()
  return {
    methods,
    registerMethod: vi.fn((name: string, handler: (p: unknown, c: unknown) => Promise<unknown>) => { methods.set(name, handler) }),
    broadcastEvent: vi.fn(),
  }
})
vi.mock('../../../src/web/ws/handler.js', () => ({
  registerMethod, broadcastEvent, sendToClient: vi.fn(), sendStreamEvent: vi.fn(),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames, type BusEvent } from '../../../src/core/event-bus.js'
import { registerSessionChatRpc } from '../../../src/web/routes/session-chat.js'
import { getQueue, resetCache } from '../../../src/core/session-message-queue.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { queueSentBy, resendSource, socketSource } from '../../../src/core/sessions/send-sent-by.js'
import { AUTOMATED_SEND_SOURCE, TEST_RUN_SEND_SOURCE } from '../../../src/core/sessions/stand-in-client.js'
import { withAutomatedClient } from '../../../src/core/sessions/automated-client.js'
import { withTestRun } from '../../../src/core/test-run.js'
import { sendSourceReopensTerminal } from '../../../src/core/phase.js'
import { withRpcCaller } from '../../../src/web/ws/rpc-caller.js'
import { setLocalProofModeForTest } from '../../../src/web/routes/local-person-proof.js'

let seq = 0
async function newSession(): Promise<string> {
  seq += 1
  const sid = `dddddddd-eeee-ffff-aaaa-${String(seq).padStart(12, '0')}`
  await createSessionRecord(sid, `task-socket-${seq}`, '', '/tmp/socket-person-repo')
  return sid
}
const call = (name: string, payload: Record<string, unknown>) => methods.get(name)!(payload, {} as never)

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  _resetSessionTrackerForTesting()
  bus.clear()
  methods.clear()
  registerSessionChatRpc()
  setLocalProofModeForTest('enforce')
})
afterEach(async () => {
  setLocalProofModeForTest('off')
  bus.clear()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('session:send frames the person only from the person\'s socket', () => {
  it('a socket that is not the person queues an agent\'s row', async () => {
    const sid = await newSession()
    await withRpcCaller(false, () => call('session:send', { sessionId: sid, message: 'from a local process' }))
    const [row] = await getQueue(sid)
    expect(row!.sentBy).toBe('agent')
    expect(queueSentBy('api-agent')).toBe('agent')
  })

  it('outside enforce a socket send keeps the old reading, the person', async () => {
    setLocalProofModeForTest('observe')
    const sid = await newSession()
    await withRpcCaller(false, () => call('session:send', { sessionId: sid, message: 'from a local process' }))
    const [row] = await getQueue(sid)
    expect(row!.sentBy).toBe('person')
  })

  it('the person\'s socket queues the person\'s row', async () => {
    const sid = await newSession()
    await withRpcCaller(true, () => call('session:send', { sessionId: sid, message: 'his words' }))
    const [row] = await getQueue(sid)
    expect(row!.sentBy).toBe('person')
  })
})

/**
 * 2026-12-25: a test-run window's composer send went on as `api-agent`, a task's send, so a check
 * that typed into a finished task's session reopened that task, while the same window's HTTP send
 * was `test-run`. A stand-in's socket send takes the stand-in's own source, in every proof mode.
 */
describe('a stand-in\'s socket sends as the stand-in, never as a task', () => {
  function queuedSources(): string[] {
    const seen: string[] = []
    bus.subscribe('socket-source-test', (e) => {
      if (e.name === EventNames.SESSION_MESSAGE_QUEUED) seen.push(String((e.data as { source?: string }).source))
    }, { global: true })
    return seen
  }

  for (const mode of ['off', 'observe', 'enforce'] as const) {
    it(`${mode}: a test run's window, from the person's own socket`, async () => {
      setLocalProofModeForTest(mode)
      const sid = await newSession()
      const seen = queuedSources()
      await withTestRun('socket-check', () => withRpcCaller(true, () => call('session:send', { sessionId: sid, message: 'typed by a check' })))
      const [row] = await getQueue(sid)
      expect(row!.sentBy).toBe('agent')
      expect(row!.message).toContain('test run socket-check')
      expect(seen).toEqual([TEST_RUN_SEND_SOURCE])
    })
  }

  it('the one rule both socket doors read: the stand-in\'s source, else the person\'s, else an agent\'s', () => {
    expect(withRpcCaller(true, () => socketSource('ui'))).toBe('ui')
    expect(withRpcCaller(true, () => socketSource('chat'))).toBe('chat')
    expect(withRpcCaller(false, () => socketSource('ui'))).toBe('api-agent')
    for (const person of [true, false]) {
      expect(withTestRun('socket-check', () => withRpcCaller(person, () => socketSource('ui')))).toBe(TEST_RUN_SEND_SOURCE)
      expect(withTestRun('socket-check', () => withRpcCaller(person, () => socketSource('chat')))).toBe(TEST_RUN_SEND_SOURCE)
      expect(withAutomatedClient('webdriver', () => withRpcCaller(person, () => socketSource('ui')))).toBe(AUTOMATED_SEND_SOURCE)
    }
  })

  it('a test run\'s Retry of its queued row goes on as the test run\'s too, never as a peer\'s', async () => {
    const sid = await newSession()
    const sends: string[] = []
    bus.subscribe('socket-resend-test', (e) => { if (e.name === EventNames.SESSION_SEND) sends.push(e.source) }, { global: true })
    const asCheck = (payload: Record<string, unknown>) => withTestRun('socket-check', () => withRpcCaller(true, () => call('session:send', payload)))
    await asCheck({ sessionId: sid, message: 'typed by a check' })
    const [row] = await getQueue(sid)
    await asCheck({ sessionId: sid, message: 'typed by a check', retryOf: row!.id })
    expect(await getQueue(sid)).toHaveLength(1)
    expect(sends).toEqual([TEST_RUN_SEND_SOURCE, TEST_RUN_SEND_SOURCE])
  })

  it('the rule of a resend: the person\'s own, a session\'s nudge, else the stand-in\'s source', () => {
    expect(resendSource(true)).toBe('web-ui-retry')
    expect(resendSource(false)).toBe('peer')
    expect(resendSource(false, true)).toBe('peer')
    withTestRun('socket-check', () => {
      expect(resendSource(false)).toBe(TEST_RUN_SEND_SOURCE)
      // A session that calls inside a test run is still that session: its nudge is a peer's.
      expect(resendSource(false, true)).toBe('peer')
    })
    expect(withAutomatedClient('webdriver', () => resendSource(false))).toBe(AUTOMATED_SEND_SOURCE)
  })

  it('neither stand-in source reopens a finished task, as a task\'s own send does', () => {
    expect(sendSourceReopensTerminal('api-agent')).toBe(true)
    expect(sendSourceReopensTerminal('peer')).toBe(true)
    for (const s of [TEST_RUN_SEND_SOURCE, AUTOMATED_SEND_SOURCE]) expect(sendSourceReopensTerminal(s), s).toBe(false)
  })
})

describe('session:start attributes the words to the person only from his socket', () => {
  function startEvents(): BusEvent[] {
    const seen: BusEvent[] = []
    bus.subscribe('socket-person-test', (e) => { if (e.name === EventNames.SESSION_START) seen.push(e) }, { global: true })
    return seen
  }

  it('a socket that is not the person leaves the first message unattributed (framed as Walnut\'s)', async () => {
    const seen = startEvents()
    await withRpcCaller(false, () => call('session:start', { message: 'start something' }))
    expect(seen).toHaveLength(1)
    const data = seen[0]!.data as { attributed?: true; attributionSource?: string }
    expect(data.attributed).toBeUndefined()
    expect(data.attributionSource).toBe('a local client that is not the person')
  })

  it('the person\'s socket attributes it to his typed message', async () => {
    const seen = startEvents()
    await withRpcCaller(true, () => call('session:start', { message: 'start something' }))
    const data = seen[0]!.data as { attributed?: true; attributionSource?: string }
    expect(data).toMatchObject({ attributed: true, attributionSource: 'ui:typed-message' })
  })
})
