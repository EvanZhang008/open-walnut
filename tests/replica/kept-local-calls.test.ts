/**
 * Ratchet: a host's answer to a call of a kept-local task's own session (src/replica/kept-local-calls.ts)
 * knows every op that falls back on the caller's own task. Read from the registry (src/ops): an op that
 * asks GET /me, or one with an optional argument that defaults to "your own task" (or your team's), is
 * in OWN_TASK_OPS with the arguments that name another, or reviewed below as answered for that session.
 * The refusal itself is run in tests/core/replication/host-private.test.ts.
 *
 * And the calls that leave that check while led asks are on (KEPT_LOCAL_EXEMPT_OPS): exactly the
 * asker ops of an approval, each with its reason; with led asks off they are checked as every call.
 *
 * And the trigger ops: every `trigger_*` op of the registry is in OWN_TRIGGER_OPS (it names one
 * trigger by id, and says what it does for a kept-local task's own session while the leader is away)
 * or in OTHER_TRIGGER_OPS with why that rule does not reach it, so a new trigger op is classified
 * when it is added.
 *
 * And the four answers to "whose is this trigger" (KeptTrigger), for every op of OWN_TRIGGER_OPS:
 * not knowing (`unread`) is never "nobody's", and a caller its host could not prove is nobody's own.
 */
import { describe, expect, it } from 'vitest'
import { listOps } from '../../src/ops/index.js'
import fs from 'node:fs'
import path from 'node:path'
import { KEPT_LOCAL_EXEMPT_OPS, OTHER_TRIGGER_OPS, OWN_TASK_OPS, OWN_TRIGGER_OPS, keptLocalRefusal, leavesKeptLocalCheck, namesLedAsk, triggerIdOf, type KeptTrigger } from '../../src/replica/kept-local-calls.js'
import { keptTriggerHere } from '../../src/replica/local-calls.js'
import { isOwnKeptTask, keptTaskNamed } from '../../src/core/replication/kinds/local-tasks.js'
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

  it('a wait, consume or cancel names a led ask by its id\'s shape; a new ask, an id of the Mac\'s and every other op do not', () => {
    for (const [name, args] of Object.entries(CALLS)) expect(namesLedAsk(call(name, args)), name).toBe(name !== 'approval_request')
    for (const name of Object.keys(CALLS)) {
      expect(namesLedAsk(call(name, { id: 'apr-AAAAAAAAAAAA', token: 'tok' })), name).toBe(false)
      expect(namesLedAsk(call(name, {})), name).toBe(false)
    }
    expect(namesLedAsk(call('approval_request', { id: ID, what: 'Push the release' }))).toBe(false)
    expect(namesLedAsk(call('approval_list', { id: ID }))).toBe(false)
    expect(namesLedAsk(call('task_get', { id: ID }))).toBe(false)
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

describe('every trigger op is classified for a kept-local task\'s own session', () => {
  const ops = listOps({ includeDeprecated: true })
  const triggerOps = ops.filter((o) => o.name.startsWith('trigger_'))

  /** What is wrong with the two tables against the trigger ops of a registry. */
  function problems(names: readonly string[], own: Readonly<Record<string, unknown>>, other: Readonly<Record<string, unknown>>): string[] {
    const out: string[] = []
    const has = (t: Readonly<Record<string, unknown>>, n: string) => Object.prototype.hasOwnProperty.call(t, n)
    for (const n of names) {
      if (!has(own, n) && !has(other, n)) out.push(`${n}: in neither OWN_TRIGGER_OPS nor OTHER_TRIGGER_OPS`)
      if (has(own, n) && has(other, n)) out.push(`${n}: in both tables`)
    }
    for (const [label, table] of [['OWN_TRIGGER_OPS', own], ['OTHER_TRIGGER_OPS', other]] as const) {
      for (const [n, why] of Object.entries(table)) {
        if (!names.includes(n)) out.push(`${n}: ${label} names no trigger op of the registry`)
        if (typeof why !== 'string' || why.trim().length < 40) out.push(`${n}: ${label} says nothing of what it does or why`)
      }
    }
    return out
  }

  it('each trigger_* op the server registers is in exactly one table, with its words', () => {
    expect(triggerOps.length).toBeGreaterThanOrEqual(9)
    expect(problems(triggerOps.map((o) => o.name), OWN_TRIGGER_OPS, OTHER_TRIGGER_OPS), 'classify the op in src/replica/kept-local-calls.ts').toEqual([])
  })

  it('an op of OWN_TRIGGER_OPS names its trigger by `id`, the argument the check reads; trigger_create is an own-task op', () => {
    for (const name of Object.keys(OWN_TRIGGER_OPS)) {
      const op = triggerOps.find((o) => o.name === name)!
      expect(Object.keys(op.input), name).toContain('id')
      expect(triggerIdOf({ relayId: 1, capability: 'tools.call', callerSid: 's', payload: { name, args: { id: ' trig-1 ' } } }), name).toBe('trig-1')
    }
    for (const name of Object.keys(OTHER_TRIGGER_OPS)) {
      expect(triggerIdOf({ relayId: 1, capability: 'tools.call', callerSid: 's', payload: { name, args: { id: 'trig-1' } } }), name).toBeNull()
    }
    expect(OWN_TASK_OPS.trigger_create).toEqual(['session'])
  })

  it('a new trigger op in neither table fails; so does a row with no words, one in both, or one naming no op', () => {
    const names = triggerOps.map((o) => o.name)
    expect(problems([...names, 'trigger_snooze'], OWN_TRIGGER_OPS, OTHER_TRIGGER_OPS)).toEqual(['trigger_snooze: in neither OWN_TRIGGER_OPS nor OTHER_TRIGGER_OPS'])
    expect(problems(names, { ...OWN_TRIGGER_OPS, trigger_pause: 'paused' }, OTHER_TRIGGER_OPS)).toEqual(['trigger_pause: OWN_TRIGGER_OPS says nothing of what it does or why'])
    expect(problems(names, OWN_TRIGGER_OPS, { ...OTHER_TRIGGER_OPS, trigger_delete: OWN_TRIGGER_OPS.trigger_delete })).toEqual(['trigger_delete: in both tables'])
    const { trigger_test: _gone, ...four } = OWN_TRIGGER_OPS
    expect(problems(names, four, OTHER_TRIGGER_OPS)).toEqual(['trigger_test: in neither OWN_TRIGGER_OPS nor OTHER_TRIGGER_OPS'])
    expect(problems(names, OWN_TRIGGER_OPS, { ...OTHER_TRIGGER_OPS, trigger_gone: 'an op that left the registry, with words long enough to pass' })).toEqual(['trigger_gone: OTHER_TRIGGER_OPS names no trigger op of the registry'])
  })
})

describe('whose a kept-local task\'s trigger is (kinds/local-tasks.ts)', () => {
  const here = {
    tasks: new Set(['kept-task-0001', 'kept-task-0002']),
    sessions: new Set(['kept-session-0001', 'kept-session-0002', 'kept-session-0009']),
    taskOf: new Map([['kept-session-0001', 'kept-task-0001'], ['kept-session-0002', 'kept-task-0002']]),
  }

  it('a target names one kept task: its id, a session of it, or a start of 6 or more of exactly one', () => {
    expect(keptTaskNamed('kept-task-0001', here)).toBe('kept-task-0001')
    expect(keptTaskNamed(' kept-session-0002 ', here)).toBe('kept-task-0002')
    // A start that names both tasks, one too short, a session of no known task, an open task: none.
    expect(keptTaskNamed('kept-task-000', here)).toBeNull()
    expect(keptTaskNamed('kept', here)).toBeNull()
    expect(keptTaskNamed('kept-session-0009', here)).toBeNull()
    expect(keptTaskNamed('open-task-0001', here)).toBeNull()
    expect(keptTaskNamed('', here)).toBeNull()
    expect(keptTaskNamed('kept-task-0001', { tasks: new Set(), sessions: new Set() })).toBeNull()
  })

  it('own: the caller is a session of the very task the trigger wakes; unknown on either side is never own', () => {
    expect(isOwnKeptTask('kept-session-0001', 'kept-task-0001', here)).toBe(true)
    expect(isOwnKeptTask('kept-session-0001', 'kept-session-0001', here)).toBe(true)
    expect(isOwnKeptTask('kept-session-0001', 'kept-task-0002', here)).toBe(false)
    expect(isOwnKeptTask('kept-session-0002', 'kept-task-0001', here)).toBe(false)
    // A trigger whose def names no task (the copy withheld it), a session this list holds under no task, a list with no rows.
    expect(isOwnKeptTask('kept-session-0001', undefined, here)).toBe(false)
    expect(isOwnKeptTask('kept-session-0009', 'kept-task-0001', here)).toBe(false)
    expect(isOwnKeptTask('open-session', 'kept-task-0001', here)).toBe(false)
    expect(isOwnKeptTask('kept-session-0001', 'kept-task-0001', { tasks: here.tasks, sessions: here.sessions })).toBe(false)
  })
})

describe('a call naming a trigger by id, by whose the trigger is (KeptTrigger), for every op of OWN_TRIGGER_OPS', () => {
  const here = { tasks: new Set(['kept-task-0001']), sessions: new Set(['kept-session-0001']), taskOf: new Map([['kept-session-0001', 'kept-task-0001']]) }
  const NONE = { tasks: new Set<string>(), sessions: new Set<string>() }
  const call = (name: string, callerSid: string, over: Record<string, unknown> = {}) =>
    ({ relayId: 5, capability: 'tools.call', callerSid, payload: { name, args: { id: 'trig-1', run: 'bash c.sh' }, ...over } })
  const FINAL = { errorCode: 'needs_leader', detail: { why: 'task_kept_local', final: true } }
  const AGAIN = { relayId: 5, errorCode: 'hub_unreachable', detail: { why: 'kept_trigger_unread', retryAfterMs: 1_000 } }
  const names = Object.keys(OWN_TRIGGER_OPS)

  it('unread: refused to be tried again whoever calls, never final and never needs_leader (the process manager would answer that itself)', () => {
    expect(names.length).toBeGreaterThanOrEqual(5)
    for (const name of names) {
      for (const sid of ['open-session', 'kept-session-0001']) {
        // Whatever the list here holds: it may be the list itself that was not read.
        for (const list of [here, NONE]) {
          const r = keptLocalRefusal(call(name, sid), list, false, { trigger: 'unread' })
          expect(r, `${name} ${sid}`).toMatchObject(AGAIN)
          expect((r!.detail as Record<string, unknown>).final, name).toBeUndefined()
          expect(String(r!.error), name).toBe('this host could not read whose trigger that is (it may belong to a task kept local on your Mac), so nothing was done or changed. Try again in a moment.')
        }
      }
    }
  })

  it('no: runs; own: runs for the task\'s session, refused for any other; other: refused, final', () => {
    for (const name of names) {
      expect(keptLocalRefusal(call(name, 'open-session'), here, false, { trigger: 'no' }), name).toBeNull()
      expect(keptLocalRefusal(call(name, 'open-session'), here, false, {}), name).toBeNull()
      expect(keptLocalRefusal(call(name, 'kept-session-0001'), here, false, { trigger: 'own' }), name).toBeNull()
      expect(keptLocalRefusal(call(name, 'open-session'), here, false, { trigger: 'own' }), name).toMatchObject(FINAL)
      expect(keptLocalRefusal(call(name, 'kept-session-0001'), here, false, { trigger: 'other' }), name).toMatchObject(FINAL)
      // Nothing kept: nothing to protect, whatever was answered but `unread`.
      for (const whose of ['no', 'own', 'other'] as const) expect(keptLocalRefusal(call(name, 'kept-session-0001'), NONE, false, { trigger: whose }), name).toBeNull()
    }
  })

  it('a caller its host could not prove is nobody\'s own session: its "own" trigger is refused as anyone else\'s', () => {
    for (const name of names) {
      const r = keptLocalRefusal(call(name, 'kept-session-0001', { callerUnproven: true }), here, false, { trigger: 'own' })
      expect(r, name).toMatchObject(FINAL)
      expect(String(r!.error), name).toMatch(/^that trigger is not this session's own/)
      // Only the literal mark (lib/caller-unproven.ts).
      expect(keptLocalRefusal(call(name, 'kept-session-0001', { callerUnproven: 'no' }), here, false, { trigger: 'own' }), name).toBeNull()
    }
  })

  it('an op that names no trigger by id, a same-host send while the leader answers, and tools.list never read the answer', () => {
    expect(keptLocalRefusal(call('trigger_list', 'open-session'), here, false, { trigger: 'unread' })).toBeNull()
    expect(keptLocalRefusal(call('trigger_pause', 'open-session'), here, true, { trigger: 'unread' })).toBeNull()
    expect(keptLocalRefusal({ relayId: 5, capability: 'tools.list', callerSid: 'open-session', payload: {} }, here, false, { trigger: 'unread' })).toBeNull()
  })

  it('the check\'s answer from what was read (local-calls.ts keptTriggerHere): the kept list not read is unread, nothing kept is no, else what the trigger read said', () => {
    const all: KeptTrigger[] = ['no', 'own', 'other', 'unread']
    for (const asked of all) {
      expect(keptTriggerHere(null, here, true, asked), asked).toBe('no')
      expect(keptTriggerHere('trig-1', NONE, false, asked), asked).toBe('unread')
      expect(keptTriggerHere('trig-1', here, false, asked), asked).toBe('unread')
      expect(keptTriggerHere('trig-1', NONE, true, asked), asked).toBe('no')
      expect(keptTriggerHere('trig-1', here, true, asked), asked).toBe(asked)
    }
  })
})
