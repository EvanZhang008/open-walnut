/**
 * Class guard: every call a host cannot answer while the Mac is away (a `leader` or `held` row of
 * src/replica/away-op-decisions.ts) says what the cloud companion does with it when it leads, and
 * that says what the code does (2026-12-19: in a 77-minute away window host_list, op_card_record,
 * host_copy and host_exec were all relayed to the companion, which took none, and nothing stated
 * per op what it would do, so the class kept growing unnoticed). It fails when:
 *   1. a `leader` or `held` row has no companion decision (a new op joining the class unhandled);
 *   2. `answers` is claimed but the companion's gateway does not take the op, or the gateway takes
 *      an op of the class not marked `answers` (core/leader/backup-gateway.ts gatewayTakes);
 *   3. `held` is claimed but the daemon's real hold does not keep the op when nothing took it
 *      (offline-host-core.ts HELD_WHEN nothing_took), or the Mac does not replay it (offline-handover.ts HELD_OPS);
 *   4. a decision gives no reason;
 *   5. `answers` carries task content back for an op a call about a kept-local task reaches;
 *   6. a host's bridge allowlist gains a command that runs or writes on a host
 *      (daemon-standalone.ts BRIDGE_ALLOWED_COMMANDS), or any command at all (a snapshot);
 * and the ops the host refuses itself and never relays (away-host-answers-core.ts HOST_ACTS_OPS)
 * are exactly the rows that say so. The checker is tests/helpers/away-companion-check.ts; the last
 * group runs it on doctored tables and facts, so each rule is seen to fail.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { listOps } from '../../src/ops/index.js'
import { AWAY_OP_DECISIONS, opsAnsweredHere, type AwayOpDecision } from '../../src/replica/away-op-decisions.js'
import { OWN_TASK_OPS } from '../../src/replica/kept-local-calls.js'
import { gatewayTakes, LEADER_OPS } from '../../src/core/leader/backup-gateway.js'
import { COMPANION_FIELD_OPS } from '../../src/core/offline-merge/companion-task-fields.js'
import { LED_ASK_OPS } from '../../src/core/leader/led-asks-gateway.js'
import { CARD_RECORD_OP, HOST_ACTS_OPS } from '../../src/providers/away-host-answers-core.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf } from '../../src/providers/follower-gateway-core.js'
import { companionClassProblems, type CompanionFacts } from '../helpers/away-companion-check.js'
import { quotedStrings } from '../helpers/source-literals.js'
import { ANY_SAMPLES, ASK_SAMPLES, heldPayload, leaderHeldOps } from '../helpers/held-samples.js'
import { JHOME, SID_A, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

afterAll(() => cleanupJournalDirs())

/** The commands of the bridge allowlist (its quoted strings; comments are skipped). */
function bridgeAllowed(): string[] {
  const src = read('src/providers/daemon-standalone.ts')
  const start = src.indexOf('BRIDGE_ALLOWED_COMMANDS = new Set([')
  expect(start, 'BRIDGE_ALLOWED_COMMANDS').toBeGreaterThan(0)
  return quotedStrings(src.slice(start, src.indexOf('])', start)))
}

/** The ops HELD_WHEN holds as a kept-local refusal (offline-host-core.ts), read from its rows. */
function keptLocalHeldOps(): string[] {
  const src = read('src/providers/offline-host-core.ts')
  const m = src.match(/const HELD_WHEN[^=]*= \{([\s\S]*?)\n {2}\}/)
  expect(m, 'HELD_WHEN').toBeTruthy()
  return [...m![1]!.matchAll(/^ {4}([a-z_]+): \{[^}]*kept_local:/gm)].map((x) => x[1]!)
}

let calls = 0
/** Whether the daemon's real hold keeps `op`'s sample call when nothing took it. */
function holdsWhenNothingTook(op: string): boolean {
  const sample = ANY_SAMPLES[op] ?? ASK_SAMPLES[op]
  if (!sample) return false
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-19T10:00:00Z') }, { drains: [...MAC_DRAINS] })
  h.host.configure(jslice())
  const r = h.host.holdWrite(JHOME, SID_A, 'tools.call', heldPayload(op, sample, `oc-companion${String(++calls).padStart(3, '0')}_0001`), undefined, holdOptionsOf())
  return !!r && r.ok === true && (r.result as { held?: unknown }).held === true
}

const facts = (): CompanionFacts => ({
  gatewayTakes,
  holdsWhenNothingTook,
  leaderReplays: leaderHeldOps(),
  // A kept-local task's call is held (HELD_WHEN kept_local) or refused (OWN_TASK_OPS) on the host;
  // an approval's ask leaves that check with led asks on and reaches the companion.
  keptLocalOps: [...keptLocalHeldOps(), ...Object.keys(OWN_TASK_OPS), ...LED_ASK_OPS],
  // The ops the gateway checks for a task kept off the hosts before it runs them (companion-field-calls.ts).
  companionRefusesKept: Object.keys(COMPANION_FIELD_OPS),
  hostActs: HOST_ACTS_OPS,
  daemonAnswers: [CARD_RECORD_OP],
  bridgeAllowed: bridgeAllowed(),
})

describe('every call a host cannot answer while the Mac is away says what the companion does with it', () => {
  it('the table, the companion\'s gateway, the daemon\'s hold, the Mac\'s replay and the bridge agree', () => {
    expect(companionClassProblems(AWAY_OP_DECISIONS, facts())).toEqual([])
  })

  it('the facts are read from the code, not empty: the class, the gateway\'s ops, the hold and the bridge', () => {
    const f = facts()
    const inClass = Object.values(AWAY_OP_DECISIONS).filter((d) => d.answer !== 'host')
    expect(inClass.length).toBeGreaterThan(100)
    expect(f.bridgeAllowed).toContain('leader.deliver')
    expect(f.bridgeAllowed.length).toBeGreaterThan(20)
    for (const op of ['host_list', 'host_get', ...LEADER_OPS, 'task_send', 'task_start', 'approval_request']) expect(gatewayTakes(op), op).toBe(true)
    for (const op of ['host_exec', 'host_load', 'op_card_record', 'thread_update']) expect(gatewayTakes(op), op).toBe(false)
    expect(f.companionRefusesKept).toEqual(['task_watch', 'brief_write'])
    expect(holdsWhenNothingTook('thread_update')).toBe(true)
    expect(holdsWhenNothingTook('host_exec')).toBe(false)
    expect(f.keptLocalOps).toEqual(expect.arrayContaining(['board_set', 'thread_update', 'approval_request']))
  })

  it('the observed refusals each have their decision: host_list and host_get answered, host_exec and host_copy refused on the host, op_card_record answered by the process manager', () => {
    expect(AWAY_OP_DECISIONS.host_list!.companion).toMatchObject({ answer: 'answers', taskContent: false })
    expect(AWAY_OP_DECISIONS.host_get!.companion).toMatchObject({ answer: 'answers', taskContent: false })
    expect(AWAY_OP_DECISIONS.host_load!.companion).toMatchObject({ answer: 'refused' })
    for (const op of ['host_exec', 'host_copy']) expect(AWAY_OP_DECISIONS[op]!.companion, op).toMatchObject({ answer: 'refused', onHost: true })
    // This server answers it nowhere, so tools.list and walnut_status must not list it as answered
    // here (2026-12 review: a `host` row said so while a Mac restart with no lead still held it).
    expect(AWAY_OP_DECISIONS.op_card_record).toMatchObject({ answer: 'leader', companion: { answer: 'daemon' } })
    expect(opsAnsweredHere()).not.toContain('op_card_record')
    for (const op of ['thread_update', 'usage_watch', 'board_card_set']) expect(AWAY_OP_DECISIONS[op]!.companion, op).toMatchObject({ answer: 'held' })
    // 2026-12-20: a watch and a Brief, held for the Mac before, answered on the companion's copy.
    for (const op of ['task_watch', 'brief_write']) expect(AWAY_OP_DECISIONS[op]!.companion, op).toMatchObject({ answer: 'answers', taskContent: true })
  })

  it('the bridge lets the companion send exactly these commands: a new one is a security review, made here on purpose', () => {
    // Each is narrow and checked by the host (daemon-standalone.ts says why per command). Adding one
    // means reading what it lets a compromised cloud box do on every host, then adding it here.
    expect([...bridgeAllowed()].sort()).toEqual([
      'appendUserMarker', 'attach', 'bridge.peer', 'bridgeResume', 'feature.result', 'fs.readBounded', 'fs.readImage', 'gateway-result',
      'image.save', 'leader.claim', 'leader.control', 'leader.deliver', 'leader.settings', 'leader.witness', 'markers.find', 'ping',
      'read-history', 'send', 'session.control', 'session.launch', 'session.message', 'session.permission', 'status', 'stream.accept',
      'stream.ack', 'stream.close', 'stream.data', 'stream.end', 'stream.open', 'stt', 'upload.part',
    ].sort())
  })

  it('every op of HOST_ACTS_OPS is an op of the registry', () => {
    const names = new Set(listOps({ includeDeprecated: true }).map((o) => o.name))
    for (const op of HOST_ACTS_OPS) expect(names.has(op), op).toBe(true)
  })
})

describe('the checker fails on each rule (doctored tables and facts)', () => {
  const f = facts()
  const withRow = (name: string, d: AwayOpDecision) => ({ ...AWAY_OP_DECISIONS, [name]: d })
  const why = 'a reason long enough to say something'

  it('1. a new leader or held op with no companion decision', () => {
    expect(companionClassProblems(withRow('brand_new_op', { answer: 'leader', why }), f)).toEqual(['brand_new_op: a leader row with no companion decision'])
    expect(companionClassProblems(withRow('brand_new_op', { answer: 'held', why, by: 'x' }), f)).toEqual(['brand_new_op: a held row with no companion decision'])
    expect(companionClassProblems(withRow('task_get', { answer: 'host', why, companion: { answer: 'refused', why } }), f)[0]).toMatch(/^task_get: a host row with a companion decision/)
  })

  it('2. answers the gateway does not take, and a taken op not marked answers', () => {
    expect(companionClassProblems(withRow('host_load', { answer: 'leader', why, companion: { answer: 'answers', why, taskContent: false } }), f))
      .toEqual(['host_load: companion answers, but its gateway does not take it'])
    expect(companionClassProblems(withRow('host_list', { answer: 'leader', why, companion: { answer: 'refused', why } }), f))
      .toEqual(['host_list: its gateway takes it, but the row says companion refused'])
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, gatewayTakes: (op) => gatewayTakes(op) || op === 'task_merge' }))
      .toEqual(['task_merge: its gateway takes it, but the row says companion refused'])
  })

  it('3. held with no hold behind it, or not replayed by the Mac', () => {
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, holdsWhenNothingTook: (op) => op !== 'usage_watch' && holdsWhenNothingTook(op) }))
      .toEqual(['usage_watch: companion held, but the daemon does not hold it when nothing took it (HELD_WHEN nothing_took)'])
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, leaderReplays: f.leaderReplays.filter((op) => op !== 'thread_move') }))
      .toEqual(['thread_move: companion held, but the Mac does not replay it (offline-handover.ts HELD_OPS)'])
    expect(companionClassProblems(withRow('task_merge', { answer: 'leader', why, companion: { answer: 'held', why } }), f)).toHaveLength(2)
  })

  it('4. a decision with no reason', () => {
    expect(companionClassProblems(withRow('task_merge', { answer: 'leader', why, companion: { answer: 'refused', why: ' ' } }), f))
      .toEqual(['task_merge: companion refused with no reason'])
  })

  it('5. an answer carrying task content for an op a kept-local task\'s call reaches, or not saying whether it does', () => {
    const takes: CompanionFacts['gatewayTakes'] = (op) => gatewayTakes(op) || op === 'thread_update'
    expect(companionClassProblems(withRow('thread_update', { answer: 'held', why, by: 'x', companion: { answer: 'answers', why, taskContent: true } }), { ...f, gatewayTakes: takes }))
      .toEqual(['thread_update: companion answers with task content, for an op a kept-local task\'s call reaches'])
    expect(companionClassProblems(withRow('host_list', { answer: 'leader', why, companion: { answer: 'answers', why } }), f))
      .toEqual(['host_list: companion answers, without saying whether its answer carries task content'])
    // A watch's answer carries its task's title only because the companion takes nothing for a kept task itself.
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, companionRefusesKept: [] }))
      .toEqual(['task_watch: companion answers with task content, for an op a kept-local task\'s call reaches', 'brief_write: companion answers with task content, for an op a kept-local task\'s call reaches'])
  })

  it('6. a bridge command that runs or writes on a host', () => {
    for (const cmd of ['exec.run', 'exec.script', 'fs.write', 'fs.writePart', 'fs.readRange', 'fs.read', 'fs.rm']) {
      expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, bridgeAllowed: [...f.bridgeAllowed, cmd] }), cmd).toEqual([`bridge allowlist: ${cmd} runs or writes on a host`])
    }
    // The narrow ones that are there on purpose stay allowed.
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, bridgeAllowed: ['fs.readBounded', 'fs.readImage', 'upload.part'] })).toEqual([])
  })

  it('daemon exactly where the process manager answers the call itself, and never on a host row', () => {
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, daemonAnswers: [] }))
      .toEqual(['op_card_record: companion daemon, but the process manager does not answer it itself'])
    expect(companionClassProblems(withRow('op_card_record', { answer: 'leader', why, companion: { answer: 'refused', why } }), f))
      .toEqual(['op_card_record: the process manager answers it itself, but the row says companion refused'])
    expect(companionClassProblems(withRow('op_card_record', { answer: 'host', why }), f))
      .toEqual(['op_card_record: answered by the process manager while the companion leads, but its row is a host row (this server does not answer it)'])
  })

  it('the host-only refusals are exactly HOST_ACTS_OPS', () => {
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, hostActs: [...HOST_ACTS_OPS, 'host_load'] }))
      .toEqual(['host_load: in HOST_ACTS_OPS, but its row does not say the host refuses it at once'])
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, hostActs: HOST_ACTS_OPS.filter((op) => op !== 'host_http') }))
      .toEqual(['host_http: refused on the host, but not in HOST_ACTS_OPS (or not a refusal)'])
  })
})
