/**
 * What a host answers itself while the Mac is away (src/providers/away-host-answers-core.ts):
 *   - a command or a copy on a host (HOST_ACTS_OPS): refused with words that say what is true (the
 *     cloud companion never runs them, it waits for the Mac), naming the session's own shell when
 *     the target is the calling host. Given by this host's own Walnut server (local-calls.ts
 *     hostActsRefusal: final, never relayed) and by the daemon's own away answer (offline-host-core.ts);
 *   - a chat card's record (op_card_record): success with `kept: false`.
 * The daemon's wiring of both runs on a real daemon in tests/integration/follower-companion-twins.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { HOST_ACTS_OPS, HOST_ACTS_WHY, awayCardRecordAnswer, hostActsWords, isCardRecordCall, isHostActsOp, targetsSelf } from '../../src/providers/away-host-answers-core.js'
import { awayReply, hostActsRefusal } from '../../src/replica/local-calls.js'
import { SID_A, cleanupJournalDirs, gatewayCall, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

afterEach(() => cleanupJournalDirs())

const relayed = (name: string, args: Record<string, unknown>) => ({ relayId: 5, capability: 'tools.call', callerSid: SID_A, payload: { name, args } })

describe('a command or a copy on a host while the Mac is away', () => {
  it('says it runs only through the Mac and the companion never runs it; nothing ran, and nothing promises a wait', () => {
    const w = hostActsWords('host_exec', { host: 'buildbox', command: 'ls' }, 'devbox')
    expect(w).toBe('Not run: host_exec runs only through your Mac, which is not taking this host\'s calls now; the cloud companion never runs commands or copies files on hosts. Nothing ran. Try again once your Mac answers.')
    expect(w).not.toMatch(/waits|is away/)
    // An op that runs nothing on its own host is never told to use the shell.
    for (const op of ['host_exec_read', 'host_exec_stop', 'host_exec_list', 'host_exec_pinned', 'host_mcp_list', 'host_mcp_tools', 'host_mcp_call', 'host_mcp_result', 'host_copy_result']) {
      expect(hostActsWords(op, { host: 'devbox' }, 'devbox'), op).not.toMatch(/own shell/)
    }
    // A selector names no host this side can tell.
    expect(hostActsWords('host_exec', { host: '@ios', command: 'ls' }, 'devbox')).not.toMatch(/own shell/)
    expect(hostActsWords('host_http', { host: 'devbox' }, 'devbox')).toContain('devbox is the host you run on: run it in your session\'s own shell (Bash) instead. Otherwise try again')
  })

  it('names the session\'s own shell when the target is the calling host, and says "if" when it cannot tell', () => {
    expect(hostActsWords('host_exec', { host: 'DevBox', command: 'ls' }, 'devbox')).toContain('DevBox is the host you run on: run it in your session\'s own shell (Bash) instead.')
    expect(hostActsWords('host_exec', { host: 'devbox', command: 'ls' }, null)).toContain('If devbox is the host you run on, run it in your session\'s own shell (Bash) instead.')
    // A copy with no host named on either end copies on the caller's own host.
    expect(hostActsWords('host_copy', { from: '/a', to: '/b' }, null)).toContain('Both ends are the host you run on: copy the file in your session\'s own shell (cp).')
    expect(hostActsWords('host_copy', { from: '/a', to: '/b', to_host: 'devbox' }, 'devbox')).toContain('Both ends are the host you run on')
    expect(hostActsWords('host_copy', { from: '/a', to: '/b', to_host: '__local__' }, 'devbox')).not.toMatch(/own shell/)
    expect(targetsSelf('host_copy', { to_host: '__local__' }, null)).toBeNull()
    expect(targetsSelf('host_mcp_list', { host: 'devbox' }, 'devbox')).toBe(true)
    expect(targetsSelf('host_exec_read', {}, 'devbox')).toBeNull()
  })

  it('this host\'s own Walnut server refuses each of them before it runs, final, with its why', () => {
    for (const op of HOST_ACTS_OPS) {
      const r = hostActsRefusal(relayed(op, { host: 'devbox' }), 'devbox')
      expect(r, op).toMatchObject({ relayId: 5, errorCode: 'needs_leader', detail: { why: HOST_ACTS_WHY, final: true } })
      expect(String(r!.error), op).toContain('never runs commands or copies files on hosts')
      // awayReply keeps it final: the daemon's answer to the caller, never a hand-back.
      expect(awayReply(r!)).toMatchObject({ detail: { final: true } })
    }
    expect(hostActsRefusal(relayed('host_exec', { host: 'devbox', command: 'ls' }), 'devbox')!.error).toContain('devbox is the host you run on')
    // Any other op, or another capability: runs as before.
    for (const op of ['host_list', 'host_get', 'host_load', 'task_get', 'host_daemon_update']) expect(hostActsRefusal(relayed(op, {}), 'devbox'), op).toBeNull()
    expect(hostActsRefusal({ relayId: 5, capability: 'tools.list', callerSid: SID_A, payload: { name: 'host_exec' } }, 'devbox')).toBeNull()
  })

  it('the daemon\'s own away answer (a host with no Walnut server of its own) gives the same words, with this host\'s name; still hub_unreachable so a call may wait for the Mac', async () => {
    const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-19T10:00:00Z') })
    h.host.configure(jslice())
    const self = h.host.hostOf(jslice().home)
    expect(self).toBeTruthy()
    const r = await gatewayCall(h.host, SID_A, 'host_exec', { host: self, command: 'ls' })
    expect(r).toMatchObject({ ok: false, error: { code: 'hub_unreachable' } })
    expect((r as { error: { message: string } }).error.message).toBe(hostActsWords('host_exec', { host: self, command: 'ls' }, self))
    expect((r as { error: { message: string } }).error.message).toContain('is the host you run on')
    const other = await gatewayCall(h.host, SID_A, 'host_load', {})
    expect((other as { error: { message: string } }).error.message).toMatch(/needs the Walnut server/)
  })

  it('isHostActsOp names exactly that list', () => {
    for (const op of HOST_ACTS_OPS) expect(isHostActsOp(op)).toBe(true)
    for (const op of ['host_list', 'host_load', 'host_daemon_update', '', undefined, 42]) expect(isHostActsOp(op)).toBe(false)
  })
})

describe('a chat card\'s record while the Mac is away', () => {
  it('is answered with success and nothing kept', () => {
    expect(isCardRecordCall('tools.call', { name: 'op_card_record', args: {} })).toBe(true)
    expect(isCardRecordCall('tools.list', { name: 'op_card_record' })).toBe(false)
    expect(isCardRecordCall('tools.call', { name: 'task_send' })).toBe(false)
    expect(awayCardRecordAnswer()).toMatchObject({ ok: true, result: { kept: false } })
  })
})
