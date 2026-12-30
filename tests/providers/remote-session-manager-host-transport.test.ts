/** Existing sessions resolve the host alias again after a transport change, never stale SSH. */
import { afterEach, describe, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ link: vi.fn(), pooled: vi.fn() }))
vi.mock('../../src/core/hosts/link.js', () => ({ link: state.link }))
vi.mock('../../src/providers/daemon-connection.js', async (orig) => ({ ...(await orig<object>()), getConnectedDaemonConnection: state.pooled }))
import { RemoteSessionManager } from '../../src/providers/remote-session-manager.js'
afterEach(() => vi.resetAllMocks())

describe('a running session follows its host transport', () => {
  it('uses the current joined link on every reconnect instead of the constructor SSH target', async () => {
    const mgr = new RemoteSessionManager('sid-host-move', 'devbox', { hostname: 'old.example.test', user: 'runner' })
    const oldLink = { connected: true, kind: 'ssh' }
    const joinedLink = { connected: true, kind: 'net' }
    state.link.mockResolvedValueOnce(oldLink).mockResolvedValueOnce(joinedLink)
    const connect = (mgr as unknown as { ensureConnected(): Promise<unknown> }).ensureConnected.bind(mgr)
    await expect(connect()).resolves.toBe(oldLink)
    await expect(connect()).resolves.toBe(joinedLink)
    expect(state.link.mock.calls).toEqual([['devbox', { waitOutSwap: false }], ['devbox', { waitOutSwap: false }]])
  })

  it('does not fall back to the captured SSH target if the current link is unavailable', async () => {
    const mgr = new RemoteSessionManager('sid-host-down', 'devbox', { hostname: 'old.example.test' })
    state.link.mockRejectedValue(new Error('host network unavailable'))
    await expect((mgr as unknown as { ensureConnected(): Promise<unknown> }).ensureConnected()).rejects.toThrow('host network unavailable')
    expect(state.link).toHaveBeenCalledOnce()
  })

  it('a line for a session whose host was turned off and on again goes over the new link, not the ended one', async () => {
    const conn = (connected: boolean) => {
      const c = { connected, listeners: 0, send: vi.fn(async () => ({ ok: false, reason: 'session_dead' })), hasCapability: () => false, onEvent: () => { c.listeners++; return () => { c.listeners-- } } }
      return c
    }
    const mgr = new RemoteSessionManager('sid-woken', 'pod-a', { hostname: 'pod-a.example.test' })
    const inside = mgr as unknown as { conn: unknown; _sid: string; ensureConnected(): Promise<unknown>; rebindEventListener(): void }
    const ended = conn(true), now = conn(true)
    state.link.mockResolvedValueOnce(ended)
    await inside.ensureConnected()
    inside.rebindEventListener(); inside._sid = 'sid-woken'; (inside as unknown as { _onOutput: unknown })._onOutput = () => {}
    ended.connected = false
    // Not back yet: the line is held, and nothing is dialled for it.
    state.pooled.mockReturnValue(null)
    await expect(mgr.writeMessage('hello')).rejects.toThrow(/Not sent yet/)
    state.pooled.mockReturnValue(now)
    // The host says the session is not running: false is what starts it again.
    await expect(mgr.writeMessage('hello')).resolves.toBe(false)
    expect(now.send).toHaveBeenCalledWith('send', expect.objectContaining({ sid: 'sid-woken' }))
    expect(ended.send).not.toHaveBeenCalled()
    expect([ended.listeners, now.listeners]).toEqual([0, 1])
    expect(state.link).toHaveBeenCalledOnce()
  })
})
