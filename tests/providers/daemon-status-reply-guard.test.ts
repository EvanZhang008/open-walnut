/**
 * A daemon's error reply is no answer, never a death (src/providers/daemon-status-reply.ts).
 *
 * 2026-11-08: the Mac's daemon restarted for a deploy; while it shut down it answered every
 * command with `ok: false` ("Daemon is shutting down; retry after reconnecting"). The session
 * runner's liveness tick read that `status` reply as `alive: false`, wrote the live CLI
 * `stopped`, and the next daemon adopted the CLI mid-turn behind that record. A move later
 * trusted the record and left two live sessions on one task.
 *
 * Pinned: the helper's answers; the readers that turn a reply into a death (the runner's
 * transport check, the health monitor's probe, the reconnect sweep) keep what they knew on an
 * error reply; and every file that sends `status` or `getState` is listed with how it treats an
 * error reply, so a new reader fails here until it says.
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-status-reply-guard'))

import { acpWorkerReplyAlive, statusReplyAlive } from '../../src/providers/daemon-status-reply.js'
import { RemoteSessionManager } from '../../src/providers/remote-session-manager.js'

const REPO = path.resolve(__dirname, '../..')
const SHUTTING_DOWN = { ok: false, error: 'internal daemon error handling status: Daemon is shutting down; retry after reconnecting' }

describe('statusReplyAlive', () => {
  it.each([
    ['an error reply', SHUTTING_DOWN, null],
    ['no reply', null, null],
    ['the daemon does not hold the session', { ok: true, exists: false }, false],
    ['held, process gone', { ok: true, exists: true, alive: false }, false],
    ['held, process running', { ok: true, exists: true, alive: true }, true],
  ])('%s', (_name, reply, want) => {
    expect(statusReplyAlive(reply as never)).toBe(want)
  })
})

describe('acpWorkerReplyAlive (an ACP worker, asked by its runtime id)', () => {
  it.each([
    ['the worker answered', { ok: true, result: {} }, true],
    ['the daemon holds no worker of it', { ok: false, errorKind: 'no_worker' }, false],
    ['a worker being adopted', { ok: false, errorKind: 'worker_adopting' }, null],
    ['a worker whose group still runs', { ok: false, errorKind: 'worker_stopping' }, null],
    ['an error reply', SHUTTING_DOWN, null],
    ['no reply', null, null],
  ])('%s', (_name, reply, want) => {
    expect(acpWorkerReplyAlive(reply as never)).toBe(want)
  })
})

describe("the session runner's transport check never reads an error reply as a death", () => {
  function managerAnswering(reply: Record<string, unknown>): RemoteSessionManager {
    const mgr = new RemoteSessionManager('sid-live', '__local__', null)
    const internals = mgr as unknown as { conn: unknown; _sid: string }
    internals.conn = { connected: true, send: async () => reply }
    internals._sid = 'sid-live'
    return mgr
  }
  it('a daemon shutting down: still alive', async () => {
    expect(await managerAnswering(SHUTTING_DOWN).isAlive()).toBe(true)
  })
  it('a daemon that says the process is gone: dead', async () => {
    expect(await managerAnswering({ ok: true, exists: true, alive: false }).isAlive()).toBe(false)
  })
  it('a daemon that says it runs: alive', async () => {
    expect(await managerAnswering({ ok: true, exists: true, alive: true }).isAlive()).toBe(true)
  })
})

// Every file that asks a daemon `status` or `getState`, and how it treats an error reply.
const READERS: Record<string, string> = {
  'src/providers/remote-session-manager.ts': 'isAlive: statusReplyAlive, an error reply reads alive; getState: ok checked, null; the start retry probe: an error reply goes on to the start, which the per-session CLI owner (cli-owner-core.ts) refuses while a CLI of it lives',
  'src/providers/daemon-connection.ts': 'probeDaemonSession and the reconnect sweep: statusReplyAlive, an error reply is null and the record stays; probeDaemonSessionArgs: ok checked, null',
  'src/core/session-reconcile.ts': 'ok checked: null, vetoes nothing',
  'src/core/offline-merge/adopted-state.ts': 'ok checked: null, nothing applied; the look after the drain asks again',
  'src/core/sessions/session-stop.ts': 'worksThere: statusReplyAlive, an error reply is null and the stop of the time away stays pending, looked at again',
  'src/core/session-health-monitor.ts': 'ok checked: no snapshot applied',
  'src/core/human-inbox/item-status.ts': "ok checked: 'unavailable'",
  'src/core/sessions/session-lifecycle.ts': "ok checked: 'no_snapshot', nothing written",
  'src/core/sessions/replaced-session.ts': 'ok checked: no answer (null)',
  'src/core/session-channel/host-boot.ts': 'statusReplyAlive: an error reply is null, which keeps the row this host\'s (the stranded-row sweep gives back only a row whose CLI the runtime says is dead)',
  'src/core/sessions/auto-recover-env.ts': 'ok checked: no evidence (null)',
  'src/core/sessions/start-words-there.ts': 'ok checked: no evidence (null), asked again',
  'src/core/sessions/host-work.ts': 'hostWorkFrom: ok checked, an error reply is null (no answer): the silent-target notice waits, never told on it',
  'src/core/leader/delete-check.ts': 'ok checked: an error reply is no proof that the process is gone, and the delete stays refused',
  'src/core/send-direct-gate.ts': 'directPathShut: only an error reply with errorKind not_owner shuts the direct path; any other error reply, or no answer, leaves it open as far as it knows, and the delivery\'s own precheck decides',
  'src/core/sessions/direct-host-send.ts': 'the phone\'s direct send: an error reply (ok false) sends nothing and is a transport failure the phone retries, never session_dead',
  'src/web/routes/session-lifecycle-v1.ts': 'exists === true checked: an error reply leaves the projection as it is',
  'src/web/routes/session-stream-v1.ts': 'the size of a stream file whose tail was read (transcript-tail-window.ts tailReadOf): ok true, exists true and a size are all checked, so an error reply or no answer says nothing of the session and only makes the page read as cut, never as whole and never as a death',
  'src/providers/service-set-move-checks.ts': 'the service set move\'s quiet check (judge): hostWorkFrom checks ok, so an error reply is null and the session reads busy (the move waits); only ok with exists false is no CLI there',
}

describe('every reader of a daemon status is listed', () => {
  it('a new file sending status or getState says how it treats an error reply', () => {
    const found: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name)) {
          // Code only: a comment naming the command reads nothing.
          const code = fs.readFileSync(p, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
          // Over the daemon link or the companion's bridge alike.
          if (/(\.send|\bbridgeRequest)\(\s*(\w+\s*,\s*)?['"](status|getState)['"]/.test(code)) found.push(path.relative(REPO, p))
        }
      }
    }
    walk(path.join(REPO, 'src'))
    expect(found.sort()).toEqual(Object.keys(READERS).sort())
  })

  it('the readers that turn a reply into a death go through statusReplyAlive', () => {
    const rsm = fs.readFileSync(path.join(REPO, 'src/providers/remote-session-manager.ts'), 'utf8')
    const isAlive = rsm.slice(rsm.indexOf('async isAlive()'), rsm.indexOf('async getState()'))
    expect(isAlive).toContain('statusReplyAlive(result) ?? true')
    const dc = fs.readFileSync(path.join(REPO, 'src/providers/daemon-connection.ts'), 'utf8')
    const probe = dc.slice(dc.indexOf('export async function probeDaemonSession('), dc.indexOf('export async function probeDaemonSessionArgs('))
    expect(probe).toMatch(/statusReplyAlive\(result\)[\s\S]*if \(alive === null\) return null/)
    expect(probe).not.toMatch(/result\.ok && result\.alive/)
    const direct = fs.readFileSync(path.join(REPO, 'src/core/sessions/direct-host-send.ts'), 'utf8')
    expect(direct).toMatch(/if \(status\.ok === false\) \{[\s\S]{0,400}kind: 'transport'/)
    const sweep = dc.slice(dc.indexOf('private async recoverDisconnectedSessions('), dc.indexOf('private async scheduleAutoRecoverIfDead('))
    expect(sweep).toMatch(/if \(statusReplyAlive\(result\) === null\) \{[\s\S]*?continue/)
  })
})
