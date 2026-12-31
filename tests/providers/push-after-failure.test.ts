/**
 * What a connection does after a push to its host went wrong.
 *
 * A change that comes while a push is under way asks for another run. That run happens even when the
 * push under way fails: else the host keeps the older state until it reconnects. And a host that says
 * it could not do all of it (`applied: false`) is not recorded as holding it, so the next one sends again.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { waitFor } from '../helpers/poll-wait.js'

type Reply = Record<string, unknown>
const conns: DaemonConnection[] = []

/** A connection whose commands are answered by `answer`, in order; `sent` counts them by name. */
function connection(answer: (cmd: string, nth: number) => Promise<Reply>): { conn: DaemonConnection; sent: (cmd: string) => number } {
  const conn = new DaemonConnection('devbox', { hostname: '127.0.0.1', user: undefined, port: undefined })
  conns.push(conn)
  const counts = new Map<string, number>()
  vi.spyOn(conn as unknown as { send: (cmd: string) => Promise<Reply> }, 'send').mockImplementation((cmd) => {
    const nth = (counts.get(cmd) ?? 0) + 1
    counts.set(cmd, nth)
    return answer(cmd, nth)
  })
  return { conn, sent: (cmd) => counts.get(cmd) ?? 0 }
}

afterEach(() => {
  for (const c of conns.splice(0)) c.disconnect()
  vi.restoreAllMocks()
})

describe('a change that comes during a push', () => {
  it.each([
    ['skills.sync', (c: DaemonConnection) => c.pushSkillSync()],
    ['hooks.configure', (c: DaemonConnection) => c.pushDaemonHooks()],
  ])('%s goes again though the push under way failed', async (cmd, push) => {
    let fail: (err: Error) => void = () => {}
    const { conn, sent } = connection((_cmd, nth) => nth === 1
      ? new Promise<Reply>((_resolve, reject) => { fail = reject })
      : Promise.resolve({ ok: true, applied: true }))
    push(conn)
    await waitFor(() => sent(cmd) === 1)
    push(conn)
    fail(new Error('timed out'))
    await waitFor(() => sent(cmd) === 2)
  })
})

describe('a host that could not do all of a skill push', () => {
  it('gets it again at the next push, and not once it did', async () => {
    const { conn, sent } = connection((_cmd, nth) => Promise.resolve({ ok: true, applied: nth > 1 }))
    const idle = () => !(conn as unknown as { skillSyncInFlight: boolean }).skillSyncInFlight
    conn.pushSkillSync()
    await waitFor(() => sent('skills.sync') === 1 && idle())
    conn.pushSkillSync()
    await waitFor(() => sent('skills.sync') === 2 && idle())
    conn.pushSkillSync()
    await waitFor(idle)
    expect(sent('skills.sync')).toBe(2)
  })
})
