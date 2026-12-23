/**
 * A stream on the session link waits until that link named its Walnut to the host (2026-12-23).
 *
 * After each wake of the Mac the link to a host came back 5 to 8 s before it had named its Walnut
 * (the host's journal is taken back first), and the stream lane was still down. Every stream asked
 * in between went on the session link and the host refused it ("this link opens no such stream"):
 * each kind of the copies round logged a fault, and session calls and history reads failed.
 *
 * openStream is the one door for all of them, so the wait is proven there. The mock host refuses
 * a stream on an unnamed socket as the real one does (streamTarget) whenever it takes streams (acceptStreams).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { targetUnreachable } from '../../src/core/replication/round-outage.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'

async function waitFor(cond: () => boolean): Promise<void> {
  while (!cond()) await new Promise((r) => setTimeout(r, 20))
}

const statics = DaemonConnection as unknown as { LINK_NAMED_WAIT_MS: number }
const WAIT_MS = statics.LINK_NAMED_WAIT_MS
let daemon: MockDaemon
let conn: DaemonConnection

afterEach(async () => {
  statics.LINK_NAMED_WAIT_MS = WAIT_MS
  try { conn?.disconnect() } catch { /* best effort */ }
  await daemon?.stop()
})

/** A link that is up while the host takes neither its copy nor its description: it named no Walnut. */
async function unnamedLink(): Promise<DaemonConnection> {
  daemon = await createMockDaemon()
  daemon.acceptStreams = true
  daemon.refuseNextCommand('host.slice', 'not yet', 1000)
  conn = new DaemonConnection('box', { hostname: '127.0.0.1', user: undefined, port: undefined })
  await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
  await waitFor(() => daemon.getCommandHistoryFor('host.slice').length > 0)
  return conn
}

const opens = () => daemon.getCommandHistoryFor('stream.open').length

describe('a stream asked on a link that has not named its Walnut', () => {
  it('waits, and opens once the link named it', async () => {
    const c = await unnamedLink()
    const asked = c.openStream('follower', 'replica')
    await c.send('ping', {}) // a round trip after the ask: a stream sent at once would be there by now
    expect(opens()).toBe(0)
    daemon.answerWith('leader.configure', { epoch: 1, holder: 'primary' })
    await c.send('leader.configure', { home: '/h', walnutId: 'w' })
    const stream = await asked
    expect(opens()).toBe(1)
    stream.destroy()
    // Named once is named for this link: the next stream does not wait.
    ;(await c.openStream('follower', 'replica')).destroy()
    expect(opens()).toBe(2)
  }, 30_000)

  it('fails as a wait, not a fault, when the link never names it: nothing was sent', async () => {
    statics.LINK_NAMED_WAIT_MS = 100
    const c = await unnamedLink()
    const why = await c.openStream('follower', 'replica').then(() => '', (e: Error) => e.message)
    expect(why).toContain('has not named this Walnut yet')
    expect(targetUnreachable(why)).toBe(true)
    expect(opens()).toBe(0)
  }, 30_000)

  it('ends at once when the link closes under the wait', async () => {
    const c = await unnamedLink()
    const why = c.openStream('follower', 'replica').then(() => '', (e: Error) => e.message)
    await c.send('ping', {})
    c.disconnect()
    expect(targetUnreachable(await why)).toBe(true)
    expect(opens()).toBe(0)
  }, 30_000)
})
