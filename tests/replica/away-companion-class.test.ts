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
 *   7. a `host` row some of whose calls this host's server refuses finally for want of a leader has
 *      no `companionPart` saying what the companion does with them, or one has it with none such
 *      (2026-12-21: in the first away window after the fix, a task note's append was the one call
 *      refused; its `host` row named the part in words only). Those rows are read from the code, not
 *      from the why: a route of the op (its binding, its declared routes, the literal paths its
 *      handler calls) the route table answers needs-leader; a `by` module that answers needs_leader
 *      itself (needsLeaderAnswer: file-wide, so a row may say refused for a part that rarely comes);
 *      or a write with no `by` whose routes cannot be listed (the passthrough `api`). Rules 2 to 5
 *      hold a part's decision as they hold a row's. A refusal is not always `needs_leader` (2026-12-23:
 *      thread_get was refused `primary_only` and task_history `transcript_unavailable`, both from rows
 *      that said "answered here"): a route the table answers here also counts when its own handler
 *      refuses on every replica (tests/helpers/replica-route-refusals.ts), or when it is answered here
 *      only for a session or a host that is this one (route-table.ts `local`);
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
import { classify, ROUTE_TABLE } from '../../src/replica/route-table.js'
import { BOX_THREAD_READS, gatewayTakes, LEADER_OPS } from '../../src/core/leader/backup-gateway.js'
import { COMPANION_FIELD_OPS } from '../../src/core/offline-merge/companion-task-fields.js'
import { LED_ASK_OPS } from '../../src/core/leader/led-asks-gateway.js'
import { CARD_RECORD_OP, HOST_ACTS_OPS } from '../../src/providers/away-host-answers-core.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf } from '../../src/providers/follower-gateway-core.js'
import { companionClassProblems, type CompanionFacts } from '../helpers/away-companion-check.js'
import { quotedStrings } from '../helpers/source-literals.js'
import { refusedBy, refusingRoutes, refusingRoutesOf } from '../helpers/replica-route-refusals.js'
import { ANY_SAMPLES, ASK_SAMPLES, HELD_PART_SAMPLES, heldPayload, leaderHeldOps } from '../helpers/held-samples.js'
import { awayOf, buildsPaths, handlerCalls, routesOf, type Op } from './away-op-routes.js'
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

/** Every route an op reaches that this test can read: its binding, its declared routes, the literal paths its handler calls. */
function allRoutes(op: Op): Array<[string, string]> {
  const full = (p: string) => (p.startsWith('/api/') ? p : `/api/v1${p.startsWith('/') ? p : `/${p}`}`).split('?')[0]!
  const called = handlerCalls(op).flatMap(([m, p]): Array<[string, string]> => (p ? [[m, full(p)]] : []))
  return [...routesOf(op), ...called, ...(op.routes ?? []).map((r): [string, string] => [r.method, full(r.path)]), ...(READS_BY_BUILT_PATH[op.name] ?? [])]
}

/**
 * The reads answered here whose handler calls no path this test can read (one it builds elsewhere),
 * with the routes they call; none for a read that calls no route. A new one fails until it is listed,
 * so no read is left out of rule 7.
 */
const READS_BY_BUILT_PATH: Record<string, Array<[string, string]>> = {
  note_read: [['GET', '/api/v1/notes/content/x']],
  project_tracking_get: [['GET', '/api/v1/notes/content/x']],
  board_get: [['GET', '/api/v1/tasks/x/board']],
  link_check: [],
  reply_language_check: [['GET', '/api/v1/me/reply-language']],
}

const REFUSING = refusingRoutes()

/** Whether some calls of a route the table answers here are refused all the same (the header, rule 7). */
function refusedDespiteRow(method: string, p: string): boolean {
  if (awayOf(method, p) === 'needs-leader') return false
  return !!refusedBy(REFUSING, method, p) || classify(method, p).row?.local !== undefined
}

/** A `by` module that answers needs_leader itself (replica/write-port.ts needsLeaderAnswer). */
const answersNeedsLeader = (by: string): boolean => fs.existsSync(path.join(ROOT, by)) && read(by).includes('needsLeaderAnswer(')

/**
 * The `host` rows some of whose calls this host's server refuses finally for want of a leader (rule 7).
 * An op only a session on the Mac may run is refused before any route, never for want of a leader.
 */
function partOps(table: Readonly<Record<string, AwayOpDecision>> = AWAY_OP_DECISIONS): string[] {
  const out: string[] = []
  for (const op of listOps({ includeDeprecated: true })) {
    const d = table[op.name]
    if (!d || d.answer !== 'host' || op.tags.localHostGateway) continue
    const routes = allRoutes(op)
    const routeNeedsLeader = routes.some(([m, p]) => awayOf(m, p) === 'needs-leader' || refusedDespiteRow(m, p))
    const byNeedsLeader = !!d.by && answersNeedsLeader(d.by)
    const unlistedWrite = !d.by && op.tags.readonly !== true && (routes.length === 0 || buildsPaths(op))
    if (routeNeedsLeader || byNeedsLeader || unlistedWrite) out.push(op.name)
  }
  return out
}

/**
 * Relayed ops whose companion answer carries task content (a receipt, a target's title), kept from a
 * kept-local task's call by this host's gate alone (kept-local-calls.ts refuses or holds it, final,
 * never relayed): the companion, whose copy holds those tasks (replication/host-private.ts), does not
 * check them itself as it does for a watch and a Brief (companion-field-calls.ts). A gap: it only shrinks.
 */
const HOST_GATE_ONLY = ['task_create', 'task_send', 'session_send']

let calls = 0
/** Whether the daemon's real hold keeps `op`'s sample call when nothing took it. */
function holdsWhenNothingTook(op: string): boolean {
  const sample = ANY_SAMPLES[op] ?? ASK_SAMPLES[op] ?? HELD_PART_SAMPLES[op]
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
  // A thread read is made from a copy that holds none of them (replication/kinds/threads.ts).
  companionRefusesKept: [...Object.keys(COMPANION_FIELD_OPS), ...BOX_THREAD_READS],
  hostActs: HOST_ACTS_OPS,
  daemonAnswers: [CARD_RECORD_OP],
  bridgeAllowed: bridgeAllowed(),
  partOps: partOps(),
  hostGateOnly: HOST_GATE_ONLY,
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
    expect(f.companionRefusesKept).toEqual(['task_watch', 'brief_write', 'thread_list', 'thread_get'])
    expect(holdsWhenNothingTook('thread_update')).toBe(true)
    expect(holdsWhenNothingTook('host_exec')).toBe(false)
    expect(f.keptLocalOps).toEqual(expect.arrayContaining(['board_set', 'thread_update', 'approval_request']))
    // Each kind of rule 7's source finds its rows: a route (the append's POST /tasks/:id/notes, task_update's
    // report), a `by` module, the passthrough; a read answered on the copies is none of them.
    expect(f.partOps).toEqual(expect.arrayContaining(['task_note_write', 'task_update', 'project_tracking_ensure', 'task_create', 'task_start', 'agent_memory_write', 'trigger_update', 'api']))
    for (const op of ['task_get', 'task_list', 'search', 'memory_read', 'health_status', 'link_check']) expect(f.partOps, op).not.toContain(op)
    expect(f.partOps.length).toBeGreaterThan(20)
  })

  it('every read answered here has routes this guard can read, or is listed with them', () => {
    const unread = listOps({ includeDeprecated: true })
      .filter((op) => AWAY_OP_DECISIONS[op.name]?.answer === 'host' && op.tags.readonly === true && !AWAY_OP_DECISIONS[op.name]!.by && !op.tags.localHostGateway)
      .filter((op) => routesOf(op).length === 0 && !handlerCalls(op).some(([, p]) => p) && !op.routes?.length).map((op) => op.name)
    expect(unread.sort(), 'declare the op\'s routes, or list them in READS_BY_BUILT_PATH').toEqual(Object.keys(READS_BY_BUILT_PATH).sort())
  })

  it('a read route that needs the leader says why, so a refusal by route (the passthrough api) is stated: a plugin\'s own route too', () => {
    const silent = ROUTE_TABLE.filter((r) => (r.method === 'GET' || r.method === '*') && (r.localAway ?? r.away) === 'needs-leader' && !r.why).map((r) => `${r.method} ${r.pattern}`)
    expect(silent).toEqual([])
    expect(classify('GET', '/api/plugins/acme/counts')).toMatchObject({ away: 'needs-leader', why: 'plugins_need_mac' })
    expect(AWAY_OP_DECISIONS.api!.companionPart!.why).toContain('a plugin\'s own route')
  })

  it('the refusals of 2026-12-23 that were no needs_leader: another task\'s threads and a conversation elsewhere are stated parts', () => {
    for (const op of ['thread_get', 'thread_list']) {
      // Since a host keeps the Threads of the tasks that live on it (kinds/threads.ts), only another task's need the leader,
      // and the companion answers those of its own machine alone (backup-gateway.ts BOX_THREAD_READS).
      expect(AWAY_OP_DECISIONS[op], op).toMatchObject({ answer: 'host', companionPart: { answer: 'answers' } })
      expect(AWAY_OP_DECISIONS[op]!.companionPart!.why, op).toContain('Any other host\'s call takes nothing there')
      expect(opsAnsweredHere(), op).toContain(op)
    }
    for (const op of ['task_history', 'session_transcript']) expect(AWAY_OP_DECISIONS[op]!.companionPart, op).toMatchObject({ answer: 'refused' })
  })

  it('the observed refusal of a note\'s append is held, and each part the brief named says what the code does', () => {
    expect(AWAY_OP_DECISIONS.task_note_write).toMatchObject({ answer: 'host', companionPart: { answer: 'held' } })
    expect(holdsWhenNothingTook('task_note_write')).toBe(true)
    expect(AWAY_OP_DECISIONS.agent_memory_write!.companionPart).toMatchObject({ answer: 'held' })
    for (const op of ['task_create', 'task_update', 'task_start']) expect(AWAY_OP_DECISIONS[op]!.companionPart, op).toMatchObject({ answer: 'answers', taskContent: true })
    for (const op of ['project_tracking_ensure', 'trigger_update', 'api']) expect(AWAY_OP_DECISIONS[op]!.companionPart, op).toMatchObject({ answer: 'refused' })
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
      'image.save', 'leader.claim', 'leader.control', 'leader.deliver', 'leader.sessions', 'leader.settings', 'leader.start', 'leader.witness', 'markers.find', 'ping',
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
      .toEqual(['task_watch: companion answers with task content, for an op a kept-local task\'s call reaches', 'brief_write: companion answers with task content, for an op a kept-local task\'s call reaches',
        ...BOX_THREAD_READS.map((op) => `${op}: companionPart answers with task content, for an op a kept-local task's call reaches`)])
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

  it('7. a host row some of whose calls need the leader, with no companionPart, or one with none such', () => {
    // A new host op whose route needs the leader: found from the code, its row says nothing of the part.
    const { companionPart: _gone, ...noPart } = AWAY_OP_DECISIONS.project_tracking_ensure!
    expect(companionClassProblems(withRow('project_tracking_ensure', noPart), f))
      .toEqual(['project_tracking_ensure: a host row some of whose calls need the leader, with no companionPart'])
    const fresh = { answer: 'host' as const, why, by: 'src/replica/away-writes.ts' }
    expect(companionClassProblems(withRow('brand_new_op', fresh), { ...f, partOps: [...f.partOps, 'brand_new_op'] }))
      .toEqual(['brand_new_op: a host row some of whose calls need the leader, with no companionPart'])
    // The finder reads a doctored row from the code: a host row whose `by` module answers needs_leader.
    expect(partOps(withRow('task_get', { answer: 'host', why, by: 'src/replica/away-writes.ts' }))).toContain('task_get')
    expect(partOps()).not.toContain('task_get')
    // A part on a row none of whose calls needs the leader, or on a row of the class.
    expect(companionClassProblems(withRow('task_dir', { answer: 'host', why, companionPart: { answer: 'refused', why } }), f))
      .toEqual(['task_dir: a companionPart, but none of its calls needs the leader (read from the code)'])
    expect(companionClassProblems(withRow('task_merge', { ...AWAY_OP_DECISIONS.task_merge!, companionPart: { answer: 'refused', why } }), f))
      .toEqual(['task_merge: a leader row with a companionPart (its `companion` says it)'])
  })

  it('7. a refusal under another name than needs_leader is found from the code: a handler\'s own, and a row for this host\'s sessions only', () => {
    // As they stood on 2026-12-23: the row said "answered here", and nothing of the refusal.
    expect(partOps(withRow('task_history', { answer: 'host', why }))).toContain('task_history')
    expect(companionClassProblems(withRow('task_history', { answer: 'host', why }), f)).toEqual(['task_history: a host row some of whose calls need the leader, with no companionPart'])
    expect(refusedBy(REFUSING, 'GET', '/api/v1/tasks/t1/threads/th-1')).toMatchObject({ file: 'src/web/routes/org-threads-v1.ts' })
    expect(partOps(withRow('thread_get', { answer: 'host', why }))).toContain('thread_get')
    // A handler that refuses on its own line, through a function of its file, or not at all.
    const src = [
      'const gone = 1', 'function onlyThere(res) {', '  if (isFollower()) { sendV1Error(res, 503, \'primary_only\', \'x\'); return true }', '}',
      'r.get(\'/a/:id\', async (req, res) => {', '  if (isFollower()) throw primaryOnly(\'reach\')', '})',
      'r.get(\'/b\', async (req, res) => {', '  if (onlyThere(res)) return', '})',
      // The refusal on a later line of the block, past a comment, or through a helper given as a middleware.
      'r.get(\'/d\', async (req, res) => {', '  if (isFollower()) {', '    // why', '    sendError(res, 501, \'not_supported_cloud\', \'x\')', '    return', '  }', '})',
      'r.get(\'/e\', onlyThere, async (req, res) => {', '  res.json({})', '})',
      // The role asked for something else, and a refusal outside its block.
      'r.get(\'/f\', async (req, res) => {', '  if (isFollower()) {', '    res.json({ templates: [] })', '    return', '  }', '  if (!req.x) sendError(res, 503, \'unavailable\', \'x\')', '})',
      'r.get(\'/g\', async (req, res) => {', '  if (!isFollower()) {', '    res.status(503).end()', '  }', '})',
      'r.get(\'/c\', async (req, res) => {', '  res.json({ role: isFollower() ? \'replica\' : \'primary\' })', '})',
    ].join('\n')
    expect(refusingRoutesOf(src, 'x.ts').map((r) => r.patterns[0])).toEqual(['/api/v1/a/:id', '/api/v1/b', '/api/v1/d', '/api/v1/e'])
    // A router-wide check refuses every route of its file.
    expect(refusingRoutesOf(['r.use((_req, res, next) => {', '  if (isFollower()) {', '    next(new NeedsLeaderError(\'x\', \'y\'))', '    return', '  }', '  next()', '})', 'r.get(\'/h\', async (req, res) => {', '  res.json({})', '})'].join('\n'), 'y.ts')).toHaveLength(1)
    // Files written that way, as they stand.
    for (const [method, p] of [['GET', '/api/v1/subagents'], ['GET', '/api/drawings'], ['POST', '/api/v1/messages']] as const) expect(refusedBy(REFUSING, method, p), p).toBeDefined()
    expect(REFUSING.length).toBeGreaterThan(20)
  })

  it('a part\'s decision meets rules 2 to 5 as a row\'s does', () => {
    const part = (op: string, companionPart: AwayOpDecision['companionPart']) => withRow(op, { ...AWAY_OP_DECISIONS[op]!, companionPart })
    expect(companionClassProblems(part('task_note_write', { answer: 'answers', why, taskContent: false }), f))
      .toEqual(['task_note_write: companionPart answers, but its gateway does not take it'])
    expect(companionClassProblems(part('task_update', { answer: 'refused', why }), f))
      .toEqual(['task_update: its gateway takes it, but the row says companionPart refused'])
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, holdsWhenNothingTook: (op) => op !== 'task_note_write' && holdsWhenNothingTook(op) }))
      .toEqual(['task_note_write: companionPart held, but the daemon does not hold it when nothing took it (HELD_WHEN nothing_took)'])
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, leaderReplays: f.leaderReplays.filter((op) => op !== 'task_note_write') }))
      .toEqual(['task_note_write: companionPart held, but the Mac does not replay it (offline-handover.ts HELD_OPS)'])
    expect(companionClassProblems(part('trigger_update', { answer: 'refused', why: 'no' }), f))
      .toEqual(['trigger_update: companionPart refused with no reason'])
    expect(companionClassProblems(part('task_start', { answer: 'answers', why }), f))
      .toEqual(['task_start: companionPart answers, without saying whether its answer carries task content'])
  })

  it('the host-gate-only list: a gap named on purpose, that only shrinks', () => {
    // Off the list, each answers with task content for an op a kept-local task's call reaches (rule 5).
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, hostGateOnly: [] })).toEqual(HOST_GATE_ONLY.map((op) => `${op}: companionPart answers with task content, for an op a kept-local task's call reaches`))
    // An op that no longer needs the list fails until it leaves it.
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, hostGateOnly: [...HOST_GATE_ONLY, 'task_update'] }))
      .toEqual(['task_update: listed as kept from the companion by the host\'s gate alone, but it no longer answers with task content for such an op: take it off the list'])
  })

  it('the host-only refusals are exactly HOST_ACTS_OPS', () => {
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, hostActs: [...HOST_ACTS_OPS, 'host_load'] }))
      .toEqual(['host_load: in HOST_ACTS_OPS, but its row does not say the host refuses it at once'])
    expect(companionClassProblems(AWAY_OP_DECISIONS, { ...f, hostActs: HOST_ACTS_OPS.filter((op) => op !== 'host_http') }))
      .toEqual(['host_http: refused on the host, but not in HOST_ACTS_OPS (or not a refusal)'])
  })
})
