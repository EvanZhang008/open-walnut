/**
 * Ratchet: a host's answer to a call of a kept-local task's own session (src/replica/kept-local-calls.ts)
 * knows every op that falls back on the caller's own task. Read from the registry (src/ops): an op that
 * asks GET /me, or one with an optional argument that defaults to "your own task" (or your team's), is
 * in OWN_TASK_OPS with the arguments that name another, or reviewed below as answered for that session.
 * The refusal itself is run in tests/core/replication/host-private.test.ts.
 *
 * And the calls that leave that check while led asks are on (KEPT_LOCAL_EXEMPT_OPS): exactly the
 * asker ops of an approval, each with its reason; with led asks off they are checked as every call.
 */
import { describe, expect, it } from 'vitest'
import { listOps } from '../../src/ops/index.js'
import fs from 'node:fs'
import path from 'node:path'
import { KEPT_LOCAL_EXEMPT_OPS, OWN_TASK_OPS, keptLocalRefusal, leavesKeptLocalCheck } from '../../src/replica/kept-local-calls.js'
import { LED_ASK_OPS } from '../../src/core/leader/led-asks-gateway.js'
import { AWAY_OP_DECISIONS } from '../../src/replica/away-op-decisions.js'
import { routesOf } from './away-op-routes.js'

/** How an op's text says an argument left out means the caller's own task. */
const OWN = /(default(s| is)?( to|:)? (to )?your (own )?task|omit (it |for )?(for |to use )?your own task|your own task by default|task defaults to your own|default: yours|defaults to your team)/i

/** Reviewed: ops that reach the caller's own task, answered for a kept task's session all the same. */
const ANSWERED: Record<string, string> = {
  task_session_set: 'its id is required: one naming the kept task or its session is refused by that name',
  task_list: 'a list of the copy, which holds none of the kept task: nothing of it is answered',
}

describe('every op that falls back on the caller\'s own task is known to the kept-local answer', () => {
  const ops = listOps({ includeDeprecated: true })
  const byName = new Map(ops.map((o) => [o.name, o]))

  it('an op asking GET /me, or with an argument defaulting to your own task, is in OWN_TASK_OPS or reviewed', () => {
    const missing: string[] = []
    const found = new Set<string>()
    for (const op of ops) {
      const me = routesOf(op).some(([m, p]) => m === 'GET' && p === '/api/v1/me')
      const own = Object.entries(op.input).some(([, v]) => v.isOptional() && OWN.test(String(v.description ?? '')))
      if (!(me || own || OWN.test(op.description))) continue
      found.add(op.name)
      if (!OWN_TASK_OPS[op.name] && !ANSWERED[op.name]) missing.push(op.name)
    }
    expect(missing, 'add each to src/replica/kept-local-calls.ts OWN_TASK_OPS (or review it here)').toEqual([])
    expect(Object.keys(ANSWERED).filter((n) => !found.has(n)), 'reviewed ops that no longer reach the caller\'s own task').toEqual([])
  })

  it('every row names a real op and arguments it takes; a reviewed op says why', () => {
    for (const [name, args] of Object.entries(OWN_TASK_OPS)) {
      const op = byName.get(name)
      expect(op, `${name}: no such op`).toBeDefined()
      for (const a of args) expect(Object.keys(op!.input), `${name}.${a}`).toContain(a)
    }
    for (const [name, why] of Object.entries(ANSWERED)) {
      expect(byName.has(name), `${name}: no such op`).toBe(true)
      expect(OWN_TASK_OPS[name], `${name}: in both lists`).toBeUndefined()
      expect(why.length).toBeGreaterThan(20)
    }
  })
})

describe('the calls that leave the kept-local check while led asks are on', () => {
  const opNames = new Set(listOps({ includeDeprecated: true }).map((o) => o.name))

  /** What is wrong with an exempt list: an op that is no asker op, an asker op left out, a row with no reason. */
  function problems(list: Readonly<Record<string, unknown>>): string[] {
    const out: string[] = []
    for (const [op, why] of Object.entries(list)) {
      if (!(LED_ASK_OPS as readonly string[]).includes(op)) out.push(`${op}: not an asker op of an approval`)
      if (typeof why !== 'string' || why.trim().length < 40) out.push(`${op}: no reason`)
    }
    for (const op of LED_ASK_OPS) if (!Object.prototype.hasOwnProperty.call(list, op)) out.push(`${op}: left out`)
    const reasons = Object.values(list)
    if (new Set(reasons).size !== reasons.length) out.push('two rows share one reason')
    return out
  }

  it('the list is exactly the asker ops, each with its own reason', () => {
    expect(problems(KEPT_LOCAL_EXEMPT_OPS)).toEqual([])
    expect(Object.keys(KEPT_LOCAL_EXEMPT_OPS).sort()).toEqual([...LED_ASK_OPS].sort())
    for (const op of Object.keys(KEPT_LOCAL_EXEMPT_OPS)) expect(opNames.has(op), `${op}: no such op`).toBe(true)
  })

  it('they are the ops `walnut approve` sends, and the ones this server never answers itself', () => {
    // The asking command's own source: every op of the registry it names.
    const cli = fs.readFileSync(path.resolve('src/core/approvals/cli-core.ts'), 'utf8')
    const sent = [...new Set([...cli.matchAll(/'(approval_[a-z_]+)'/g)].map((m) => m[1]!))].filter((n) => opNames.has(n))
    expect(sent.sort()).toEqual(Object.keys(KEPT_LOCAL_EXEMPT_OPS).sort())
    // Leaving the check, each meets its own away row: never answered on this host (a `host` row would run it here).
    for (const op of Object.keys(KEPT_LOCAL_EXEMPT_OPS)) expect(AWAY_OP_DECISIONS[op]?.answer, op).not.toBe('host')
  })

  it('a new op on the list without a reason, or one that is no asker op, fails; so does an asker op left out', () => {
    expect(problems({ ...KEPT_LOCAL_EXEMPT_OPS, approval_wait: '' })).toEqual(['approval_wait: no reason'])
    expect(problems({ ...KEPT_LOCAL_EXEMPT_OPS, task_get: 'a read of the kept task itself, which this host must never answer or pass on' })).toEqual(['task_get: not an asker op of an approval'])
    expect(problems({ ...KEPT_LOCAL_EXEMPT_OPS, approval_list: '' })).toEqual(['approval_list: not an asker op of an approval', 'approval_list: no reason'])
    const { approval_cancel: _gone, ...three } = KEPT_LOCAL_EXEMPT_OPS
    expect(problems(three)).toEqual(['approval_cancel: left out'])
  })

  const here = { tasks: new Set(['kept-task-0001']), sessions: new Set(['kept-session-0001']) }
  const ID = 'apr-C1AAAAAAAAAAAAAAAA'
  /** Each asker op as the command sends it from a folder named after the kept task: an argument names the task or its session. */
  const CALLS: Record<string, Record<string, unknown>> = {
    approval_request: { what: 'Push the release', detail: 'git push', single_use: true, cwd: '/home/user/work/kept-task-0001/repo' },
    approval_wait: { id: ID, token: 'tok', wait_ms: 0, reader: 'kept-session-0001' },
    approval_consume: { id: ID, token: 'tok', digest: 'a'.repeat(64), detail: '/home/user/work/kept-task-0001/repo' },
    approval_cancel: { id: ID, token: 'tok', reason: 'kept-task-0001' },
  }
  const call = (name: string, args: Record<string, unknown>, callerSid = 'kept-session-0001') => ({ relayId: 7, capability: 'tools.call', callerSid, payload: { name, args } })
  const REFUSED = { relayId: 7, errorCode: 'needs_leader', detail: { why: 'task_kept_local', final: true } }

  it('with led asks off the four ops are refused as before, word for word', () => {
    expect(Object.keys(CALLS).sort()).toEqual(Object.keys(KEPT_LOCAL_EXEMPT_OPS).sort())
    for (const [name, args] of Object.entries(CALLS)) {
      const before = keptLocalRefusal(call(name, args), here)
      expect(before, name).toMatchObject(REFUSED)
      expect(String(before!.error), name).toBe('that task is kept local on your Mac, so this host keeps no copy of it and your Mac answers this call. Nothing was done or saved; run it again once your Mac is back.')
      // The switch named off is the same answer as no switch at all.
      expect(keptLocalRefusal(call(name, args), here, false, { ledAsks: false }), name).toEqual(before)
    }
  })

  it('with led asks on they leave the check, whoever calls; every other call is checked as before', () => {
    for (const [name, args] of Object.entries(CALLS)) {
      expect(leavesKeptLocalCheck(call(name, args)), name).toBe(true)
      expect(keptLocalRefusal(call(name, args), here, false, { ledAsks: true }), name).toBeNull()
      expect(keptLocalRefusal(call(name, args, 'open-session'), here, false, { ledAsks: true }), name).toBeNull()
    }
    // A call about the kept task, and the kept session's own-task call, stay refused with led asks on.
    expect(leavesKeptLocalCheck(call('task_get', { id: 'kept-task-0001' }))).toBe(false)
    expect(keptLocalRefusal(call('task_get', { id: 'kept-task-0001' }), here, false, { ledAsks: true })).toMatchObject(REFUSED)
    expect(keptLocalRefusal(call('approval_list', { cwd: '/home/user/work/kept-task-0001' }), here, false, { ledAsks: true })).toMatchObject(REFUSED)
    expect(keptLocalRefusal(call('brief_read', {}), here, false, { ledAsks: true })).toMatchObject(REFUSED)
    // Another capability that carries an op's name in its payload is not a tool call: checked as before.
    expect(keptLocalRefusal({ relayId: 7, capability: 'leader.deliverText', callerSid: 'open-session', payload: { name: 'approval_request', toSid: 'kept-session-0001' } }, here, false, { ledAsks: true })).toMatchObject(REFUSED)
  })
})
