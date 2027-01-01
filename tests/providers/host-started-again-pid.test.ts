/**
 * A session its host started again while this server was away runs as another process: the objects here that
 * still hold the one that ended take the new pid (core/sessions/session-stop.ts confirm), or each later write
 * of theirs puts the old one back on the record.
 */
import { expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-started-again-pid'))
import { RemoteSessionManager } from '../../src/providers/remote-session-manager.js'
import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'

const [OLD_PID, NEW_PID] = [4_101_001, 4_202_002]

it.each([
  ['at work as another process', { alive: true, pid: NEW_PID }, NEW_PID],
  ['ended', { alive: false, pid: NEW_PID }, OLD_PID],
  ['at work, on a host that names no pid', { alive: true }, OLD_PID],
])('the transport attached again to a session that is %s', async (_name, reply, want) => {
  const mgr = new RemoteSessionManager('sid-1', 'devbox', null)
  Object.assign(mgr, { _sid: 'sid-1', _pid: OLD_PID, _onOutput: () => {}, ensureConnected: async () => {}, rebindEventListener: () => {}, conn: { connected: true, send: async () => ({ ok: true, ...reply }) } })
  expect(await mgr.reattachWatcher()).toBe(true)
  expect(mgr.pid).toBe(want)
})

it('the session takes the pid its host names, and one with no process of its own takes none', () => {
  const session = new ClaudeCodeSession('task-1', 'Orchard', undefined)
  session.runsAs(NEW_PID)
  expect(session.processPid).toBeNull()
  Object.assign(session, { pid: OLD_PID })
  session.runsAs(NEW_PID)
  expect(session.processPid).toBe(NEW_PID)
})
