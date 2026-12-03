/**
 * walnut approve "<what>" [--timeout 10m] [--detail <file>|-] [--why "<line>"] [--json]
 *   [--single-use] [--request-only | --approval <id>]
 * — block until a person approves (exit 0), denies (1), or nobody answers in time (2); with
 * --request-only, ask and exit 4 for a later --approval run. The loop is
 * core/approvals/cli-core.ts, shared with the remote hosts' CLI (wn-cli.ts).
 */
import fs from 'node:fs'
import { executeOp } from '../ops/index.js'
import { LOCAL_ORIGIN } from '../lib/caller-origin.js'
import { APPROVE_EXIT, APPROVE_USAGE, onProcessInterrupt, parseApproveArgv, runApprove, type OpCallResult } from '../core/approvals/cli-core.js'

/** Codes that say the server could not answer now (the Mac away, a fault): the CLI tries again. */
const PASSING = new Set(['leader_only', 'internal'])

/** "Walnut API error (approval_used): …" -> a definite refusal with its code; anything else is the link. */
export function opFailure(message: string): OpCallResult {
  const m = /^Walnut API error \(([a-z][a-z0-9_]*)\)/.exec(message)
  if (m && !PASSING.has(m[1])) return { ok: false, message, status: 400, code: m[1] }
  return { ok: false, message }
}

export async function readDetail(from: string | undefined): Promise<string | undefined> {
  if (!from) return undefined
  if (from === '-') {
    const chunks: Buffer[] = []
    for await (const c of process.stdin) chunks.push(c as Buffer)
    return Buffer.concat(chunks).toString('utf8')
  }
  return fs.readFileSync(from, 'utf8')
}

export async function runApproveCommand(argv: string[]): Promise<void> {
  const parsed = parseApproveArgv(argv)
  if (!parsed.ok) {
    console.error(`walnut approve: ${parsed.error}\n${APPROVE_USAGE}`)
    process.exitCode = APPROVE_EXIT.error
    return
  }
  let detail: string | undefined
  try {
    detail = await readDetail(parsed.detailFrom)
  } catch (err) {
    console.error(`walnut approve: cannot read --detail ${parsed.detailFrom}: ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = APPROVE_EXIT.error
    return
  }
  const { cliOpCaller } = await import('../lib/cli-sender.js')
  const caller = cliOpCaller()
  const code = await runApprove({
    what: parsed.what, detail, timeoutMs: parsed.timeoutMs, json: parsed.json,
    cwd: process.cwd(), ...(parsed.command ? { command: parsed.command } : {}),
    ...(parsed.why ? { why: parsed.why } : {}),
    ...(parsed.singleUse ? { singleUse: true } : {}),
    ...(parsed.requestOnly ? { requestOnly: true } : {}),
    ...(parsed.screenPass ? { screenPass: true } : {}),
    ...terminalSessionArg(process.env),
    ...(parsed.approvalId ? { approvalId: parsed.approvalId } : {}),
    ...(process.env.WALNUT_SESSION_ID ? { askerSession: process.env.WALNUT_SESSION_ID } : {}),
  }, {
    call: async (name, args) => {
      const r = await executeOp(name, args, { origin: LOCAL_ORIGIN, ...caller })
      return r.ok ? { ok: true, result: r.result } : opFailure(r.message)
    },
    say: (line) => console.error(line),
    out: (line) => console.log(line),
    onInterrupt: onProcessInterrupt,
  })
  process.exitCode = code
}

export async function runApprovalsList(all: boolean, globals: { json?: boolean }): Promise<void> {
  const { cliOpCaller } = await import('../lib/cli-sender.js')
  const r = await executeOp('approval_list', all ? { status: 'all' } : {}, { origin: LOCAL_ORIGIN, ...cliOpCaller() })
  if (!r.ok) {
    console.error(r.message)
    process.exitCode = 1
    return
  }
  const body = r.result as { approvals: Array<Record<string, any>> }
  if (globals.json) { console.log(JSON.stringify(body)); return }
  if (body.approvals.length === 0) console.log(all ? 'No approvals in the last 30 days.' : 'No approval is waiting.')
  for (const a of body.approvals) {
    const who = a.answer ? ` (${a.answer.decision} on ${a.answer.device?.name ?? '?'}, ${a.answer.at})` : ''
    console.log(`${a.id}  ${a.status.padEnd(8)} ${a.what}  [${a.requester?.host ?? '?'}]${who}`)
  }
}

/** A command typed in a task terminal Walnut opened names that terminal, never a session. */
function terminalSessionArg(env: NodeJS.ProcessEnv): { terminalSession?: string } {
  if ((env.WALNUT_SESSION_ID ?? '').trim()) return {}
  const t = (env.WALNUT_TERMINAL_SESSION_ID ?? '').trim()
  return t ? { terminalSession: t } : {}
}
