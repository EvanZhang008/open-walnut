/**
 * A server is never a session (src/commands/web.ts forgetInheritedSessionIdentity).
 *
 * A server started from inside a Walnut session inherits WALNUT_SESSION_ID, and
 * the op executor falls back to it for in-process calls that name no caller, so
 * an action-card click would have been filed beside the deployer's task (and
 * moved that task into a new folder). The web command drops the identity first.
 */
import { describe, it, expect } from 'vitest'
import { ephemeralChildEnv } from '../../src/commands/ephemeral-snapshot.js'
import { forgetInheritedSessionIdentity } from '../../src/commands/web.js'

describe('forgetInheritedSessionIdentity', () => {
  it('drops the session id, agent socket and terminal session, and nothing else', () => {
    const env: NodeJS.ProcessEnv = {
      WALNUT_SESSION_ID: '11111111-2222-3333-4444-555555555555',
      WALNUT_AGENT_SOCKET: '/tmp/x/agent-gateway.sock',
      WALNUT_TERMINAL_SESSION_ID: '11111111-2222-3333-4444-555555555555',
      OPEN_WALNUT_HOME: '/data/walnut',
      PATH: '/usr/bin',
    }
    forgetInheritedSessionIdentity(env)
    expect(env).toEqual({ OPEN_WALNUT_HOME: '/data/walnut', PATH: '/usr/bin' })
  })

  it('a server with a place of its own keeps which task started it; the person\'s own does not', () => {
    const task = { WALNUT_TASK_DIR: '/h/.local/state/open-walnut/tasks/T-1' }
    const own: NodeJS.ProcessEnv = { ...task }, trial: NodeJS.ProcessEnv = { ...task, WALNUT_DAEMON_DIR: '/tmp/x-run' }
    forgetInheritedSessionIdentity(own)
    forgetInheritedSessionIdentity(trial)
    expect(own).toEqual({})
    expect(trial).toEqual({ WALNUT_DAEMON_DIR: '/tmp/x-run', WALNUT_STARTED_BY_TASK: 'T-1' })
    const host: NodeJS.ProcessEnv = { ...task, WALNUT_DAEMON_DIR: '/tmp/open-walnut' }
    forgetInheritedSessionIdentity(host)
    expect(host, 'in the folder of the host\'s own server, as every session names it').toEqual({ WALNUT_DAEMON_DIR: '/tmp/open-walnut' })
    // An ephemeral server's launcher drops the identity first, then makes its child's environment.
    const launcher: NodeJS.ProcessEnv = { ...task }
    forgetInheritedSessionIdentity(launcher, true)
    expect(ephemeralChildEnv(launcher, '/tmp/d', '/tmp/r')).toMatchObject({ WALNUT_DAEMON_DIR: '/tmp/r', WALNUT_STARTED_BY_TASK: 'T-1' })
  })

  it('is a no-op on a clean environment', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' }
    forgetInheritedSessionIdentity(env)
    expect(env).toEqual({ PATH: '/usr/bin' })
  })
})
