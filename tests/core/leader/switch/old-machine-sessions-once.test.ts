/**
 * The old leader's own daemon's sessions, after a switch between machines, are judged by exactly one
 * side, whichever way the new leader reaches them (docs/reference/leader-switch.md, "The old machine
 * as a host"). The switch re-keys them to the old machine's host key (session-hosts.ts) and, with this
 * change, the old machine's host service runs its session side and dials the new leader's door. So
 * two sides could reach one session: the new leader, which runs a leader-judged row on its host's
 * daemon (its daemon link), and the old machine's service, which runs its own host-judged rows. The
 * rule both ask (judge-of.ts judgeOfRecord / judgedHereRecords, session-row-owner.ts rowOwnedHere) is
 * keyed by `judge: 'host'` on the row, never by its host key alone, so on the real rows the switch
 * leaves:
 *
 *   daemon link   every re-keyed row is the new leader's (judged here), none the old machine's service's:
 *                 its boot attach takes none of them, though its runtime lists their CLIs alive
 *   door          the new leader reaches that service only by call frames; a resume it hands it is
 *                 refused while the session's CLI runs in the host's runtime, or the runtime does not
 *                 answer (host-boot.ts resumeNotAtRest); one taken at rest is host-judged from then on,
 *                 the leader's no longer: still one side
 *
 * A row of the old leader with no host and a stale `judge: 'host'` in its payload (the leader's,
 * whatever its payload says) reads as the old machine's own once re-keyed: still exactly one side
 * (the old machine's service), never both. The CLI itself is one per session id on a host whichever
 * daemon asks (cli-owner-core.ts, its own tests).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-old-machine-once'))

import Database from '../../../../src/lib/sqlite.js'
import { moveSessionHosts } from '../../../../src/core/leader/switch/session-hosts.js'
import { _resetServerRoleForTesting } from '../../../../src/core/server-role.js'
import { judgeOfRecord, judgedHereRecords } from '../../../../src/core/sessions/judge-of.js'
import { rowOwnedHere } from '../../../../src/core/sessions/session-row-owner.js'
import { startOwnAttach } from '../../../../src/core/session-channel/host-judged-lines.js'
import type { SessionRecord } from '../../../../src/core/types.js'

const OLD = 'mac'
const NEW = 'devbox'
type Row = Pick<SessionRecord, 'claudeSessionId' | 'judge' | 'host'> & { process_status?: string }

const ENV_KEYS = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY', 'WALNUT_HOST_RUNS_SESSIONS'] as const
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
let root = ''

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'old-machine-once-')) })
afterEach(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  _resetServerRoleForTesting()
  fs.rmSync(root, { recursive: true, force: true })
})

/** As the new leader (no host key), or as the old machine's host service (its replica, host key OLD). */
function asLeader(): void {
  for (const k of ENV_KEYS) delete process.env[k]
  _resetServerRoleForTesting()
}
function asOldMachineService(): void {
  for (const k of ENV_KEYS) delete process.env[k]
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_PLACEMENT = 'host'
  process.env.WALNUT_HOST_KEY = OLD
  _resetServerRoleForTesting()
}

/** The promoted home's store as the switch leaves it: the old leader's rows, then the re-key. */
function rekeyedRows(): Row[] {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const db = new Database(path.join(home, 'sessions.sqlite'))
  db.exec('CREATE TABLE sessions (claude_session_id TEXT PRIMARY KEY, host TEXT, payload TEXT)')
  const put = db.prepare('INSERT INTO sessions VALUES (?, ?, ?)')
  // The old leader's own daemon's sessions: one whose CLI still runs there, one at rest, every spelling of "no host".
  put.run('live-on-old', null, JSON.stringify({ process_status: 'running' }))
  put.run('rest-on-old', '__local__', JSON.stringify({ process_status: 'stopped' }))
  put.run('empty-host', '', '{}')
  put.run('stale-judge', null, JSON.stringify({ judge: 'host' }))
  // A session the new machine's service already judged as the old leader's host: its own, untouched.
  put.run('judged-on-new', NEW, JSON.stringify({ judge: 'host' }))
  db.close()
  expect(moveSessionHosts(home, 'sw-1', { oldMachine: OLD, newMachine: NEW })).toMatchObject({ toOldMachine: 4, alreadyDone: false })
  const read = new Database(path.join(home, 'sessions.sqlite'), { readonly: true })
  try {
    return (read.prepare('SELECT claude_session_id AS sid, host, payload FROM sessions ORDER BY sid').all() as Array<{ sid: string; host: string | null; payload: string | null }>)
      .map((r) => ({ claudeSessionId: r.sid, host: r.host ?? undefined, ...(JSON.parse(r.payload ?? '{}') as Partial<Row>) }))
  } finally { read.close() }
}

/** Which side judges each row: the new leader's ('leader') or the old machine's service's ('old'), counted. */
function judges(rows: Row[]): Record<string, string[]> {
  asLeader()
  const leader = new Set(judgedHereRecords(rows).map((r) => r.claudeSessionId))
  // The leader's own rule for a record, the same as its boot scan's.
  for (const r of rows) expect(judgeOfRecord(r) === 'here').toBe(leader.has(r.claudeSessionId))
  asOldMachineService()
  const old = new Set(judgedHereRecords(rows).map((r) => r.claudeSessionId))
  const out: Record<string, string[]> = {}
  for (const r of rows) out[r.claudeSessionId] = [...(leader.has(r.claudeSessionId) ? ['leader'] : []), ...(old.has(r.claudeSessionId) ? ['old'] : [])]
  return out
}

describe('the old machine\'s sessions after a switch are judged by one side only', () => {
  it('over the daemon link: every re-keyed leader row is the new leader\'s, none the old machine\'s service\'s', async () => {
    const rows = rekeyedRows()
    expect(rows.filter((r) => r.host === OLD).map((r) => r.claudeSessionId).sort()).toEqual(['empty-host', 'live-on-old', 'rest-on-old', 'stale-judge'])
    const who = judges(rows)
    // Each row the switch re-keyed to the old machine: one side exactly.
    for (const r of rows.filter((x) => x.host === OLD)) expect(who[r.claudeSessionId], r.claudeSessionId).toHaveLength(1)
    expect(who).toEqual({
      'empty-host': ['leader'], 'live-on-old': ['leader'], 'rest-on-old': ['leader'],
      // The stale mark: the old machine's own now, and so the new leader's no longer.
      'stale-judge': ['old'],
      // Another host's own row: neither of these two judges it.
      'judged-on-new': [],
    })
    // The old machine's service's boot attach (host-boot.ts installOwnAttach) reads its own rows as
    // host-boot.ts ownRows does, and its runtime lists every one of their CLIs alive: it takes only its own.
    asOldMachineService()
    const attached: string[] = []
    const boot = startOwnAttach({
      ownRows: async () => rows.filter((r) => rowOwnedHere(r, OLD)).map((r) => ({ ...r, process_status: 'running' }) as never),
      holds: () => false, isAcp: () => false,
      liveSids: async () => new Set(rows.map((r) => r.claudeSessionId)),
      liveCli: async () => ({ pid: 4242 }),
      attach: async (sid) => { attached.push(sid); return true },
      passesMs: [0],
    })
    await boot.done
    boot.stop()
    expect(attached).toEqual(['stale-judge'])
  })

  it('over the door: a resume handed to the old machine\'s service is refused while the CLI runs there; one taken at rest moves to it, never to both', async () => {
    const rows = rekeyedRows()
    const { resumeNotAtRest } = await import('../../../../src/core/session-channel/host-boot.js')
    const runtime = (alive: boolean | null) => ({ send: async () => (alive === null ? new Promise(() => {}) : { ok: true, exists: alive, alive }) })
    const live = rows.find((r) => r.claudeSessionId === 'live-on-old')!
    const rest = rows.find((r) => r.claudeSessionId === 'rest-on-old')!
    asOldMachineService()
    // Its CLI still runs in the old machine's runtime (the new leader drives it over the daemon link): refused.
    expect(await resumeNotAtRest(live.claudeSessionId, live as never, { holds: () => false, rowOf: async () => null, runtime: runtime(true) })).toMatch(/its CLI runs/)
    // The runtime does not answer in time: no word is no rest, refused.
    expect(await resumeNotAtRest(rest.claudeSessionId, rest as never, { holds: () => false, rowOf: async () => null, runtime: runtime(null) })).toMatch(/did not say/)
    // The service's runner holds something of it: refused, whatever the runtime says.
    expect(await resumeNotAtRest(rest.claudeSessionId, rest as never, { holds: () => true, rowOf: async () => null, runtime: runtime(false) })).toMatch(/runner/)
    // At rest: taken. Its row is the old machine's own from then on, and so not the leader's.
    expect(await resumeNotAtRest(rest.claudeSessionId, rest as never, { holds: () => false, rowOf: async () => null, runtime: runtime(false) })).toBeNull()
    const taken = rows.map((r) => (r.claudeSessionId === rest.claudeSessionId ? { ...r, judge: 'host' as const, host: OLD } : r))
    const who = judges(taken)
    for (const r of taken.filter((x) => x.host === OLD)) expect(who[r.claudeSessionId], r.claudeSessionId).toHaveLength(1)
    expect(who['rest-on-old']).toEqual(['old'])
    expect(who['live-on-old']).toEqual(['leader'])
  }, 20_000)
})
