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
import { HOST_ACTS_OPS, HOST_ACTS_ROUTES, HOST_ACTS_WHY, awayCardRecordAnswer, hostActsOf, hostActsWords, isCardRecordCall, isHostActsOp, targetsSelf } from '../../src/providers/away-host-answers-core.js'
import { getOp } from '../../src/ops/index.js'
import { awayReply, hostActsRefusal } from '../../src/replica/local-calls.js'
import { SID_A, cleanupJournalDirs, gatewayCall, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

afterEach(() => cleanupJournalDirs())

const relayed = (name: string, args: Record<string, unknown>) => ({ relayId: 5, capability: 'tools.call', callerSid: SID_A, payload: { name, args } })

describe('a command or a copy on a host while the Mac is away', () => {
  it('says it runs only through the Mac; nothing ran, and nothing promises a wait', () => {
    const w = hostActsWords('host_exec', { host: 'buildbox', command: 'ls' }, 'devbox')
    expect(w).toBe('Not run: host_exec runs only through your Mac, which is not answering this host now (a cloud companion that leads meanwhile never runs commands or copies files on hosts). Nothing ran. Try again once your Mac answers.')
    expect(w).not.toMatch(/waits/)
    // An op that runs nothing on its own host is never told to use the shell.
    for (const op of ['host_exec_read', 'host_exec_stop', 'host_exec_list', 'host_exec_pinned', 'host_mcp_list', 'host_mcp_tools', 'host_mcp_call', 'host_mcp_result', 'host_copy_result']) {
      expect(hostActsWords(op, { host: 'devbox' }, 'devbox'), op).not.toMatch(/own shell/)
    }
    // A selector names no host this side can tell.
    expect(hostActsWords('host_exec', { host: '@ios', command: 'ls' }, 'devbox')).not.toMatch(/own shell/)
    expect(hostActsWords('host_http', { host: 'devbox' }, 'devbox')).toContain('devbox is the host you run on: run it in your session\'s own shell (Bash) instead. Otherwise try again')
  })

  it('names the cloud companion as leading only when one does (2026-12 review: a user with none read of one)', () => {
    const leads = hostActsWords('host_exec', { host: 'buildbox' }, 'devbox', true)
    expect(leads).toContain('your Mac, which is away; the cloud companion that leads meanwhile never runs commands or copies files on hosts. Nothing ran.')
    const none = hostActsWords('host_exec', { host: 'buildbox' }, 'devbox', false)
    expect(none).toBe('Not run: host_exec runs only through your Mac, which is not answering this host now. Nothing ran. Try again once your Mac answers.')
    expect(none).not.toMatch(/companion/)
    // The shell hint is the same whoever leads.
    for (const l of [true, false, null]) expect(hostActsWords('host_exec', { host: 'devbox' }, 'devbox', l)).toContain('devbox is the host you run on')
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
      // Its host's name rides along, so the daemon can say the words again with who leads.
      expect(r!.detail, op).toMatchObject({ host: 'devbox' })
      // awayReply keeps it final: the daemon's answer to the caller, never a hand-back.
      expect(awayReply(r!)).toMatchObject({ detail: { final: true } })
    }
    expect(hostActsRefusal(relayed('host_exec', { host: 'devbox', command: 'ls' }), 'devbox')!.error).toContain('devbox is the host you run on')
    // Any other op, or another capability: runs as before.
    for (const op of ['host_list', 'host_get', 'host_load', 'task_get', 'host_daemon_update']) expect(hostActsRefusal(relayed(op, {}), 'devbox'), op).toBeNull()
    expect(hostActsRefusal({ relayId: 5, capability: 'tools.list', callerSid: SID_A, payload: { name: 'host_exec' } }, 'devbox')).toBeNull()
  })

  it('the daemon\'s own away answer takes an api call to one of their routes too', async () => {
    const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-19T10:00:00Z') })
    h.host.configure(jslice())
    const self = h.host.hostOf(jslice().home)
    const r = await gatewayCall(h.host, SID_A, 'api', { method: 'POST', path: `/api/v1/hosts/${self}/exec`, body: { command: 'ls' } })
    expect(r).toMatchObject({ ok: false, error: { code: 'hub_unreachable' } })
    expect((r as { error: { message: string } }).error.message).toBe(hostActsWords('host_exec', { command: 'ls', host: self }, self))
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

  it('an api call to one of their routes is the same call: refused here, its arguments read from the path and body', () => {
    // 2026-12 review: `api {POST /api/v1/hosts/x/exec}` was still relayed to the companion.
    const api = (method: string, path: string, body?: Record<string, unknown>) => ({ name: 'api', args: { method, path, ...(body ? { body } : {}) } })
    expect(hostActsOf(api('POST', '/api/v1/hosts/devbox/exec', { command: 'ls' }))).toEqual({ op: 'host_exec', args: { command: 'ls', host: 'devbox' } })
    expect(hostActsOf(api('GET', '/api/v1/hosts/devbox/exec'))).toMatchObject({ op: 'host_exec_list' })
    expect(hostActsOf(api('get', '/API/V1/Hosts/devbox/exec/job-1/?wait=5'))).toMatchObject({ op: 'host_exec_read', args: { host: 'devbox', job_id: 'job-1' } })
    expect(hostActsOf(api('POST', '/api/v1/host-copy', { from: '/a', to: '/b' }))).toMatchObject({ op: 'host_copy', args: { from: '/a', to: '/b' } })
    expect(hostActsOf(api('POST', '/api/v1/hosts/my%20box/http'))).toMatchObject({ op: 'host_http', args: { host: 'my box' } })
    // Other routes, other methods, the named op itself, and nothing at all.
    for (const p of [api('GET', '/api/v1/hosts/devbox'), api('POST', '/api/v1/hosts/devbox/daemon-update'), api('GET', '/api/v1/host-exec/grants'), api('DELETE', '/api/v1/hosts/devbox/exec'), api('POST', '/api/hosts/devbox/exec'), { name: 'task_get', args: {} }, null, 'x']) {
      expect(hostActsOf(p), JSON.stringify(p)).toBeNull()
    }
    expect(hostActsOf({ name: 'host_exec', args: { host: 'devbox' } })).toEqual({ op: 'host_exec', args: { host: 'devbox' } })
    // This host's own Walnut server refuses it at once, with the op's own words.
    const r = hostActsRefusal(relayed('api', { method: 'POST', path: '/api/v1/hosts/devbox/exec', body: { command: 'ls' } }), 'devbox')
    expect(r).toMatchObject({ errorCode: 'needs_leader', detail: { why: HOST_ACTS_WHY, final: true } })
    expect(String(r!.error)).toContain('Not run: host_exec')
    expect(String(r!.error)).toContain('devbox is the host you run on')
  })

  it('HOST_ACTS_ROUTES is exactly the route each HOST_ACTS_OPS op binds, so an api call to any of them is caught', () => {
    const binds = HOST_ACTS_OPS.map((op) => {
      const bind = (getOp(op) as { bind?: { method: string; path: string } } | undefined)?.bind
      expect(bind, `${op} binds a route`).toBeTruthy()
      return [op, bind!.method, bind!.path] as const
    })
    expect([...HOST_ACTS_ROUTES].map((r) => [...r]).sort()).toEqual(binds.map((b) => [...b]).sort())
    // And each is matched by an api call to it, made concrete.
    for (const [op, method, path] of binds) {
      const concrete = `/api/v1${path.replace(/:([a-z_]+)/g, (_m, k: string) => `x-${k}`)}`
      expect(hostActsOf({ name: 'api', args: { method, path: concrete } })?.op, `${method} ${concrete}`).toBe(op)
    }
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
