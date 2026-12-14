/**
 * A link's commands while the boot's map of host-judged runtimes reads (DaemonConnection.gatedSend,
 * session-command-gate.ts runtimeMapFor): a command keyed by a runtime id waits for the map, a later
 * command about a session's process on the same link waits behind it, so none passes one sent before
 * it, and any other command (a ping, a file read) goes at once.
 *
 * Real layer: a real DaemonConnection over a real WebSocket to MockDaemon. Only the gate's wait is
 * held by the test (runtimeMapFor), as the seed's read off the loop holds it at a start.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { MockDaemon } from '../helpers/mock-daemon.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-seed-wait-order'))

const gate = vi.hoisted(() => ({ wait: null as Promise<void> | null }))
vi.mock('../../src/core/sessions/session-command-gate.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/sessions/session-command-gate.js')>()
  return { ...real, runtimeMapFor: (cmd: string) => (cmd.startsWith('acp') ? gate.wait : null) }
})

import { DaemonConnection, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'

const HOST = 'seed-order'
const TARGET = { hostname: '127.0.0.1', user: undefined, port: undefined }

describe('a link\'s commands while the runtimes\' map reads', () => {
  let daemon: MockDaemon
  let conn: DaemonConnection
  beforeEach(async () => {
    daemon = new MockDaemon()
    await daemon.start()
    conn = new DaemonConnection(HOST, TARGET)
    setPooledConnectionForTest(HOST, conn)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
  })
  afterEach(async () => {
    gate.wait = null
    try { conn.disconnect() } catch { /* best effort */ }
    setPooledConnectionForTest(HOST, null)
    await daemon.stop()
  })

  it('a later command about a session waits behind a runtime-keyed one that waits; a ping and a file read answer at once', async () => {
    let release!: () => void
    gate.wait = new Promise<void>((resolve) => { release = resolve })
    const file = path.join(os.tmpdir(), `seed-order-${process.pid}.jsonl`)
    fs.writeFileSync(file, 'a line of a transcript\n')
    try {
      const sent = daemon.getCommandHistory().length
      const keyed = conn.send('acpState', { sid: 'acp-0aa' }).catch(() => null)
      const session = conn.send('status', { sid: 'sess-0aa' }).catch(() => null)
      // Neither a ping nor a file read (a chat's history) is about a session's process: they answer while the map reads.
      expect(await conn.send('ping', {})).toBeTruthy()
      expect(await conn.send('fs.readRange', { path: file, start: 0, length: 64 })).toMatchObject({ bytesRead: 23 })
      const before = daemon.getCommandHistory().slice(sent).map((c) => c.cmd)
      expect(before).toContain('fs.readRange')
      expect(before.filter((c) => c === 'acpState' || c === 'status')).toEqual([])
      gate.wait = null
      release()
      await Promise.all([keyed, session])
      expect(daemon.getCommandHistory().slice(sent).map((c) => c.cmd).filter((c) => c === 'acpState' || c === 'status')).toEqual(['acpState', 'status'])
    } finally {
      fs.rmSync(file, { force: true })
    }
  })

  it('once no command waits, a command waits for nothing', async () => {
    const sent = daemon.getCommandHistory().length
    await conn.send('fs.ls', { path: os.tmpdir() })
    expect(daemon.getCommandHistory().slice(sent).map((c) => c.cmd)).toContain('fs.ls')
  })
})
