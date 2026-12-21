/**
 * Ratchet for the class "a write op whose away answer is `leader` although nothing about it needs
 * an answer now" (2026-12-08: a session's `usage_watch exempt` and its kept-local `trigger_create`
 * came back needs_leader while the Mac slept, and the task had to remember to redo both; then the
 * lead's lead: the other writes of a kept-local task's own work are the same gap).
 *
 * Every write op in the registry (not tagged readonly) whose row in src/replica/away-op-decisions.ts
 * answers `leader` must say why it cannot be held for the leader (`cannotHold`), or be one of the
 * rows written before this ratchet (NOT_YET_JUDGED). A new write op with a bare `macWrite(...)` row
 * fails here until its author makes it `held` or names why it cannot be. A `held` row must have a
 * hold behind it: in both held lists, the daemon's (offline-host-core.ts HELD_WHEN) and the leader's
 * (offline-handover.ts HELD_OPS), and the real holdWrite holds its sample however the hold is asked.
 * And every write of a kept-local task's own session (kept-local-calls.ts OWN_TASK_OPS) is held by
 * the daemon as a kept-local refusal, or its row says why it cannot be (`cannotHold`). A `host` row's
 * part held for the leader (`companionPart` held: a task note's append) has a sample the real
 * holdWrite holds, and a leader that does not drain its kind is sent none.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { getOp, listOps, parseOpArgs } from '../../src/ops/index.js'
import { AWAY_CANNOT_HOLD, AWAY_OP_DECISIONS } from '../../src/replica/away-op-decisions.js'
import { OWN_TASK_OPS } from '../../src/replica/kept-local-calls.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf, type HoldAbout } from '../../src/providers/follower-gateway-core.js'
import { ALIAS_WRITE_SAMPLES, ANY_SAMPLES, ASK_SAMPLES, HELD_PART_SAMPLES, KEPT_LOCAL_ONLY_SAMPLES, OWN_TASK_HELD, READ_SAMPLES, daemonHeldOps, heldPayload, leaderHeldOps } from '../helpers/held-samples.js'
import { JHOME, SID_A, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

/** The most names the frozen list may hold: lower it as names leave; a new name fails here. */
const NOT_YET_JUDGED_MAX = 81

afterEach(() => cleanupJournalDirs())

function hostWith(drains: string[]) {
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-08T02:22:51Z') }, { drains })
  h.host.configure(jslice())
  return h
}
let calls = 0
const holds = (h: ReturnType<typeof hostWith>, name: string, args: Record<string, unknown>, about?: HoldAbout): boolean => {
  const payload = heldPayload(name, args, `oc-heldrow${String(++calls).padStart(3, '0')}_0001`)
  const r = h.host.holdWrite(JHOME, SID_A, 'tools.call', payload, undefined, holdOptionsOf(about))
  if (r === null) return false
  expect(r, `${name}: offered to the hold, but not held`).toMatchObject({ ok: true, result: { held: true, op: name } })
  return true
}
/** One write sample per op the daemon holds: a kept-local memory append, and a note's append (the part a host row holds). */
const SAMPLES = { ...ANY_SAMPLES, ...KEPT_LOCAL_ONLY_SAMPLES, task_note_write: HELD_PART_SAMPLES.task_note_write! }

/**
 * The leader write rows as they stood when this ratchet came (2026-12-08), not judged yet. This
 * list only shrinks: a row judged (held, or a `cannotHold` reason) leaves it, and nothing joins it.
 */
const NOT_YET_JUDGED: readonly string[] = [
  'browser', 'folder_add_tasks',
  'folder_move', 'health_alarm_set', 'health_monitor_settings', 'hint_reset', 'hint_set', 'host_bridge_token_rotate',
  'host_copy', 'host_daemon_update', 'host_exec', 'host_exec_pinned', 'host_exec_stop', 'host_http', 'host_mcp_call',
  'human_inbox_answer', 'human_inbox_mark', 'human_inbox_reply', 'locked_note_ask', 'locked_note_cancel', 'locked_note_save',
  'locked_note_wait', 'mcp_call', 'memory_write', 'message_send_now', 'note_attach', 'org_avatar_set', 'org_duty_set',
  'org_node_create', 'org_node_edit', 'org_pin', 'org_send', 'org_vp_set', 'password_bitwarden_ask',
  'password_cancel', 'password_save', 'password_sync_bitwarden', 'password_trash', 'password_use', 'password_wait',
  'places_label_set', 'plugin_settings_set', 'project_create', 'project_delete', 'project_make_local',
  'project_metadata_update', 'router_create', 'router_list_self', 'router_route', 'router_update', 'subagent_run',
  'subagent_send', 'subagent_stop', 'tag_display_set', 'task_ask_answer_withdraw', 'task_delete', 'task_make_local',
  'task_merge', 'task_move', 'task_not_done_settle', 'task_report_set', 'task_restart', 'task_session_set', 'task_stop',
  'task_switch_engine', 'task_sync_to_project', 'task_transfer', 'team_resume', 'team_stop',
  'time_meeting_attendance_set', 'time_meetings_ignore_set', 'time_work_hours_set', 'topic_close', 'topic_create',
  'topic_mail', 'topic_members', 'topic_post', 'triage_route', 'triage_rule_delete', 'triage_rule_set',
]

describe('a write the leader answers while away is held, or says why it cannot be', () => {
  const ops = listOps({ includeDeprecated: true })
  const writes = new Set(ops.filter((o) => o.tags?.readonly !== true).map((o) => o.name))
  const heldRows = Object.entries(AWAY_OP_DECISIONS).filter(([, d]) => d.answer === 'held').map(([n]) => n)

  it('every leader write row is judged (held, or a cannotHold reason) or among the rows written before the ratchet', () => {
    const unjudged: string[] = []
    for (const name of writes) {
      const d = AWAY_OP_DECISIONS[name]
      if (!d || d.answer !== 'leader' || d.cannotHold) continue
      if (!NOT_YET_JUDGED.includes(name)) unjudged.push(name)
    }
    expect(unjudged, 'a write op answered `leader` while away: make its row `held` (the daemon keeps it for the leader) or give it `cannotHold`').toEqual([])
  })

  it('the frozen list only shrinks: each name in it is still an unjudged leader write row', () => {
    const stale = NOT_YET_JUDGED.filter((name) => {
      const d = AWAY_OP_DECISIONS[name]
      return !writes.has(name) || !d || d.answer !== 'leader' || !!d.cannotHold
    })
    expect(stale, 'judged or gone: take these out of NOT_YET_JUDGED').toEqual([])
    expect(new Set(NOT_YET_JUDGED).size).toBe(NOT_YET_JUDGED.length)
    expect(NOT_YET_JUDGED.length, 'NOT_YET_JUDGED only shrinks: hold the new write, or give its row cannotHold').toBeLessThanOrEqual(NOT_YET_JUDGED_MAX)
  })

  it('a cannotHold reason sits only on a leader row or a kept-local own-task write, and names one of the known reasons', () => {
    for (const [name, d] of Object.entries(AWAY_OP_DECISIONS)) {
      if (d.cannotHold === undefined) continue
      expect(d.answer === 'leader' || Object.hasOwn(OWN_TASK_OPS, name), name).toBe(true)
      expect(Object.keys(AWAY_CANNOT_HOLD), name).toContain(d.cannotHold)
    }
  })

  it('usage_watch is held for its writes, and each kept-local-only row says its kept-local case is held', () => {
    expect(AWAY_OP_DECISIONS.usage_watch).toMatchObject({ answer: 'held' })
    expect(AWAY_OP_DECISIONS.usage_watch!.why).toMatch(/write/)
    expect(AWAY_OP_DECISIONS.usage_watch!.why).toMatch(/read/)
    for (const name of Object.keys(KEPT_LOCAL_ONLY_SAMPLES)) {
      expect(AWAY_OP_DECISIONS[name], name).toMatchObject({ answer: 'host' })
      expect(AWAY_OP_DECISIONS[name]!.why, name).toMatch(/kept local[^.]*held/)
    }
    // A MEMORY.md replace is the one memory write that is not held, and its row says so.
    expect(AWAY_OP_DECISIONS.agent_memory_write!.why).toMatch(/replace is not/)
  })

  it('every held row has a hold behind it: in the daemon\'s table and the leader\'s HELD_OPS, the same ops in both', () => {
    const daemon = daemonHeldOps()
    const leader = leaderHeldOps()
    expect(heldRows.length).toBeGreaterThan(0)
    for (const name of heldRows) {
      expect(daemon, `${name}: held, but the daemon never holds it`).toContain(name)
      expect(leader, `${name}: held, but the leader never replays it`).toContain(name)
    }
    expect([...daemon].sort(), 'what the daemon holds, the leader replays (and nothing else)').toEqual([...leader].sort())
  })

  it('every held row is held by the real holdWrite however the hold is asked; a kept-local-only op only as a kept-local refusal', () => {
    // A host per op: one caller's write budget (30 a minute) never stands in for an op's answer.
    for (const name of heldRows) {
      const h = hostWith([...MAC_DRAINS])
      const sample = ANY_SAMPLES[name] ?? ASK_SAMPLES[name]
      expect(sample, `${name}: held, with no sample call in ANY_SAMPLES (an ask of a person: ASK_SAMPLES)`).toBeTruthy()
      for (const about of [undefined, 'nobody_leads', 'kept_local'] as const) expect(holds(h, name, sample!, about), `${name} ${about ?? 'nothing_took'}`).toBe(true)
    }
    for (const [name, sample] of Object.entries(KEPT_LOCAL_ONLY_SAMPLES)) {
      const h = hostWith([...MAC_DRAINS])
      expect(holds(h, name, sample, 'kept_local'), `${name} kept_local`).toBe(true)
      expect(holds(h, name, sample, 'nobody_leads'), `${name} nobody_leads: the host answers it for any other task`).toBe(false)
    }
  })

  it('a host row\'s part held for the leader has a sample the real holdWrite holds when nothing took it; a note\'s append however the hold is asked', () => {
    const parts = Object.entries(AWAY_OP_DECISIONS).filter(([, d]) => d.answer === 'host' && d.companionPart?.answer === 'held').map(([n]) => n)
    expect(parts.sort()).toEqual(Object.keys(HELD_PART_SAMPLES).sort())
    for (const name of parts) {
      expect(holds(hostWith([...MAC_DRAINS]), name, HELD_PART_SAMPLES[name]!), `${name} nothing_took`).toBe(true)
      expect(daemonHeldOps(), name).toContain(name)
      expect(leaderHeldOps(), name).toContain(name)
    }
    for (const about of ['nobody_leads', 'kept_local'] as const) expect(holds(hostWith([...MAC_DRAINS]), 'task_note_write', HELD_PART_SAMPLES.task_note_write!, about), about).toBe(true)
    // A MEMORY.md replace only when the companion took nothing (held-op): with nobody leading, or kept local, it is refused as before.
    for (const about of ['nobody_leads', 'kept_local'] as const) expect(holds(hostWith([...MAC_DRAINS]), 'agent_memory_write', HELD_PART_SAMPLES.agent_memory_write!, about), about).toBe(false)
  })

  it('a read is never held: each read form of every op the daemon holds is refused as before, and no held row is a readonly op', () => {
    // Round 1 review of the own-task writes: `org_report {}` only builds the report, and was held as "nothing to redo".
    const daemon = daemonHeldOps()
    expect(Object.keys(READ_SAMPLES).sort(), 'every op the daemon holds states its read forms ([] for none) in tests/helpers/held-samples.ts').toEqual([...daemon].sort())
    for (const [name, reads] of Object.entries(READ_SAMPLES)) {
      for (const args of reads) {
        for (const about of [undefined, 'nobody_leads', 'kept_local'] as const) {
          expect(holds(hostWith([...MAC_DRAINS]), name, args, about), `${name} ${JSON.stringify(args)} ${about ?? 'nothing_took'}: a read, held`).toBe(false)
        }
      }
    }
    for (const name of [...heldRows, ...daemon]) expect(getOp(name)?.tags?.readonly, `${name}: held, but the registry marks it readonly`).not.toBe(true)
  })

  it('a write under another name its op reads is held as the declared form is; each such name is one the op really reads', () => {
    for (const { name, args } of ALIAS_WRITE_SAMPLES) {
      expect(holds(hostWith([...MAC_DRAINS]), name, args, 'kept_local'), `${name} ${JSON.stringify(args)}: a write, not held`).toBe(true)
      // The executor reads it as a valid call of the op (the name is no guess of this test's).
      const op = getOp(name)!
      expect(parseOpArgs(op, args), `${name} ${JSON.stringify(args)}`).toMatchObject({ ok: true })
    }
  })

  it('a leader that does not drain held-own-task is sent no own-task write; one that does not drain held-setup no set-up call', () => {
    const noOwn = hostWith(MAC_DRAINS.filter((k) => k !== 'held-own-task'))
    for (const name of OWN_TASK_HELD) for (const about of [undefined, 'nobody_leads', 'kept_local'] as const) expect(holds(noOwn, name, SAMPLES[name]!, about), `${name} ${about ?? 'nothing_took'}`).toBe(false)
    expect(holds(noOwn, 'agent_memory_write', SAMPLES.agent_memory_write!, 'kept_local'), 'a kept-local memory append').toBe(false)
    const noSetUp = hostWith(MAC_DRAINS.filter((k) => k !== 'held-setup'))
    for (const name of ['usage_watch', 'trigger_create']) for (const about of [undefined, 'nobody_leads', 'kept_local'] as const) expect(holds(noSetUp, name, SAMPLES[name]!, about), `${name} ${about ?? 'nothing_took'}`).toBe(false)
  })

  it('every write of a kept-local task\'s own session is held as its kept-local refusal, or its row says why it cannot be', () => {
    const own = Object.keys(OWN_TASK_OPS).filter((n) => getOp(n) && getOp(n)!.tags?.readonly !== true)
    const h = hostWith([...MAC_DRAINS])
    const refused = own.filter((name) => {
      const sample = SAMPLES[name]
      if (AWAY_OP_DECISIONS[name]?.cannotHold) {
        // Judged as never held: so it must not be.
        expect(holds(h, name, sample ?? {}, 'kept_local'), `${name}: its row says it cannot be held, yet it is`).toBe(false)
        return false
      }
      return !sample || !holds(h, name, sample, 'kept_local')
    })
    expect(refused, 'an own-task write a kept-local task\'s session is refused: hold it for the leader (with a sample in tests/helpers/held-samples.ts), or give its row cannotHold').toEqual([])
    // thread_compact (2026-12-17): a Compact record is judged against the unread replies the leader has then; unanswered, the replies stay as they are.
    expect(own.filter((n) => AWAY_OP_DECISIONS[n]?.cannotHold).sort()).toEqual(['folder_create', 'task_create', 'thread_compact'])
  })
})
