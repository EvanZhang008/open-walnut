/**
 * Every op, and every place a `hub_timeout` is made, has a decision for a lost call on an awake
 * machine (src/providers/lost-call-follow.ts recoverLostCall, the one rule both clients use):
 *  - an op the registry tags readonly is sent again once, under its call id, without op_result;
 *  - any other op is sent again only when op_result says `lost` with `writes_sent: 0`, never when it
 *    wrote or when op_result got no answer.
 * The server's own lost answer (capability-router.ts lostSelfCallError) is faked for each op and
 * carried the way a relay carries it (gateway-core.ts gatewayErrorReplyFields, gatewayReadOnlyOf).
 * A new op runs through the same loop; a new hub_timeout producer fails PRODUCERS below until it
 * says how its client decides.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import '../../src/ops/index.js'
import { listOps } from '../../src/ops/registry.js'
import { lostSelfCallError } from '../../src/core/peers/capability-router.js'
import { gatewayErrorReplyFields, gatewayReadOnlyOf, type GatewayErrorCode, type GatewayResponse } from '../../src/providers/gateway-core.js'
import { createWalnutMcpHandler } from '../../src/providers/walnut-mcp-stdio.js'
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js'
import { armAwakeForTest, recoverLostCall } from './lost-call-test-kit.js'

const ROOT = path.resolve(__dirname, '../..')
const T0 = 1_700_000_000_000
afterEach(() => { __resetSleepLedgerForTest(null) })

/** The server's lost self-call for `op`, as the host's client gets it from its daemon. */
function lostAnswerOf(op: { name: string; tags: { readonly: boolean } }): GatewayResponse {
  const out = lostSelfCallError(op, { message: 'Walnut request timed out after 10000ms: GET /x' })
  if (out.ok) throw new Error('a lost self-call answered ok')
  const wire = gatewayErrorReplyFields(out.error)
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
  const handle = createWalnutMcpHandler({ request, formatError: (e) => [e.message], lostFollowMs: 1, callWaitMs: 60_000 })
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
    callId: 'oc-0123456789abcdef', startedAt, rerun: false, waitMs: 90_000, followMs: 1,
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
        const want = op.tags.readonly || scenario === 'wroteNothing' ? 2 : 1
        const mcp = await mcpSends(op.name, lost, opResult)
        if (mcp.sends !== want || !mcp.sameId) wrong.push(`mcp ${op.name} (${scenario}): ${mcp.sends} sends${mcp.sameId ? '' : ', another id'}`)
        const cli = await cliResends(lost, opResult)
        if (cli !== want - 1) wrong.push(`cli ${op.name} (${scenario}): ${cli} resends`)
      }
    }
    expect(wrong).toEqual([])
  })
})

/**
 * Every place that makes a `hub_timeout`, by file, with how many and how its client decides. `stamps`:
 * it says `readOnly` for a read (the client sends it again at once); `op_result`: the client asks
 * op_result and sends it again only when that says nothing can apply twice; `not a session client`:
 * no MCP server or CLI reads it as a call's answer.
 */
const PRODUCERS: Record<string, { count: number; decision: string }> = {
  'src/core/peers/capability-router.ts': { count: 1, decision: 'stamps: the op registry tags the op readonly (lostSelfCallError)' },
  'src/providers/daemon-standalone.ts': { count: 3, decision: 'stamps the relay timeout from the server hello readOps; the companion\'s and the daemon restart\'s: op_result' },
  'src/providers/follower-gateway-core.ts': { count: 1, decision: 'op_result: this host\'s own server did not answer' },
  'src/core/leader/backup-gateway.ts': { count: 1, decision: 'op_result: the companion\'s bridge carries no readOnly' },
  'src/replica/host-call-entry.ts': { count: 2, decision: 'op_result: the host call entry lost its daemon\'s answer' },
  'src/providers/wn-cli.ts': { count: 2, decision: 'the CLI\'s own socket wait ran out: nothing of its wait is left to send it again in' },
  'src/providers/plugin-job-harness.ts': { count: 1, decision: 'not a session client: a plugin job reads the error' },
  'src/providers/tool-call-output.ts': { count: 1, decision: 'not a session client: a label real use counts' },
}

/** A line that makes the code, as against one that reads it, lists it, or reports it. */
const MAKES = /'hub_timeout'/
const READS = /[!=]== 'hub_timeout'|case 'hub_timeout'|\| 'hub_timeout'\s*$|NO_ANSWER_CODES|noAnswer\(|keepNoAnswer\(/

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
  it('names how its client decides', () => {
    const found: Record<string, number> = {}
    for (const file of sourceFiles(path.join(ROOT, 'src'))) {
      const n = fs.readFileSync(file, 'utf-8').split('\n').filter((l) => MAKES.test(l) && !READS.test(l)).length
      if (n) found[path.relative(ROOT, file)] = n
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(PRODUCERS).map(([f, p]) => [f, p.count])))
  })

  it('both session clients decide through the one rule', () => {
    for (const file of ['src/providers/walnut-mcp-stdio.ts', 'src/providers/wn-cli.ts']) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf-8')
      expect(src, file).toMatch(/recoverLostCall\(/)
      expect(src, file).not.toMatch(/followLostCall|resendIsSafe|sleptSince/)
    }
  })
})
