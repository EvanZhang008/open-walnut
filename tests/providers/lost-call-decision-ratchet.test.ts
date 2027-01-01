/**
 * Every op, and every place a `hub_timeout` is made, has a decision for a lost call on an awake
 * machine (src/providers/lost-call-follow.ts recoverLostCall, the one rule both clients use):
 *  - a core op the registry tags readonly is sent again once, under its call id, without op_result
 *    (a plugin's readonly tag does not count: lost-answer.ts);
 *  - any other op is sent again only when op_result says `lost` with `writes_sent: 0`, never when it
 *    wrote or when op_result got no answer.
 * The server's own lost answer (core/peers/lost-answer.ts lostSelfCallError) is faked for each op and
 * carried the way a relay carries it (gateway-core.ts gatewayErrorReplyFields, gatewayReadOnlyOf).
 *  - a write its caller made idempotent by its own run id (host_exec and host_exec_pinned under their
 *    `job_id`, host-exec-run-id.ts idempotentByRunId) is sent again after any ended op_result read, and
 *    its relay goes to the next server run (relayMayResendTo). Every op that runs commands or takes a
 *    caller-chosen id sits in RESENT_BY_OWN_ID or NEVER_RESENT_BY_OWN_ID below.
 * A new op runs through the same loop; a new hub_timeout producer fails PRODUCERS below until it
 * says how its client decides.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import '../../src/ops/index.js'
import { definePluginOp, getOpOwner, listOps, removePluginOps } from '../../src/ops/registry.js'
import { z } from 'zod'
import { lostSelfCallError } from '../../src/core/peers/lost-answer.js'
import { gatewayErrorReplyFields, gatewayReadOnlyOf, relayMayResendTo, relayWaitsOutServerStop, type GatewayErrorCode, type GatewayResponse } from '../../src/providers/gateway-core.js'
import { idempotentByRunId, RUN_ID_IDEMPOTENT_OPS } from '../../src/providers/host-exec-run-id.js'
import { createWalnutMcpHandler } from '../../src/providers/walnut-mcp-stdio.js'
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js'
import { armAwakeForTest, recoverLostCall } from './lost-call-test-kit.js'

const ROOT = path.resolve(__dirname, '../..')
const T0 = 1_700_000_000_000
afterEach(() => { __resetSleepLedgerForTest(null) })

/** The server's lost self-call for `op`, as the host's client gets it from its daemon. */
function lostAnswerOf(op: { name: string; tags: { readonly: boolean } }, owner = getOpOwner(op.name)): GatewayResponse {
  const wire = gatewayErrorReplyFields(lostSelfCallError(op, { message: 'Walnut request timed out after 10000ms: GET /x' }, owner))
  return { ok: false, error: { code: wire.errorCode as GatewayErrorCode, message: wire.error, ...gatewayReadOnlyOf(wire.readOnly) } }
}

/** What op_result may say. `unknownLater`: a server run that booted after the call left (a restart under it). */
const OP_RESULT: Record<string, GatewayResponse> = {
  wroteNothing: { ok: true, result: { call_id: 'x', state: 'lost', writes_sent: 0, writes_unanswered: 0 } },
  wrote: { ok: true, result: { call_id: 'x', state: 'lost', writes_sent: 1, writes_unanswered: 0, resend_ids: true } },
  lostUnanswered: { ok: true, result: { call_id: 'x', state: 'lost', writes_sent: 1, writes_unanswered: 1, resend_ids: true } },
  /** A run-id call op_result holds: no write counted for it. */
  ownRunLost: { ok: true, result: { call_id: 'x', state: 'lost', own_run_id: true, job_id: 'hx-1', resend_ids: true } },
  unknownEarlier: { ok: true, result: { call_id: 'x', state: 'unknown', held_since: new Date(T0 - 60_000).toISOString() } },
  unknownLater: { ok: true, result: { call_id: 'x', state: 'unknown', held_since: new Date(T0 + 5_000).toISOString(), resend_ids: true } },
  /** A server rolled back to a build that keeps no run ids says nothing of them: such a call is not sent again to it. */
  unknownLaterOldServer: { ok: true, result: { call_id: 'x', state: 'unknown', held_since: new Date(T0 + 5_000).toISOString() } },
  lostOldServer: { ok: true, result: { call_id: 'x', state: 'lost', writes_sent: 1, writes_unanswered: 1 } },
  /** An older server: unknown and no word of when it started holding calls. */
  unknownNoSince: { ok: true, result: { call_id: 'x', state: 'unknown' } },
  noAnswer: { ok: false, error: { code: 'hub_timeout', message: 'primary server timed out' } },
}
/** The reads that say the call ended with no answer kept, and what op_result's own rule sends again. */
const ENDED = new Set(['wroteNothing', 'wrote', 'lostUnanswered', 'ownRunLost', 'unknownEarlier', 'unknownLater'])
const NOTHING_APPLIED = new Set(['wroteNothing', 'unknownEarlier'])

/**
 * Every non-readonly op that runs commands or takes a caller-chosen run, copy, job, request or
 * attempt id, by where a lost call of it goes. A new such op in neither list fails below: say
 * which, and why (a resend by its own id needs a second run to be impossible, in the server and
 * after its restart, and a test for it).
 */
const RESENT_BY_OWN_ID: Record<string, string> = {
  host_exec: 'job_id: the server answers a repeated id with its run; after a restart the target daemon refuses a duplicate (job_exists) and the server reads the run',
  host_exec_pinned: 'the same job_id rule, under an approval grant',
}
const NEVER_RESENT_BY_OWN_ID: Record<string, string> = {
  host_copy: 'copy_id lives in the server\'s memory only: a restart forgets the copy, so a second one would start',
  host_exec_stop: 'names a job to stop, not a run to start',
  task_start: 'start_attempt_id dedupes within the task\'s own store, not across a lost relay',
  session_start: 'start_attempt_id dedupes within the task\'s own store, not across a lost relay',
  task_create: 'start_attempt_id (the same dedupe) with a task to create',
  approval_request: 'a command to approve: a second request is a second card',
  password_use: 'a command run with a secret: never twice',
  browser: 'request_id names one page action: a second one acts again',
  trigger_create: 'its `run` script is the trigger\'s check, not a call to execute once',
  trigger_update: 'its `run` script is the trigger\'s check, not a call to execute once',
  trigger_test: 'runs the trigger\'s check: its result is read, never replayed',
  thread_benchmark: 'its `run` flag starts a count of one node',
}
const COMMAND_KEYS = /^(command|argv|script|run)$/
const CALLER_CHOSEN_ID_KEYS = /^(job|copy|run|request|start_attempt|idempotency|dedupe)_id$/

/** How many times the MCP server sent `name` for one tools/call whose first answer was `lost`. */
async function mcpSends(name: string, lost: GatewayResponse, opResult: GatewayResponse): Promise<{ sends: number; sameId: boolean }> {
  const c = armAwakeForTest(T0)
  const ids: string[] = []
  const request = async (_op: string, payload: Record<string, unknown>): Promise<GatewayResponse> => {
    // The follow's read names the lost call (op_result's own call, under test too, names none).
    if (payload.name === 'op_result' && (payload.args as { call_id?: unknown } | undefined)?.call_id !== undefined) return opResult
    ids.push(String(payload.callId))
    if (ids.length === 1) { c.awake(18_000); return lost }
    return { ok: true, result: {} }
  }
  const handle = createWalnutMcpHandler({ request, formatError: (e) => [e.message], lostFollowMs: 1, lostPauseMs: 0, callWaitMs: 60_000 })
  await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } })
  return { sends: ids.length, sameId: ids.every((id) => id === ids[0]) }
}

/** The CLI's decision for the same answer: it reads `readOnly` off the lost answer alone (wn-cli.ts). */
async function cliResends(lost: GatewayResponse, opResult: GatewayResponse, idempotent = false): Promise<number> {
  const c = armAwakeForTest(T0)
  const startedAt = c.mark()
  c.awake(18_000)
  let resends = 0
  await recoverLostCall({
    callId: 'oc-0123456789abcdef', startedAt, rerun: false, idempotent, waitMs: 90_000, followMs: 1, pauseMs: () => 0, stopOnNoAnswer: true,
    readOnly: !lost.ok && lost.error.readOnly === true,
    read: async () => opResult, resend: async () => { resends++; return { ok: true, result: {} } },
  })
  return resends
}

describe('a lost call on an awake machine, for every op', () => {
  const ops = listOps({ includeDeprecated: true })

  it('walks the whole registry', () => {
    expect(ops.length).toBeGreaterThan(50)
    expect(ops.some((op) => op.tags.readonly)).toBe(true)
    expect(ops.some((op) => !op.tags.readonly)).toBe(true)
  })

  it('a read is sent again once under its id; a write when op_result says it wrote nothing, or when its own run id makes a second run impossible', async () => {
    const wrong: string[] = []
    for (const op of ops) {
      const lost = lostAnswerOf(op)
      const own = idempotentByRunId(op.name, { job_id: 'hx-1', copy_id: 'hc-1' })
      for (const [scenario, opResult] of Object.entries(OP_RESULT)) {
        const read = op.tags.readonly && getOpOwner(op.name) === 'core'
        const want = read || NOTHING_APPLIED.has(scenario) || (own && ENDED.has(scenario)) ? 2 : 1
        const mcp = await mcpSends(op.name, lost, opResult)
        if (mcp.sends !== want || !mcp.sameId) wrong.push(`mcp ${op.name} (${scenario}): ${mcp.sends} sends${mcp.sameId ? '' : ', another id'}`)
        const cli = await cliResends(lost, opResult, own)
        if (cli !== want - 1) wrong.push(`cli ${op.name} (${scenario}): ${cli} resends`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('a plugin\'s readonly op is decided as a write: its tag alone never sends it again', async () => {
    const lost = lostAnswerOf({ name: 'acme_read', tags: { readonly: true } }, 'acme')
    expect(!lost.ok && lost.error.readOnly).toBeFalsy()
    expect((await mcpSends('acme_read', lost, OP_RESULT.noAnswer)).sends).toBe(1)
    expect(await cliResends(lost, OP_RESULT.noAnswer)).toBe(0)
  })
})

/** The write ops that run commands or take a caller-chosen id: each must be in a list below. */
function needingAList(ops: Array<{ name: string; tags: { readonly: boolean }; input: Record<string, unknown> }>): string[] {
  return ops.filter((op) => !op.tags.readonly && Object.keys(op.input).some((k) => COMMAND_KEYS.test(k) || CALLER_CHOSEN_ID_KEYS.test(k))).map((op) => op.name)
}
const unlisted = (names: string[]) => names.filter((n) => !(n in RESENT_BY_OWN_ID) && !(n in NEVER_RESENT_BY_OWN_ID))

describe('a write its caller made idempotent by its own run id', () => {
  const ops = listOps({ includeDeprecated: true })
  const inScope = needingAList(ops)

  it('every op that runs commands or takes a caller-chosen id is in exactly one of the two lists', () => {
    const listed = [...Object.keys(RESENT_BY_OWN_ID), ...Object.keys(NEVER_RESENT_BY_OWN_ID)]
    expect(unlisted(inScope), 'name each new op in RESENT_BY_OWN_ID or NEVER_RESENT_BY_OWN_ID').toEqual([])
    expect(listed.filter((n) => !inScope.includes(n)), 'a listed op that no longer matches').toEqual([])
    expect(Object.keys(RESENT_BY_OWN_ID).filter((n) => n in NEVER_RESENT_BY_OWN_ID)).toEqual([])
  })

  it('a new id-bearing or command-running write op in neither list fails the check (self-test)', () => {
    const fake = (name: string, readonly: boolean, key: string) => ({ name, tags: { readonly }, input: { [key]: {} } })
    expect(unlisted(needingAList([
      fake('fake_run', false, 'command'), fake('fake_job', false, 'job_id'), fake('fake_copy', false, 'copy_id'), fake('fake_attempt', false, 'start_attempt_id'),
      // a read, an op with only an existing task's id, and a listed op pass
      fake('fake_read', true, 'job_id'), fake('fake_plain', false, 'task_id'), fake('host_copy', false, 'copy_id'),
    ]))).toEqual(['fake_run', 'fake_job', 'fake_copy', 'fake_attempt'])
    // And through the registry: a plugin's op that takes a job_id is found.
    definePluginOp('acme', { name: 'acme_job', title: 't', description: 't', input: { job_id: z.string().optional() }, bind: { method: 'POST', path: '/acme' }, tags: { readonly: false, remote: 'allow' } })
    try { expect(unlisted(needingAList(listOps({ includeDeprecated: true })))).toEqual(['acme_job']) } finally { removePluginOps('acme') }
  })

  it('the clients\' predicate says yes for exactly the first list, and only with its id set', () => {
    expect([...RUN_ID_IDEMPOTENT_OPS].sort()).toEqual(Object.keys(RESENT_BY_OWN_ID).sort())
    for (const name of Object.keys(RESENT_BY_OWN_ID)) {
      expect(idempotentByRunId(name, { job_id: 'hx-1' }), name).toBe(true)
      expect(idempotentByRunId(name, {}), name).toBe(false)
      expect(idempotentByRunId(name, { job_id: '' }), name).toBe(false)
    }
    for (const name of Object.keys(NEVER_RESENT_BY_OWN_ID)) {
      expect(idempotentByRunId(name, { job_id: 'hx-1', copy_id: 'hc-1', start_attempt_id: 'a-1' }), name).toBe(false)
    }
    expect(idempotentByRunId(undefined, { job_id: 'hx-1' })).toBe(false)
  })

  it('its relay goes to a different server run, and waits out a stopping one; any other write does not', () => {
    const relay = { run: 'r1', readable: false }
    for (const name of Object.keys(RESENT_BY_OWN_ID)) {
      const idempotent = idempotentByRunId(name, { job_id: 'hx-1' })
      // to a server that says in its hello it keeps run ids; an older one gets it only in its own run
      expect(relayMayResendTo({ ...relay, idempotent }, 'r2', false, true), name).toBe(true)
      expect(relayMayResendTo({ ...relay, idempotent }, undefined, false, true), name).toBe(true)
      expect(relayMayResendTo({ ...relay, idempotent }, 'r2'), name).toBe(false)
      expect(relayMayResendTo({ ...relay, idempotent }, 'r1'), name).toBe(true)
      expect(relayWaitsOutServerStop({ apiCode: 'server_restarting', readable: false, readOnly: false, idempotent, leftMs: 10_000, minMs: 2_000 }), name).toBe(true)
    }
    for (const name of Object.keys(NEVER_RESENT_BY_OWN_ID)) {
      const idempotent = idempotentByRunId(name, { job_id: 'hx-1', copy_id: 'hc-1' })
      expect(relayMayResendTo({ ...relay, idempotent }, 'r2', false, true), name).toBe(false)
      expect(relayWaitsOutServerStop({ apiCode: 'server_restarting', readable: false, readOnly: false, idempotent, leftMs: 10_000, minMs: 2_000 }), name).toBe(false)
    }
  })

  it('is sent again after op_result says unknown since a later server start, or lost with a write unanswered', async () => {
    const wrong: string[] = []
    for (const name of Object.keys(RESENT_BY_OWN_ID)) {
      const lost = lostAnswerOf({ name, tags: { readonly: false } })
      for (const scenario of ['unknownLater', 'lostUnanswered', 'wrote', 'ownRunLost']) {
        const mcp = await mcpSends(name, lost, OP_RESULT[scenario])
        if (mcp.sends !== 2 || !mcp.sameId) wrong.push(`mcp ${name} (${scenario}): ${mcp.sends} sends`)
        if ((await cliResends(lost, OP_RESULT[scenario], true)) !== 1) wrong.push(`cli ${name} (${scenario})`)
      }
      // Not to a server that does not say it keeps run ids.
      for (const scenario of ['unknownLaterOldServer', 'lostOldServer']) {
        if ((await mcpSends(name, lost, OP_RESULT[scenario])).sends !== 1) wrong.push(`mcp ${name} (${scenario}): sent again`)
        if ((await cliResends(lost, OP_RESULT[scenario], true)) !== 0) wrong.push(`cli ${name} (${scenario}): sent again`)
      }
      // Not when op_result got no answer, or the call is still running: nothing says it ended.
      if ((await mcpSends(name, lost, OP_RESULT.noAnswer)).sends !== 1) wrong.push(`mcp ${name} (noAnswer)`)
    }
    expect(wrong).toEqual([])
  })

  it('host_copy is never sent again: its copy id is in the server\'s memory only', async () => {
    const lost = lostAnswerOf({ name: 'host_copy', tags: { readonly: false } })
    for (const scenario of ['wrote', 'lostUnanswered', 'unknownLater']) {
      expect((await mcpSends('host_copy', lost, OP_RESULT[scenario])).sends, scenario).toBe(1)
      expect(await cliResends(lost, OP_RESULT[scenario], idempotentByRunId('host_copy', { copy_id: 'hc-1' })), scenario).toBe(0)
    }
    expect(relayMayResendTo({ run: 'r1', readable: false, idempotent: idempotentByRunId('host_copy', { copy_id: 'hc-1' }) }, 'r2', false, true)).toBe(false)
  })
})

/**
 * How a producer's client decides: `stamps` says `readOnly` for a core read (sent again at once);
 * `op_result` leaves it to op_result's rule; `wait_spent` comes once the caller's whole wait is gone,
 * so nothing is sent again; `not_a_session_client` is read by no MCP server or CLI as a call's answer.
 */
const DECISIONS = ['stamps', 'op_result', 'wait_spent', 'not_a_session_client'] as const
type Decision = typeof DECISIONS[number]

/** Every place that makes a `hub_timeout`, by file: one decision per place, in file order, and why. */
const PRODUCERS: Record<string, { decisions: Decision[]; why: string }> = {
  'src/core/peers/lost-answer.ts': { decisions: ['stamps'], why: 'the server\'s lost self-call, on the leader\'s relay and the companion\'s (core ops only)' },
  'src/providers/daemon-standalone.ts': { decisions: ['op_result', 'op_result', 'op_result', 'op_result', 'wait_spent'], why: 'the server of the companion\'s own machine went silent with the call; the companion did not answer; a task write sent to it before, asked again with nobody leading; the daemon restarted under it; the relay\'s whole wait ran out' },
  'src/providers/follower-gateway-core.ts': { decisions: ['op_result'], why: 'this host\'s own server did not answer: the daemon has no word from a server on what the op is' },
  'src/core/leader/backup-gateway.ts': { decisions: ['op_result'], why: 'the companion\'s delivery to another host got no answer: no server spoke on whether it was written' },
  'src/providers/offline-host-core.ts': { decisions: ['op_result', 'op_result', 'op_result', 'op_result', 'op_result', 'op_result'], why: 'a message, and a create with no key, the leader had before it went away and nothing here shows (leader-had-core.ts: the same call asked again hears the same, and writes nothing); a message whose stopped session this host started may be in it (startMayHaveRun: a retry is answered from its `unsure` record, never sent again); an answer this host relayed to another host through the companion got no answer (its own away answer, its own server\'s answer, and a list of askers none of which it answered for sure): no server spoke on whether it was written' },
  'src/replica/away-replies.ts': { decisions: ['op_result'], why: 'a list of askers whose answers this host\'s server relayed and none came back for sure: no server spoke on whether they were written' },
  'src/replica/local-calls.ts': { decisions: ['op_result'], why: 'the code of a route\'s own "it may have run", passed on as it is' },
  'src/replica/host-call-entry.ts': { decisions: ['op_result', 'op_result'], why: 'the host call entry lost its daemon\'s answer: no server spoke' },
  'src/ops/restart-ride.ts': { decisions: ['op_result'], why: 'the Mac\'s own CLI reads op_result through an op; a read that got no answer is the no-answer word recoverLostCall follows' },
  'src/providers/wn-cli.ts': { decisions: ['wait_spent', 'op_result', 'wait_spent'], why: 'the CLI\'s own socket wait ran out; what op_result says the writes of a cut call did is told; the call ended lost' },
  'src/providers/lost-call-follow.ts': { decisions: ['op_result'], why: 'stoppedUnderCall, the one answer every client makes of a socket that broke after the send: this host\'s server went away under it, and its relay with it' },
  'src/providers/plugin-job-harness.ts': { decisions: ['not_a_session_client'], why: 'a plugin job reads the error' },
  'src/providers/tool-call-output.ts': { decisions: ['not_a_session_client'], why: 'a label real use counts' },
}

/** The code as a string in either quotes, on a line of code (not a comment), that makes it rather than reads or lists it (a backquoted one is prose). */
const MAKES = /(['"])hub_timeout\1/
const READS = /[!=]==\s*(['"])hub_timeout\1|case (['"])hub_timeout\2|\|\s*(['"])hub_timeout\3\s*$|NO_ANSWER_CODES|noAnswer\(|keepNoAnswer\(/
const COMMENT = /^\s*(\/\/|\*|\/\*)/

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p)
  }
  return out
}

describe('every hub_timeout producer', () => {
  it('names how its client decides, from the fixed set', () => {
    const found: Record<string, number> = {}
    for (const file of sourceFiles(path.join(ROOT, 'src'))) {
      const n = fs.readFileSync(file, 'utf-8').split('\n').filter((l) => !COMMENT.test(l) && MAKES.test(l) && !READS.test(l)).length
      if (n) found[path.relative(ROOT, file)] = n
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(PRODUCERS).map(([f, p]) => [f, p.decisions.length])))
    for (const p of Object.values(PRODUCERS)) for (const d of p.decisions) expect(DECISIONS).toContain(d)
  })

  it('every server that answers a lost self-call builds it the one way', () => {
    for (const file of ['src/core/peers/capability-router.ts', 'src/core/leader/backup-gateway.ts']) {
      expect(fs.readFileSync(path.join(ROOT, file), 'utf-8'), file).toMatch(/lostSelfCallError\(/)
    }
  })

  it('every session client decides through the one rule', () => {
    for (const file of ['src/providers/walnut-mcp-stdio.ts', 'src/providers/wn-cli.ts', 'src/ops/restart-ride.ts']) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf-8')
      expect(src, file).toMatch(/recoverLostCall\(/)
      expect(src, file).not.toMatch(/followLostCall|resendIsSafe|sleptSince/)
    }
  })
})
