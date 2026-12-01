/**
 * Which daemon links a stopping leader's notice goes on (daemon-connection.ts noticeLeaderStopping,
 * 'leader-stop-notice-v1'): a link whose daemon advertises the capability, never one without it (an
 * older daemon), never a link that pushes no leader state (a host replica's own-sessions link), and
 * never a link that is down.
 *
 * MACHINE SAFETY: no socket, no process: the daemon is a fake in-process client.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InProcessConnect } from '../../src/providers/in-process-daemon-socket.js'

const sent: Array<Record<string, unknown>> = []
let fakeConnect: InProcessConnect | null = null

vi.mock('../../src/providers/in-process-daemon.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/providers/in-process-daemon.js')>()),
  inProcessDaemonConnect: () => fakeConnect,
}))

const { _resetServerRoleForTesting, _resetServiceRuntimeForTesting, holdServiceRuntime } = await import('../../src/core/server-role.js')
const { DaemonConnection, setOwnSessionsLink } = await import('../../src/providers/daemon-connection.js')
const { IN_PROCESS_DAEMON_URL } = await import('../../src/providers/in-process-daemon-socket.js')
const { ADVERTISED_DAEMON_CAPABILITIES } = await import('../../src/providers/daemon-capabilities.js')
const { LEADER_STOP_NOTICE_CAPABILITY, LEADER_STOPPING_COMMAND } = await import('../../src/providers/leader-restart-hold.js')

/** A daemon that answers every command ok; its hello names `capabilities`. */
function fakeDaemon(capabilities: readonly string[]): InProcessConnect {
  return (onFrame) => ({
    send: (frame) => {
      sent.push(frame)
      const reply = frame.cmd === 'hello'
        ? { id: frame.id, ok: true, capabilities: [...capabilities], version: 'test', instanceId: 'daemon-test', dir: '/nonexistent/daemon' }
        : { id: frame.id, ok: true }
      queueMicrotask(() => onFrame(reply))
    },
    close: () => {},
  })
}

const notices = () => sent.filter((f) => f.cmd === LEADER_STOPPING_COMMAND)

/** The link's next command answered: anything it sent before is out. */
async function settled(conn: InstanceType<typeof DaemonConnection>): Promise<void> {
  await expect(conn.send('status', { sid: 'probe' })).resolves.toMatchObject({ ok: true })
}

describe('the stopping leader\'s notice, per link', () => {
  beforeEach(() => { sent.length = 0 })
  afterEach(() => { fakeConnect = null })

  it('goes once on a link whose daemon takes it', async () => {
    fakeConnect = fakeDaemon(ADVERTISED_DAEMON_CAPABILITIES)
    expect(ADVERTISED_DAEMON_CAPABILITIES).toContain(LEADER_STOP_NOTICE_CAPABILITY)
    const conn = new DaemonConnection('__local__', null)
    try {
      await conn.connectDirect(IN_PROCESS_DAEMON_URL)
      conn.noticeLeaderStopping()
      await vi.waitFor(() => expect(notices()).toHaveLength(1))
    } finally { conn.disconnect() }
  })

  it('never on a link whose daemon does not advertise it (an older daemon)', async () => {
    fakeConnect = fakeDaemon(ADVERTISED_DAEMON_CAPABILITIES.filter((c) => c !== LEADER_STOP_NOTICE_CAPABILITY))
    const conn = new DaemonConnection('__local__', null)
    try {
      await conn.connectDirect(IN_PROCESS_DAEMON_URL)
      const send = vi.spyOn(conn, 'send')
      conn.noticeLeaderStopping()
      expect(send).not.toHaveBeenCalled()
      await settled(conn)
      expect(notices()).toEqual([])
    } finally { conn.disconnect() }
  })

  it('never on a link that is down', () => {
    fakeConnect = fakeDaemon(ADVERTISED_DAEMON_CAPABILITIES)
    const conn = new DaemonConnection('__local__', null)
    const send = vi.spyOn(conn, 'send')
    conn.noticeLeaderStopping()
    expect(send).not.toHaveBeenCalled()
    conn.disconnect()
  })

  describe('a host replica\'s own-sessions link (it pushes no leader state)', () => {
    const KEYS = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER'] as const
    let saved: Record<string, string | undefined> = {}
    beforeEach(() => {
      saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
      Object.assign(process.env, { WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_SERVER: '1' })
      _resetServerRoleForTesting()
      holdServiceRuntime({ dir: '/nonexistent/service-runtime', home: '/nonexistent/home', env: {} })
      setOwnSessionsLink(true)
    })
    afterEach(() => {
      for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
      _resetServerRoleForTesting()
      _resetServiceRuntimeForTesting()
      setOwnSessionsLink(false)
    })

    it('sends none, though its daemon takes it', async () => {
      fakeConnect = fakeDaemon(ADVERTISED_DAEMON_CAPABILITIES)
      const conn = new DaemonConnection('__local__', null)
      try {
        await conn.connectDirect(IN_PROCESS_DAEMON_URL)
        const send = vi.spyOn(conn, 'send')
        conn.noticeLeaderStopping()
        expect(send).not.toHaveBeenCalled()
        await settled(conn)
        expect(notices()).toEqual([])
      } finally { conn.disconnect() }
    })
  })
})
