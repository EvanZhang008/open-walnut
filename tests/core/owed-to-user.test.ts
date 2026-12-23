/**
 * A task is not closed while it still holds something for the user (src/core/sessions/owed-to-user.ts;
 * 2026-11-02: a task closed with its own Progress still saying the user had to resubmit a form by the
 * next day, and Main told the user it was done).
 *
 * The pure reads, and two ratchets: every kind of Needs you the one status gives is named in
 * OWED_STATUS_SOURCES, and every session-reachable close goes through the gate.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { OWED_STATUS_SOURCES, holdsOwnAsk, namesUser, statusAskItem, userNameOf, userProgressItems } from '../../src/core/sessions/owed-to-user.js'
import { extractProgressLines } from '../../src/core/task-progress.js'
import { deriveUserStatus, type UserStatus } from '../../src/core/user-status.js'
import { phaseForReport } from '../../src/core/sessions/report-phase.js'
import { isPartial, partialLine } from '../../src/core/peers/structured-reply.js'
import { standsAbove } from '../../src/core/sessions/ask-answer.js'
import type { Task } from '../../src/core/types.js'

const ROOT = path.resolve(__dirname, '../..')
const code = (text: string) => text.split('\n').filter((l) => !/^\s*(?:\*|\/\/|\/\*)/.test(l)).join('\n')

const NOTE = `## Executive Summary
Release questions answered.

## Progress
- [DONE] Garden plan: raised beds, confirmed by Robin.
- [TODO] Robin: Seed shop > Spring order > "Order max" > resubmit by 2026-11-03.
- [TODO] Robin, next year: call the nursery about stock and price.
- [TODO] You: approve the release
- [WAIT] Waits on: the user's decision on the host
- [TODO] Ship the user-status fix
- [TODO] Tell Robin the result
- [WIP] Rerun the comparison for your sign-in page
- [BLOCKED] Robinson report import

## Work Log
- did: nothing more
`

describe('what of the Progress is the user\'s', () => {
  it('reads the user\'s first name from the Identity section of their profile', () => {
    expect(userNameOf('# USER.md\n\n## Identity\nRobin, software engineer. Personal project: a garden.\n')).toBe('Robin')
    expect(userNameOf('## Identity\nRobin \u2014 designer\n')).toBe('Robin')
    expect(userNameOf('## Identity\nSoftware engineer who likes gardens.\n')).toBeUndefined()
    expect(userNameOf('## Identity\n\nThe user is a designer.\n')).toBeUndefined()
    expect(userNameOf('## Language\nEnglish\n')).toBeUndefined()
  })

  it('an open item for the user or waiting on them is theirs; a done one, or one that only mentions them, is not', () => {
    expect(userProgressItems(NOTE, 'Robin', extractProgressLines)).toEqual([
      '[TODO] Robin: Seed shop > Spring order > "Order max" > resubmit by 2026-11-03.',
      '[TODO] Robin, next year: call the nursery about stock and price.',
      '[TODO] You: approve the release',
      '[WAIT] Waits on: the user\'s decision on the host',
    ])
    // Without a recorded name only the plain words count.
    expect(userProgressItems(NOTE, undefined, extractProgressLines)).toHaveLength(2)
    expect(userProgressItems(null, 'Robin', extractProgressLines)).toEqual([])
  })

  it('a line that only mentions the user, or contains the name, is not theirs', () => {
    expect(namesUser('Robinson report import', 'Robin')).toBe(false)
    expect(namesUser('Ship the user-status fix', 'Robin')).toBe(false)
    expect(namesUser('Tell Robin the result', 'Robin')).toBe(false)
    expect(namesUser('Your sign-in on the phone', undefined)).toBe(false)
    expect(namesUser('Check what you asked for', undefined)).toBe(false)
    expect(namesUser('You, Robin: resubmit it', 'Robin')).toBe(true)
    expect(namesUser('The user: pick a name', undefined)).toBe(true)
    expect(namesUser('Waiting for Robin to sign in', 'Robin')).toBe(true)
    expect(namesUser('Waits on you', undefined)).toBe(true)
    expect(namesUser('Waiting on the user-service deploy', undefined)).toBe(false)
    expect(namesUser('Waits for the user-facing review', undefined)).toBe(false)
  })
})

describe('the ask its status makes', () => {
  const s = (v: Partial<UserStatus>) => v as UserStatus
  it('a Needs you ask is owed, a failure is not, a snoozed ask still is', () => {
    expect(statusAskItem(s({ state: 'needs', source: 'session', ask: 'Pick the name' }))).toBe('Pick the name')
    expect(statusAskItem(s({ state: 'needs', source: 'letter', ask: 'Answer the letter' }))).toBe('Answer the letter')
    expect(statusAskItem(s({ state: 'needs', source: 'error', ask: 'It failed: restart it' }))).toBeUndefined()
    expect(statusAskItem(s({ state: 'waiting', kind: 'time', snoozed: { until: '2026-11-13', ask: 'Sign in on the phone' } }))).toBe('Sign in on the phone')
    expect(statusAskItem(s({ state: 'working' }))).toBeUndefined()
    expect(statusAskItem(s({ state: 'read', toRead: 'result' }))).toBeUndefined()
  })

  it('every kind of Needs you the one status gives is named, with whether a close owes it', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/user-status.ts'), 'utf8')
    const union = /^\s*source\?:\s*((?:'[a-z_]+'\s*\|?\s*)+);/m.exec(src)?.[1]
    expect(union, 'UserStatus.source not found in user-status.ts').toBeTruthy()
    const members = [...union!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort()
    expect(Object.keys(OWED_STATUS_SOURCES).sort(), 'A new kind of Needs you: say in OWED_STATUS_SOURCES whether a close owes it').toEqual(members)
  })
})

describe('a hold stays until it is settled, whatever a later turn reports', () => {
  const owed = { items: ['You: resubmit the form'], ask: 'Left for you when this task was closed: 1) You: resubmit the form', at: '2026-11-02T10:00:00.000Z', by: 'task:t1' }
  const later = '2026-11-02T10:05:00.000Z'

  it('its status reads Needs you with the hold\'s ask after a done, a waiting or a to-read turn', () => {
    for (const report of [
      { state: 'done', at: later },
      { state: 'waiting', waiting_kind: 'outside', waiting_on: 'CI', at: later },
      { state: 'waiting', waiting_kind: 'lead', waiting_on: 'its lead', at: later },
    ] as const) {
      for (const phase of ['NEED_ACTION', 'WAITING', 'IN_PROGRESS'] as const) {
        const s = deriveUserStatus({ phase, hasSession: true, processStatus: 'idle', hasLeader: true, phaseChangedAt: '2026-11-02T10:00:01.000Z', report: report as never, owedHold: { ask: owed.ask, at: owed.at } })
        expect(s.state, `${phase} ${report.state}`).toBe('needs')
        expect(s.ask).toBe(owed.ask)
      }
    }
  })

  it('the status says its ask is the hold\'s own (heldAsk), and a close never counts that ask as a new item, however stale', () => {
    // The status is derived moments after a hold; a second hold that adds an item rewrites the
    // hold's words while the status still carries the first's (2026-11-20: the close read them as a
    // new ask of the user, and the holds nested: "Left for you: 1) ... 2) Left for you: 1) ...").
    const s = deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', report: { state: 'done', at: later } as never, owedHold: { ask: owed.ask, at: owed.at } })
    expect(s).toMatchObject({ state: 'needs', ask: owed.ask, heldAsk: true })
    const second = { ...owed, items: [...owed.items, 'Answer the letter "Pick a design"'], ask: `${owed.ask}; 2) Answer the letter "Pick a design"`, at: later }
    expect(holdsOwnAsk({ result_report: { via: 'complete', at: later, owed: second }, user_status: s }, statusAskItem(s)!)).toBe(true)
    // Its own report's ask is the report's, not the hold's: it stays an item of the user.
    const own = deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', report: { state: 'needs', ask: 'Which host?', at: later } as never, owedHold: { ask: owed.ask, at: owed.at } })
    expect(own).toMatchObject({ state: 'needs', ask: 'Which host?' })
    expect(own.heldAsk).toBeUndefined()
    expect(holdsOwnAsk({ result_report: { via: 'complete', at: later, owed: second }, user_status: own }, 'Which host?')).toBe(false)
    // The same words on a status built after the hold was settled are asked anew, flag or not; the
    // flagged status with no later word is still the settled hold's echo.
    const settled = { ...owed, settled: { at: later, how: 'dropped' as const } }
    expect(holdsOwnAsk({ result_report: { via: 'complete', at: later, owed: settled }, user_status: { ...s, at: '2026-11-02T10:06:00.000Z' } }, owed.ask)).toBe(false)
    expect(holdsOwnAsk({ result_report: { via: 'complete', at: later, owed: settled }, user_status: s }, owed.ask)).toBe(true)
    // A status from before the flag: the open hold's own words are still its own, other words are not.
    const unflagged = { ...s }; delete (unflagged as { heldAsk?: true }).heldAsk
    expect(holdsOwnAsk({ result_report: { via: 'complete', at: owed.at, owed }, user_status: unflagged }, owed.ask)).toBe(true)
    expect(holdsOwnAsk({ result_report: { via: 'complete', at: later, owed: second }, user_status: unflagged }, owed.ask)).toBe(false)
  })

  it('a running turn still reads Working; Main and a lead are never held; a settled hold is gone', () => {
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', hasSession: true, processStatus: 'running', owedHold: { ask: owed.ask, at: owed.at } }).state).toBe('working')
    expect(deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', isLead: true, owedHold: { ask: owed.ask, at: owed.at } }).state).not.toBe('needs')
    expect(deriveUserStatus({ phase: 'COMPLETE', owedHold: { ask: owed.ask, at: owed.at } }).state).toBe('done')
  })

  it('a later turn\'s report keeps it on NEED_ACTION, except while its own work runs', () => {
    const task = { parent_task_id: 'lead1', result_report: { via: 'complete' as const, at: owed.at, not_done: owed.items, owed } }
    expect(phaseForReport({ state: 'done' }, task, true)).toBe('NEED_ACTION')
    expect(phaseForReport({ state: 'waiting', waiting_kind: 'outside', waiting_on: 'CI' }, task, true, true)).toBe('NEED_ACTION')
    expect(phaseForReport({ state: 'working' }, task, true)).toBe('IN_PROGRESS')
    const settled = { ...task, result_report: { ...task.result_report, owed: { ...owed, settled: { at: later, how: 'dropped' as const } } } }
    expect(phaseForReport({ state: 'done' }, settled, true)).toBeNull()
  })

  it('an open hold is Partial with its items; a settled one with no own items is not', () => {
    expect(isPartial({ owed })).toBe(true)
    expect(partialLine({ owed })).toBe('Partial: You: resubmit the form')
    expect(isPartial({ owed: { ...owed, settled: { at: later, how: 'dropped' } } })).toBe(false)
    expect(isPartial({ not_done: ['iOS not tested'], owed: { ...owed, settled: { at: later, how: 'dropped' } } })).toBe(true)
  })
})

// ── Every session-reachable close goes through the gate ──

/**
 * A close of a task: a core call that writes COMPLETE, a literal COMPLETE phase write, or a route's
 * branch to COMPLETE. Reads of the same words count too, so a file that only reads is listed with why.
 */
const CLOSE_RE = /\b(?:completeTask|toggleComplete|setPhaseBulk)\(|phase: 'COMPLETE'|\bif \((?:req\.body\.)?phase === 'COMPLETE' \|\||\?\.value === 'COMPLETE'/g
const GATE_RE = /\b(?:admitSessionClose|splitSessionCloses|owedToUser)\(/g

/**
 * Every file of src that closes tasks (or reads like it), with its counts. A file whose gates are
 * fewer than its closes says why none is needed: no session can reach that close.
 */
const SITES: Record<string, { closes: number; gates: number; why?: string }> = {
  'src/web/routes/task-v1.ts': { closes: 2, gates: 2 },
  'src/web/routes/tasks.ts': { closes: 4, gates: 4 },
  'src/web/routes/api-v1.ts': { closes: 1, gates: 1 },
  'src/core/offline-merge/apply-v2.ts': { closes: 1, gates: 1 },
  'src/core/pull-requests/pr-watch.ts': { closes: 1, gates: 1 },
  'src/core/task-manager.ts': { closes: 3, gates: 0, why: 'the definitions every route above calls; the gate sits in the route, where the caller is known' },
  'src/core/user-status.ts': { closes: 2, gates: 0, why: 'reads a phase, writes none' },
  'src/core/sessions/auto-recover-env.ts': { closes: 1, gates: 0, why: 'the phase restart recovery reads for a task the leader says is closed and this host\'s copy does not hold; writes none' },
  'src/core/sessions/session-send-core.ts': { closes: 1, gates: 0, why: 'an error detail naming a COMPLETE target, no write' },
  'src/providers/offline-host-core.ts': { closes: 5, gates: 0, why: 'the offline host reads whether a task is COMPLETE. A session\'s close of its own task is held whole (holdOwnClose) and run by the leader as the real op, through the gated route with every own-close check (offline-merge/held-close.ts); a close it queues is of another task, or for a leader that takes no held close, and replays through apply-v2.ts (gated, as replayed)' },
  'src/replica/write-port.ts': { closes: 1, gates: 0, why: 'queues a person\'s or a host caller\'s close for the leader, which replays it through apply-v2.ts (gated, as replayed); a session\'s own close never reaches it while the leader takes held closes: the gateway holds it first (held-close-ratchet.test.ts)' },
  'src/core/offline-merge/task-row-fold.ts': { closes: 1, gates: 0, why: 'shows a queued close on a reader\'s row while it waits in the journal, writes no task (a held close is not shown: the task reads open until the leader runs it); the close itself replays through apply-v2.ts (gated)' },
  'src/commands/direct-commands.ts': { closes: 1, gates: 0, why: 'the CLI\'s own `done`, typed by a person at a terminal' },
  'src/web/routes/sessions.ts': { closes: 1, gates: 0, why: 'executing a plan, a person\'s click: the plan task\'s work moves to the task carrying it out' },
  'src/core/sessions/session-rewind.ts': { closes: 1, gates: 0, why: 'a person\'s rewind: the work continues in the rewound task' },
  'src/core/sessions/external-session-import.ts': { closes: 1, gates: 0, why: 'an imported terminal session idle for days, closed by the importer, never by a session' },
  'src/core/org/handover-close.ts': { closes: 1, gates: 0, why: 'an org handover closing the old lead, never an individual task\'s work' },
  'src/core/org/org-store.ts': { closes: 1, gates: 0, why: 'retiring an org lead that never talked: an org node, never held' },
  'src/core/routines/run-close.ts': { closes: 1, gates: 0, why: 'a routine run closing itself after its result; its asks are its letters, sent before' },
  'src/core/triage/runs.ts': { closes: 2, gates: 0, why: 'an inbox triage run closing itself; its asks are its own letters' },
  'src/core/plugins/plugin-walnut-writes.ts': { closes: 1, gates: 0, why: 'a plugin\'s own task close through its API (moved from server-api.ts with the plugin task writes), no session caller' },
  'src/integrations/microsoft-todo.ts': { closes: 1, gates: 0, why: 'a sync pull: the list was deleted on the remote service' },
  'src/core/health-monitor/fix-task.ts': { closes: 2, gates: 0, why: 'a fix task whose only sessions stopped on the error it was started to fix is closed once another one took over (closeStoppedFixTask); and the health monitor puts back a finished fix task it just reopened when starting it failed (a server timer, no session caller): it was COMPLETE a moment before' },
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out); else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

describe('every session-reachable close asks what the user still has', () => {
  const found = new Map<string, { closes: number; gates: number }>()
  for (const f of walk(path.join(ROOT, 'src'))) {
    const text = code(fs.readFileSync(f, 'utf8'))
    const closes = (text.match(CLOSE_RE) ?? []).length
    if (closes) found.set(path.relative(ROOT, f), { closes, gates: (text.match(GATE_RE) ?? []).length })
  }

  it('no file closes a task outside the listed ones', () => {
    const extra = [...found.keys()].filter((f) => !SITES[f])
    expect(extra, 'A new path closes a task: send a session caller through admitSessionClose (core/sessions/owed-to-user.ts), or say why no session reaches it, and list it here').toEqual([])
  })

  it('each listed file holds a gate for every close it makes, or says why it needs none, and its counts are current', () => {
    for (const [f, want] of Object.entries(SITES)) {
      const got = found.get(f) ?? { closes: 0, gates: 0 }
      expect(got, f).toEqual({ closes: want.closes, gates: want.gates })
      if (got.gates < got.closes) expect(want.why, `${f}: a close without the gate and no reason`).toBeTruthy()
    }
  })
})

/**
 * The companion's three ways to put a close on the Mac, none gated there (none matches CLOSE_RE: they
 * write fields, not a phase, so SITES never saw them). 2026-12-08: a session's own close went this way
 * while the Mac slept and nothing checked it. A session's close of its OWN task arrives at none of
 * them any more from a host whose daemon holds it: the daemon holds it before any door
 * (held-close-ratchet.test.ts), and the companion refuses it for such a host before it runs an op.
 * What still arrives is a person's close, a lead's close of another task (gated on the companion's
 * own route), or an older daemon's (today's path).
 */
const COMPANION_APPLY: ReadonlyArray<{ path: string; file: string; anchor: string }> = [
  { path: 'a per-field op, live or from its queue', file: 'src/core/offline-merge/companion-op.ts', anchor: 'export async function applyCompanionFields(' },
  { path: 'the companion journal record, with no actor', file: 'src/core/offline-merge/journal-actor.ts', anchor: "default: return { opStrict: false, checksClose: false, person: false };" },
  { path: 'a whole-row task op (a close with a result)', file: 'src/core/task-outbox.ts', anchor: 'export async function applyTaskOp(' },
]

describe('the companion\'s apply paths take no session\'s own close from a host that holds it', () => {
  const src = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

  it('each path is where it was, and applies with no close gate (the reason the companion must not take an own close)', () => {
    for (const p of COMPANION_APPLY) {
      expect(src(p.file), `${p.path}: moved; update this table`).toContain(p.anchor)
      expect((code(src(p.file)).match(GATE_RE) ?? []).length, `${p.path}: now gated; this table can go`).toBe(0)
    }
  })

  it('the companion refuses a session\'s own close before it runs any op, for a daemon that says it holds them', () => {
    const gw = code(src('src/core/leader/backup-gateway.ts'))
    const answer = gw.indexOf('async function answer(')
    const refused = gw.indexOf('if (frame.holdsOwnCloses === true)', answer)
    expect(refused).toBeGreaterThan(answer)
    expect(refused).toBeLessThan(gw.indexOf('deps.executeOp(name, args', answer))
    expect(code(src('src/providers/daemon-standalone.ts'))).toContain('offlineHost.holdsOwnCloses(home) ? { holdsOwnCloses: true } : {}')
  })
})

describe('a task\'s own close asks what requests it still holds, by the one rule', () => {
  const src = (f: string) => code(fs.readFileSync(path.join(ROOT, f), 'utf8'))

  it('admitSessionClose checks the requests of its own close before anything else can pass it', () => {
    const gate = src('src/core/sessions/owed-to-user.ts')
    const body = gate.slice(gate.indexOf('export async function admitSessionClose'))
    const held = body.indexOf('admitHeldRequests(')
    expect(held, 'admitSessionClose no longer asks admitHeldRequests (requests-held.ts)').toBeGreaterThan(0)
    // Only the person, a COMPLETE task, Main and a lead pass before it; every later return is after it.
    expect(body.indexOf('owedToUser(task'), 'the held-request check moved after the owed items').toBeGreaterThan(held)
    expect(body.indexOf('admitOwnNote('), 'the held-request check moved after the note check').toBeGreaterThan(held)
  })

  // Every place that asks whether a task still owes an answer reads requests-held.ts; none filters
  // the ledger by its own rule (2026-11-18: the close, the Stop hook and another task's close each
  // had their own, and the close had none).
  const READERS = ['src/core/sessions/owed-to-user.ts', 'src/core/sessions/unanswered-at-stop.ts', 'src/core/sessions/complete-in-use.ts']
  for (const f of READERS) {
    it(`${f} reads the one rule, never its own filter of the ledger`, () => {
      const text = src(f)
      expect(text).toMatch(/requests-held\.js/)
      expect(text, 'filters pending requests itself: use requestsHeld').not.toMatch(/pendingRequestsForTarget|r\.status === 'pending'/)
    })
  }
})

describe('who leads a task at its close: the one rule answers_ask uses', () => {
  // 2026-11-19: a second rule here read only a lead's own project, so the VP that leads an imported
  // task's project for the user (org_leads) could not settle it with a reason.
  it('the close gate asks standsAbove, and keeps no rule of its own', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/sessions/owed-to-user.ts'), 'utf8')
    expect(src).toMatch(/standsAbove\(closer, task, all\)/)
    expect(src).not.toMatch(/org_role === 'lead' &&/)
    expect(src).not.toMatch(/parent_task_id[^\n]*closerTaskId/)
  })
  it('a lead leads its own project and every project it leads for the user; another team\'s lead does not', () => {
    const t = (id: string, x: Partial<Task> = {}) => ({ id, title: id, phase: 'TODO', ...x }) as Task
    const org = [t('vp', { org_role: 'lead', project: 'Garden', org_leads: ['Imports'] }), t('vp2', { org_role: 'lead', project: 'Orchard' }),
      t('imp', { project: 'imports' }), t('own', { project: 'Garden' })]
    const by = (id: string) => org.find((x) => x.id === id)!
    expect(standsAbove(by('vp'), by('imp'), org)).toBe(true)
    expect(standsAbove(by('vp'), by('own'), org)).toBe(true)
    expect(standsAbove(by('vp2'), by('imp'), org)).toBe(false)
  })
  it('a lead\'s hold never reads as Needs you and never forces NEED_ACTION', () => {
    const report = { via: 'complete' as const, at: '2026-11-15T00:00:00Z', not_done: ['You: x'],
      owed: { items: ['You: x'], ask: 'Left for you: x', at: '2026-11-15T00:00:00Z', by: 'task:vp', told: ['vp'], toCloser: true as const } }
    expect(phaseForReport({ state: 'done' }, { result_report: report } as never, false)).not.toBe('NEED_ACTION')
    const { toCloser: _drop, ...userHold } = report.owed
    expect(phaseForReport({ state: 'done' }, { result_report: { ...report, owed: userHold } } as never, false)).toBe('NEED_ACTION')
  })
})
