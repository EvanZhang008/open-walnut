/**
 * Ratchet for the class "a door by which a session closes its OWN task while the leader is away
 * without the leader's close gate" (2026-12-08: a session's task_complete with a result reached the
 * cloud companion while the Mac slept and completed the task at once, on data with no ships and no
 * watches; nothing checked it when the Mac came back). Every such close is held whole on its host
 * (offline-host-core.ts holdOwnClose) and run by the leader as that session once it is back
 * (offline-merge/held-close.ts), so sessions/owed-to-user.ts admitSessionClose runs on it as online.
 *
 *   rule     the host, the companion and the leader read which task a call closes by one rule
 *            (ops/close-call.ts, read as the op executor reads a call: tests/ops/close-call.test.ts)
 *   ops      every write op that can close a task (its route is a close route, its arguments take a
 *            close, or its handler calls a close route) is in that rule's CLOSE_OPS, its own-close
 *            sample is held by the real holdOwnClose, and the leader replays the op it is held as
 *            (HELD_CLOSE_OPS); an op that only looks like one names why it is not (NOT_A_CLOSE)
 *   routes   every close route of the server, reached through the `api` op, is held by the daemon
 *            (close-call.ts apiClose), in any letter case, or named in REFUSED_WHILE_AWAY with the facts that refuse it
 *   doors    each door a session's call can reach while away meets the hold first:
 *              the daemon gateway (daemon-standalone.ts sendGatewayRequest), before its own server
 *                (the follower: followerGateway.handOff), the cloud companion (forwardToBackup) and
 *                its own away answer (offlineHost.handle)
 *              the daemon's own away answer (offline-host-core.ts handle), before the queued write
 *              the daemon's hold of a call a door refused (holdWrite: the kept-local refusal, the
 *                companion's unreachable)
 *              the companion (backup-gateway.ts answer), before it runs an op, for a host that
 *                says it holds them (an older daemon does not: today's path)
 *            a new door (another handOff, forward or executeOp before the hold) fails here
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { getOp, listOps, parseOpArgs } from '../../src/ops/index.js'
import { HELD_CLOSE_OPS } from '../../src/core/offline-merge/held-close.js'
import { LEADER_OPS } from '../../src/core/leader/backup-gateway.js'
import { CLOSE_OPS } from '../../src/ops/close-call.js'
import { AWAY_WRITE_PATTERNS } from '../../src/replica/away-writes.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { JHOME, SID_A, TASK_A, TASK_B, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')

afterEach(() => cleanupJournalDirs())

/** The close ops of the one rule the host, the companion and the leader read a call by (ops/close-call.ts). */
const daemonCloseOps = (): string[] => [...CLOSE_OPS]

/** A task route that can close one (a method and an Express path, mounted or as an op binds it). */
const CLOSE_ROUTE = /^(?:POST \S*\/tasks\/:id\/(?:complete|toggle-complete)|PATCH \S*\/tasks\/:id|POST \S*\/tasks\/batch\/phase)$/
/** Arguments that may close a task, as each kind of close op takes them (`status` too: an op that takes it may be one). */
const CLOSING_ARGS: ReadonlyArray<Record<string, unknown>> = [
  { id: TASK_A, phase: 'COMPLETE' }, { id: TASK_A, status: 'done' }, { updates: [{ id: TASK_A, phase: 'COMPLETE' }] },
]

/** The text of op `name`'s definition in src/ops/ (from its defineOp to the next one). */
function opSource(name: string): string {
  for (const file of fs.readdirSync(path.join(ROOT, 'src/ops')).filter((f) => f.endsWith('.ts'))) {
    const src = read(`src/ops/${file}`)
    for (const block of src.split(/\bdefineOp\(\{/).slice(1)) {
      if (new RegExp(`^\\s*name: '${name}',`).test(block)) return block
    }
  }
  return ''
}

/** Why op `name` can close a task, or null. */
function closeCapable(name: string): string | null {
  const op = getOp(name)
  if (!op || op.tags?.readonly === true) return null
  const bind = (op as { bind?: { method?: string; path?: string } }).bind
  if (bind?.method && bind.path && CLOSE_ROUTE.test(`${bind.method} ${bind.path}`)) return `its route ${bind.method} ${bind.path} closes`
  for (const a of CLOSING_ARGS) if (parseOpArgs(op, a).ok) return `it takes ${JSON.stringify(a)}`
  if (/\/complete\b|toggle-complete|batch\/phase/.test(opSource(name))) return 'its handler calls a close route'
  return null
}

/** Ops that look like a close here and are not one, each with why. Only shrinks with reason. */
const NOT_A_CLOSE: Readonly<Record<string, string>> = {
  board_project_set: 'its `status` is a Board project\'s (id names the project, "done" its state), never a task\'s phase',
}

/** Each close op's own-close sample, and the op it is held as on the host (a bulk row as its single op). */
const OWN_CLOSE_SAMPLES: Readonly<Record<string, { args: Record<string, unknown>; heldAs: string }>> = {
  task_complete: { args: { id: TASK_A, result: 'Shipped' }, heldAs: 'task_complete' },
  task_update: { args: { id: TASK_A, phase: 'COMPLETE' }, heldAs: 'task_update' },
  task_complete_bulk: { args: { ids: [TASK_B, TASK_A] }, heldAs: 'task_complete' },
  task_update_bulk: { args: { updates: [{ id: TASK_B, title: 'x' }, { id: TASK_A, phase: 'COMPLETE' }] }, heldAs: 'task_update' },
}

function host() {
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-08T03:10:00Z') }, { drains: [...MAC_DRAINS] })
  h.host.configure(jslice())
  return h
}
const heldOps = (h: ReturnType<typeof host>) => (h.journal.records(JHOME) as unknown as Array<Record<string, any>>).filter((r) => r.kind === 'op' && r.held === true)

describe('every op by which a session can close its own task is held for the leader while it is away', () => {
  const writes = listOps({ includeDeprecated: true }).map((o) => o.name)
  const capable = Object.fromEntries(writes.map((n) => [n, closeCapable(n)]).filter(([, why]) => why)) as Record<string, string>

  it('the close-capable ops are the daemon\'s CLOSE_OPS (with `api`, the route door), or say why they are no close', () => {
    expect(Object.keys(capable).length, 'the detector finds nothing: it no longer reads the registry').toBeGreaterThan(0)
    const unlisted = Object.keys(capable).filter((n) => !daemonCloseOps().includes(n) && !(n in NOT_A_CLOSE))
    expect(unlisted.map((n) => `${n}: ${capable[n]}`), 'an op that can close a task is not held while away: add it to ops/close-call.ts CLOSE_OPS (and closesOfCall) or to NOT_A_CLOSE with why').toEqual([])
    expect(daemonCloseOps().filter((n) => n !== 'api' && !(n in capable)), 'a CLOSE_OPS entry the detector no longer sees as a close').toEqual([])
    for (const n of Object.keys(NOT_A_CLOSE)) expect(capable[n], `${n} is in NOT_A_CLOSE but no longer looks like a close`).toBeTruthy()
  })

  it('each one\'s own-close sample is held by the real holdOwnClose as one held op naming the task', () => {
    for (const name of daemonCloseOps().filter((n) => n !== 'api')) {
      const sample = OWN_CLOSE_SAMPLES[name]
      expect(sample, `${name}: give it an own-close sample here`).toBeTruthy()
      const h = host()
      const own = h.host.holdOwnClose(JHOME, SID_A, 'tools.call', { name, args: JSON.parse(JSON.stringify(sample!.args)), callId: `oc-heldratchet_${name}` })
      expect(own, name).toMatchObject({ taskId: TASK_A, held: { ok: true, result: { held: true, closes: TASK_A } } })
      expect(heldOps(h).map((r) => [r.op, r.closes]), name).toEqual([[sample!.heldAs, TASK_A]])
      cleanupJournalDirs()
    }
  })

  it('the leader replays every op a close is held as (HELD_CLOSE_OPS: the single ops and `api`, never a bulk)', () => {
    const heldAs = [...new Set([...Object.values(OWN_CLOSE_SAMPLES).map((s) => s.heldAs), 'api'])].sort()
    expect([...HELD_CLOSE_OPS].sort()).toEqual(heldAs)
    expect(daemonCloseOps().filter((n) => !n.endsWith('_bulk')).sort()).toEqual(heldAs)
  })

  it('every close op the companion runs is read by the shared rule, each refused for a host that holds them (backup-gateway.ts)', () => {
    const companionCloses = LEADER_OPS.filter((n) => n in capable)
    expect(companionCloses.length).toBeGreaterThan(0)
    expect(companionCloses.filter((n) => !daemonCloseOps().includes(n)), 'the companion runs a close op the shared rule does not read').toEqual([])
    // The companion runs no `api` call: a close route reaches it never.
    expect((LEADER_OPS as readonly string[]).includes('api')).toBe(false)
  })

  it('the host, the companion and the leader read a close by the one rule (ops/close-call.ts), none by a list of its own', () => {
    for (const file of ['src/providers/offline-host-core.ts', 'src/core/leader/backup-gateway.ts', 'src/core/offline-merge/held-close.ts']) {
      const src = read(file)
      expect(src, `${file}: reads closes through ops/close-call.ts`).toMatch(/import \{[^}]*\bclosesOfCall\b[^}]*\} from '(?:\.\.\/)+ops\/close-call\.js'/)
      // A list of op names written out (a derived one, held-close.ts HELD_CLOSE_OPS, reads the shared list).
      expect(src, `${file}: a close list of its own`).not.toMatch(/const \w*CLOSE_OPS\b[^=\n]*=\s*(?:new Set\()?\[\s*'/)
    }
  })
})

/** Where each router is mounted, read from web/server.ts (`app.use('<prefix>', <router>)`). */
function mounts(): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const m of read('src/web/server.ts').matchAll(/app\.use\('([^']+)',\s*(\w+Router)\)/g)) out.set(m[2]!, [...(out.get(m[2]!) ?? []), m[1]!])
  return out
}
/** Close routes a session's `api` call cannot close while away, each with why (checked below). */
const REFUSED_WHILE_AWAY: Readonly<Record<string, string>> = {
  'POST /api/tasks/batch/phase': 'no away write row (away-writes.ts) and no away answer: the host refuses it, needs_leader',
  'POST /api/v1/tasks/batch/phase': 'no away write row (away-writes.ts) and no away answer: the host refuses it, needs_leader',
}

describe('every close route of the server, reached through `api`, is held or refused while away', () => {
  const routes: Array<{ method: string; route: string }> = []
  const unmounted: string[] = []
  const mountedAt = mounts()
  for (const file of fs.readdirSync(path.join(ROOT, 'src/web/routes')).filter((f) => f.endsWith('.ts'))) {
    for (const m of read(`src/web/routes/${file}`).matchAll(/\b(\w+Router)\.(post|patch)\('([^']+)'/g)) {
      const method = m[2]!.toUpperCase()
      const prefixes = mountedAt.get(m[1]!)
      if (!prefixes) { if (CLOSE_ROUTE.test(`${method} ${m[3]}`)) unmounted.push(`${file}: ${m[1]} ${method} ${m[3]}`); continue }
      for (const prefix of prefixes) if (CLOSE_ROUTE.test(`${method} ${prefix}${m[3]}`)) routes.push({ method, route: `${prefix}${m[3]}` })
    }
  }

  it('finds the close routes, each under the prefix the server mounts it at', () => {
    expect(routes.map((r) => `${r.method} ${r.route}`)).toEqual(expect.arrayContaining(['POST /api/v1/tasks/:id/complete', 'PATCH /api/tasks/:id', 'POST /api/tasks/:id/toggle-complete']))
    expect(unmounted, 'a close route on a router the server does not mount by app.use here: teach mounts() where it is').toEqual([])
  })

  it('each own-task close route is held whole by the daemon, or refused while away for the reasons named', () => {
    for (const { method, route } of routes) {
      const key = `${method} ${route}`
      if (key in REFUSED_WHILE_AWAY) {
        expect(AWAY_WRITE_PATTERNS.some((p) => p.method === method && p.pattern === route), `${key} gained an away write row`).toBe(false)
        const h = host()
        expect(h.host.holdOwnClose(JHOME, SID_A, 'tools.call', { name: 'api', args: { method, path: route, body: { ids: [TASK_A], phase: 'COMPLETE' } } }), key).toBeNull()
        cleanupJournalDirs()
        continue
      }
      const h = host()
      const p = route.replace(':id', TASK_A)
      const body = method === 'PATCH' ? { phase: 'COMPLETE' } : { result: 'Shipped' }
      const own = h.host.holdOwnClose(JHOME, SID_A, 'tools.call', { name: 'api', args: { method, path: p, body } })
      expect(own, `${key}: a session's own close through it is not held (ops/close-call.ts apiClose)`).toMatchObject({ taskId: TASK_A, held: { ok: true, result: { held: true, op: 'api' } } })
      cleanupJournalDirs()
      // The server's routers take a path in any letter case: so is it held.
      const shouted = host()
      const loud = p.replace(/\/tasks\//, '/TASKS/').replace(/\/(complete|toggle-complete)$/, (_m, w: string) => `/${w.charAt(0).toUpperCase()}${w.slice(1)}`)
      expect(shouted.host.holdOwnClose(JHOME, SID_A, 'tools.call', { name: 'api', args: { method, path: loud, body } }), `${method} ${loud}`).toMatchObject({ taskId: TASK_A, held: { ok: true } })
      cleanupJournalDirs()
    }
  })
})

/** The index of the first `needle` in `src` at or after `from`; fails when absent. */
function at(src: string, needle: string, from = 0, what = needle): number {
  const i = src.indexOf(needle, from)
  expect(i, `${what}: not found`).toBeGreaterThanOrEqual(0)
  return i
}

describe('each door a session\'s call meets while the leader is away holds an own close first', () => {
  it('the daemon gateway: the hold comes before its own server, the companion and its own away answer', () => {
    const src = read('src/providers/daemon-standalone.ts')
    const start = at(src, '\nfunction sendGatewayRequest(')
    const end = at(src, '\nfunction ', start + 10)
    const body = src.slice(start, end)
    const hold = at(body, 'offlineHost.holdOwnClose(home, callerSid, capability, payload)')
    // Every door after it, but the leader-online handOff (local calls while the leader takes the rest).
    for (const door of ['followerGateway.handOff(', 'forwardToBackup(', 'offlineHost.handle(', 'offlineHost.holdWrite(']) {
      let i = body.indexOf(door)
      while (i !== -1) {
        const online = body.slice(i, i + 200).includes('online: true')
        if (!online) expect(i, `${door} at offset ${i} comes before the own-close hold`).toBeGreaterThan(hold)
        i = body.indexOf(door, i + 1)
      }
    }
    // The hold is asked whenever no leader takes the call, or one still takes this host's journal.
    expect(body.slice(hold - 400, hold)).toContain('(!target || offlineHost.pendingHandover(home, callerSid))')
  })

  it('the daemon\'s own away answer and its hold of a refused call ask holdOwnClose first', () => {
    const src = read('src/providers/offline-host-core.ts')
    const holdWrite = at(src, 'function holdWrite(')
    expect(at(src, 'holdOwnClose(home, rawCallerSid, capability, payload, opIdWithoutCall)', holdWrite)).toBeLessThan(at(src, 'const when = ', holdWrite, 'holdWrite\'s own table'))
    const handle = at(src, 'async function handle(')
    const queued = at(src, 'opQueued(home, callerSid, name, args)', handle)
    const own = src.lastIndexOf('holdOwnClose(home, rawCallerSid, capability, payload)', queued)
    expect(own, 'handle: the own-close hold before the queued close write').toBeGreaterThan(handle)
  })

  it('the companion refuses an own close before it runs an op, for a host that holds them', () => {
    const src = read('src/core/leader/backup-gateway.ts')
    const answer = at(src, 'async function answer(')
    const refused = at(src, 'if (frame.holdsOwnCloses === true)', answer)
    expect(refused).toBeLessThan(at(src, 'deps.executeOp(name, args', answer))
    // The daemon says it holds them only when its Mac takes them (held-op and held-close drains).
    const daemon = read('src/providers/daemon-standalone.ts')
    expect(daemon).toMatch(/offlineHost\.holdsOwnCloses\(home\) \? \{ holdsOwnCloses: true \} : \{\}/)
  })
})
