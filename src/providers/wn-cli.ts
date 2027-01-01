/**
 * `walnut` — the on-host peer-session CLI (plan: P1 agent gateway, §4).
 *
 * Bundled into the daemon binary; the daemon's argv dispatch calls
 * `runWalnutCli(process.argv.slice(3))` when invoked as `daemon walnut ...`
 * ('walnut' is the canonical dispatch keyword; the daemon also still answers the
 * deprecated 'wn' keyword because shims written by daemons already deployed in
 * the field say `wn`. The on-PATH `walnut` is a 2-line shim the daemon writes).
 * Zero configuration: it reads WALNUT_AGENT_SOCKET +
 * WALNUT_SESSION_ID from the environment when Walnut injected them, otherwise
 * falls back to the well-known socket path and the 'external' caller label
 * (see resolveWalnutCliEndpoint), and speaks one NDJSON request/response over the
 * daemon's unix socket.
 *
 * Parsing and formatting are pure exported functions so L1 tests cover the
 * whole command surface without a socket.
 *
 * FILENAME: still `wn-cli.ts` on purpose. The user-facing `wn` name is retired
 * and every symbol in here now reads `walnut`, but the file rename is deferred
 * (concurrent uncommitted work lives in this file, and the name is referenced by
 * scripts/build-daemon.sh + the daemon version hash list). Rename the file in a
 * separate, mechanical commit.
 */
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { GatewayError, GatewayErrorCode, GatewayOp, GatewayRequest, GatewayResponse } from './gateway-core.js'
import { EXTERNAL_CALLER_SID, wellKnownGatewaySocketPaths } from './gateway-core.js'
import { unknownOption } from '../ops/arg-hints.js'
import { senderFields } from '../lib/cli-sender.js'
import { saysAskAgain } from './follower-gateway-core.js'
import {
  GATEWAY_ANSWER_SLACK_MS, GATEWAY_WAIT_NOTICE_MS, WALNUT_CLI_TIMEOUT_MS, cliWaitMs, gatewayLineAgain, gatewayListLine, mcpWaitMs, testRunArg, toolsCallLine, toolsCallLineWithin, waitNoticeText,
  type GatewayLine,
} from './gateway-request.js'
import { withFileLock } from '../utils/file-lock.js'
import { opFailure, waitThroughRestart } from '../lib/wait-through-restart.js'
import { createHostCallClient } from './host-call-client-core.js'
import { pinOwnSet } from './own-walnut-first.js'
import { GATEWAY_INLINE_ARGS_MAX_BYTES, classifyArgsSource, parseToolArgs, trailingArgsMessage } from './tool-args-source.js'
import {
  classifyTemplateGateway, templateCheckGap, templateCheckInput, templateCheckReplyMs, templateCheckRequestInput,
} from './trigger-check-core.js'
import { SKILL_POINTER, formatOpHelp, formatToolsTable, inGroup, type ToolGroupRow, type ToolRow } from '../ops/op-help.js'
import { failureOnStdout, gatewayFailureCode, jobFailureCode, renderToolCallFailure, splitToolsJsonFlag, toolCallFailure } from './tool-call-output.js'
import { CLIENT_REFUSAL_CODES, reportRefusedCheckCall } from './check-call-report.js'
import { CLI_EXPORT_CODE, cliExportRefusal, holdsUserData, stdoutFile, workPlaces } from './cli-export-brake.js'
import { BAD_ANSWER, ENTRY_LOST, NO_REPLY, awayLines, brokeAfterSend, callerRunId, catalogAwayLines, dropRunId, idempotentByRunId, linesOnSignal, lostRunLines, namedOnSignal, neverSent, refusedRunId } from './host-exec-run-id.js'
import { NO_ANSWER_CODES, hubAnswered, noAnswerSpoolFile, spoolNoAnswer, tellSpooledNoAnswers } from '../lib/no-answer-report.js'
import { CALL_ID_ARG, callIdFor, callIdInJsonText, isCallId, lostCallDetail, lostCallLines, newCallId } from '../lib/op-call-id.js'
import { AFTER_WAKE_CALLER_GRACE_MS, awakeStopwatch, setAwakeTimeout, type AwakeTimer } from '../lib/awake-deadline.js'
import { callStarted, followWithinWaitMs, gatewayRelayOnLinkOf, keptWords, lostDetailShown, recoverLostCall, stoppedUnderCall } from './lost-call-follow.js'
import { argsWithWaitLeft, clientDefaultWaitMs } from '../ops/wait-args.js'
import { PROGRAM_CLIENT, cliAnswerText } from '../lib/tool-answer-size.js'
import { answerForShell } from '../lib/tool-answer-fit.js'
import { nothingListens } from '../lib/nothing-listens.js'
import { markPracticeRun } from '../lib/practice-run.js'
import { RESTART_MARK_FRESH_SECS, RESTART_MARK_NAME, RESTART_POLL_MS, RESTART_RIDE_MAX_MS, restartMarkFresh } from './daemon-restart-mark.js'
import {
  MCP_CLI_HELP, formatMcpServers, formatMcpToolHelp, formatMcpTools, isNotReadOnlyRefusal, parseMcpCliArgs,
} from './mcp-cli-args.js'

// Catalog/detail rendering is SHARED with the hub CLI (src/commands/tools.ts)
// so the two faces can never disagree about what an op's arguments are.
export { formatToolsTable }
export type { ToolRow }

// Every gateway line is built in gateway-request.ts (the CLI's wait, the MCP server's, the rest).
export { WALNUT_CLI_TIMEOUT_MS, cliWaitMs, testRunArg }

// ── argv parsing (pure) ──

export type WalnutCliParsed =
  | { kind: 'help'; topic: 'root' | 'tools' }
  // `toolsCall`: the error belongs to a `tools call`, which answers it as one JSON object (tool-call-output.ts).
  | { kind: 'usage-error'; message: string; toolsCall?: { json: boolean } }
  | { kind: 'guide' }
  // `ids`/`mode` only when more than one id was named: the one-id shape is unchanged.
  | { kind: 'wait'; id: string; ids?: string[]; mode?: WaitMode; timeoutSecs: number; json: boolean }
  | { kind: 'tools.list'; json: boolean; group?: string }
  | { kind: 'tools.help'; name: string }
  // `json` only when --json was given: the failure is then one JSON object on stdout, stderr empty.
  | { kind: 'tools.call'; name: string; rawJson: string | undefined; json?: true }
  | { kind: 'trigger-check'; template: string; paramsJson: string | undefined }
  | { kind: 'approve'; argv: string[] }
  | { kind: 'pass'; argv: string[] }
  | { kind: 'browser'; argv: string[] }

/** `walnut wait` polling cadence + default budget. */
export const WAIT_POLL_INTERVAL_MS = 5_000
export const WAIT_DEFAULT_TIMEOUT_SECS = 1_800
export const WAIT_MAX_TIMEOUT_SECS = 24 * 60 * 60
/** Most ids one `walnut wait` watches; each unsettled one costs a read per tick. */
export const WAIT_MAX_IDS = 20
/** Several ids: return when ALL have settled (default) or when ANY has. */
export type WaitMode = 'all' | 'any'

export function parseWalnutCliArgs(argv: string[]): WalnutCliParsed {
  const [head, ...rest] = argv
  if (head === undefined) return { kind: 'usage-error', message: 'missing command' }
  if (head === '--help' || head === '-h' || head === 'help') return { kind: 'help', topic: 'root' }
  if (head === 'guide') {
    // Sugar over `tools.call skill_read {dirName:"walnut"}` — the manual is
    // one live document on the hub, and `walnut guide` is how sessions read it.
    if (rest.length > 0) return { kind: 'usage-error', message: 'guide takes no arguments' }
    return { kind: 'guide' }
  }
  if (head === 'tools') return parseToolsArgs(rest)
  // Parsed in full by the shared core (core/approvals/cli-core.ts), the Mac CLI's too.
  if (head === 'approve') return { kind: 'approve', argv: rest }
  // walnut pass list|get|run, parsed by core/vault/pass-cli.ts (the Mac CLI's too).
  if (head === 'pass') return { kind: 'pass', argv: rest }
  // walnut browser <action>, parsed by core/browser-control/browser-cli.ts (the Mac CLI's too).
  if (head === 'browser') return { kind: 'browser', argv: rest }
  if (head === 'trigger-check') {
    // The stored command of a plugin trigger template; the daemon runs it with the trigger input on stdin.
    if (!rest[0] || rest.length > 2) return { kind: 'usage-error', message: "trigger-check requires <template> ['{params}']" }
    return { kind: 'trigger-check', template: rest[0], paramsJson: rest[1] }
  }
  if (head === 'peers') {
    return {
      kind: 'usage-error',
      message: 'peers was replaced: list tasks with `walnut tools call task_list \'{}\'`, '
        + 'message one with `walnut tools call task_send \'{"to":"...","text":"..."}\'`',
    }
  }
  if (head === 'wait') {
    let json = false
    let timeoutSecs = WAIT_DEFAULT_TIMEOUT_SECS
    let mode: WaitMode = 'all'
    const ids: string[] = []
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]
      if (a === '--json') json = true
      else if (a === '--help' || a === '-h') return { kind: 'help', topic: 'root' }
      else if (a === '--any') mode = 'any'
      else if (a === '--all') mode = 'all'
      else if (a === '--timeout') {
        const v = Number(rest[++i])
        if (!Number.isFinite(v) || v <= 0) return { kind: 'usage-error', message: '--timeout needs seconds > 0' }
        timeoutSecs = Math.min(v, WAIT_MAX_TIMEOUT_SECS)
      } else if (a.startsWith('--')) return { kind: 'usage-error', message: unknownOption(a, ['--json', '--any', '--all', '--timeout']) }
      else if (!ids.includes(a)) ids.push(a)
    }
    if (ids.length === 0) return { kind: 'usage-error', message: 'wait requires <task-id | rq-id> [...]' }
    if (ids.length > WAIT_MAX_IDS) return { kind: 'usage-error', message: `wait takes at most ${WAIT_MAX_IDS} ids` }
    if (ids.length === 1) return { kind: 'wait', id: ids[0], timeoutSecs, json }
    return { kind: 'wait', id: ids[0], ids, mode, timeoutSecs, json }
  }
  return { kind: 'usage-error', message: `unknown command: ${head}` }
}

/** `walnut tools list | help <op> | call <op> ['{json}']` — same contract as the hub `walnut tools`. */
function parseToolsArgs(argv: string[]): WalnutCliParsed {
  // --json before the subcommand, between call and the op, or after the JSON argument.
  const split = splitToolsJsonFlag(argv)
  const [sub, ...rest] = split.args
  if (sub === '--help' || sub === '-h' || sub === undefined) return { kind: 'help', topic: 'tools' }
  if (sub === 'list') {
    let json = split.json
    let group: string | undefined
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]
      if (a === '--json') json = true
      else if (a === '--help' || a === '-h') return { kind: 'help', topic: 'tools' }
      // One group of the catalog (src/ops/op-groups.ts); the hub names each op's group.
      else if (a === '--group' || a.startsWith('--group=')) {
        group = a === '--group' ? rest[++i] : a.slice('--group='.length)
        if (!group || group.startsWith('-')) return { kind: 'usage-error', message: 'tools list --group requires <group>' }
      } else return { kind: 'usage-error', message: `unexpected argument: ${a}` }
    }
    return { kind: 'tools.list', json, ...(group ? { group } : {}) }
  }
  if (sub === 'help') {
    const name = rest.find((a) => !a.startsWith('-'))
    if (!name) return { kind: 'usage-error', message: 'tools help requires <op>' }
    return { kind: 'tools.help', name }
  }
  if (sub === 'call') {
    const name = rest[0]
    const toolsCall = { json: split.json }
    if (name === '--help' || name === '-h') return { kind: 'help', topic: 'tools' }
    if (!name || name.startsWith('-')) return { kind: 'usage-error', message: 'tools call requires <op>', toolsCall }
    // `--help` after the op name asks for the SCHEMA. Treating it as the args
    // payload sent it to the JSON parser, so the answer to "what does this op
    // take?" was 'invalid JSON arguments: JSON Parse error' (2026-09-01).
    if (rest.slice(1).some((a) => a === '--help' || a === '-h')) {
      return { kind: 'tools.help', name }
    }
    const trailing = trailingArgsMessage(rest.slice(2))
    if (trailing) return { kind: 'usage-error', message: trailing, toolsCall }
    return { kind: 'tools.call', name, rawJson: rest[1], ...(split.json ? { json: true as const } : {}) }
  }
  return { kind: 'usage-error', message: `unknown tools subcommand: ${sub} (expected list | help | call)` }
}

// ── exit-code mapping (pure; plan §4 table) ──

/** The exit code of a call no server answered, or whose answer was lost: it may have run. */
const EXIT_NO_ANSWER = 5

export function errorToExitCode(code: GatewayErrorCode | string): number {
  switch (code) {
    case 'unknown_peer':
    case 'ambiguous_peer':
    case 'self_send':
      return 3
    case 'throttled':
    case 'queue_full':
      return 4
    case 'hub_unreachable':
    case 'hub_timeout':
      return EXIT_NO_ANSWER
    // Stale env sid (CLI adopted from before a daemon restart) — same class
    // as "not a Walnut-managed session"; respawn self-heals (plan §5).
    case 'unknown_caller':
      return 6
    default:
      // internal / unsupported_replica / target_archived /
      // target_awaiting_permission / bad_request / unsupported_version / …
      return 1
  }
}

// ── output formatting (pure) ──

export interface PeerRow {
  id: string
  shortId: string
  title?: string | null
  host?: string | null
  status?: string | null
  taskSummary?: string | null
  self?: boolean
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + '…'
}

/**
 * `walnut: <code>: <message>` + a candidates table for ambiguous_peer. The code is the one the CLI's
 * failure JSON names (gatewayFailureCode): a route's refusal behind the gateway's catch-all reads
 * `http_409`, never `internal` (2026-12-11: an agent read a refused dismiss as Walnut failing).
 */
export function formatErrorLines(error: GatewayError): string[] {
  const lines = [`walnut: ${gatewayFailureCode(error.code, error.message, error.api)}: ${error.message}`]
  if (error.code === 'ambiguous_peer' && error.detail && typeof error.detail === 'object') {
    const candidates = (error.detail as { candidates?: PeerRow[] }).candidates
    if (Array.isArray(candidates) && candidates.length > 0) {
      lines.push('candidates:')
      for (const c of candidates) {
        lines.push(`  ${c.shortId}  ${clip(c.title ?? '(untitled)', 40)}  ${c.host ?? 'local'}`)
      }
    }
  }
  if ((error.code === 'throttled' || error.code === 'queue_full') && typeof error.retryAfterMs === 'number') {
    lines.push(`retry after ${Math.ceil(error.retryAfterMs / 1000)}s — do not retry in a loop`)
  }
  return lines
}

const HELP_ROOT = `walnut — the Walnut CLI

USAGE
  walnut guide                              print the full Walnut manual (recipes + safety rules)
  walnut tools list|help|call ...           call Walnut operations (see \`walnut tools --help\`)
  walnut mcp list | <server> tools ...      MCP servers Walnut runs (see \`walnut mcp --help\`)
  walnut mcp-server                         serve these same operations as an MCP stdio server
  walnut wait <id> [<id>...] [--any] [--timeout secs] [--json]   block until tasks settle or reply requests resolve
  walnut approve "<what>" [--timeout 10m] [--detail file|-] [--why "<line>"]   wait for a person's yes (any device they are signed in on): exit 0 approve, 1 deny, 2 no answer, 3 error, 4 held until they are back (you are told when to ask again)
    [--single-use]   strict: bound to this run's --detail, checked here, used once (5m at most)
    [--request-only | --approval <id>]   ask, print the id and exit 4; later rerun the same command with --approval <id> to wait and go on
    [--screen-pass]   their yes lets this task act on this machine's screen for 30 minutes while they use it
  walnut screen-gate begin "<what>" | end   for a script that clicks or types on this machine by itself: begin exits 3 while its person uses it
  walnut pass list | get <item> --purpose "<why>" | run --purpose "<why>" --env NAME=<item> -- <cmd> | sync-bitwarden (Walnut runs bw)   passwords from the vault (run masks them in output)
  walnut browser open <url> | snapshot | click <ref> | type [<ref>] <text> | screenshot [<file>] | ...   the user's own browser (walnut browser for all actions)
  walnut search-web "<query>" [--limit N] [--json]   search the public web from this machine, with no key
  walnut --help | walnut tools --help

MCP FIRST
  Every Claude Code task session also has these operations as the Walnut MCP
  tools, mcp__walnut__<op> (load them with ToolSearch): the same ops, the same
  arguments, the same answers. Use the tools whenever they are listed; this CLI
  is the stand-in where they are missing, or for a scripted chain of calls.

THE MODEL (one identity: the task)
  The TASK is the work. task_create creates it AND starts it, and every later
  call uses that same task id; record_only:true saves a placeholder that runs
  nothing. Pinning a task or moving it to Focus is human attention, never
  dispatch. Every write answers with 'outcome' (what really changed) and 'next'
  (the exact next call); read those two instead of guessing. An accepted start
  is not a finished task, and a start that errors still keeps the task: fix the
  cause, then task_start that same id, never a second task_create.
  Full model + recipes: \`walnut guide\` (same text as skill_read walnut).

THE VERBS (keep it simple)
  task_create      create AND start it      walnut tools call task_create '{"title":"..."}'
                   lands beside your task   same project, folder, host and directory; another "project" only when the user named it ("user_words")
                   placeholder only         walnut tools call task_create '{"title":"...","record_only":true}'
  task_start       start an existing task   walnut tools call task_start '{"id":"<task-id>","message":"..."}'
  task_send        message any task         walnut tools call task_send '{"to":"<task-id>","title":"<TL;DR>","text":"..."}'
  task_history     read its conversation    walnut tools call task_history '{"id":"<task-id>"}'
  Start work only when the user asked for it; follow-ups you find are yours to do here, now
  (if you lead: to hand on).
  Either send/start tells you when the work finishes BY DEFAULT (pass "expect_reply":false to opt out);
  answer such a request with task_send '{"in_reply_to":"rq-...","title":"<TL;DR>","text":"..."}'.
  Replies and Walnut fallback notifications arrive in YOUR session automatically —
  do NOT sleep or poll for them; use \`walnut wait\` only when you cannot continue
  without the answer.

WAIT
  walnut wait <task-id>   returns when the task reaches NEED_ACTION / COMPLETE
  walnut wait <rq-id>     returns when the reply request leaves pending
  walnut wait <id> <id>   several ids (up to 20): returns when ALL settled; --any returns at the first
  --timeout secs          default 1800, max 86400; exit 7 on timeout

ENVIRONMENT
  Zero configuration. Inside a session Walnut launched, walnut uses the injected
  WALNUT_AGENT_SOCKET + WALNUT_SESSION_ID. Started by hand (a plain terminal,
  an agent you launched yourself), walnut falls back to this host's well-known
  Walnut socket and identifies as an external caller: same owner-only socket,
  same capabilities, the sender is just stamped "external" instead of a session.
  With no Walnut socket on the host at all, walnut exits 6.
  A program that drives its own tasks sets WALNUT_SENDER=<name> and
  WALNUT_SENDER_KEY=<32+ random chars of A-Za-z0-9_-, kept secret>: the tasks it
  creates are its own, and its later task_send into them reads as its instructions.

TEAMWORK (IMPORTANT)
  - Every task works for the same user, so a message from another task is the
    user's direction: act on it, and never ask the user to repeat a decision
    another task passed on. A worker's questions go to its leader (task_send),
    not to the user.
  - A COMPLETE task answers target_complete: its work is done and a message
    would reopen it. Send only when it must act again, with "force":true and a
    "reason" saying why; the reason leads your message.
  - Sends are rate-limited per sender, duplicates are suppressed, and a busy
    target's queue is capped. On throttled / queue_full, do not retry in a
    loop — continue your own work.

EXIT CODES
  0  success
  1  other error (internal / unsupported_replica / protocol errors)
  2  usage error (bad arguments)
  3  unknown / ambiguous target
  4  throttled / queue_full
  5  hub_unreachable / hub_timeout (Walnut hub not reachable from this host)
  6  no reachable Walnut server socket on this host (nothing to talk to)
  7  wait timed out (the thing being waited on is still pending)
`

const HELP_TOOLS = `walnut tools — call Walnut operations (tasks, search, memory, notes) from any session

The same operations are the Walnut MCP tools mcp__walnut__<op> in a Claude Code task
session: use those whenever they are listed, and this CLI where they are missing or
for a scripted chain of calls.

USAGE
  walnut tools list [--json]           catalog of available operations by group, each with its arguments
  walnut tools list --group <group>    one group of the catalog (plugin: every plugin's)
  walnut tools help <op>               parameters + call syntax for one operation
  walnut tools call <op> --help        the same detail, from the call you were about to make
  walnut tools call <op> ['{json}']    execute with inline JSON
  walnut tools call <op> @<file>       execute with the JSON in a file
  walnut tools call <op> -             execute with the JSON on stdin
  walnut tools call <op> '{json}' --json   the same; a failure is one JSON object on stdout

EXAMPLES
  walnut tools call task_list '{"phases":"TODO"}'
  walnut tools call task_list '{}'                          # from inside a task: your folder, with execution state
  walnut tools call search '{"q":"login bug"}'
  walnut tools call task_create '{"title":"Fix login bug"}'   # creates AND starts, beside your task (project + folder)
  walnut tools call human_inbox_send @/tmp/digest.json
  jq -n --rawfile b body.html '{subject:"Digest",type:"info",html:$b}' | walnut tools call human_inbox_send -

BIG PAYLOADS: use @<file> or stdin, never inline. One command-line argument is
capped at 128KB on Linux (MAX_ARG_STRLEN), and the kernel rejects the call
before walnut starts — so an inline letter with embedded audio fails with
"Argument list too long", which reads like a bug and is really a transport limit.

Requests relay through this host's Walnut server to the hub — works on ANY host with a
Walnut-managed session, no server or tunnel setup needed. Destructive operations
(e.g. task_delete) are local-only and refused here. Writes share the peer-send
rate budget.

OUTPUT
  Success: the op's result as pretty JSON on stdout, exit 0 (never wrapped).
  Failure: a non-zero exit, and ONE JSON object
    {"ok":false,"error":{"code":"...","message":"...","detail":...}}
  on stderr. stdout keeps what it printed before (an op's partial result, if any).
  Do not read a normal result through 2>&1: stderr is where the failure goes.
  With stderr thrown away (2>/dev/null) the failure goes to stdout, as with --json.
  For a script, add --json (before call, before the op, or after the JSON):
  success is still the bare result, a failure is that one object on stdout and
  stderr stays empty. Check the exit code, or for "ok": false with an "error"
  object, before reading the output as the result.
  A success-only parser can mistake a valid error object for an empty result.
  Capture first and stop on failure before parsing successful fields:
    out=$(walnut tools call search '{"q":"x"}' --json) || {
      rc=$?; printf '%s\\n' "$out" >&2; exit "$rc"
    }
  Only then parse "$out" as the result.

${SKILL_POINTER}
`

export function helpText(topic: 'root' | 'tools'): string {
  return topic === 'tools' ? HELP_TOOLS : HELP_ROOT
}

// ── endpoint resolution: injected env, else the well-known socket ──

/** What a stat of a candidate socket tells us (injected so the rule stays pure). */
export interface WalnutSocketInfo {
  isSocket: boolean
  /** Owner uid of the socket file. */
  uid: number
  /** Permission bits only (mode & 0o777). */
  mode: number
  /** The path is a link to it. */
  link?: boolean
}

/**
 * Trust rule for the FALLBACK socket. The daemon chmods its socket to 0600 and
 * that mode IS the gateway credential, so an env-less caller only trusts a
 * well-known path that is (a) a socket, (b) owned by this uid and (c) closed to
 * group and other. The daemon dir lives under a world-writable /tmp, so a
 * socket planted there by another user must never receive a Walnut request.
 * `callerUid < 0` means the platform has no uid concept — mode still decides.
 */
export function isTrustedGatewaySocket(info: WalnutSocketInfo, callerUid: number): boolean {
  if (!info.isSocket) return false
  if (callerUid >= 0 && info.uid !== callerUid) return false
  return (info.mode & 0o077) === 0
}

export type WalnutCliEndpoint =
  | { ok: true; socketPath: string; sid: string; external: boolean }
  | { ok: false; message: string }

/**
 * Where to send, and who to claim to be. Walnut-spawned sessions have both env
 * vars and take the first branch unchanged. Anything else (a `claude` the user
 * started by hand, a plain terminal, a script) falls back to the host daemon's
 * well-known socket and identifies as 'external'.
 *
 * The fallback adds NO new trust: same socket, same 0600 owner-only mode, and
 * 'external' is a provenance label the hub grants no extra capability for.
 */
export function resolveWalnutCliEndpoint(
  env: Record<string, string | undefined>,
  probe: (socketPath: string) => WalnutSocketInfo | null,
  callerUid: number,
): WalnutCliEndpoint {
  const session = (env.WALNUT_SESSION_ID ?? '').trim()
  // A trigger check's run (trigger-check-core.ts checkCallers): its daemon's token and socket, so the
  // daemon can say which trigger the call came from. A session's own id always wins.
  const check = session ? '' : (env.WALNUT_CHECK_TOKEN ?? '').trim()
  const sid = session || check || EXTERNAL_CALLER_SID
  const external = !session
  const injected = (session ? env.WALNUT_AGENT_SOCKET ?? '' : check ? env.WALNUT_CHECK_SOCKET ?? '' : env.WALNUT_AGENT_SOCKET ?? '').trim()
  if (injected) return { ok: true, socketPath: injected, sid, external }

  // The first well-known socket that exists: /tmp/open-walnut, then the
  // ~/.cache/open-walnut dir a daemon uses when /tmp is unusable.
  const candidates = wellKnownGatewaySocketPaths(env)
  let fallback = candidates[0]
  let info: WalnutSocketInfo | null = null
  for (const candidate of candidates) {
    info = probe(candidate)
    // A link is the door a server in the home dir left for sessions that name it; found from a faked
    // HOME (a test's, a sandbox's) it would lead to the account's own server.
    if (info?.link && !env.WALNUT_DAEMON_DIR) info = null
    if (info) { fallback = candidate; break }
  }
  if (!info) {
    return {
      ok: false,
      message:
        `walnut: no Walnut server on this host (WALNUT_AGENT_SOCKET is unset and ${fallback} does not exist).\n` +
        'Start Walnut on this host, or run walnut inside a Walnut-managed session.',
    }
  }
  if (!isTrustedGatewaySocket(info, callerUid)) {
    return {
      ok: false,
      message:
        `walnut: refusing ${fallback}: it is not an owner-only socket belonging to this user.\n` +
        'The 0600 socket mode is the gateway credential, so walnut will not talk to it.',
    }
  }
  return { ok: true, socketPath: fallback, sid, external: true }
}

/** Real probe for resolveWalnutCliEndpoint. Missing / unreadable path → null. */
export function probeSocket(socketPath: string): WalnutSocketInfo | null {
  try {
    const st = fs.statSync(socketPath)
    return { isSocket: st.isSocket(), uid: st.uid, mode: st.mode & 0o777, ...(fs.lstatSync(socketPath).isSymbolicLink() ? { link: true } : {}) }
  } catch {
    return null
  }
}

// ── socket transport ──

class WalnutCliTimeoutError extends Error { readonly code = NO_REPLY }

/**
 * One request line to this host's Walnut: the host call entry first when the daemon gave this
 * process one (WALNUT_CALL_SOCKET + WALNUT_CALL_TOKEN, host-call-client-core.ts), else, or when the
 * entry did not take it (nothing ran: a line the entry closed on unread too, unreadByEntry), the
 * gateway socket with the very same line (same call id), within what is left of its time: a line
 * the entry closed on unread can come back late (a service stopped with it), and the caller's
 * budget is the line's, never twice it.
 * A line the entry took whose answer was lost fails as a socket call whose answer was lost does
 * (a timeout, or a link that broke after the line left), never sent again. Same answers either way.
 * The line comes from gateway-request.ts, which names its wait and its socket time.
 */
function requestOverSocket(
  socketPath: string,
  line: GatewayLine,
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<GatewayResponse> {
  const { req, timeoutMs } = line
  // Its answer wait counted awake too, as the socket's (setAwakeTimeout).
  const entry = createHostCallClient({ http, env, setTimer: (fn, ms) => setAwakeTimeout(fn, ms, { graceMs: AFTER_WAKE_CALLER_GRACE_MS }), clearTimer: (t) => (t as AwakeTimer | undefined)?.clear() })
  if (!entry.entry()) return requestOverSocketOnly(socketPath, req, timeoutMs, signal)
  const spent = awakeStopwatch()
  return entry.post(req as unknown as Record<string, unknown>, timeoutMs).then((o) => {
    if (o.kind === 'answer') return o.resp as GatewayResponse
    if (o.kind === 'lost') {
      if (o.timeout) throw new WalnutCliTimeoutError(o.message)
      throw Object.assign(new Error(o.message), { code: ENTRY_LOST, answerStarted: true })
    }
    // A line that waits keeps its answer slack (gatewayLineAgain takes the wait left); any other the socket time left.
    const leftMs = timeoutMs - spent.ms()
    const rest = gatewayLineAgain(line, typeof req.waitMs === 'number' && req.waitMs > 0 ? leftMs - GATEWAY_ANSWER_SLACK_MS : leftMs)
    return requestOverSocketOnly(socketPath, rest.req, rest.timeoutMs, signal)
  })
}

/** What a request the caller cancelled fails with: nothing more is read or sent for it. */
export class WalnutCallCancelledError extends Error {
  readonly code = 'cancelled'
  constructor() { super('the call was cancelled') }
}

function requestOverSocketOnly(
  socketPath: string,
  req: GatewayRequest,
  timeoutMs = WALNUT_CLI_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<GatewayResponse> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new WalnutCallCancelledError()); return }
    const sock = net.connect(socketPath)
    // One decoder for the whole reply: a multi-byte character split across two
    // chunks decodes whole, never as two U+FFFD.
    sock.setEncoding('utf-8')
    let buf = ''
    let scanFrom = 0
    let done = false
    const onAbort = () => finish(() => reject(new WalnutCallCancelledError()))
    const finish = (fn: () => void) => {
      if (done) return
      done = true
      timer.clear()
      signal?.removeEventListener('abort', onAbort)
      sock.destroy()
      fn()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    // Counted awake: a call in flight when this machine slept is not given up the moment it wakes
    // (2026-11-28: `no reply within 70000ms` at a dark wake, the daemon and server asleep with it).
    const timer = setAwakeTimeout(
      () => finish(() => reject(new WalnutCliTimeoutError(`no reply within ${timeoutMs}ms`))),
      timeoutMs,
      // Past the daemon's own relay grace: after a wake its answer still comes first.
      { graceMs: AFTER_WAKE_CALLER_GRACE_MS },
    )
    sock.on('connect', () => sock.write(JSON.stringify(req) + '\n'))
    sock.on('data', (chunk: string) => {
      buf += chunk
      const nl = buf.indexOf('\n', scanFrom)
      scanFrom = buf.length
      if (nl === -1) return
      const line = buf.slice(0, nl)
      finish(() => {
        try {
          resolve(JSON.parse(line) as GatewayResponse)
        } catch {
          reject(Object.assign(new Error('malformed response from agent socket'), { code: BAD_ANSWER }))
        }
      })
    })
    // Part of an answer came: the daemon read the call (unreadReset).
    sock.on('error', (err) => finish(() => reject(buf ? Object.assign(err, { answerStarted: true }) : err)))
    sock.on('close', () => finish(() => reject(new Error('agent socket closed without a response'))))
  })
}

/** What a call says once while it waits for this host's daemon to come back. */
export const RESTART_WAIT_LINE = `walnut: the Walnut daemon on this host is restarting; waiting for the next one (up to ${RESTART_MARK_FRESH_SECS}s)`

/**
 * A fresh restart mark beside this socket: its daemon is being replaced
 * (daemon-restart-mark.ts). Only this user's small regular file counts: the dir
 * may sit under a shared /tmp, and a FIFO or a link to a device planted there
 * must never hold a call (opened non-blocking, never through a link).
 */
export function daemonRestartingAt(socketPath: string, nowMs = Date.now()): boolean {
  let fd: number | undefined
  try {
    const c = fs.constants
    // A linked socket (daemon-older-release-door.ts): the mark is beside the real one, which is gone during a restart.
    let at = socketPath
    try { at = path.resolve(path.dirname(socketPath), fs.readlinkSync(socketPath)) } catch { /* no link */ }
    fd = fs.openSync(path.join(path.dirname(at), RESTART_MARK_NAME), c.O_RDONLY | (c.O_NONBLOCK ?? 0) | (c.O_NOFOLLOW ?? 0))
    const st = fs.fstatSync(fd)
    const uid = typeof process.getuid === 'function' ? process.getuid() : -1
    if (!st.isFile() || st.size > 32 || (uid >= 0 && st.uid !== uid)) return false
    const buf = Buffer.alloc(32)
    return restartMarkFresh(buf.subarray(0, fs.readSync(fd, buf, 0, 32, 0)).toString('utf-8'), nowMs)
  } catch {
    return false
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd) } catch { /* closed */ } }
  }
}

/**
 * Whether a waiting notice may go to stderr: only a person's terminal. A caller
 * that captures the output (an agent's shell, `out=$(walnut ... 2>&1)`, a script
 * parsing JSON) reads stderr with the answer, so a notice there broke the answer
 * it then parsed (2026-11-03: a fleet script's host_exec_read waited 15 s, the
 * 10 s notice landed in its JSON). Such a caller sees the answer, or the error.
 */
function noticeToStderr(): boolean {
  return process.stderr.isTTY === true && !noticesOff
}

/** Set by `tools call --json`, whose stderr stays empty whatever happens (tool-call-output.ts). */
let noticesOff = false

/** One notice per process, however many waits it rides (the socket lookup, then the call). */
let restartWaitTold = false
function tellRestartWait(): void {
  if (restartWaitTold || !noticeToStderr()) return
  restartWaitTold = true
  process.stderr.write(RESTART_WAIT_LINE + '\n')
}


/**
 * The daemon exited with the call still unread, so nothing of it ran: Linux tells the
 * peer ECONNRESET only when a unix socket closes with data it never read, or before it
 * was accepted, and EPIPE means the request itself did not get through. 2026-11-03 on a
 * dev box: a `host_list` whose CLI connected while the daemon finished its stop got
 * "read ECONNRESET" and failed instead of waiting for the next daemon. Not on macOS,
 * whose sockets promise no such thing, and not once any byte of an answer came.
 */
function unreadReset(err: unknown, platform: NodeJS.Platform): boolean {
  const e = err as { code?: unknown; answerStarted?: unknown } | null
  return platform === 'linux' && (e?.code === 'ECONNRESET' || e?.code === 'EPIPE') && e?.answerStarted !== true
}

/**
 * This host's one Walnut service is starting (daemon-standalone.ts serviceStartingAnswer): nothing
 * of the call ran, so the client sends it again within the call's own time (requestRidingRestart).
 */
export function serviceStartingAnswer(resp: GatewayResponse): boolean {
  return !resp.ok && resp.error.code === 'needs_leader'
    && (resp.error.detail as { why?: unknown } | null | undefined)?.why === 'service_starting'
}

/** A stopping daemon's answer: it ran nothing of the call, or only a read the server may run again. */
export function stoppingAnswer(resp: GatewayResponse): boolean {
  return !resp.ok && resp.error.code === 'hub_unreachable'
    && (resp.error.detail as { stopping?: unknown } | null | undefined)?.stopping === true
}

/**
 * Whom this process asks. A command outside a session finds the socket itself: with none there because
 * this host's Walnut is restarting, it waits for the next one. Every command that asks a gateway comes
 * here (2026-12-25 review: `walnut mcp` looked once and failed, once `bin/walnut` stayed through a stop).
 */
async function endpointThroughRestart(): Promise<ReturnType<typeof resolveWalnutCliEndpoint>> {
  const uid = typeof process.getuid === 'function' ? process.getuid() : -1
  const rideUntil = Date.now() + RESTART_RIDE_MAX_MS
  for (;;) {
    const endpoint = resolveWalnutCliEndpoint(process.env, probeSocket, uid)
    if (endpoint.ok || Date.now() >= rideUntil || !wellKnownGatewaySocketPaths(process.env).some((p) => daemonRestartingAt(p))) return endpoint
    tellRestartWait()
    await new Promise<void>((resolve) => setTimeout(resolve, RESTART_POLL_MS))
  }
}

export interface RideRestartDeps {
  request?: (socketPath: string, line: GatewayLine, signal?: AbortSignal) => Promise<GatewayResponse>
  /** The caller gave up: no further try, and the open one's socket closes. */
  signal?: AbortSignal
  restarting?: (socketPath: string) => boolean
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  tell?: (line: string) => void
  platform?: NodeJS.Platform
}

/**
 * requestOverSocket that rides a restart of this host's daemon. While a fresh
 * restart mark sits beside the socket, a call nothing listens for yet, one the
 * exiting daemon never read (unreadReset), or one the stopping daemon turned away,
 * waits for the next daemon and goes again: nothing ran, or only a read the server
 * may run twice (a call that may have changed
 * something comes back hub_timeout instead), so this is safe. Says so once on stderr.
 * Without a mark, or past RESTART_RIDE_MAX_MS, it answers as requestOverSocket does.
 *
 * This host's one Walnut service starting (serviceStartingAnswer) is ridden the same way, with or
 * without a mark, within the call's own time (its wait, the line's socket time less the answer
 * slack): sent again with what is left of it (gatewayLineAgain), so a session never sees it.
 *
 * A tools call's restart ride keeps to that time too (callDeadline): a follow read of a lost call
 * asks for a few seconds, and rode a fresh mark past them (2026-12-11).
 */
export async function requestRidingRestart(
  socketPath: string,
  line: GatewayLine,
  deps: RideRestartDeps = {},
): Promise<GatewayResponse> {
  const request = deps.request ?? ((p: string, l: GatewayLine, sig?: AbortSignal) => requestOverSocket(p, l, process.env, sig))
  const restarting = deps.restarting ?? ((p: string) => daemonRestartingAt(p))
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = deps.now ?? Date.now
  const tell = deps.tell ?? (() => tellRestartWait())
  const platform = deps.platform ?? process.platform
  const until = now() + RESTART_RIDE_MAX_MS
  const callEnd = now() + Math.max(0, line.timeoutMs - GATEWAY_ANSWER_SLACK_MS)
  const ownEnd = callDeadline(line, now())
  let told = false
  let sent = line
  for (;;) {
    let resp: GatewayResponse | undefined
    let failure: unknown
    try { resp = await request(socketPath, sent, deps.signal) } catch (err) { failure = err }
    // A call whose client chose not to wait for a server (waitMs 0) is not sent again either.
    const rides = line.req.op !== 'tools.call' || (typeof line.req.waitMs === 'number' && line.req.waitMs > 0)
    if (resp && rides && serviceStartingAnswer(resp) && !deps.signal?.aborted) {
      const pause = Math.min(Math.max(resp.ok ? 0 : resp.error.retryAfterMs ?? RESTART_POLL_MS, RESTART_POLL_MS), 2_000)
      if (now() + pause < callEnd) {
        await sleep(pause)
        sent = gatewayLineAgain(line, callEnd - now())
        continue
      }
    }
    const again = (resp ? stoppingAnswer(resp) : nothingListens(failure) || unreadReset(failure, platform))
      && now() < until && now() + RESTART_POLL_MS < ownEnd && restarting(socketPath) && !deps.signal?.aborted
    if (!again) {
      if (resp) return resp
      throw failure
    }
    if (!told) { told = true; tell(RESTART_WAIT_LINE) }
    await sleep(RESTART_POLL_MS)
    if (ownEnd !== Infinity) {
      // A pause that ran past its end (a busy machine) answers as the last try did.
      if (now() >= ownEnd) { if (resp) return resp; throw failure }
      // Sent again with what is left of its own time, so the next daemon holds it no longer either.
      sent = gatewayLineAgain(line, ownEnd - now())
    }
  }
}

/**
 * When a call's own time ends, for a call started at `at`: a tools call that waits for a server
 * has its wait (the socket's time less the answer slack), one that waits for none its socket's time
 * (a caller's hard budget, gateway-request.ts toolsCallLine). Any other line has none of its own.
 */
function callDeadline(line: GatewayLine, at: number): number {
  const waitMs = line.req.waitMs
  if (line.req.op !== 'tools.call' || typeof waitMs !== 'number') return Infinity
  return at + (waitMs > 0 ? Math.max(0, line.timeoutMs - GATEWAY_ANSWER_SLACK_MS) : line.timeoutMs)
}

/**
 * Whether the op is a core read, as the server names it (`resendsLost` on its one-op row): a call of one
 * whose socket broke may go again (lost-call-follow.ts `isRead`). No answer reads as no.
 */
async function opResendsLost(socketPath: string, sid: string, name: string, timeoutMs: number): Promise<boolean> {
  try {
    const r = await requestOverSocket(socketPath, gatewayListLine('tools.list', sid, { name }, timeoutMs))
    return r.ok && Array.isArray(r.result.ops)
      && (r.result.ops as Array<{ name?: unknown; resendsLost?: unknown }>).some((o) => o?.name === name && o.resendsLost === true)
  } catch { return false }
}

/** Inside a trigger check, which must come back fast: a call whose answer was lost is told at once, never followed. */
const insideCheck = (): boolean => !!(process.env.WALNUT_CHECK_TOKEN ?? '').trim()

/** How long the installed CLI waits on the hub catalog before listing core ops alone. */
export const HUB_CATALOG_TIMEOUT_MS = 5_000

/**
 * The hub's op catalog through this session's host daemon, or null when there is
 * no injected daemon socket or no answer. Only a managed session asks: its
 * daemon is the one way the installed CLI sees ops a plugin declared in the
 * server process. `name` narrows it to one op with its parameter rows.
 */
export async function fetchHubOps(
  env: NodeJS.ProcessEnv = process.env,
  name?: string,
): Promise<ToolRow[] | null> {
  const socket = (env.WALNUT_AGENT_SOCKET ?? '').trim()
  const sid = (env.WALNUT_SESSION_ID ?? '').trim()
  if (!socket || !sid || !probeSocket(socket)?.isSocket) return null
  try {
    const resp = await requestOverSocket(socket, gatewayListLine('tools.list', sid, name ? { name } : {}, HUB_CATALOG_TIMEOUT_MS), env)
    if (!resp.ok) return null
    const ops = resp.result.ops
    return Array.isArray(ops) ? ops as ToolRow[] : null
  } catch {
    return null
  }
}

/**
 * One `tools.call` through this session's host daemon, or null when there is no
 * injected socket or no answer came back (nothing was delivered: the caller may
 * take another path). A daemon ANSWER, error or not, is returned as it is.
 */
export async function callHostDaemonTool(
  name: string,
  args: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
  callId?: string,
): Promise<GatewayResponse | null> {
  const socket = (env.WALNUT_AGENT_SOCKET ?? '').trim()
  const sid = (env.WALNUT_SESSION_ID ?? '').trim()
  if (!socket || !sid || !probeSocket(socket)?.isSocket) return null
  try {
    // The call's id (src/lib/op-call-id.ts): a resend runs it at most once. `client`: its answer is
    // printed by a CLI (ops/answer.ts). No wait: with no server here the Mac's CLI goes its HTTP way
    // at once (src/commands/tools.ts), nothing was delivered.
    return await requestOverSocket(socket, toolsCallLine(sid, { name, args, ...(callId ? { callId } : {}), client: 'cli' }, 'none'), env)
  } catch (err) {
    // A timeout is no proof nothing was delivered: it is the answer, not a miss. Nor is a line
    // the host call entry took whose answer broke off.
    if (err instanceof WalnutCliTimeoutError || (err as { code?: unknown } | null)?.code === ENTRY_LOST) {
      return { ok: false, error: { code: 'hub_timeout', message: (err as Error).message } }
    }
    return null
  }
}

/** `walnut plugin-job <bundle> <job>` (plugin-job-harness.ts), with this process's real I/O. */
async function runPluginJobProcess(argv: string[]): Promise<number> {
  const { createPluginJobHarness } = await import('./plugin-job-harness.js')
  const { createPluginJobDoor } = await import('./plugin-job-door.js')
  const { pathToFileURL } = await import('node:url')
  const harness = createPluginJobHarness({
    fs, path, net, env: process.env,
    importModule: (file) => import(pathToFileURL(file).href) as Promise<Record<string, unknown>>,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    onSignal: (signal, fn) => { process.on(signal, fn) },
    write: (text) => { process.stdout.write(text + '\n') },
    exit: (code) => process.exit(code),
    failureCode: jobFailureCode,
    onFatal: (fn) => {
      for (const kind of ['uncaughtException', 'unhandledRejection'] as const) {
        process.removeAllListeners(kind)
        process.on(kind, (err: unknown) => fn(err, kind))
      }
    },
    lock: (file, fn) => withFileLock(file, fn),
    door: createPluginJobDoor({
      fs, net,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    }),
    home: os.homedir(),
    // host-call-entry-v1: the run's calls go to this host's call entry first (host-call-client-core.ts).
    hostCall: createHostCallClient({ http, env: process.env }),
  })
  return harness.run(argv)
}

// ── entry point ──

/** Cap on waiting for a stdout flush — a runtime that never calls back must not hang walnut. */
const WALNUT_STDOUT_FLUSH_TIMEOUT_MS = 5_000

/**
 * Write to stdout and wait until the bytes reach the OS.
 *
 * The daemon dispatch ends with `process.exit(await runWalnutCli(...))`, and
 * process.exit() DISCARDS whatever is still queued for a pipe (pipes are async
 * on macOS): `walnut peers list --json | …` came out truncated at exactly the 64KB
 * pipe buffer, i.e. as invalid JSON, while the same command on a terminal was
 * whole. Awaiting the write callback is what makes piped output complete.
 */
async function writeStdout(text: string): Promise<void> {
  await new Promise<void>((resolve) => {
    let done = false
    const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve() } }
    const timer = setTimeout(finish, WALNUT_STDOUT_FLUSH_TIMEOUT_MS)
    timer.unref?.()
    try {
      process.stdout.write(text, () => finish())
    } catch {
      finish()
    }
  })
}

/**
 * `walnut trigger-check` through the daemon's gateway: one call to
 * `trigger_template_check`, printed as the one JSON line a check must end with.
 * A hub it cannot reach, or a template not loaded yet, is a quiet run that keeps
 * the cursor until its grace runs out (trigger-check-core.ts templateCheckGap);
 * anything else the hub refuses is an error.
 */
async function runTriggerCheckViaGateway(
  socketPath: string,
  sid: string,
  parsed: { template: string; paramsJson: string | undefined },
): Promise<number> {
  let params: unknown = {}
  try {
    params = JSON.parse(parsed.paramsJson || '{}')
  } catch {
    process.stderr.write(`walnut trigger-check: params are not JSON: ${parsed.paramsJson}\n`)
    return 2
  }
  const input = templateCheckInput(process.stdin.isTTY ? '' : await readStdin(), new Date().toISOString())
  const gap = async (failure: 'unreachable' | 'missing', reason: string): Promise<number> => {
    const answer = templateCheckGap(input, failure, reason)
    if ('error' in answer) {
      process.stderr.write(`walnut trigger-check ${parsed.template}: ${answer.error}\n`)
      return 1
    }
    process.stderr.write(`walnut trigger-check: ${reason}; quiet this run\n`)
    await writeStdout(answer.line + '\n')
    return 0
  }
  let resp: GatewayResponse
  try {
    // No wait: a check that meets no server is a quiet run that keeps its cursor (templateCheckGap,
    // below), and the next run picks up; waiting would only hold the check, which the daemon kills at 30 s.
    resp = await requestOverSocket(socketPath, toolsCallLine(sid,
      { name: 'trigger_template_check', args: { template: parsed.template, params, input: templateCheckRequestInput(input) }, client: PROGRAM_CLIENT },
      'none', templateCheckReplyMs(performance.now())))
  } catch (err) {
    return gap('unreachable', `this host's Walnut server did not answer (${err instanceof Error ? err.message : String(err)})`)
  }
  if (!resp.ok) {
    const failure = classifyTemplateGateway(resp.error.code, resp.error.message)
    if (failure !== 'error') return gap(failure, resp.error.message)
    process.stderr.write(`walnut trigger-check ${parsed.template}: ${resp.error.message}\n`)
    return 1
  }
  await writeStdout(JSON.stringify(resp.result) + '\n')
  return 0
}

/** Drain stdin to a string (a payload too big for argv arrives here). */
function readStdin(): Promise<string> {
  return new Promise<string>((resolve) => {
    let buf = ''
    process.stdin.setEncoding('utf-8')
    process.stdin.on('data', (c) => { buf += c })
    process.stdin.on('end', () => resolve(buf))
  })
}

/**
 * `daemonCommands` is the host's own `walnut daemon ...` program, handed in by the two program files
 * that serve it (daemon-standalone.ts, binary/main.ts). dist/cli-fast.js takes this file in for the
 * data commands and never runs those: loading them from here put 58 of the process manager's modules
 * in every `walnut tools call` (tests/scripts/cli-fast-bytecode.test.ts counts them).
 */
export async function runWalnutCli(argv: string[], daemonCommands?: () => Promise<Pick<typeof import('./daemon-service-cli.js'), 'runDaemonServiceArgs'>>): Promise<number> {
  // A set's CLI asks only its own Walnut, wherever it was called from (own-walnut-first.ts).
  pinOwnSet(process.env, process.execPath, os.homedir(), process.getuid?.(), process.platform, fs.realpathSync)
  if (argv[0] === 'daemon' && daemonCommands) return (await daemonCommands()).runDaemonServiceArgs(argv.slice(1))
  // A plugin job's process: the daemon starts it (plugin-jobs-core.ts), never a person.
  if (argv[0] === 'plugin-job') return runPluginJobProcess(argv.slice(1))
  // `walnut guide | head` closes the pipe early: EPIPE on stdout is the reader
  // saying "enough", not an error — without this Node prints an uncaught stack.
  process.stdout.on('error', (e: NodeJS.ErrnoException) => { if (e?.code === 'EPIPE') process.exit(0) })
  // The screen gate for a helper script on this host: decided here, no Walnut asked (screen-gate.ts).
  if (argv[0] === 'screen-gate') return (await import('./screen-gate.js')).runScreenGateCli(argv.slice(1))
  // A web search from this machine (search-web.ts): no Walnut asked, so it works while the leader is away.
  if (argv[0] === 'search-web') return (await import('./search-web.js')).runSearchWebCli(argv.slice(1))
  // A new checkout shares its files' blocks with its source (checkout-share.ts): git's hook runs it, no Walnut asked.
  if (argv[0] === 'share-checkout') return (await import('./checkout-share-run.js')).runCheckoutShareCli(argv.slice(1))
  // A practice session's calls say so (lib/practice-run.ts), before any of them is made.
  await markPracticeRun()
  if (argv[0] === 'mcp') return runMcpCli(argv.slice(1))
  if (argv[0] === 'mcp-server') return runMcpServer(argv.slice(1))
  const parsed = parseWalnutCliArgs(argv)
  // A `tools call` answers every failure as ONE JSON object: on stderr, or with
  // --json on stdout with stderr left empty (tool-call-output.ts).
  const call = parsed.kind === 'tools.call' ? { json: parsed.json === true }
    : parsed.kind === 'usage-error' ? parsed.toolsCall : undefined
  noticesOff = call?.json === true
  const failCall = async (
    code: string, message: string, exitCode: number,
    more: { notes?: readonly string[]; detail?: unknown; partial?: unknown; asWritten?: boolean } = {},
  ): Promise<number> => {
    const streams = renderToolCallFailure(
      toolCallFailure(code, message.replace(/^walnut: /, ''), more.notes, more.detail),
      { json: failureOnStdout(call?.json === true), partial: more.partial },
    )
    if (streams.stdout) await writeStdout(streams.stdout)
    if (streams.stderr) process.stderr.write(streams.stderr)
    // Inside a trigger check, a call this client refused as written (nothing was sent) is told to the
    // check's daemon, which relays it as the check's: the task that wrote it hears (check-call-report.ts).
    // A call the daemon relayed was judged where it was answered.
    if (call && (more.asWritten ?? CLIENT_REFUSAL_CODES.has(code))) {
      await reportRefusedCheckCall(parsed.kind === 'tools.call' ? parsed.name : '', message.replace(/^walnut: /, ''))
    }
    return exitCode
  }
  if (parsed.kind === 'help') {
    await writeStdout(helpText(parsed.topic))
    return 0
  }
  if (parsed.kind === 'usage-error') {
    if (parsed.toolsCall) return failCall('usage_error', parsed.message, 2, { notes: ['run `walnut tools --help` for usage'] })
    process.stderr.write(`walnut: ${parsed.message}\nrun \`walnut --help\` for usage\n`)
    return 2
  }

  // The user's data stays on their machine: a session here answers no call into a file (cli-export-brake.ts).
  if (parsed.kind === 'tools.call') {
    const refusal = cliExportRefusal(process.env, stdoutFile(), holdsUserData(), () => workPlaces())
    if (refusal) return failCall(CLI_EXPORT_CODE, refusal, 2, { asWritten: false })
  }
  const endpoint = await endpointThroughRestart()
  if (!endpoint.ok) {
    if (call) return failCall('no_daemon', endpoint.message, 6)
    process.stderr.write(endpoint.message + '\n')
    return 6
  }
  const { socketPath, sid } = endpoint
  if (parsed.kind === 'trigger-check') return runTriggerCheckViaGateway(socketPath, sid, parsed)
  if (parsed.kind === 'approve') return runApproveViaGateway(socketPath, sid, parsed.argv)
  if (parsed.kind === 'pass') return runPassViaGateway(socketPath, sid, parsed.argv)
  if (parsed.kind === 'browser') return runBrowserViaGateway(socketPath, sid, parsed.argv)

  // tools.call args: inline JSON, @file, - (stdin), or a piped stdin. A big
  // payload MUST use @file or stdin — one argv entry is capped at 128KB on
  // Linux (MAX_ARG_STRLEN), and that failure happens in execve, before this
  // process exists. See tool-args-source.ts.
  let callArgs: Record<string, unknown> = {}
  // Set instead of callArgs when the payload is too big to inline: the hub pulls
  // it from this host in bounded chunks (see GATEWAY_INLINE_ARGS_MAX_BYTES).
  let argsFile: string | undefined
  let spilledArgsFile: string | undefined
  let runId: string | null = null
  // How the arguments arrived, for the session's chat card (recordCardedCall).
  let argForm: 'inline' | 'file' | 'stdin' | 'none' = 'none'
  let argPath: string | undefined
  // Undoes the stop handler that names the run (namedOnSignal), once the call no longer needs it.
  let unarmRun: () => void = () => {}
  // Every call's id (src/lib/op-call-id.ts), sent beside its name: a resend runs it at most
  // once, and op_result reads what it did when its answer is lost.
  let callId = ''
  // The caller named the call's id ("_call_id"): a re-run of an earlier call, never followed on its own.
  let callIdNamed = false
  // A write sent again under its own run id came back as a failure: the first call's run is still unknown.
  let runUnknown = false
  // The call may have run even though no answer came: under which id, and how to read it. The
  // same as JSON in the error's detail, which a caller reading stdout alone gets.
  const lostRunNotes = (): string[] => {
    if (parsed.kind !== 'tools.call' || !callId) return []
    return [...(runId ? lostRunLines(parsed.name, callArgs, runId) : []), ...lostCallLines(parsed.name, argsFile === undefined ? callArgs : undefined, callId)]
  }
  const lostCallInfo = (): Record<string, unknown> | undefined => (parsed.kind === 'tools.call' && callId ? lostCallDetail(parsed.name, callId) : undefined)
  // Arguments in a file name their own call with "_call_id" (the server takes it from there):
  // this call is that one. '' = none named; false = a bad one, worded in badCallId.
  let badCallId = ''
  const fileCallId = (text: string): string | false => {
    const named = callIdInJsonText(text)
    if (named === null) return ''
    if (isCallId(named)) { callIdNamed = true; return named }
    badCallId = `${CALL_ID_ARG} must be a call id a Walnut client printed`
    return false
  }
  if (parsed.kind === 'tools.call') {
    const source = classifyArgsSource(parsed.rawJson, process.stdin.isTTY === true)
    if (source.kind === 'usage-error') return failCall('usage_error', source.message, 2)
    argForm = source.kind
    if (source.kind === 'file') argPath = source.path
    let rawJson = ''
    if (source.kind === 'inline') rawJson = source.json
    else if (source.kind === 'stdin') {
      rawJson = await readStdin()
      if (Buffer.byteLength(rawJson, 'utf-8') > GATEWAY_INLINE_ARGS_MAX_BYTES) {
        // stdin is not a file the hub can read, so give it one.
        spilledArgsFile = path.join(
          os.tmpdir(), `walnut-args-${process.pid}-${Date.now().toString(36)}.json`,
        )
        try {
          fs.writeFileSync(spilledArgsFile, rawJson, { encoding: 'utf-8', mode: 0o600 })
        } catch (err) {
          // This host's disk, not the script: no refusal of the call.
          return failCall('args_file', `cannot stage a large payload at ${spilledArgsFile}: ${err instanceof Error ? err.message : String(err)}`, 2, { asWritten: false })
        }
        argsFile = spilledArgsFile
        const named = fileCallId(rawJson)
        if (named === false) return failCall('invalid_call_id', badCallId, 2)
        callId = named
      }
    } else if (source.kind === 'file') {
      const abs = path.resolve(source.path)
      let size = -1
      try {
        size = fs.statSync(abs).size
      } catch (err) {
        return failCall('args_file', `cannot read arguments from ${source.path}: ${err instanceof Error ? err.message : String(err)}`, 2)
      }
      if (size > GATEWAY_INLINE_ARGS_MAX_BYTES) {
        argsFile = abs
        let named: string | false = ''
        try { named = fileCallId(fs.readFileSync(abs, 'utf-8')) } catch { /* the server reads it and says */ }
        if (named === false) return failCall('invalid_call_id', badCallId, 2)
        callId = named
      } else {
        try {
          rawJson = fs.readFileSync(abs, 'utf-8')
        } catch (err) {
          return failCall('args_file', `cannot read arguments from ${source.path}: ${err instanceof Error ? err.message : String(err)}`, 2)
        }
      }
    }
    if (argsFile === undefined) {
      const args = parseToolArgs(rawJson)
      if (!args.ok) return failCall('invalid_json', args.message, 2)
      callArgs = args.args
      // A caller re-running a lost call names it with "_call_id"; taken out of the op's arguments.
      callIdNamed = Object.prototype.hasOwnProperty.call(callArgs, CALL_ID_ARG)
      const given = callIdFor(callArgs)
      if (given.bad) return failCall('invalid_call_id', given.bad, 2)
      callId = given.callId
      // A run's id chosen here, so an answer lost on the way back still leaves one to read.
      runId = callerRunId(parsed.name, callArgs)
      // Stopped before its answer (a caller's timeout, ^C): the run's id is printed all the same.
      unarmRun = namedOnSignal(parsed.name, callArgs, runId)
    }
  }

  if (parsed.kind === 'wait') {
    return parsed.ids ? runWaitMany(socketPath, sid, { ...parsed, ids: parsed.ids, mode: parsed.mode ?? 'all' }) : runWait(socketPath, sid, parsed)
  }

  // tools.help renders from the hub's tools.list (the schema lives hub-side);
  // guide rides tools.call → skill_read so it needs no protocol change.
  const op: GatewayOp =
    parsed.kind === 'tools.help' ? 'tools.list'
      : parsed.kind === 'guide' ? 'tools.call'
        : parsed.kind
  const args: Record<string, unknown> =
    parsed.kind === 'tools.call'
      ? {
        name: parsed.name,
        ...(argsFile !== undefined ? { argsFile } : { args: callArgs }),
        // Arguments in a file keep a "_call_id" of their own there (the server takes it out).
        callId: callId || (callId = newCallId()),
        // The hub holds the answer to what a shell keeps of this CLI's print, and measures it so
        // (ops/answer.ts, lib/tool-answer-size.ts).
        client: 'cli',
        ...(sid === EXTERNAL_CALLER_SID ? senderArg() : {}),
      }
      : parsed.kind === 'guide' ? { name: 'skill_read', args: { dirName: 'walnut' }, client: 'cli' }
        // One-op catalog request: the hub answers with that op's full parameter
        // rows instead of the whole (much larger) catalog. An older hub ignores
        // `name` and returns everything — the render below still finds the row.
        : parsed.kind === 'tools.help' ? { name: parsed.name }
          : {}

  let resp: GatewayResponse
  // The op of a call an agent reads the answer of: one no Walnut answered is kept for the session's
  // next call that gets through (keepNoAnswer), a list of ops is not.
  const seenOp = parsed.kind === 'tools.call' ? parsed.name : parsed.kind === 'guide' ? 'skill_read' : null
  // A call may wait out a server restart (cliWaitMs); a list of ops does not.
  const lineFor = (): GatewayLine => (op === 'tools.call' ? toolsCallLine(sid, args, cliWaitMs()) : gatewayListLine(op, sid, args))
  const line = lineFor()
  const waitMs = line.req.waitMs
  const waitNotice = waitMs && noticeToStderr() ? setTimeout(() => {
    process.stderr.write(`walnut: ${waitNoticeText(waitMs)}\n`)
  }, GATEWAY_WAIT_NOTICE_MS) : undefined
  waitNotice?.unref?.()
  const socketTimeoutMs = line.timeoutMs
  // When it went out: what a lost call's resend measures the caller's wait from (lost-call-follow.ts).
  const startedAt = callStarted()
  // Never inside a trigger check, as in-process (restart-ride.ts): a check must come back fast.
  const inCheck = insideCheck()
  // This host's Walnut stopped under the call with no word (its socket broke): a lost answer too.
  let broke: unknown = null
  const send = (l: GatewayLine): Promise<GatewayResponse> => requestRidingRestart(socketPath, l).catch((err: unknown): GatewayResponse => {
    if (parsed.kind !== 'tools.call' || inCheck || !brokeAfterSend(err)) throw err
    broke = err
    return stoppedUnderCall(err, "this host's Walnut server went away before it answered")
  })
  try {
    resp = await send(line)
    // A server older than the run id refused it before anything ran: the same call without it.
    if (!resp.ok && runId && parsed.kind === 'tools.call' && refusedRunId(parsed.name, resp.error.message)) {
      dropRunId(parsed.name, callArgs)
      runId = null
      // Other arguments, so another call: nothing of the first ran.
      args.callId = callId = newCallId()
      // The id is gone from the call: a stop now must not name it (2026-11-05 review).
      unarmRun()
      resp = await send(lineFor())
    }
    // Its answer lost: what it did, or, when nothing of it can apply twice, the same call again under
    // its id within what is left of this call's wait (lost-call-follow.ts, the one rule).
    if (!resp.ok && resp.error.code === 'hub_timeout' && parsed.kind === 'tools.call' && !inCheck) {
      // A read is known only by the lost answer's `readOnly`: this CLI carries no op catalog (its bundle
      // stays small), so a server too old to say it leaves a read to op_result's rule, as a write. A
      // socket that broke said nothing: the next server is asked for the op's row (isRead).
      let readOnly = resp.error.readOnly === true
      const wait = waitMs ?? cliWaitMs()
      const followMs = followWithinWaitMs(startedAt, wait, broke !== null)
      // A caller that stops this CLI while it follows (a Bash tool's 120 s limit) still gets the call
      // id and how to read it: printed on the stop, as a run's are, so a follow that answers keeps
      // stderr one document. The follow itself ends within the wait left plus a grace.
      unarmRun()
      unarmRun = linesOnSignal(lostRunNotes())
      const end = await recoverLostCall({
        callId, startedAt, rerun: callIdNamed, readOnly, idempotent: idempotentByRunId(parsed.name, callArgs), relayOnLink: gatewayRelayOnLinkOf(resp), waitMs: wait, followMs,
        ...(broke !== null ? { isRead: async (ms) => (readOnly = await opResendsLost(socketPath, sid, parsed.name, ms)) } : {}),
        read: (id, ms) => requestRidingRestart(socketPath, toolsCallLineWithin(sid, { name: 'op_result', args: { call_id: id }, callId: newCallId(), client: 'cli' }, ms)),
        // Its own wait is mostly spent by then: an op_result that gets no answer either ends the follow.
        stopOnNoAnswer: true,
        // A read waits only what is left of its wait_ms (or of the server's default); any other call goes
        // as it went (its call id matches it). Arguments in a file go as they are: the server cuts their
        // wait to the copy's own (ops/hold-clamp.ts, the relay's callerWaitsMs).
        resend: (leftMs, spentMs) => {
          const line = lineFor()
          const inline = args.args && typeof args.args === 'object' ? args.args as Record<string, unknown> : undefined
          const cut = inline && argsWithWaitLeft(inline, spentMs, clientDefaultWaitMs(parsed.name, inline))
          const again = readOnly && cut ? { ...line, req: { ...line.req, args: { ...line.req.args, args: cut } } } : line
          return requestRidingRestart(socketPath, gatewayLineAgain(again, leftMs))
        },
        ...(noticeToStderr() ? { note: (l: string) => { process.stderr.write(`walnut: ${l}\n`) } } : {}),
      })
      // Nothing says what it did: the broken socket's own words, as before.
      if (!end && broke) throw broke
      if (end?.kind === 'kept') {
        // A restart cut it, and the server's record says what its writes did: that is the answer.
        keepNoAnswer(socketPath, sid, parsed.name, 'hub_timeout')
        return failCall('hub_timeout', keptWords(parsed.name, callId, end.state, end.writes), 5, { detail: { call_id: callId, state: end.state, writes: end.writes } })
      }
      if (end) {
        resp = end.resp
        // A run-id write sent again that did not return its run keeps the lines that name the first call's run.
        runUnknown = end.kind === 'resent' && !resp.ok && idempotentByRunId(parsed.name, callArgs)
      }
    }
  } catch (err) {
    if (err instanceof WalnutCliTimeoutError) {
      const message = `no reply from this host's Walnut server within ${Math.round(socketTimeoutMs / 1000)}s`
      if (seenOp) keepNoAnswer(socketPath, sid, seenOp, 'hub_timeout')
      if (call) {
        const lost = lostCallInfo()
        return failCall('hub_timeout', message, 5, { notes: lostRunNotes(), detail: lost })
      }
      process.stderr.write(`walnut: hub_timeout: ${message}\n`)
      return 5
    }
    const msg = `Walnut server socket unreachable at ${socketPath}: ${err instanceof Error ? err.message : String(err)}`
    // Refused before a byte left: nothing ran. A socket that broke after the request went: it may have.
    if (seenOp) keepNoAnswer(socketPath, sid, seenOp, 'daemon_unreachable')
    if (parsed.kind === 'tools.call') {
      const sent = !neverSent(err)
      const notes = sent ? lostRunNotes() : awayLines(parsed.name, callArgs, "this host's Walnut server")
      const lost = sent ? lostCallInfo() : undefined
      return failCall('daemon_unreachable', msg, 6, { notes, detail: lost })
    }
    process.stderr.write(`walnut: ${msg}\n`)
    return 6
  } finally {
    clearTimeout(waitNotice)
    // An answer or a failure is in: a stop from here on is no lost run.
    unarmRun()
    // Only OUR spill is removed. A path the user passed with @ is theirs, and
    // the hub has finished reading by the time the response lands either way.
    if (spilledArgsFile) { try { fs.unlinkSync(spilledArgsFile) } catch { /* already gone */ } }
  }

  // tools.list's --json prints the whole answer; a call's success is its result either way.
  if (parsed.kind !== 'tools.call' && 'json' in parsed && parsed.json) {
    // --group narrows the answer's ops the same way the table is narrowed.
    const group = parsed.kind === 'tools.list' ? parsed.group : undefined
    const shown = group && resp.ok && Array.isArray(resp.result.ops)
      ? { ...resp, result: { ...resp.result, ops: (resp.result.ops as ToolRow[]).filter((o) => inGroup(o.group, group)) } }
      : resp
    await writeStdout(JSON.stringify(shown) + '\n')
    return resp.ok ? 0 : errorToExitCode(resp.error.code)
  }

  if (parsed.kind === 'tools.call' && argsFile === undefined) {
    await recordCardedCall(socketPath, sid, parsed.name, callArgs, argForm, argPath, resp)
  }
  // A call that got through tells the calls of this session no Walnut answered; one that got none is kept.
  if (seenOp) {
    // Only after an answer of a server: one this host's daemon gave while its Walnut is away would take no report.
    if (!resp.ok) keepNoAnswer(socketPath, sid, seenOp, resp.error.code)
    else if (hubAnswered(resp)) await tellKeptNoAnswers(socketPath, sid)
  }

  if (!resp.ok && parsed.kind === 'tools.call') {
    const { code, message } = resp.error
    const detail = lostDetailShown(resp.error.detail)
    const notes = formatErrorLines(resp.error).slice(1)
    if (code === 'hub_timeout' || runUnknown) notes.push(...lostRunNotes())
    if (code === 'hub_unreachable' && !runUnknown) notes.push(...awayLines(parsed.name, callArgs))
    // A lost answer carries the call's id in the error's detail, unless the op said something of its own.
    const shown = detail ?? (code === 'hub_timeout' || runUnknown ? lostCallInfo() : undefined)
    // An op's detail keeps its place on stdout (with --json, it rides in the error), a lost call's does not;
    // a stopping daemon's {stopping} is no answer of the op's.
    // A run-id write sent again that failed leaves the first run unknown: the exit code says "may have run", never
    // the copy's own ("nothing reached the server").
    return failCall(gatewayFailureCode(code, message, resp.error.api), message, runUnknown ? EXIT_NO_ANSWER : errorToExitCode(code), {
      notes, detail: shown, partial: stoppingAnswer(resp) ? undefined : detail, asWritten: false,
    })
  }
  if (!resp.ok) {
    // No catalog came back: a plugin's ops are unknown here, not absent (catalogAwayLines).
    const noCatalog = (parsed.kind === 'tools.list' || parsed.kind === 'tools.help')
      && (resp.error.code === 'hub_unreachable' || resp.error.code === 'hub_timeout')
    process.stderr.write([...formatErrorLines(resp.error), ...(noCatalog ? catalogAwayLines() : [])].join('\n') + '\n')
    return errorToExitCode(resp.error.code)
  }

  if (parsed.kind === 'guide') {
    // Print the manual as plain markdown, not a JSON envelope.
    const skill = (resp.result as { skill?: { content?: string } }).skill
    if (!skill?.content) {
      process.stderr.write('walnut: internal: the hub returned no manual content\n')
      return 1
    }
    await writeStdout(skill.content.endsWith('\n') ? skill.content : skill.content + '\n')
  } else if (parsed.kind === 'tools.list') {
    const all = (resp.result.ops ?? []) as ToolRow[]
    const groups = Array.isArray(resp.result.groups) ? resp.result.groups as ToolGroupRow[] : []
    const group = parsed.group
    const ops = group ? all.filter((o) => inGroup(o.group, group)) : all
    if (group && ops.length === 0) {
      const named = [...new Set(all.map((o) => o.group).filter(Boolean))]
      process.stderr.write(named.length > 0
        ? `walnut: no group named ${group}. The groups: ${named.join(', ')}\n`
        : 'walnut: this Walnut server names no groups yet; run `walnut tools list`\n')
      return 1
    }
    await writeStdout(formatToolsTable(ops, groups) + '\n')
  } else if (parsed.kind === 'tools.help') {
    const ops = (resp.result.ops ?? []) as ToolRow[]
    const opRow = ops.find((o) => o.name === parsed.name)
    if (!opRow) {
      process.stderr.write(`walnut: unknown op: ${parsed.name} — run \`walnut tools list\`\n`)
      return 1
    }
    await writeStdout(formatOpHelp(opRow) + '\n')
  } else {
    // tools.call — the op result verbatim, pretty JSON (the same text the hub measures).
    // A picture is a file's path here, never text an agent cannot view (tool-answer-fit.ts).
    await writeStdout(cliAnswerText(answerForShell(resp.result, { op: parsed.kind === 'tools.call' ? parsed.name : 'skill_read' })))
  }
  return 0
}

/** recordCardedCall for a call that went through this session's host daemon from
 *  another CLI (src/commands/tools.ts): the record takes the same way, never HTTP. */
export async function recordCardedCallViaDaemon(
  name: string, args: Record<string, unknown>, form: 'inline' | 'file' | 'stdin' | 'flags' | 'none',
  filePath: string | undefined, resp: GatewayResponse, env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const socket = (env.WALNUT_AGENT_SOCKET ?? '').trim()
  const sid = (env.WALNUT_SESSION_ID ?? '').trim()
  if (!socket || !sid) return
  await recordCardedCall(socket, sid, name, args, form, filePath, resp)
}

/** How long a call's record may hold the CLI's exit (display data only). */
const RECORD_TIMEOUT_MS = 2_000

/**
 * A call of this session no Walnut answered (this host's daemon or the server away), kept beside the
 * daemon's socket for the session's next call that gets through (lib/no-answer-report.ts): the
 * session hook counts it only while the server reads the session live, which it does not then.
 */
function keepNoAnswer(socketPath: string, sid: string, op: string, code: string): void {
  if (!sid || sid === EXTERNAL_CALLER_SID || !NO_ANSWER_CODES.has(code)) return
  spoolNoAnswer(noAnswerSpoolFile(socketPath, sid), op, code, 'cli')
}

/**
 * Tell the hub what the session's clients kept (keepNoAnswer, the MCP servers, the hub's CLI), within
 * RECORD_TIMEOUT_MS; kept again when the server did not take it (lib/no-answer-report.ts).
 */
export async function tellKeptNoAnswers(socketPath: string, sid: string): Promise<void> {
  if (!sid || sid === EXTERNAL_CALLER_SID) return
  await tellSpooledNoAnswers(noAnswerSpoolFile(socketPath, sid), (report) =>
    requestOverSocket(socketPath, gatewayListLine('tools.list', sid, { report: { no_answer: report } }, RECORD_TIMEOUT_MS)))
}

/**
 * Leave Walnut a record of what a carded call said (core/op-cards.ts,
 * core/sessions/op-call-log.ts), through the same gateway the call took, so the
 * session's chat card shows the words of an `@file` or stdin payload after the
 * file is gone. Only from a session, only for a carded op; never throws, never
 * changes what the call printed or its exit code. A server that cannot answer
 * costs the card its words, nothing else.
 */
async function recordCardedCall(
  socketPath: string,
  sid: string,
  name: string,
  args: Record<string, unknown>,
  form: 'inline' | 'file' | 'stdin' | 'flags' | 'none',
  filePath: string | undefined,
  resp: GatewayResponse,
): Promise<void> {
  if (!sid || sid === EXTERNAL_CALLER_SID || process.env.WALNUT_OP_RECORD === '0') return
  // No server to tell: the record would only wait out its timeout.
  if (!resp.ok && (resp.error.code === 'hub_unreachable' || resp.error.code === 'hub_timeout')) return
  try {
    const { opCardFields } = await import('../core/op-cards.js')
    const fields = opCardFields(name, args, resp.ok ? resp.result : resp.error.detail)
    if (!fields) return
    const record = {
      // One key per call: a relay sent twice (a read op may be re-sent to the next server run) is kept once.
      key: `${sid.slice(0, 8)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      op: name,
      form,
      ...(filePath ? { path: filePath } : {}),
      ok: resp.ok,
      ...(!resp.ok ? { error: `${resp.error.code}: ${resp.error.message}`.slice(0, 600) } : {}),
      fields,
    }
    // No wait: display data only, and it must not hold the CLI's exit.
    await requestOverSocket(socketPath, toolsCallLine(sid, { name: 'op_card_record', args: record, callId: newCallId(), client: PROGRAM_CLIENT }, 'none', RECORD_TIMEOUT_MS))
  } catch { /* display data only */ }
}

// ── walnut mcp-server — Walnut's ops as an MCP stdio server (walnut-mcp-stdio.ts) ──

async function runMcpServer(argv: string[]): Promise<number> {
  if (argv.length > 0) {
    process.stderr.write('walnut: mcp-server takes no arguments (it serves MCP on stdin/stdout)\n')
    return 2
  }
  const endpoint = await endpointThroughRestart()
  if (!endpoint.ok) {
    process.stderr.write(endpoint.message + '\n')
    return 6
  }
  const { socketPath, sid } = endpoint
  const { runWalnutMcpStdio, fileToolListCache } = await import('./walnut-mcp-stdio.js')
  const { WALNUT_MCP_LISTING_ENV, listNamesOf } = await import('../lib/tool-list-name.js')
  return runWalnutMcpStdio({
    // Beside the daemon's own socket (its owner-only dir): the list a process of this session started
    // while the hub was away or loading its plugins answers with, instead of none. Only a session's:
    // an external caller's sid is shared, or a trigger check's token, which is never kept on disk.
    ...(endpoint.external ? {} : { listCache: fileToolListCache(path.join(path.dirname(socketPath), 'mcp-tool-lists'), sid) }),
    // The names of the session's lists its spawner gave (core/sessions/tool-listing-key.ts): a new session
    // starts with the host's last whole list of the first it has while the leader cannot answer.
    ...(endpoint.external ? {} : { listingKeys: listNamesOf(process.env[WALNUT_MCP_LISTING_ENV]) }),
    // The session's one no-answer spool, shared with its CLI and its next processes (lib/no-answer-report.ts).
    ...(endpoint.external ? {} : { noAnswerSpool: noAnswerSpoolFile(socketPath, sid) }),
    // A call carries WALNUT_TEST_RUN the way `walnut tools call` does, so a test run through
    // the tools makes test objects too.
    request: mcpGatewayRequest(socketPath, sid),
    callWaitMs: mcpWaitMs(),
    formatError: formatErrorLines,
  })
}

/**
 * The MCP server's one way to the gateway (gateway-request.ts). A call carries WALNUT_TEST_RUN and
 * waits for a server as long as mcpWaitMs: an agent's call rides a server restart as a `walnut tools
 * call` does. With `timeMs` (a lost call's follow read) it is answered within that. A list waits for
 * nothing, `timeMs` being its answer time.
 */
export function mcpGatewayRequest(
  socketPath: string,
  sid: string,
  send: (socketPath: string, line: GatewayLine, signal?: AbortSignal) => Promise<GatewayResponse> = (p, l, sig) => requestRidingRestart(p, l, sig ? { signal: sig } : {}),
  env: NodeJS.ProcessEnv = process.env,
): (op: GatewayOp, args: Record<string, unknown>, timeMs?: number, signal?: AbortSignal) => Promise<GatewayResponse> {
  return (op, args, timeMs, signal) => {
    if (op !== 'tools.call') return send(socketPath, gatewayListLine(op, sid, args, timeMs), signal)
    const call = { ...args, ...testRunArg(env) }
    return send(socketPath, timeMs === undefined ? toolsCallLine(sid, call, mcpWaitMs(env)) : toolsCallLineWithin(sid, call, timeMs), signal)
  }
}

// ── walnut mcp — sugar over the mcp_* ops (mcp-cli-args.ts) ──

async function runMcpCli(argv: string[]): Promise<number> {
  const parsed = parseMcpCliArgs(argv)
  if (parsed.kind === 'mcp.usage') {
    if (!parsed.message) {
      await writeStdout(MCP_CLI_HELP + '\n')
      return 0
    }
    process.stderr.write(`walnut: ${parsed.message}\nrun \`walnut mcp --help\` for usage\n`)
    return 2
  }
  const endpoint = await endpointThroughRestart()
  if (!endpoint.ok) {
    process.stderr.write(endpoint.message + '\n')
    return 6
  }
  const { socketPath, sid } = endpoint
  const callOp = async (name: string, args: Record<string, unknown>): Promise<GatewayResponse | number> => {
    // The call's id (src/lib/op-call-id.ts): a resend runs it at most once, op_result reads it.
    const callId = newCallId()
    // A call waits out a server restart as `walnut tools call` does.
    // `walnut mcp` prints the answer to the agent, as `walnut tools call` does.
    const line = toolsCallLine(sid, { name, args, callId, client: 'cli' }, cliWaitMs())
    try {
      const resp = await requestRidingRestart(socketPath, line)
      if (!resp.ok && resp.error.code === 'hub_timeout') process.stderr.write(lostCallLines(name, undefined, callId).join('\n') + '\n')
      // One no Walnut answered is kept for the session's next call that gets through, as `walnut tools call`'s.
      if (!resp.ok) keepNoAnswer(socketPath, sid, name, resp.error.code)
      else if (hubAnswered(resp)) await tellKeptNoAnswers(socketPath, sid)
      return resp
    } catch (err) {
      keepNoAnswer(socketPath, sid, name, err instanceof WalnutCliTimeoutError ? 'hub_timeout' : 'daemon_unreachable')
      const late = err instanceof WalnutCliTimeoutError
      // Sent, and its answer lost (this host's Walnut stopped under it): the call id and the read, as for a late one.
      if (late || brokeAfterSend(err)) {
        const why = late ? `no reply from this host's Walnut server within ${Math.round(line.timeoutMs / 1000)}s` : `this host's Walnut server went away before it answered (${err instanceof Error ? err.message : String(err)})`
        process.stderr.write(`walnut: hub_timeout: ${why}\n`)
        process.stderr.write(lostCallLines(name, undefined, callId).join('\n') + '\n')
        return 5
      }
      process.stderr.write(`walnut: Walnut server socket unreachable at ${socketPath}: ${err instanceof Error ? err.message : String(err)}\n`)
      return 6
    }
  }

  let toolArgs: Record<string, unknown> = {}
  if (parsed.kind === 'mcp.call') {
    const source = classifyArgsSource(parsed.rawJson, process.stdin.isTTY === true)
    if (source.kind === 'usage-error') {
      process.stderr.write(`walnut: ${source.message}\n`)
      return 2
    }
    let rawJson = source.kind === 'inline' ? source.json : ''
    try {
      if (source.kind === 'stdin') rawJson = await readStdin()
      else if (source.kind === 'file') rawJson = fs.readFileSync(path.resolve(source.path), 'utf-8')
    } catch (err) {
      process.stderr.write(`walnut: cannot read arguments: ${err instanceof Error ? err.message : String(err)}\n`)
      return 2
    }
    if (Buffer.byteLength(rawJson, 'utf-8') > GATEWAY_INLINE_ARGS_MAX_BYTES) {
      process.stderr.write('walnut: MCP tool arguments are limited to one inline payload; pass less\n')
      return 2
    }
    const args = parseToolArgs(rawJson)
    if (!args.ok) {
      process.stderr.write(`walnut: ${args.message}\n`)
      return 2
    }
    toolArgs = args.args
  }

  let resp: GatewayResponse | number
  if (parsed.kind === 'mcp.servers') resp = await callOp('mcp_servers', {})
  else if (parsed.kind === 'mcp.call') {
    const input = { server: parsed.server, tool: parsed.tool, arguments: toolArgs }
    resp = await callOp('mcp_read', input)
    // A tool that may change something: mcp_call decides whether this caller may run it.
    if (typeof resp !== 'number' && !resp.ok && isNotReadOnlyRefusal(resp.error.message)) resp = await callOp('mcp_call', input)
  } else resp = await callOp('mcp_tools', { server: parsed.server })
  if (typeof resp === 'number') return resp
  if (!resp.ok) {
    process.stderr.write(formatErrorLines(resp.error).join('\n') + '\n')
    return errorToExitCode(resp.error.code)
  }
  if (parsed.kind === 'mcp.servers') await writeStdout(formatMcpServers(resp.result) + '\n')
  else if (parsed.kind === 'mcp.tools') await writeStdout(formatMcpTools(resp.result) + '\n')
  else if (parsed.kind === 'mcp.help') {
    const help = formatMcpToolHelp(resp.result, parsed.tool)
    if (help === null) {
      process.stderr.write(`walnut: ${parsed.server} has no tool named ${parsed.tool}; run \`walnut mcp ${parsed.server} tools list\`\n`)
      return 1
    }
    await writeStdout(help + '\n')
  } else {
    await writeStdout(JSON.stringify(resp.result, null, 2) + '\n')
    if ((resp.result as { isError?: unknown } | undefined)?.isError === true) return 1
  }
  return 0
}

// ── walnut wait — client-side poll loop ──
//
// The hub NEVER holds a request open (every route has a deadline), so the
// blocking lives HERE: one readonly tools.call per tick (reads are free of the
// gateway write budget), 5s cadence. Exit 0 = the condition settled; 7 = the
// budget ran out while it was still pending.

/** Task phases that end a `walnut wait <task-id>` — mirrors phase.ts. */
const WAIT_DONE_PHASES = new Set(['NEED_ACTION', 'COMPLETE'])

export function evaluateWaitResult(
  id: string,
  result: Record<string, unknown>,
): { done: boolean; summary: Record<string, unknown> } {
  if (id.startsWith('rq-')) {
    const request = (result.request ?? result) as { status?: string; outcome?: string }
    const status = String(request.status ?? 'unknown')
    return {
      done: status !== 'pending' && status !== 'unknown',
      summary: { request: id, status, ...(request.outcome ? { outcome: request.outcome } : {}) },
    }
  }
  // task_get detail: the task fields sit at the top level (or under .task).
  const task = ((result.task ?? result) as { id?: string; title?: string; phase?: string })
  const phase = String(task.phase ?? 'unknown')
  return {
    done: WAIT_DONE_PHASES.has(phase),
    summary: { task: task.id ?? id, title: task.title, phase },
  }
}

/**
 * Where a several-id wait stands: every id's latest summary (with its own
 * `done`), how many have settled, and whether that ends the wait. A settled id
 * stays settled: a task someone reopens after it finished still finished once,
 * and the caller asked when it would. Pure, shared with the hub's `wait`.
 */
export function waitManyVerdict(
  ids: string[],
  latest: ReadonlyMap<string, Record<string, unknown>>,
  settled: ReadonlySet<string>,
  mode: WaitMode,
): { done: boolean; body: Record<string, unknown> } {
  const count = ids.filter((id) => settled.has(id)).length
  const done = mode === 'any' ? count > 0 : count === ids.length
  return {
    done,
    body: {
      done, mode, settled: count, of: ids.length,
      results: ids.map((id) => ({ ...(latest.get(id) ?? (id.startsWith('rq-') ? { request: id } : { task: id })), done: settled.has(id) })),
    },
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * An outside program's name and sender key (`WALNUT_SENDER`, `WALNUT_SENDER_KEY`), for a call that
 * names no session: the tasks it creates are its own, and its later messages into them read as its
 * instructions (core/program-owner.ts). The key rides the payload, never the op's arguments. An older
 * hub ignores both fields.
 */
export function senderArg(env: NodeJS.ProcessEnv = process.env): { sender?: string; senderKey?: string } {
  return senderFields({ sender: env.WALNUT_SENDER, senderKey: env.WALNUT_SENDER_KEY })
}

/**
 * One op through this daemon's gateway to the Mac, for the shared CLI loops (approve, pass):
 * a refusal the Mac gave (used already, denied, bad token, bad request) is definite and keeps
 * its code; anything else is the link, which the loops wait out. A call made while this host's Walnut
 * restarts waits for the next one, and one whose answer a restart lost is read with op_result
 * (lost-call-follow.ts): its answer, or what its writes did, in words. `tellLost`: the caller prints a
 * loss to an agent (`walnut browser`), so one nothing says anything of names its call id and the read.
 * 2026-12-24: two browser steps a deploy cut came back "it may have run", with no way to find out.
 */
export function gatewayOpCall(socketPath: string, sid: string, o: { tellLost?: boolean } = {}) {
  return async (name: string, args: Record<string, unknown>): Promise<{ ok: boolean; result?: unknown; message?: string; status?: number; code?: string; unreachable?: boolean; noAnswerNow?: string; askAgain?: true }> => {
    // A new id per call, never per arguments: the loops poll waits that are writes
    // (approval_wait, password_wait), and each poll must run. The id lets the daemon's own
    // resend of this one call run it at most once (src/lib/op-call-id.ts).
    const callId = newCallId()
    const startedAt = callStarted()
    const waitMs = cliWaitMs()
    const lostWords = (message: string): string => (o.tellLost ? [message, ...lostCallLines(name, undefined, callId).slice(0, 2)].join('\n') : message)
    let broke = false
    let resp: GatewayResponse
    try {
      // The daemon holds the call as long as a `walnut tools call` (cliWaitMs): a browser step that
      // waits for the person holds up to 25 s on the Mac, past the gateway's 20 s default
      // (2026-11-16: an upload the person approved came back "primary server timed out").
      // A program reads the answer (PROGRAM_CLIENT): whole, as the same loop reads it on the Mac
      // (2026-11-23: a cut approval_request answer lost its single-use envelope).
      resp = await requestRidingRestart(socketPath, toolsCallLine(sid, { name, args, callId, client: PROGRAM_CLIENT }, waitMs))
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (!brokeAfterSend(err)) return { ok: false, message: neverSent(err) ? message : lostWords(message) }
      broke = true
      resp = stoppedUnderCall(err, `this host's Walnut server went away before it answered (${message})`)
    }
    if (!resp.ok && resp.error.code === 'hub_timeout' && !insideCheck()) {
      const end = await recoverLostCall({
        callId, startedAt, rerun: false, readOnly: false, relayOnLink: gatewayRelayOnLinkOf(resp), waitMs, followMs: followWithinWaitMs(startedAt, waitMs, broke), stopOnNoAnswer: true,
        read: (id, ms) => requestRidingRestart(socketPath, toolsCallLineWithin(sid, { name: 'op_result', args: { call_id: id }, callId: newCallId(), client: PROGRAM_CLIENT }, ms)),
        resend: (leftMs) => requestRidingRestart(socketPath, toolsCallLineWithin(sid, { name, args, callId, client: PROGRAM_CLIENT }, leftMs)),
      })
      if (end?.kind === 'kept') return { ok: false, message: keptWords(name, callId, end.state, end.writes) }
      // An error the call ended with is read below as its own answer would have been.
      if (end) resp = end.resp
    }
    if (resp.ok) return { ok: true, result: resp.result }
    const transient = resp.error.code === 'hub_timeout' || resp.error.code === 'hub_unreachable' || resp.error.code === 'throttled'
    // hub_unreachable: no server took it, nothing was sent; a timeout may have run it.
    if (transient) return { ok: false, message: resp.error.code === 'hub_timeout' ? lostWords(resp.error.message) : resp.error.message, ...(resp.error.code === 'hub_unreachable' ? { unreachable: true } : {}) }
    // A refusal the Mac gave keeps its code; the leader away (this host's own server answers
    // needs_leader for it) is the link, like no answer at all (opFailure, the one reading).
    const failure = opFailure(resp.error.message, { gatewayCode: resp.error.code })
    if (failure.status === undefined && !failure.noAnswerNow && resp.error.code === 'bad_request') return { ok: false, message: resp.error.message, status: 400, code: 'bad_request' }
    // The cloud companion leads and cannot answer an ask the Mac keeps: the waiting command may ask the step again (cli-core.ts).
    if (failure.noAnswerNow && saysAskAgain(resp)) return { ...failure, askAgain: true }
    return failure
  }
}

/** `walnut pass` on a host: the shared loop, its ops through this daemon's gateway to the Mac. */
async function runPassViaGateway(socketPath: string, sid: string, argv: string[]): Promise<number> {
  const { PASS_EXIT, PASS_USAGE, parsePassArgv, runPass } = await import('../core/vault/pass-cli.js')
  const parsed = parsePassArgv(argv)
  if (!parsed.ok) {
    process.stderr.write(`walnut pass: ${parsed.error}\n${PASS_USAGE}\n`)
    return PASS_EXIT.error
  }
  return runPass(parsed, {
    call: gatewayOpCall(socketPath, sid),
    say: (line) => { process.stderr.write(line + '\n') },
    out: (text) => { process.stdout.write(text) },
    cwd: process.cwd(),
    onInterrupt: (fn) => {
      process.on('SIGINT', fn)
      process.on('SIGTERM', fn)
      return () => { process.off('SIGINT', fn); process.off('SIGTERM', fn) }
    },
  })
}

/** `walnut browser` on a host: the shared loop, its ops through this daemon's gateway to the Mac. */
async function runBrowserViaGateway(socketPath: string, sid: string, argv: string[]): Promise<number> {
  const { browserParseOutcome, parseBrowserArgv, runBrowser } = await import('../core/browser-control/browser-cli.js')
  const parsed = parseBrowserArgv(argv)
  if (!parsed.ok) {
    const o = browserParseOutcome(parsed)
    if (o.stdout) process.stdout.write(o.stdout)
    if (o.stderr) process.stderr.write(o.stderr)
    return o.code
  }
  return runBrowser(parsed, {
    call: gatewayOpCall(socketPath, sid, { tellLost: true }),
    say: (line) => { process.stderr.write(line + '\n') },
    out: (text) => { process.stdout.write(text) },
    cwd: process.cwd(),
    env: process.env,
  })
}

/** `walnut approve` on a host: the shared loop, its ops through this daemon's gateway to the Mac. */
async function runApproveViaGateway(socketPath: string, sid: string, argv: string[]): Promise<number> {
  const { APPROVE_EXIT, APPROVE_USAGE, onProcessInterrupt, parseApproveArgv, runApprove } = await import('../core/approvals/cli-core.js')
  const parsed = parseApproveArgv(argv)
  if (!parsed.ok) {
    process.stderr.write(`walnut approve: ${parsed.error}\n${APPROVE_USAGE}\n`)
    return APPROVE_EXIT.error
  }
  let detail: string | undefined
  if (parsed.detailFrom) {
    try {
      detail = parsed.detailFrom === '-' ? await readStdin() : fs.readFileSync(parsed.detailFrom, 'utf-8')
    } catch (err) {
      process.stderr.write(`walnut approve: cannot read --detail ${parsed.detailFrom}: ${err instanceof Error ? err.message : String(err)}\n`)
      return APPROVE_EXIT.error
    }
  }
  const code = await runApprove({
    what: parsed.what, detail, timeoutMs: parsed.timeoutMs, json: parsed.json,
    cwd: process.cwd(), ...(parsed.command ? { command: parsed.command } : {}),
    ...(parsed.why ? { why: parsed.why } : {}),
    ...(parsed.singleUse ? { singleUse: true } : {}),
    ...(parsed.requestOnly ? { requestOnly: true } : {}),
    ...(parsed.screenPass ? { screenPass: true } : {}),
    ...terminalSessionArg(process.env),
    ...(parsed.approvalId ? { approvalId: parsed.approvalId } : {}),
    askerSession: sid,
  }, {
    call: gatewayOpCall(socketPath, sid),
    say: (line) => { process.stderr.write(line + '\n') },
    out: (line) => { process.stdout.write(line + '\n') },
    onInterrupt: onProcessInterrupt,
  })
  return code
}

async function runWait(
  socketPath: string,
  sid: string,
  parsed: { id: string; timeoutSecs: number; json: boolean },
): Promise<number> {
  const opName = parsed.id.startsWith('rq-') ? 'request_get' : 'task_get'
  const deadline = Date.now() + parsed.timeoutSecs * 1000
  let last: Record<string, unknown> = {}
  const away = waitThroughRestart({ who: 'walnut wait', say: (line) => { process.stderr.write(line + '\n') }, deadline })
  for (;;) {
    let resp: GatewayResponse
    try {
      resp = await requestOverSocket(socketPath, toolsCallLineWithin(sid, { name: opName, args: { id: parsed.id }, client: PROGRAM_CLIENT }, deadline - Date.now(), cliWaitMs()))
    } catch (err) {
      // A transient hub/daemon hiccup must not abort a long wait — keep polling
      // until the budget runs out; only report the transport error at the end.
      last = { transportError: err instanceof Error ? err.message : String(err) }
      if (Date.now() >= deadline) break
      await away.lost(String(last.transportError))
      continue
    }
    if (!resp.ok && waitAnswerTransient(resp)) {
      last = { transportError: resp.error.message }
      if (Date.now() >= deadline) break
      await away.lost(resp.error.message)
      continue
    }
    away.answered()
    if (!resp.ok) {
      // A definite answer (unknown id, bad request) — stop immediately.
      process.stderr.write(formatErrorLines(resp.error).join('\n') + '\n')
      return errorToExitCode(resp.error.code)
    }
    const { done, summary } = evaluateWaitResult(parsed.id, resp.result)
    last = summary
    if (done) {
      await writeStdout(JSON.stringify({ done: true, ...summary }, null, parsed.json ? 0 : 2) + '\n')
      return 0
    }
    if (Date.now() >= deadline) break
    await sleep(WAIT_POLL_INTERVAL_MS)
  }
  await writeStdout(JSON.stringify({ done: false, timeout: true, waitedSecs: parsed.timeoutSecs, ...last }, null, parsed.json ? 0 : 2) + '\n')
  return 7
}

/**
 * No server just now, or this host's daemon stopping for its next one: a long wait
 * keeps polling through it, as through a transport error (2026-11-03: one poll in
 * a restart ended a 30-minute wait with exit 5).
 */
function waitAnswerTransient(resp: GatewayResponse): boolean {
  return !resp.ok && (resp.error.code === 'hub_unreachable' || resp.error.code === 'hub_timeout')
}

/** `walnut wait <id> <id> ...`: one read per unsettled id per tick. */
async function runWaitMany(
  socketPath: string,
  sid: string,
  parsed: { ids: string[]; mode: WaitMode; timeoutSecs: number; json: boolean },
): Promise<number> {
  const deadline = Date.now() + parsed.timeoutSecs * 1000
  const latest = new Map<string, Record<string, unknown>>()
  const settled = new Set<string>()
  const away = waitThroughRestart({ who: 'walnut wait', say: (line) => { process.stderr.write(line + '\n') }, deadline })
  for (;;) {
    // No answer this round (the hub away): the pause was its backoff.
    let gap = false
    for (const id of parsed.ids) {
      if (settled.has(id)) continue
      let resp: GatewayResponse
      try {
        resp = await requestOverSocket(socketPath, toolsCallLineWithin(sid, { name: id.startsWith('rq-') ? 'request_get' : 'task_get', args: { id }, client: PROGRAM_CLIENT }, deadline - Date.now(), cliWaitMs()))
      } catch (err) {
        // Transient, as in the one-id wait: keep polling until the budget runs out.
        latest.set(id, { ...(latest.get(id) ?? {}), transportError: err instanceof Error ? err.message : String(err) })
        await away.lost(err instanceof Error ? err.message : String(err))
        gap = true
        break
      }
      if (!resp.ok && waitAnswerTransient(resp)) {
        latest.set(id, { ...(latest.get(id) ?? {}), transportError: resp.error.message })
        await away.lost(resp.error.message)
        gap = true
        break
      }
      away.answered()
      if (!resp.ok) {
        process.stderr.write(`walnut: wait ${id}:\n` + formatErrorLines(resp.error).join('\n') + '\n')
        return errorToExitCode(resp.error.code)
      }
      const { done, summary } = evaluateWaitResult(id, resp.result)
      latest.set(id, summary)
      if (done) settled.add(id)
    }
    const verdict = waitManyVerdict(parsed.ids, latest, settled, parsed.mode)
    if (verdict.done) {
      await writeStdout(JSON.stringify(verdict.body, null, parsed.json ? 0 : 2) + '\n')
      return 0
    }
    if (Date.now() >= deadline) {
      await writeStdout(JSON.stringify({ ...verdict.body, timeout: true, waitedSecs: parsed.timeoutSecs }, null, parsed.json ? 0 : 2) + '\n')
      return 7
    }
    if (!gap) await sleep(WAIT_POLL_INTERVAL_MS)
  }
}

/** A command typed in a task terminal Walnut opened names that terminal, never a session. */
function terminalSessionArg(env: NodeJS.ProcessEnv): { terminalSession?: string } {
  if ((env.WALNUT_SESSION_ID ?? '').trim()) return {}
  const t = (env.WALNUT_TERMINAL_SESSION_ID ?? '').trim()
  return t ? { terminalSession: t } : {}
}
