/**
 * Words that are not his record nothing of his on a card (2026-12-15: an automated browser's press on
 * a card waiting on his decision, and a lead's reply on a card, each wrote the card `by: 'human'` and
 * recorded his reaction; threads-model.ts fileMessage read every follow-up as his). The reply route
 * files an agent's, an automation's or a test run's reply with its writer (thread-reply.ts
 * `delivery.by`): on a card waiting on his decision it ends nothing of it, so the card goes on asking
 * him (an agent's words end his decision only as his own words, tests/core/org/thread-choice-no-request.test.ts),
 * written by that writer, with no reaction or read of his. On a closed card such a reply is refused (nothing would
 * deliver it there; only his reply reopens a card). A test run's words are an agent's on threads
 * (core/org/thread-caller.ts, 2026-12-15: a press carrying x-walnut-test-run was filed as his).
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, ThreadError, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { resolveThreadCaller } from '../../../src/core/org/thread-caller.js'
import { withTestRun } from '../../../src/core/test-run.js'

const AT = '2026-12-15T09:00:00.000Z'
const LATER = '2026-12-15T09:05:00.000Z'
const ID = 'th-a1b2c3d4e5f6'

function waiting(closed = false): ThreadsFile {
  const card = {
    id: ID, title: 'Plant the hedge', state: 'needs', createdAt: AT, updatedAt: AT, by: 'task:t-hedge',
    ask: 'Which hedge do we plant along the fence?',
    options: [{ label: 'Beech', recommended: true }, { label: 'Hawthorn' }],
    messages: [{ id: 'tm-a1b2c3d4e5f6', at: AT, text: 'Plan the hedge along the fence', via: 'chat' }],
    ...(closed ? { closed: true } : {}),
  } as unknown as OrgThread
  return { ...emptyThreads('vp-garden'), threads: [card] }
}

const reply = (by?: 'agent' | `task:${string}`, closed = false) => fileMessage(waiting(closed), {
  text: 'Beech', via: 'follow-up', threadId: ID, at: LATER, key: `k-${by ?? 'his'}`,
  delivery: { state: 'pending', at: LATER, via: 't-viewer', ...(by ? { by } : {}) },
})

describe('a reply that is not his on a card waiting on his decision', () => {
  for (const by of ['agent', 'task:t-lead'] as const) {
    it(`${by}: the card goes on asking him, written by ${by}, nothing of his recorded`, () => {
      const { thread, message } = reply(by)
      expect(thread.state).toBe('needs')
      expect(thread.by).toBe(by)
      expect(thread.reactedAt).toBeUndefined()
      expect(message.readsNothing).toBe(true)
      expect(message.chose).toBeUndefined()
      expect(message.delivery?.by).toBe(by)
      expect(thread.messages.at(-1)?.text).toBe('Beech')
    })
  }

  it('his own reply answers it: the card leaves needs, by him (control)', () => {
    const { thread } = reply()
    expect(thread.state).not.toBe('needs')
    expect(thread.by).toBe('human')
  })

  for (const by of ['agent', 'task:t-lead'] as const) {
    it(`${by} on a closed card: refused (thread_closed), never answered as delivered`, () => {
      let err: unknown
      try { reply(by, true) } catch (e) { err = e }
      expect(err).toBeInstanceOf(ThreadError)
      expect((err as ThreadError).code).toBe('thread_closed')
      expect((err as ThreadError).status).toBe(409)
    })
  }

  it('his own reply on a closed card is filed (control)', () => {
    expect(() => reply(undefined, true)).not.toThrow()
  })
})

describe('the writer of words on threads', () => {
  it('a test run with no session is an agent; the same request without one is he', async () => {
    expect((await withTestRun('garden-check', () => resolveThreadCaller(undefined))).by).toBe('agent')
    expect((await resolveThreadCaller(undefined)).by).toBe('human')
  })
})
