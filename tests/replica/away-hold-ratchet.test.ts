/**
 * Ratchet for the class "a write op whose away answer is `leader` although nothing about it needs
 * an answer now" (2026-12-08: a session's `usage_watch exempt` and its kept-local `trigger_create`
 * came back needs_leader while the Mac slept, and the task had to remember to redo both).
 *
 * Every write op in the registry (not tagged readonly) whose row in src/replica/away-op-decisions.ts
 * answers `leader` must say why it cannot be held for the leader (`cannotHold`), or be one of the
 * rows written before this ratchet (NOT_YET_JUDGED). A new write op with a bare `macWrite(...)` row
 * fails here until its author makes it `held` or names why it cannot be. A `held` row must have a
 * hold behind it: in both HELD_OPS lists, the daemon's (offline-host-core.ts) and the leader's
 * (offline-handover.ts). And a kept-local task's own session's writes (kept-local-calls.ts
 * OWN_TASK_OPS) are held by the daemon or still refused, by name (KEPT_LOCAL_REFUSED).
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getOp, listOps } from '../../src/ops/index.js'
import { AWAY_CANNOT_HOLD, AWAY_OP_DECISIONS } from '../../src/replica/away-op-decisions.js'
import { OWN_TASK_OPS } from '../../src/replica/kept-local-calls.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf } from '../../src/providers/follower-gateway-core.js'
import { JHOME, SID_A, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

const ROOT = path.resolve(__dirname, '../..')
const listIn = (rel: string, re: RegExp): string[] => {
  const m = fs.readFileSync(path.join(ROOT, rel), 'utf8').match(re)
  expect(m, `${rel}: ${String(re)}`).not.toBeNull()
  return [...m![1]!.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!)
}

/** The most names each frozen list may hold: lower it as names leave; a new name fails here. */
const NOT_YET_JUDGED_MAX = 100
const KEPT_LOCAL_REFUSED_MAX = 21

/**
 * The writes of a kept-local task's own session (OWN_TASK_OPS) that this host's server still refuses
 * while the leader is away ("run it again once your Mac is back"), as they stood on 2026-12-08: the
 * task must remember to redo each. This list only shrinks: one held by the daemon leaves it, and an
 * op added to OWN_TASK_OPS that is a write fails until it is held or its row says why it cannot be.
 */
const KEPT_LOCAL_REFUSED: readonly string[] = [
  'task_create', 'folder_create', 'agent_memory_write', 'agent_skill_write', 'brief_write', 'board_set', 'board_edit', 'board_post',
  'board_post_delete', 'board_project_set', 'board_remind', 'board_lanes_set', 'board_card_set', 'thread_update', 'thread_create',
  'thread_split', 'thread_file', 'thread_move', 'thread_parent', 'org_report', 'task_watch',
]

afterEach(() => cleanupJournalDirs())

/**
 * A call each `held` row's op is held with (its writes), and why the gateway asks the hold
 * (follower-gateway-core.ts HoldAbout). A `held` row with no sample here fails.
 */
const HELD_SAMPLES: Readonly<Record<string, { args: Record<string, unknown>; about: 'nobody_leads' | 'kept_local' }>> = {
  usage_watch: { args: { action: 'exempt', kind: 'docs', reason: 'a docs-only change, nothing to watch' }, about: 'nobody_leads' },
}
/** The kept-local set-up call (trigger_create's row is `host`: armed here, held only when kept local). */
const KEPT_LOCAL_SAMPLE = { name: 'trigger_create', args: { run: 'true', prompt: 'p', description: 'd', every: '5m' } }

function hostWith(drains: string[]) {
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-08T02:22:51Z') }, { drains })
  h.host.configure(jslice())
  return h
}

/**
 * The leader write rows as they stood when this ratchet came (2026-12-08), not judged yet. This
 * list only shrinks: a row judged (held, or a `cannotHold` reason) leaves it, and nothing joins it.
 */
const NOT_YET_JUDGED: readonly string[] = [
  'agent_skill_write', 'approval_cancel', 'approval_consume', 'approval_request', 'approval_wait', 'board_card_set',
  'board_lanes_set', 'board_post_delete', 'board_remind', 'brief_write', 'browser', 'folder_add_tasks', 'folder_create',
  'folder_move', 'health_alarm_set', 'health_monitor_settings', 'hint_reset', 'hint_set', 'host_bridge_token_rotate',
  'host_copy', 'host_daemon_update', 'host_exec', 'host_exec_pinned', 'host_exec_stop', 'host_http', 'host_mcp_call',
  'human_inbox_answer', 'human_inbox_mark', 'human_inbox_reply', 'locked_note_ask', 'locked_note_cancel', 'locked_note_save',
  'locked_note_wait', 'mcp_call', 'memory_write', 'message_send_now', 'note_attach', 'org_avatar_set', 'org_duty_set',
  'org_node_create', 'org_node_edit', 'org_pin', 'org_report', 'org_send', 'org_vp_set', 'password_bitwarden_ask',
  'password_cancel', 'password_save', 'password_sync_bitwarden', 'password_trash', 'password_use', 'password_wait',
  'places_label_set', 'plugin_settings_set', 'project_create', 'project_delete', 'project_make_local',
  'project_metadata_update', 'router_create', 'router_list_self', 'router_route', 'router_update', 'subagent_run',
  'subagent_send', 'subagent_stop', 'tag_display_set', 'task_ask_answer_withdraw', 'task_delete', 'task_make_local',
  'task_merge', 'task_move', 'task_not_done_settle', 'task_report_set', 'task_restart', 'task_session_set', 'task_stop',
  'task_switch_engine', 'task_sync_to_project', 'task_transfer', 'task_watch', 'team_resume', 'team_stop', 'thread_audit',
  'thread_create', 'thread_file', 'thread_move', 'thread_parent', 'thread_split', 'thread_update',
  'time_meeting_attendance_set', 'time_meetings_ignore_set', 'time_work_hours_set', 'topic_close', 'topic_create',
  'topic_mail', 'topic_members', 'topic_post', 'triage_route', 'triage_rule_delete', 'triage_rule_set',
]

describe('a write the leader answers while away is held, or says why it cannot be', () => {
  const ops = listOps({ includeDeprecated: true })
  const writes = new Set(ops.filter((o) => o.tags?.readonly !== true).map((o) => o.name))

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
    expect(new Set(KEPT_LOCAL_REFUSED).size).toBe(KEPT_LOCAL_REFUSED.length)
    expect(KEPT_LOCAL_REFUSED.length, 'KEPT_LOCAL_REFUSED only shrinks: hold the new write, or give its row cannotHold').toBeLessThanOrEqual(KEPT_LOCAL_REFUSED_MAX)
  })

  it('a cannotHold reason sits only on a leader row or a kept-local own-task write, and names one of the known reasons', () => {
    for (const [name, d] of Object.entries(AWAY_OP_DECISIONS)) {
      if (d.cannotHold === undefined) continue
      expect(d.answer === 'leader' || Object.hasOwn(OWN_TASK_OPS, name), name).toBe(true)
      expect(Object.keys(AWAY_CANNOT_HOLD), name).toContain(d.cannotHold)
    }
  })

  it('usage_watch is held for its writes, and trigger_create says its kept-local case is held', () => {
    expect(AWAY_OP_DECISIONS.usage_watch).toMatchObject({ answer: 'held' })
    expect(AWAY_OP_DECISIONS.usage_watch!.why).toMatch(/write/)
    expect(AWAY_OP_DECISIONS.usage_watch!.why).toMatch(/read/)
    expect(AWAY_OP_DECISIONS.trigger_create!.why).toMatch(/kept local[^.]*held/)
  })

  it('every held row has a hold behind it: in the daemon\'s HELD_OPS and the leader\'s', () => {
    const daemon = listIn('src/providers/offline-host-core.ts', /const HELD_OPS = \[([^\]]*)\]/)
    const leader = listIn('src/core/offline-handover.ts', /const HELD_OPS[^=]*= new Set\(\[([^\]]*)\]\)/)
    const heldRows = Object.entries(AWAY_OP_DECISIONS).filter(([, d]) => d.answer === 'held').map(([n]) => n)
    expect(heldRows.length).toBeGreaterThan(0)
    for (const name of heldRows) {
      expect(daemon, `${name}: held, but the daemon never holds it`).toContain(name)
      expect(leader, `${name}: held, but the leader never replays it`).toContain(name)
    }
  })

  it('every held row is really held by the daemon\'s holdWrite, and a set-up call never for a leader that does not drain held-setup', () => {
    const heldRows = Object.entries(AWAY_OP_DECISIONS).filter(([, d]) => d.answer === 'held').map(([n]) => n)
    const h = hostWith([...MAC_DRAINS])
    const older = hostWith(MAC_DRAINS.filter((k) => k !== 'held-setup'))
    const calls = heldRows.map((name) => {
      const sample = HELD_SAMPLES[name]
      expect(sample, `${name}: held, with no sample call in HELD_SAMPLES`).toBeTruthy()
      return { name, args: sample!.args, about: sample!.about }
    }).concat([{ ...KEPT_LOCAL_SAMPLE, about: 'kept_local' as const }])
    for (const [i, c] of calls.entries()) {
      const payload = { name: c.name, args: { ...c.args }, callId: `oc-heldrow${String(i).padStart(2, '0')}_0001` }
      expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', payload, undefined, holdOptionsOf(c.about)), `${c.name}: its sample is not held`).toMatchObject({ ok: true, result: { held: true, op: c.name } })
      expect(older.host.holdWrite(JHOME, SID_A, 'tools.call', payload, undefined, holdOptionsOf(c.about)), `${c.name}: held for a leader that does not drain held-setup`).toBeNull()
    }
  })

  it('a kept-local task\'s own session\'s writes are held by the daemon or listed as still refused', () => {
    const writes = Object.keys(OWN_TASK_OPS).filter((n) => getOp(n) && getOp(n)!.tags?.readonly !== true)
    const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-08T02:22:46Z') }, { drains: [...MAC_DRAINS] })
    h.host.configure(jslice())
    // As the gateway asks after a kept-local refusal (follower-gateway-core.ts settle).
    const heldHere = writes.filter((name, i) => h.host.holdWrite(JHOME, SID_A, 'tools.call', { name, args: {}, callId: `oc-keptown${String(i).padStart(2, '0')}_0001` }, undefined, holdOptionsOf('kept_local')) !== null)
    expect(heldHere).toEqual(['trigger_create'])
    const unjudged = writes.filter((n) => !heldHere.includes(n) && !KEPT_LOCAL_REFUSED.includes(n) && !AWAY_OP_DECISIONS[n]?.cannotHold)
    expect(unjudged, 'an own-task write a kept-local task\'s session is refused: hold it for the leader, or give its row cannotHold').toEqual([])
    const stale = KEPT_LOCAL_REFUSED.filter((n) => !writes.includes(n) || heldHere.includes(n))
    expect(stale, 'held now, or no longer an own-task write: take these out of KEPT_LOCAL_REFUSED').toEqual([])
  })
})
