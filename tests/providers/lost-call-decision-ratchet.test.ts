/**
 * Every op, and every place a `hub_timeout` is made, has a decision for a lost call on an awake
 * machine (src/providers/lost-call-follow.ts recoverLostCall, the one rule both clients use):
 *  - a core op the registry tags readonly is sent again once, under its call id, without op_result
 *    (a plugin's readonly tag does not count: lost-answer.ts);
 *  - any other op is sent again only when op_result says `lost` with `writes_sent: 0`, never when it
 *    wrote or when op_result got no answer.
 * The server's own lost answer (core/peers/lost-answer.ts lostSelfCallError) is faked for each op and
 * carried the way a relay carries it (gateway-core.ts gatewayErrorReplyFields, gatewayReadOnlyOf).
 * A new op runs through the same loop; a new hub_timeout producer fails PRODUCERS below until it
 * says how its client decides.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import '../../src/ops/index.js'
import { getOpOwner, listOps } from '../../src/ops/registry.js'
import { lostSelfCallError } from '../../src/core/peers/lost-answer.js'
import { gatewayErrorReplyFields, gatewayReadOnlyOf, type GatewayErrorCode, type GatewayResponse } from '../../src/providers/gateway-core.js'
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

const OP_RESULT: Record<string, GatewayResponse> = {
  wroteNothing: { ok: true, result: { call_id: 'x', state: 'lost', writes_sent: 0, writes_unanswered: 0 } },
  wrote: { ok: true, result: { call_id: 'x', state: 'lost', writes_sent: 1, writes_unanswered: 0 } },
  noAnswer: { ok: false, error: { code: 'hub_timeout', message: 'primary server timed out' } },
}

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
async function cliResends(lost: GatewayResponse, opResult: GatewayResponse): Promise<number> {
  const c = armAwakeForTest(T0)
  const startedAt = c.mark()
  c.awake(18_000)
  let resends = 0
  await recoverLostCall({
    callId: 'oc-0123456789abcdef', startedAt, rerun: false, waitMs: 90_000, followMs: 1, pauseMs: () => 0, stopOnNoAnswer: true,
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

  it('a read is sent again once under its id; a write only when op_result says it wrote nothing', async () => {
    const wrong: string[] = []
    for (const op of ops) {
      const lost = lostAnswerOf(op)
      for (const [scenario, opResult] of Object.entries(OP_RESULT)) {
        const read = op.tags.readonly && getOpOwner(op.name) === 'core'
        const want = read || scenario === 'wroteNothing' ? 2 : 1
        const mcp = await mcpSends(op.name, lost, opResult)
        if (mcp.sends !== want || !mcp.sameId) wrong.push(`mcp ${op.name} (${scenario}): ${mcp.sends} sends${mcp.sameId ? '' : ', another id'}`)
        const cli = await cliResends(lost, opResult)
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
  'src/providers/daemon-standalone.ts': { decisions: ['op_result', 'op_result', 'wait_spent'], why: 'the companion did not answer; the daemon restarted under it; the relay\'s whole wait ran out' },
  'src/providers/follower-gateway-core.ts': { decisions: ['op_result'], why: 'this host\'s own server did not answer: the daemon has no word from a server on what the op is' },
  'src/replica/host-call-entry.ts': { decisions: ['op_result', 'op_result'], why: 'the host call entry lost its daemon\'s answer: no server spoke' },
  'src/providers/wn-cli.ts': { decisions: ['wait_spent', 'wait_spent'], why: 'the CLI\'s own socket wait ran out' },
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
