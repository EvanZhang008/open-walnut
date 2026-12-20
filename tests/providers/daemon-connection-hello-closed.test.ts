/**
 * A hello the socket closed under is a dial that failed, never a link (2026-12-20).
 *
 * A link whose socket closes before it is connected is not marked lost (nothing was connected) and
 * dials nothing again. The paths that go on with a daemon whose hello failed ("proceeding anyway")
 * then marked it connected over the closed socket: every command went into it and waited out its
 * whole timeout. In claude-code-session.test.ts a reconnect landed on a test's mock daemon as it
 * stopped, its offline drain waited 30 s, and the kept work of every drain that joined it outlived
 * the test (kept work still ran 8000 ms after this test ended, daemon-connection.ts:3194).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'

const TARGET = { hostname: '127.0.0.1', user: undefined, port: undefined }
const SOURCE = path.resolve(__dirname, '../../src/providers/daemon-connection.ts')

describe('a hello the socket closed under', () => {
  let daemon: MockDaemon | null = null
  let conn: DaemonConnection | null = null
  afterEach(async () => {
    conn?.disconnect()
    await daemon?.stop()
    conn = null
    daemon = null
  })

  it('fails the dial: the link is not connected and a command fails at once', async () => {
    daemon = await createMockDaemon()
    // The daemon closes the socket on the first thing it reads: the hello.
    daemon.injectFault('disconnect')
    conn = new DaemonConnection('hello-closed-host', TARGET)
    await expect(conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)).rejects.toThrow(/closed during its hello/)
    expect(conn.connected).toBe(false)
    await expect(conn.send('offline.drain', {})).rejects.toThrow(/not connected/)
  })

  it('a daemon that answers its hello still connects', async () => {
    daemon = await createMockDaemon()
    conn = new DaemonConnection('hello-closed-host', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    expect(conn.connected).toBe(true)
  })

  it('an older daemon that answers its hello "unknown command: hello" on an open socket still connects', async () => {
    daemon = await createMockDaemon()
    daemon.answerHelloAsUnknown()
    conn = new DaemonConnection('hello-closed-host', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    expect(daemon.unknownCommandsAnswered()).toContain('hello')
    expect(conn.connected).toBe(true)
    // The link carries commands: the hello failing on an open socket is not a closed dial.
    await expect(conn.send('ping', {})).resolves.toMatchObject({ ok: true, pong: true })
  })

  it('every path that goes on after a failed hello first fails a dial whose socket closed', () => {
    const src = fs.readFileSync(SOURCE, 'utf8')
    const sites = [...src.matchAll(/hello failed — proceeding anyway/g)]
    // The scan still finds them (a reworded log would read as "none").
    expect(sites.length).toBeGreaterThanOrEqual(3)
    const unchecked = sites.filter((m) => {
      // The branch the log is in: from the last `if (!ok` before it to the log.
      const before = src.slice(0, m.index)
      const branch = before.slice(before.lastIndexOf('if (!ok'))
      return !branch.includes('this.throwIfClosedDuringHello()')
    }).map((m) => `daemon-connection.ts:${src.slice(0, m.index).split('\n').length}`)
    expect(unchecked, 'call this.throwIfClosedDuringHello() first in the branch that proceeds after a failed hello').toEqual([])
  })
})
