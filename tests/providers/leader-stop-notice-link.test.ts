/**
 * Which daemon links a stopping leader's notice goes on, and what each answers
 * (daemon-connection.ts noticeLeaderStopping, 'leader-stop-notice-v1'): a link whose daemon advertises
 * the capability, never one without it (an older daemon), never a link that pushes no leader state (a
 * host replica's own-sessions link: the rule here, its wiring in tests/web/stop-notice-first-guard.test.ts),
 * never a link that is down, never a daemon in the server's own process (it ends with the server). The stop waits for the answer: 'held' only once the daemon said it
 * holds its calls; a daemon that says otherwise, says nothing in time or whose link ends first is
 * 'unanswered', and the stop goes on.
 *
 * MACHINE SAFETY: one loopback WebSocket server per test (a fake daemon), no process.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import type { InProcessConnect } from '../../src/providers/in-process-daemon-socket.js'

let fakeConnect: InProcessConnect | null = null

vi.mock('../../src/providers/in-process-daemon.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/providers/in-process-daemon.js')>()),
  inProcessDaemonConnect: () => fakeConnect,
}))

const { DaemonConnection } = await import('../../src/providers/daemon-connection.js')
const { IN_PROCESS_DAEMON_URL } = await import('../../src/providers/in-process-daemon-socket.js')
const { ADVERTISED_DAEMON_CAPABILITIES } = await import('../../src/providers/daemon-capabilities.js')
const { LEADER_STOP_NOTICE_CAPABILITY, LEADER_STOPPING_COMMAND, stopNoticeGoesOn } = await import('../../src/providers/leader-restart-hold.js')

type Conn = InstanceType<typeof DaemonConnection>
/** What the fake daemon does with the notice: answer it (held or not), stay silent, or drop the link. */
type OnNotice = { held: boolean } | 'silent' | 'drop'

const servers: WebSocketServer[] = []
const conns: Conn[] = []
let notices = 0

/** A daemon on a loopback socket: its hello names `capabilities`, every other command is answered ok. */
async function fakeDaemon(capabilities: readonly string[], onNotice: OnNotice = { held: true }): Promise<string> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  servers.push(wss)
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()))
  wss.on('connection', (ws: WebSocket) => {
    ws.on('message', (raw) => {
      let cmd: { id?: number; cmd?: string }
      try { cmd = JSON.parse(raw.toString()) } catch { return }
      if (typeof cmd.id !== 'number') return
      const answer = (extra: Record<string, unknown> = {}) => ws.send(JSON.stringify({ id: cmd.id, ok: true, ...extra }))
      if (cmd.cmd === 'hello') return answer({ capabilities: [...capabilities], version: 'test', instanceId: 'daemon-test', dir: '/nonexistent/daemon' })
      if (cmd.cmd !== LEADER_STOPPING_COMMAND) return answer()
      notices++
      if (onNotice === 'silent') return
      if (onNotice === 'drop') return ws.terminate()
      answer({ held: onNotice.held })
    })
  })
  const addr = wss.address()
  return `ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
}

async function linked(url: string, hostKey = 'notice-host'): Promise<Conn> {
  const conn = new DaemonConnection(hostKey, hostKey === '__local__' ? null : { hostname: '127.0.0.1', user: undefined, port: undefined })
  conns.push(conn)
  await conn.connectDirect(url)
  return conn
}

describe('the stopping leader\'s notice, per link', () => {
  beforeEach(() => { notices = 0 })
  afterEach(async () => {
    for (const conn of conns.splice(0)) { try { conn.disconnect() } catch { /* best effort */ } }
    for (const wss of servers.splice(0)) await new Promise<void>((resolve) => wss.close(() => resolve()))
    fakeConnect = null
  })

  it('goes once on a link whose daemon takes it, and is held once the daemon said so', async () => {
    expect(ADVERTISED_DAEMON_CAPABILITIES).toContain(LEADER_STOP_NOTICE_CAPABILITY)
    const conn = await linked(await fakeDaemon(ADVERTISED_DAEMON_CAPABILITIES))
    await expect(conn.noticeLeaderStopping(5_000)).resolves.toBe('held')
    expect(notices).toBe(1)
  })

  it('a daemon that answers it holds nothing is unanswered, never held', async () => {
    const conn = await linked(await fakeDaemon(ADVERTISED_DAEMON_CAPABILITIES, { held: false }))
    await expect(conn.noticeLeaderStopping(5_000)).resolves.toBe('unanswered')
    expect(notices).toBe(1)
  })

  it('a daemon that says nothing within the wait is unanswered, and the stop goes on', async () => {
    const conn = await linked(await fakeDaemon(ADVERTISED_DAEMON_CAPABILITIES, 'silent'))
    await expect(conn.noticeLeaderStopping(50)).resolves.toBe('unanswered')
    expect(notices).toBe(1)
  })

  it('a link that ends before the answer is unanswered: it never throws into the stop', async () => {
    const conn = await linked(await fakeDaemon(ADVERTISED_DAEMON_CAPABILITIES, 'drop'))
    await expect(conn.noticeLeaderStopping(5_000)).resolves.toBe('unanswered')
  })

  it('never on a link whose daemon does not advertise it (an older daemon)', async () => {
    const conn = await linked(await fakeDaemon(ADVERTISED_DAEMON_CAPABILITIES.filter((c) => c !== LEADER_STOP_NOTICE_CAPABILITY)))
    await expect(conn.noticeLeaderStopping(5_000)).resolves.toBe('none')
    await expect(conn.send('status', { sid: 'probe' })).resolves.toMatchObject({ ok: true })
    expect(notices).toBe(0)
  })

  it('never on a link that is down', async () => {
    const conn = new DaemonConnection('notice-host', { hostname: '127.0.0.1', user: undefined, port: undefined })
    conns.push(conn)
    const send = vi.spyOn(conn, 'send')
    await expect(conn.noticeLeaderStopping(5_000)).resolves.toBe('none')
    expect(send).not.toHaveBeenCalled()
  })

  /** A daemon in this process (the fake in-process client): its hello names every capability, and it would say it holds. */
  function inProcessDaemon(sent: Array<Record<string, unknown>>): InProcessConnect {
    return (onFrame) => ({
      send: (frame) => {
        sent.push(frame)
        const reply = frame.cmd === 'hello'
          ? { id: frame.id, ok: true, capabilities: [...ADVERTISED_DAEMON_CAPABILITIES], version: 'test', instanceId: 'daemon-test', dir: '/nonexistent/daemon' }
          : { id: frame.id, ok: true, held: true }
        queueMicrotask(() => onFrame(reply))
      },
      close: () => {},
    })
  }

  it('never to a daemon in the server\'s own process: it ends with the server, and a call it held would die with it', async () => {
    const sent: Array<Record<string, unknown>> = []
    fakeConnect = inProcessDaemon(sent)
    const conn = await linked(IN_PROCESS_DAEMON_URL, '__local__')
    await expect(conn.noticeLeaderStopping(5_000)).resolves.toBe('none')
    await expect(conn.send('status', { sid: 'probe' })).resolves.toMatchObject({ ok: true })
    expect(sent.filter((f) => f.cmd === LEADER_STOPPING_COMMAND)).toEqual([])
  })

  it('the rule itself: up, pushes leader state, takes the notice, not in this process', () => {
    const yes = { connected: true, pushesNoLeaderState: false, takesNotice: true, inProcess: false }
    expect(stopNoticeGoesOn(yes)).toBe(true)
    expect(stopNoticeGoesOn({ ...yes, connected: false })).toBe(false)
    expect(stopNoticeGoesOn({ ...yes, pushesNoLeaderState: true })).toBe(false)
    expect(stopNoticeGoesOn({ ...yes, takesNotice: false })).toBe(false)
    expect(stopNoticeGoesOn({ ...yes, inProcess: true })).toBe(false)
  })
})
