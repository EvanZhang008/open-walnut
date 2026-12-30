/**
 * A session's host replaced by a machine that never ran it (a pod, a container or a disk made again
 * under the same name): its Walnut server answers `send` with not_found and `attach` with "session
 * not found". 2026-12-30: the message was held ("could not confirm the process identity") and nothing
 * sent it until the server restarted. With no CLI of the session on that host (cli.holder) the next
 * message resumes it there, once; whatever cannot prove that keeps the line, on a clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('new-machine-never-ran-session'))
vi.mock('../../src/providers/daemon-connection.js', async (original) => ({ ...await original<object>(), disconnectAllDaemons: vi.fn() }))

import { enqueueMessage, getQueue } from '../../src/core/session-message-queue.js'
// Loaded before the fake clock runs: the retry imports it on its first use.
import '../../src/core/sessions/delivery-retry.js'
import { RemoteSessionManager } from '../../src/providers/remote-session-manager.js'
import { harness, probeSetup, probeTeardown, SID, type Harness } from '../helpers/runner-probe-harness.js'

type Holder = 'free' | 'live' | 'unreadable' | 'too-old'
let h: Harness

beforeEach(probeSetup)
afterEach(async () => {
  vi.useRealTimers()
  vi.spyOn(h.session, 'detach').mockImplementation(() => {})
  await probeTeardown()
  vi.restoreAllMocks()
})

/** The runner and the real remote transport, on a link to a machine that never ran the session. */
function onNewMachine(host: string, holder: { is: Holder }, hasPipe: boolean) {
  const sent: string[] = []
  const conn = {
    connected: true, serviceSet: '', hostKey: host,
    hasCapability: (cap: string) => holder.is !== 'too-old' && cap === 'cli-holder-v1',
    send: async (cmd: string) => {
      sent.push(cmd)
      if (cmd === 'send') return { ok: false, reason: 'not_found' }
      if (cmd === 'attach') return { ok: false, error: `attach: session not found: ${SID}` }
      if (cmd === 'cli.holder') return holder.is === 'unreadable' ? { ok: false, error: 'cli.holder: it could not be read' } : { ok: true, holder: holder.is === 'live' ? { kind: 'live', pid: 77 } : null }
      return { ok: true }
    },
  }
  const mgr = new RemoteSessionManager(SID, host, null)
  Object.assign(mgr, { conn, _sid: SID, _hasPipe: hasPipe, _onExit: () => {}, takeHostsNewLink: () => {} })
  h = harness({ transport: mgr, running: false })
  vi.spyOn(h.session, 'gracefulStop').mockResolvedValue(undefined)
  return sent
}

describe('a message to a session whose host is now a machine that never ran it', () => {
  it.each([
    ['devbox', true], ['devbox', false], ['pod-10000000-0000-5000-8000-00000000d001', false],
  ])('on %s (a pipe still noted: %s) it resumes there at once, once, and nothing is held', async (host, hasPipe) => {
    const sent = onNewMachine(host, { is: 'free' }, hasPipe)
    await enqueueMessage(SID, 'after the new machine')
    await h.internals.processNext(SID)
    expect(h.resumes).toEqual(['after the new machine'])
    expect(sent.filter((c) => c === 'send')).toHaveLength(1)
    expect(h.stop).not.toHaveBeenCalled()
  })

  it.each(['live', 'unreadable', 'too-old'] as const)('a holder answer of "%s" proves nothing: the line is kept, never run twice, and goes by itself once the host can say', async (is) => {
    const holder = { is: is as Holder }
    onNewMachine('devbox', holder, false)
    await enqueueMessage(SID, 'keep me')
    vi.useFakeTimers()
    await h.internals.processNext(SID)
    expect(h.resumes).toEqual([])
    expect((await getQueue(SID)).map((r) => [r.message, r.status])).toEqual([['keep me', 'pending']])
    holder.is = 'free'
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(h.resumes).toEqual(['keep me']))
    await vi.advanceTimersByTimeAsync(600_000)
    expect(h.resumes).toEqual(['keep me'])
  })
})
