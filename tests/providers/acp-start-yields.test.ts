/**
 * A start of another engine the host refuses, as it started the task itself while this server was away
 * (providers/one-start-core.ts): it gives way to the host's session as a Claude Code start does
 * (remote-session-manager.ts), by the same function. The start that waits for it reads that by its worker's
 * runtime id (offline-merge/own-start-cut.ts gaveWay), so it is no failed start.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-acp-start-yields'))

import { AcpSession } from '../../src/providers/acp-session.js'
import { StartedHereError } from '../../src/providers/delivery-failure.js'
import { gaveWay } from '../../src/core/offline-merge/own-start-cut.js'
import { yieldedTo } from '../../src/core/sessions/yielded-starts.js'

async function start(runtimeId: string, answer: Record<string, unknown>) {
  const session = new AcpSession({
    taskId: 'mtaskbed-0001', project: '', cwd: '/tmp', mode: 'default', modeNamed: true, engine: 'codex',
    runtimeId, artifacts: { workerCmd: ['worker'], adapterCmd: ['adapter'] },
  })
  const send = vi.fn(async (command: string) => (command === 'acpStart' ? answer : { ok: true }))
  Object.assign(session as object, { conn: { connected: true, send } })
  return session.establish().then(() => undefined, (error: unknown) => error)
}

describe('a start of another engine its host refuses', () => {
  it('for a session the host made of the task itself: it gives way to that one', async () => {
    const error = await start('acp-rake-1', { ok: false, errorKind: 'started_here', startedSid: 'sid-of-devbox', error: 'acpStart: this host started task mtaskbed-0001 itself' })
    expect(error).toBeInstanceOf(StartedHereError)
    expect(yieldedTo('acp-rake-1')).toBe('sid-of-devbox')
    expect(await gaveWay('mtaskbed-0001', 'acp-rake-1')).toBe('sid-of-devbox')
  })

  it('for any other reason: a failed start, as before', async () => {
    const error = await start('acp-rake-2', { ok: false, errorKind: 'spawn_failed', error: 'no such engine' })
    expect(error).toMatchObject({ message: expect.stringContaining('acpStart failed: no such engine'), startKind: 'spawn_failed' })
    expect(await gaveWay('mtaskbed-0001', 'acp-rake-2')).toBeNull()
  })
})
