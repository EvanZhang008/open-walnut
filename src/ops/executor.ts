/**
 * Registry executor — turns an op call into HTTP against the /api/v1 facade.
 *
 * The ONLY execution engine for registry ops: the MCP server, the CLI's
 * `tools call`, and (P2) the hub-side gateway dispatch all run ops through
 * here, so behavior — arg validation, path fill, error shaping — is identical
 * no matter which surface the call came from.
 *
 * Never throws for expected failures: transport errors, timeouts, and non-2xx
 * statuses come back as `{ ok: false, message }` so every surface renders the
 * same friendly error. Only programmer errors (unknown op) throw.
 *
 * Every request carries x-walnut-origin, the class of the caller the op acts
 * for (src/lib/caller-origin.ts), so a route that trusts this machine can tell a
 * self-call made for a remote host from a request typed on this Mac. What such a
 * call may reach is src/ops/origin-policy.ts.
 */

import { ANSWER_MAX_HEADER } from '../lib/answer-max.js'
import { z } from 'zod'
import { AFTER_WAKE_SELF_CALL_GRACE_MS, awakeTimeoutSignal } from '../lib/awake-deadline.js'
import { answerErrorCode, unconfirmedWrite } from '../lib/unconfirmed-write.js'
import { CALLER_KIND_HEADER, CALLER_PROGRAM_HEADER, SENDER_KEY_HEADER, SENDER_LABEL_HEADER, senderKeyOf } from '../lib/cli-sender.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { TEST_RUN_HEADER, ambientTestRun, onProduction, parseTestRunLabel } from '../core/test-run.js'
import { CLIENT_HOLD_MAX_MS, ambientAnswerBy, answerByHeader } from '../lib/answer-by.js'
import { selfCallTimeoutMs } from './self-call-deadline.js'
import { clampHold, holdCutNote } from './hold-clamp.js'
import { CALLER_UNPROVEN_HEADER } from '../lib/caller-unproven.js'
import { answerNotKeptOf } from '../lib/answer-not-kept.js'
import { noteAnswerPlatform, withAnswerPlatform } from './answer-platform.js'
import { opCallerHeaders } from './op-caller-name.js'
import type { CallerKind } from '../lib/caller-name.js'
const humanCallerScope = new AsyncLocalStorage<boolean>()
const explicitCallerScope = new AsyncLocalStorage<{ sid?: string; kind: 'person' | 'agent'; pluginId?: string; unproven?: true }>()

/**
 * Run `fn` outside any caller an enclosing op call set (a nested op keeps its parent's caller, and a
 * person's drops the sid and the unproven mark): for work on behalf of a caller a record names, such
 * as a start asked while the Mac was away (core/offline-merge/asked-starts.ts), whose drain may run
 * inside anyone's call.
 */
export function outsideCallerScope<T>(fn: () => T): T {
  return humanCallerScope.exit(() => explicitCallerScope.exit(fn))
}

/** Tests only: run `fn` as inside a caller's op call (a person's: `{ kind: 'person' }`). */
export function _inCallerScopeForTesting<T>(scope: { sid?: string; kind: 'person' | 'agent' }, fn: () => T): T {
  return humanCallerScope.run(scope.kind === 'person', () => explicitCallerScope.run(scope, fn))
}
/**
 * The op calls a self-call runs inside, innermost first (an op run inside another op's handler
 * has its caller's as `parent`): a route that says its answer is never kept marks every one of
 * them, so no call on the way keeps that answer, or one built from it (lib/answer-not-kept.ts).
 */
interface KeepMark { notKept?: string; parent?: KeepMark }
const keepScope = new AsyncLocalStorage<KeepMark>()
import { getOp, getOpOwner, type AnswerReader, type HttpBinding, type ResultErrorKind, type WalnutOp } from './registry.js'
import { ownApiWait } from '../core/remote-wait.js'
import { DEFAULT_WALNUT_API_ROOT, defaultAddressNote, demoApiHeaders, getSelfApiRoot, getSelfCallToken, walnutApiTarget } from '../lib/self-api-root.js'
import { fetchErrorCode } from '../lib/fetch-error.js'
import {
  LOCAL_ORIGIN, ORIGIN_HEADER, REMOTE_HTTP_ORIGIN, UNKNOWN_ORIGIN, ambientCallerOrigin, isLocalOrigin, isRemoteHostOrigin, lowerOrigin, withCallerOrigin,
} from '../lib/caller-origin.js'
import { forwardProofHeader } from '../lib/forward-proof.js'
import { selfCallRefusal } from './origin-policy.js'
import { declaredKeysNote, inferRenames, invalidTypeHint, keyMeaningHint, renameNote, unknownKeyHint, unknownKeyNotes } from './arg-hints.js'
// The op's own other names and retired keys, read the same way by the host daemon (close-call.ts).
import { dropRetiredInput } from './arg-renames.js'
import { isCallId, takeCallIdArg, writeOpId } from '../lib/op-call-id.js'
import { runOnce } from './op-calls.js'
import { heldAwayResult, isBareAwayQueued } from './outcome.js'
import { agentReadsFramed, frameOpAnswer } from './outside-answer.js'
import { FULL_ALIAS, FULL_ARG, agentAnswer, answerFit, answersWhole, cutTextRefusal, takeFullArg, type AnswerFit, type AnswerSurface } from './answer.js'
import { COLLECTION_MAX, oversizedCollection } from '../lib/zod-rules.js'
import { capOverCounts, countCapNote } from './count-cap.js'
import { opLinkNotes } from '../lib/missing-links.js'
import { GATE_SETTING_PATH, REPLY_LANGUAGE_CODE, gateSettingFor, hasNoteRule, noteRulePath, replyLanguageRefusal } from './reply-language-gate.js'
import { API_ERROR_OPENING, LOCAL_ONLY_CODE, OwnRefusalError, SHORTENED_TEXT_CODE, SIGN_IN_REQUIRED, ownRefusal } from './own-refusal.js'
import { signInFailureOf } from '../core/integration-types.js'
import { codedRefusalOf, isBadArgumentStatus } from '../lib/coded-refusal.js'
import { MCP_TOOL_HEADER, noteMcpToolCall } from '../core/sessions/loaded-tools.js'
import { idempotentByRunId } from '../providers/host-exec-run-id.js'

/**
 * How long an op's call to the server waits by default (an op's own `timeoutMs` replaces it). For a
 * caller whose deadline is known (a relayed call) it waits at least what that caller still waits
 * (self-call-deadline.ts).
 */
export const REQUEST_TIMEOUT_MS = 10_000
/** The longest one HTTP call to Walnut may hold before its route answers (src/lib/answer-by.ts). */
export { CLIENT_HOLD_MAX_MS }
/** How long a send waits for the reply-language setting before it goes out unjudged. */
const GATE_SETTING_TIMEOUT_MS = 3_000

/**
 * Resolve the `/api/v1` base. `OPEN_WALNUT_API_URL` may be the server root or
 * already carry the prefix — both accepted (same contract the MCP tools had).
 * Inside a listening server its own root wins over the env: a server's ops must
 * never land on another Walnut (see src/lib/self-api-root.ts).
 */
export function resolveApiBase(override?: string): string {
  return `${walnutApiTarget({ given: override }).root}/api/v1`
}

/**
 * `notKept` (either outcome): a route this call reached said its answer is never kept, and why
 * (lib/answer-not-kept.ts): op-calls.ts holds nothing of it for a copy or an op_result read.
 */
export type OpOutcome =
  /** `retry`: a self-call on the way got no answer or one a retry may change, though the op answered ok. */
  | { ok: true; result: unknown; retry?: true; notKept?: string }
  /**
   * `unreachable`: nothing answered at all (a session's CLI may ask its host daemon instead).
   * `lost`: the request went but its answer did not come back (a timeout, a dropped
   * connection), so a write may have applied. `retry`: a self-call was answered with a status a
   * retry may change (5xx, 408, 429): a copy of the same call runs again (op-calls.ts).
   */
  | { ok: false; message: string; result?: unknown; unreachable?: true; lost?: true; retry?: true; notKept?: string
      /** The call named no op, or arguments the op does not take: the caller's to fix, nothing ran. */
      invalidArgs?: true
      /** The HTTP status Walnut's API answered this failure with, when it answered one. */
      status?: number
      /** The error code it answered with beside the status (`disk_full`, `host_reconnecting`), when it named one. */
      code?: string
      /** The op answered, and what failed in it is Walnut's own fault (WalnutOp.resultErrorKind). */
      fault?: true
      /**
       * The op answered, and what failed in it was a server it needed being away (WalnutOp.resultErrorKind):
       * neither side's, for real use only. Never `unreachable`, which a CLI answers by asking its host's daemon.
       */
      away?: true
      /**
       * A sign-in on this machine (its host key) ran out, and the op cannot work until the user
       * signs in there: said by the code that threw (`authKind`, integration-types.ts), never read
       * from words. Real use counts it with the open sign-in letter (usage-watch/gateway-record.ts).
       */
      signIn?: string
      /** How long it said to wait before trying again (its `retryAfter`, seconds), in ms. */
      retryAfterMs?: number
      /**
       * The host the call needs is being updated and is back within seconds, and the same call may go
       * again as it is (core/hosts/host-exec-target.ts): a host's gateway and restart-ride.ts do.
       */
      hostUpdating?: true
      /** The route relays to another machine and said the request never left (`notSent`, v1-control-relay.ts): nothing ran there. */
      notSent?: true }

/** A resultError's code and whose it is (WalnutOp.resultErrorKind, read from the result), for real use. */
export function resultErrorFields(op: WalnutOp, result: unknown): { code?: string; fault?: true; away?: true } {
  let k: ResultErrorKind | undefined
  // A kind that breaks says so as a fault of its own, never as a refusal nobody sees.
  try { k = typeof op.resultErrorKind === 'function' ? op.resultErrorKind(result) : op.resultErrorKind } catch { k = { code: RESULT_KIND_FAILED, fault: true } }
  return k ? { code: k.code, ...(k.fault ? { fault: true as const } : {}), ...(!k.fault && k.away ? { away: true as const } : {}) } : {}
}

/** The code a failure is counted under when its op's resultErrorKind threw. */
export const RESULT_KIND_FAILED = 'result_kind_failed'

/** Header every op request carries when the caller's session id is known. */
export const CALLER_SID_HEADER = 'x-walnut-caller-sid'

/** Host the calling CLI runs on (daemon hostKey) — provenance for anonymous
 *  senders' fence labels. Same trust level as the sid header: never gated on. */
export const CALLER_HOST_HEADER = 'x-walnut-caller-host'

/** The plugin a call was made through (callPluginOp). Provenance only, like the sid header:
 *  it grants no read and never makes a caller a person (task_create keeps such a plugin's tasks). */
export const CALLER_PLUGIN_HEADER = 'x-walnut-plugin-id'
/**
 * The job of that plugin a call was made by (a host replica's own gateway calls only): a host
 * replica takes it, with its in-process credential, as the maker of an away write.
 */
export const CALLER_PLUGIN_JOB_HEADER = 'x-walnut-plugin-job'
/**
 * A relayed plugin job's credential (core/plugin-jobs/job-caller.ts): a token only this process
 * holds, naming the job its host's daemon vouched for. Unlike the two labels above it is read as
 * who the caller is (the start-mode ceiling), so it is never a value a caller writes.
 */
export const CALLER_JOB_HEADER = 'x-walnut-caller-job'

/**
 * Who is calling. `sid` and `host` are labels, never gated on. `origin` is the
 * trust class the self-call carries (src/lib/caller-origin.ts): the receiving
 * route may LOWER trust on it, never raise it.
 */
interface CallerProvenance {
  host?: string; proof?: string; trigger?: string; job?: string; sid?: string; unproven?: true; explicitSid?: string; callerKind: 'person' | 'agent'; pluginId?: string; pluginJob?: string; origin: string; beforeMutation?: () => Promise<void>; sender?: string
  /** An outside program's sender key (core/program-owner.ts): sent only for a caller with no session. */
  senderKey?: string
  /** A relayed program's held token (core/program-owner.ts holdRelayProgram), never its key. */
  program?: string
  /** The op is read-only (its tag): what a test run may always run (testRunHeader). */
  readonly?: boolean
  /** The op, when a session called it as an MCP tool: each request says so (core/sessions/loaded-tools.ts). */
  mcpTool?: string
  /** Which Walnut program the call runs for and the op, for the request log only (op-caller-name.ts). */
  named?: Record<string, string>
  /** Who reads the answer (ExecuteOpOptions.answerReader), for the handler's caller. */
  reader?: AnswerReader
  /** The cap an agent's answer is held to (answer.ts), told to a bound op's route (ANSWER_MAX_HEADER). */
  answerMax?: number
  /** The op call's id (src/lib/op-call-id.ts): each write it makes carries an op id derived from it. */
  callId?: string
  /**
   * The call is a write its caller made idempotent by its own run id (host_exec under its job_id): its
   * request carries no op id for the applied-ops ledger, which keeps no body over 64 KB and would answer a
   * resend {ok, duplicate} without the run. The route answers a repeated id with the run itself.
   */
  ownRunId?: true
  /** Writes made so far per route, for those op ids. */
  writes?: Map<string, number>
  /** The op ids this run sent its writes under. */
  writtenIds?: string[]
  /** Set when a self-call of this run got no answer: a failure then may hide a write that applied. */
  lostAny?: boolean
  /** Set when a self-call was answered with a status a retry may change (the ledger's `settles`), or reached no server. */
  unsettled?: boolean
  /** Set when a self-call got no answer from any server: refused, no such host, or reset before one (then lost too). */
  unreachedAny?: boolean
  /** Set when any self-call got an answer from a server, whatever its status. */
  answeredAny?: boolean
  /** Every write this call sent, answered or not (awayWrites counts only when it covers them all). */
  writeCount?: number
  /** Writes this host's own server journaled while the Walnut server is away, with nothing else in the answer (isBareAwayQueued). */
  awayWrites?: number
}

/** The op id of the next write of this call to `method path` (src/lib/op-call-id.ts writeOpId). */
function nextWriteOpId(prov: CallerProvenance, method: string, path: string): string | undefined {
  // A write under its caller's own run id goes with no op id (ownRunId): none is recorded for it either.
  if (!prov.callId || prov.ownRunId || method === 'GET' || method === 'HEAD') return undefined
  const route = `${method} ${path.split('?')[0]}`
  prov.writes ??= new Map()
  const seq = prov.writes.get(route) ?? 0
  prov.writes.set(route, seq + 1)
  const id = writeOpId(prov.callId, method, path, seq)
  ;(prov.writtenIds ??= []).push(id)
  return id
}

/** The op-id header the applied-ops ledger dedups a write by (src/web/middleware/op-id.ts). */
const OP_ID_HEADER = 'x-walnut-op-id'

/**
 * Marks an op's own call to this API: real use counts it under its tool (core/usage-watch), so
 * the request log leaves it out of the routes' numbers. Not a credential; it changes no access.
 */
export const OP_CALL_HEADER = 'x-walnut-op-call'

/** Where a caller acts from does not let it run this op (own-refusal.ts): 403 local_only. */
const localOnly = (message: string) => ownRefusal(LOCAL_ONLY_CODE, message, { status: 403 })

/** An error a handler op's self-call throws, carrying whether its answer was lost. */
class SelfCallError extends Error {
  /** `unreachable`: no server answered this call (a refused connection), though an earlier one of the same run did. */
  constructor(message: string, readonly lost: boolean, readonly status?: number, readonly code?: string, readonly retryAfterMs?: number, readonly unreachable?: boolean, readonly hostUpdating?: boolean, readonly notSent?: boolean) { super(message) }
}

/**
 * What an agent reads after a 507 (the server's disk guard: its data disk is full). The disk is
 * the machine, not the work and not the user's decision: on 2026-10-28 agents that hit it asked
 * the user, and their tasks read Needs you. Walnut wakes a task that reports waiting on the
 * machine once writes work again (src/core/sessions/machine-wake.ts).
 */
export const DISK_FULL_HINT = ' This is the machine, not your work: do not ask the user about it and do not stop on it.'
  + ' Free space only from your own build output or scratch if you have some. Otherwise, in your status report (Walnut asks'
  + ' for it in a question of its own right after your turn; never write its lines in a reply), say you are waiting on the'
  + ' machine: free disk on the Walnut server;'
  + ' Walnut tells your lead, and wakes this task when writes work again.'

/**
 * A test run's header (src/core/test-run.ts): the scope this call runs in, else the CLI's
 * `WALNUT_TEST_RUN`, so `WALNUT_TEST_RUN=<label> walnut tools call ...` makes test objects. A read-only
 * op's request may be a POST (mcp_read, task_start_check): it changes nothing, so it may go through on
 * the user's own Walnut, where a test run's other writes are refused.
 */
function testRunHeader(readonly = false): Record<string, string> {
  const label = parseTestRunLabel(ambientTestRun() ?? process.env.WALNUT_TEST_RUN)
  return label ? { [TEST_RUN_HEADER]: readonly ? onProduction(label) : label } : {}
}

/** "No server here", naming the address and, when it is only the default, that nothing named one. */
function notRunningMessage(base: string): string {
  return `Walnut server not running at ${base}${defaultAddressNote(base)} — start with \`open-walnut web\``
}

/** "Nothing sent": a caller with no address of its own, where the default may be another Walnut's (rawRequest). */
function noAddressMessage(root: string): string {
  return `Walnut: nothing was sent to ${root}: this session, check or run was given no OPEN_WALNUT_API_URL, and the default address may be another Walnut's; use \`walnut tools call <op>\`, which goes through this host's Walnut server`
}

/**
 * One raw request. `path` is normally relative to the /api/v1 base; a path
 * that itself starts with `/api/` is treated as SERVER-ROOT-absolute (the
 * `api` passthrough op needs to reach non-v1 routes too).
 */
async function rawRequest(
  base: string,
  method: string,
  path: string,
  body: unknown,
  timeoutMs: number,
  prov: CallerProvenance,
): Promise<OpOutcome> {
  const serverRoot = base.replace(/\/api\/v1$/, '')
  // A CLI in a session or a check whose Walnut named no address (tools-daemon-fallback.ts
  // defaultAddressNotOurs): the default port may be another Walnut's on this account, so nothing
  // is sent there; `walnut tools call` reaches its own Walnut through its daemon.
  if (!getSelfApiRoot() && serverRoot === DEFAULT_WALNUT_API_ROOT) {
    const { defaultAddressNotOurs } = await import('../commands/tools-daemon-fallback.js')
    if (defaultAddressNotOurs(process.env)) {
      prov.unreachedAny = true
      return { ok: false, unreachable: true, message: noAddressMessage(serverRoot) }
    }
  }
  const url = path.startsWith('/api/') ? `${serverRoot}${path}` : `${base}${path}`
  // A call to this process's own server proves itself (a cloud-mode server has no
  // loopback waiver); the credential never goes to any other root.
  const self = getSelfApiRoot()
  const selfRoot = !!self && resolveApiBase(self) === base
  const selfToken = selfRoot ? getSelfCallToken() : null
  let res: Response
  if (method !== 'GET' && method !== 'HEAD') {
    await prov.beforeMutation?.()
    prov.writeCount = (prov.writeCount ?? 0) + 1
  }
  const opId = nextWriteOpId(prov, method, path)
  const signal = awakeTimeoutSignal(timeoutMs, { graceMs: AFTER_WAKE_SELF_CALL_GRACE_MS })
  const sentAt = Date.now()
  try {
    const send = () => fetch(url, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(prov.sid ? { [CALLER_SID_HEADER]: prov.sid } : {}),
        ...(prov.host ? { [CALLER_HOST_HEADER]: prov.host } : {}),
        ...(prov.pluginId ? { [CALLER_PLUGIN_HEADER]: prov.pluginId } : {}),
        ...(prov.pluginId && prov.pluginJob ? { [CALLER_PLUGIN_JOB_HEADER]: prov.pluginJob } : {}),
        // A host daemon's word on the asking process, by a token only this process holds (relay-proof.ts).
        ...(prov.proof ? { 'x-walnut-caller-proof': prov.proof } : {}),
        // A trigger check's call, by a token only this process holds (core/hosts/trigger-caller.ts).
        ...(prov.trigger ? { 'x-walnut-caller-trigger': prov.trigger } : {}),
        // A relayed plugin job's call, by a token only this process holds (core/plugin-jobs/job-caller.ts).
        ...(prov.job ? { [CALLER_JOB_HEADER]: prov.job } : {}),
        // A session sid the host's daemon could not prove (lib/caller-unproven.ts): it only lowers trust.
        ...(prov.unproven ? { [CALLER_UNPROVEN_HEADER]: '1' } : {}),
        // No session and no person behind it: a script or a scheduled job (src/lib/cli-sender.ts).
        ...(!prov.sid && prov.callerKind === 'agent' ? { [CALLER_KIND_HEADER]: 'automation', ...(prov.sender ? { [SENDER_LABEL_HEADER]: prov.sender } : {}) } : {}),
        // An outside program's label and key, relayed from another host's CLI (caller sid `external`):
        // the key rides only for a caller with no session (core/program-owner.ts).
        ...(prov.sid === 'external' && prov.callerKind === 'agent' && prov.sender ? { [SENDER_LABEL_HEADER]: prov.sender } : {}),
        // The Mac CLI's own key (no session); a relayed program rides only its held token (core/program-owner.ts).
        ...(!prov.sid && prov.callerKind === 'agent' && prov.senderKey ? { [SENDER_KEY_HEADER]: prov.senderKey } : {}),
        ...(prov.sid === 'external' && prov.callerKind === 'agent' && prov.program ? { [CALLER_PROGRAM_HEADER]: prov.program } : {}),
        ...(selfToken ? { Authorization: `Bearer ${selfToken}` } : {}),
        // A call to this server itself made for a client off this machine proves it is ours (lib/forward-proof.ts).
        ...(selfRoot && prov.origin === REMOTE_HTTP_ORIGIN ? forwardProofHeader() : {}),
        // A retry of the same call meets this write's first answer instead of applying it twice.
        ...(opId ? { [OP_ID_HEADER]: opId } : {}),
        ...testRunHeader(prov.readonly),
        ...demoApiHeaders(url),
        // When this call's caller stops waiting (src/lib/answer-by.ts): the earlier of a relayed call's
        // deadline and this call's own, so a route that holds an answer or waits on a read lets go in time.
        // Never past what the HTTP client itself holds a request (CLIENT_HOLD_MAX_MS).
        ...answerByHeader(Date.now() + Math.min(timeoutMs, CLIENT_HOLD_MAX_MS)),
        // Always sent, so no self-call can reach a loopback-trusting route unlabelled.
        [ORIGIN_HEADER]: prov.origin,
        [OP_CALL_HEADER]: '1',
        ...(prov.mcpTool && prov.sid ? { [MCP_TOOL_HEADER]: prov.mcpTool } : {}),
        // Which program and op this is, for the server's request log (op-caller-name.ts): a label, no proof.
        ...prov.named,
        ...(prov.answerMax ? { [ANSWER_MAX_HEADER]: String(prov.answerMax) } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Counted awake (lib/awake-deadline.ts): a self-call in flight when the machine slept is not lost at the wake.
      // Its grace after a wake is more than the host dial's, command's and read's its routes make.
      signal,
    })
    // The route this server runs for it is measured under its own name, not again under this call's.
    res = await (selfRoot ? ownApiWait(send) : send())
  } catch (err) {
    const code = fetchErrorCode(err)
    // Refused or not found: the request never reached a server, so it ran nothing; a copy of
    // the call still runs again. A reset may come after the server took the request: lost.
    if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      prov.unsettled = true
      prov.unreachedAny = true
      return { ok: false, unreachable: true, message: notRunningMessage(base) }
    }
    prov.lostAny = true
    if (code === 'ECONNRESET') {
      prov.unreachedAny = true
      return { ok: false, unreachable: true, lost: true, message: notRunningMessage(base) }
    }
    // Node's fetch (undici) ends a request with no headers after 300 s as a "fetch failed" with this code.
    const clientCut = code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT'
    if (clientCut || (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'))) {
      // Not our signal: the HTTP client's own limit cut it. Say how long it really ran.
      if (clientCut || !signal.aborted) return { ok: false, lost: true, message: `Walnut request timed out after ${Date.now() - sentAt}ms, cut by the HTTP client's own limit before its ${timeoutMs}ms deadline: ${method} ${path}` }
      return { ok: false, lost: true, message: `Walnut request timed out after ${timeoutMs}ms: ${method} ${path}` }
    }
    return { ok: false, lost: true, message: `Walnut request failed: ${err instanceof Error ? err.message : String(err)}` }
  }

  prov.answeredAny = true
  // Which platform the server runs on, for the words this op writes about its machine (answer-platform.ts).
  noteAnswerPlatform(res.headers)
  // The route said its answer is never kept: every op call this one runs inside keeps nothing.
  const notKept = answerNotKeptOf(res.headers)
  if (notKept) for (let m = keepScope.getStore(); m; m = m.parent) m.notKept ??= notKept
  // The headers came, the body did not (a reset, a timeout mid-answer): the answer was lost.
  let text = ''
  try {
    text = await res.text()
  } catch (err) {
    prov.lostAny = true
    return { ok: false, lost: true, message: `Walnut request failed reading its answer (${res.status}): ${err instanceof Error ? err.message : String(err)}: ${method} ${path}` }
  }
  let parsed: unknown = undefined
  if (text) {
    try { parsed = JSON.parse(text) } catch { parsed = text }
  }

  if (!res.ok) {
    // A write that may still apply on its own (lib/unconfirmed-write.ts) is settled: a copy of the
    // call gets this answer again, and never runs the write a second time.
    if ((res.status >= 500 || res.status === 408 || res.status === 429) && !unconfirmedWrite(answerErrorCode(parsed))) prov.unsettled = true
    const body = parsed as { error?: { code?: unknown; message?: unknown } | string; code?: unknown } | undefined
    const e = body?.error
    // Two shapes answer an error: { error: { code, message } } and { error: "<message>", code }.
    // The code is what a caller acts on (approval_used, denied), so either one keeps it.
    // A 5xx keeps its number: callers read "503" as the server being away (trigger-check-core.ts).
    const flat = res.status < 500 && typeof e === 'string' && typeof body?.code === 'string' && /^[a-z][a-z0-9_]*$/.test(body.code) ? body.code : undefined
    const code = typeof e === 'object' && typeof e?.code === 'string' ? e.code : flat ?? String(res.status)
    const msg = typeof e === 'object' && typeof e?.message === 'string' ? e.message
      : typeof e === 'string' ? e
        : (text || res.statusText)
    // The answer's own code at any status, kept apart from the words (a 5xx's message names its number).
    const named = typeof e === 'object' && typeof e?.code === 'string' ? e.code : typeof body?.code === 'string' ? body.code : undefined
    const apiCode = named && /^[a-z][a-z0-9_]{0,63}$/.test(named) ? named : undefined
    // Two shapes name the wait too: the error's `retryAfter` (seconds), and `retryAfterMs` beside it (sendV1Error's extra).
    const wait = typeof e === 'object' ? (e as { retryAfter?: unknown }).retryAfter : undefined
    // A repeat of a message already sent names none: sent again later, it would arrive twice.
    const extra = body as { retryAfterMs?: unknown; repeat?: unknown; duplicate?: unknown; hostUpdating?: unknown; notSent?: unknown } | undefined
    const beside = extra?.repeat === true || extra?.duplicate === true ? undefined : extra?.retryAfterMs
    const waitMs = typeof wait === 'number' ? wait * 1000 : beside
    const retryAfterMs = typeof waitMs === 'number' && Number.isFinite(waitMs) && waitMs > 0 ? Math.min(waitMs, 3_600_000) : undefined
    return {
      ok: false, status: res.status, ...(apiCode ? { code: apiCode } : {}), ...(retryAfterMs ? { retryAfterMs } : {}),
      ...(extra?.hostUpdating === true ? { hostUpdating: true as const } : {}), ...(extra?.notSent === true ? { notSent: true as const } : {}),
      message: `${API_ERROR_OPENING}${code}): ${msg}${res.status === 507 ? DISK_FULL_HINT : ''}`,
    }
  }
  // A write this host's server only journaled (the Walnut server is away) and answered with nothing
  // else: an op reading a field from it would read what is not there (heldAwayResult).
  if (method !== 'GET' && method !== 'HEAD' && isBareAwayQueued(parsed)) prov.awayWrites = (prov.awayWrites ?? 0) + 1
  return { ok: true, result: parsed }
}

/**
 * Fill a binding's `:name` segments from args; remaining args become the query
 * string (GET/DELETE) or JSON body (other methods), unless the binding pins
 * them explicitly. Returns the concrete path + body.
 */
export function materializeBinding(
  bind: HttpBinding,
  args: Record<string, unknown>,
): { path: string; body: unknown } {
  const used = new Set<string>()
  const path = bind.path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_, name: string) => {
    used.add(name)
    const v = args[name]
    if (v === undefined || v === null || v === '') {
      throw new Error(`missing required path arg :${name}`)
    }
    return encodeURIComponent(String(v))
  })

  const rest: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args)) {
    if (!used.has(k) && v !== undefined) rest[k] = v
  }

  const queryKeys = new Set(bind.query ?? [])
  const bodyKeys = new Set(bind.body ?? [])
  const defaultToQuery = bind.method === 'GET' || bind.method === 'DELETE'

  const queryEntries: Array<[string, unknown]> = []
  const bodyEntries: Array<[string, unknown]> = []
  for (const [k, v] of Object.entries(rest)) {
    if (queryKeys.has(k)) queryEntries.push([k, v])
    else if (bodyKeys.has(k)) bodyEntries.push([k, v])
    else if (defaultToQuery) queryEntries.push([k, v])
    else bodyEntries.push([k, v])
  }

  const sp = new URLSearchParams()
  // An object goes as JSON (host_exec_read's wait_for); String() would send "[object Object]".
  for (const [k, v] of queryEntries) sp.set(k, v !== null && typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(v) : String(v))
  const qs = sp.toString()

  // Writes always send a JSON object (even empty) — several v1 handlers read
  // `req.body ?? {}` but express's json parser only runs with a body present.
  const needsBody = bind.method !== 'GET' && bind.method !== 'DELETE'
  const body = bodyEntries.length > 0
    ? Object.fromEntries(bodyEntries)
    : (needsBody ? {} : undefined)

  return { path: qs ? `${path}?${qs}` : path, body }
}

export interface ExecuteOpOptions {
  apiBase?: string
  callerSid?: string
  /** The plugin the call is made through (callPluginOp): provenance, whoever the caller is. Never who reads the answer. */
  callerPluginId?: string
  /**
   * Who reads the answer when the caller's kind does not say it (OpCaller.reader, outside-answer.ts
   * agentReadsFramed): `program` for a plugin's own code or a trigger check script, `model` for the
   * in-process tool belt. Only for this call: a nested op's answer is read by the handler that asked.
   */
  answerReader?: AnswerReader
  /** The job of that plugin (a relayed plugin job call on a host replica): provenance only. */
  callerPluginJob?: string
  /** Human clicks never inherit a session id from headers or the process environment. */
  callerMode?: 'session' | 'human'
  /**
   * The call's id, chosen by its caller (src/lib/op-call-id.ts). A write op runs at most
   * once per id (op-calls.ts), and each write it makes carries an op id derived from it.
   * A caller re-running a call may give it as `_call_id` in the arguments instead.
   */
  callId?: string
  /**
   * The answer goes to an agent, printed by this surface: `mcp` (a session's MCP tool) or `cli`
   * (`walnut tools call` in its shell). Shaped and held to the op's answer policy on that surface
   * (answer.ts). Server code that reads the result itself leaves it out.
   * Only such a call carries words the session wrote itself, so only it passes the reply-language
   * send gate (reply-language-gate.ts): a program's call (`walnut approve`, a check script, a plugin
   * job, wn-cli's own loops) and a held write replayed later carry fixed or already-judged text.
   */
  forAgent?: AnswerSurface
  /** The CLI's automation label when no session and no person stands behind the call (cli-sender.ts). */
  sender?: string
  /** Which Walnut program the call runs for, when the call knows better than its process (op-caller-name.ts). */
  callerName?: CallerKind
  /** Its detail (a check's or a hook's name). */
  callerNameDetail?: string
  /** That program's sender key (cli-sender.ts SENDER_KEY_HEADER): it owns the tasks it creates. */
  senderKey?: string
  /** A relayed program's token (core/program-owner.ts): only the gateway relay sets it. */
  callerProgram?: string
  /** Recheck a frozen human plan immediately before each mutation self-call. */
  beforeMutation?: () => Promise<void>
  callerHost?: string
  /** A relayed caller proof's token (core/approvals/relay-proof.ts): only the gateway relay sets it. */
  callerProof?: string
  /** A relayed trigger check's token (core/hosts/trigger-caller.ts): only the gateway relay sets it. */
  callerTrigger?: string
  /** A relayed plugin job's token (core/plugin-jobs/job-caller.ts): only the gateway relay sets it. */
  callerJob?: string
  /**
   * The host's daemon could not prove the session sid it relays (lib/caller-unproven.ts): the
   * start-mode ceiling reads this caller as anonymous. Nested ops of the call keep it.
   */
  callerUnproven?: boolean
  /**
   * When the caller stops waiting for this call's answer (epoch ms; a relayed call: the host's
   * daemon says how long its caller waits). A `wait_ms` past it is cut to it (hold-clamp.ts), and
   * a self-call waits up to it (self-call-deadline.ts).
   */
  callerWaitsUntil?: number
  /**
   * No self-call of this run waits past it (epoch ms): a lost read's copy sent again in this process
   * gets only what is left of its caller's wait (restart-ride.ts resendLostCall).
   */
  selfCallUntil?: number
  /**
   * REQUIRED: who this call acts for (src/lib/caller-origin.ts). `__local__` only
   * for a caller on this Mac; a gateway call passes its host, a route passes the
   * request's origin. A missing value runs as the strictest class, and the origin
   * already in effect (a nested call) can only lower it.
   */
  origin: string
}

/** Why `op` may not run for `origin`, or null. Every entry point meets this check. */
function originRefusal(op: WalnutOp, origin: string): string | null {
  if (op.tags.localHostGateway && !isLocalOrigin(origin)) {
    return `${op.name} refused: ${op.localOnlyMessage ?? 'this data is only available to sessions on this Mac'}`
  }
  if (op.tags.remote === 'deny' && isRemoteHostOrigin(origin)) {
    return `${op.name} is local-only (destructive): a session on another host cannot run it.${op.remoteDenyNext ? ` ${op.remoteDenyNext}` : ''}`
  }
  return null
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * Validate `rawArgs` against `op`'s input exactly as every surface does. A key under another
 * name is read as the key it means: the op's own other names (renamedInput) always, and an
 * unknown top-level key whose meaning is certain (a spelling, another name for the task, thread
 * or letter the call is about, a usual other name: src/ops/arg-hints.ts) when the call then
 * validates; `renamed` lists which name was read as which, for the answer's note. A retired field is dropped. Any other
 * unknown key is refused, from the call as it came, with a "did you mean" hint when the intended
 * key is clear and always the keys it takes. No value is coerced: the rewrites are a read count
 * over its most read as the most (count-cap.ts, `capNote`) and a schema's own transform,
 * such as isoDateTime() adding `:00` seconds (src/lib/zod-rules.ts).
 */
export function parseOpArgs(
  op: WalnutOp,
  rawArgs: Record<string, unknown> | undefined,
): { ok: true; args: Record<string, unknown>; renamed?: [string, string][]; capNote?: string } | { ok: false; message: string; invalidArgs: true } {
  const raw = rawArgs ?? {}
  const own = isPlainObject(raw) ? dropRetiredInput(op, raw) : { input: raw, renamed: [] }
  // Before zod, which walks every entry of a record or an unbounded list (lib/zod-rules.ts).
  const oversized = oversizedCollection(own.input)
  if (oversized) return { ok: false, message: `Invalid arguments for ${op.name}: ${oversized}: more than ${COLLECTION_MAX} entries`, invalidArgs: true }
  const check = (given: unknown) => {
    const parsed = z.object(op.input).strict().safeParse(given)
    // A read-size count over its most is read as the most, and the answer says so (count-cap.ts).
    const capped = parsed.success || op.tags?.readonly !== true ? null : capOverCounts(given, parsed.error.issues)
    return capped ? { input: capped.input as unknown, capped, parsed: z.object(op.input).strict().safeParse(capped.input) } : { input: given, capped, parsed }
  }
  // Walnut's own op, not a plugin's that only shares a name prefix: the id names apply (arg-hints.ts).
  const core = getOpOwner(op.name) === 'core' && getOp(op.name) === op
  const first = check(own.input)
  let done = first
  let renamed = own.renamed
  if (!first.parsed.success && isPlainObject(own.input)) {
    // An unknown top-level key whose meaning is certain is read as that key, if the call then validates.
    const unknown = first.parsed.error.issues.flatMap((i) => (i.code === 'unrecognized_keys' && i.path.length === 0 ? i.keys : []))
    const moves = unknown.length ? inferRenames(op.name, op.input, own.input, unknown, core) : []
    if (moves.length) {
      const input: Record<string, unknown> = { ...own.input }
      // The same value under both names reads once, as renamedInput does: dropped, nothing to note.
      for (const m of moves) { if (!m.dup) input[m.to] = input[m.from]; delete input[m.from] }
      const second = check(input)
      if (second.parsed.success) { done = second; renamed = [...renamed, ...moves.filter((m) => !m.dup).map((m): [string, string] => [m.from, m.to])] }
    }
  }
  const { parsed, capped, input } = done
  if (!parsed.success) {
    // zod still runs a list's size check on a value of the wrong type, and words it for that value
    // ("expected string to have <=12 characters" for a string given where a list of 12 goes): the
    // wrong type is the whole story there (2026-11-23, thread_create supersedes).
    const wrongType = new Set(parsed.error.issues.filter((i) => i.code === 'invalid_type').map((i) => i.path.join('.')))
    const told = parsed.error.issues.filter((i) => !((i.code === 'too_big' || i.code === 'too_small') && wrongType.has(i.path.join('.'))))
    // A list's description is told once, at its first wrong item (`parts: ["page", "meta"]`).
    const listsTold = new Set<string>()
    const issues = told.map((i) => {
      // A "did you mean" never stands alone: the keys the object takes follow it, so a wrong guess costs no round trip.
      const hint = i.code === 'unrecognized_keys'
        ? unknownKeyHint(op.input, input, i.path, i.keys, op.name, core)
          + unknownKeyNotes(op.input, i.path, i.keys, op.name)
          + declaredKeysNote(op.input, i.path, i.path.length ? `${op.name} ${i.path.join('.')}` : op.name)
        : i.code === 'invalid_type' ? invalidTypeHint(op.input, input, i.path, i.expected) || keyMeaningHint(op.input, input, i.path, i.code)
        : keyMeaningHint(op.input, input, i.path, i.code)
      const item = typeof i.path[i.path.length - 1] === 'number' ? i.path.filter((p) => typeof p !== 'number').join('.') : null
      const saidBefore = item !== null && listsTold.has(item)
      if (item !== null) listsTold.add(item)
      return `${i.path.join('.') || '(root)'}: ${i.message}${saidBefore ? '' : hint}`
    }).join('; ')
    return { ok: false, message: `Invalid arguments for ${op.name}: ${issues}`, invalidArgs: true }
  }
  return {
    ok: true, args: parsed.data as Record<string, unknown>,
    ...(renamed.length ? { renamed } : {}), ...(capped ? { capNote: countCapNote(op.name, capped.capped) } : {}),
  }
}

/**
 * The options of a client's own read of an op's state (op_result): the caller's, without the call's id
 * and without the mark that says an agent prints the answer. A program reads it, whole.
 */
export function internalReadOptions(options: ExecuteOpOptions): ExecuteOpOptions {
  const { callId: _callId, forAgent: _forAgent, ...rest } = options
  return rest
}

/**
 * Execute one op by name. Refuses an origin the op may not run for, then
 * validates args against the op's zod shape, so every surface rejects both
 * identically.
 */
export async function executeOp(
  name: string,
  rawArgs: Record<string, unknown>,
  options: ExecuteOpOptions,
): Promise<OpOutcome> {
  const op = getOp(name)
  if (!op) return { ok: false, message: `Unknown op: ${name}. Run \`walnut tools list\` for the catalog.`, invalidArgs: true }
  // Untyped callers (tests, plain JS) may still pass nothing: that runs as the strictest class.
  options = options ?? ({} as ExecuteOpOptions)
  const origin = lowerOrigin(options.origin || UNKNOWN_ORIGIN, ambientCallerOrigin())
  const refused = originRefusal(op, origin)
  if (refused) return localOnly(refused)

  // A caller re-running a call names it with `_call_id`: never one of the op's own arguments.
  let given = rawArgs
  let callId = isCallId(options.callId) ? options.callId : undefined
  if (isPlainObject(rawArgs) && Object.hasOwn(rawArgs, '_call_id')) {
    given = { ...rawArgs }
    const taken = takeCallIdArg(given)
    if (taken.bad) return { ok: false, message: `Invalid arguments for ${op.name}: ${taken.bad}`, invalidArgs: true }
    callId = taken.callId ?? callId
  }
  // An agent caller lifts its answer's cap for one call with `_full` (answer.ts): never one of the op's own arguments.
  let full = false
  // Its alias `full` too, on an op with no `full` of its own (answer.ts FULL_ALIAS): the answer's note says so.
  let fullMoved = false
  const declaresFull = Object.hasOwn(op.input, FULL_ALIAS)
  if (isPlainObject(given) && (Object.hasOwn(given, FULL_ARG) || (!declaresFull && Object.hasOwn(given, FULL_ALIAS)))) {
    if (given === rawArgs) given = { ...rawArgs }
    const taken = takeFullArg(given, declaresFull)
    if (taken.bad) return { ok: false, message: `Invalid arguments for ${op.name}: ${taken.bad}`, invalidArgs: true }
    full = taken.full
    fullMoved = taken.moved === true
  }
  const parsedArgs = parseOpArgs(op, given)
  const fullNote: [string, string][] = fullMoved ? [[FULL_ALIAS, FULL_ARG]] : []
  // A refusal of the rest still says `full` was read as `_full`, or the next call writes `full` again.
  if (!parsedArgs.ok) return fullMoved ? { ...parsedArgs, message: `${parsedArgs.message} (${renameNote(op.name, fullNote)})` } : parsedArgs
  const parsed = fullMoved ? { ...parsedArgs, renamed: [...fullNote, ...(parsedArgs.renamed ?? [])] } : parsedArgs
  const args = parsed.args
  // A shortened read written back would delete the rest of what it was cut from (answer.ts).
  const cutText = cutTextRefusal(op, args)
  if (cutText) return ownRefusal(SHORTENED_TEXT_CODE, cutText, { invalidArgs: true as const })

  const base = resolveApiBase(options.apiBase)
  const inherited = explicitCallerScope.getStore()
  const human = inherited ? inherited.kind === 'person' : options.callerMode === 'human' || humanCallerScope.getStore() === true
  const explicitSid = human ? undefined : inherited ? inherited.sid : options.callerSid?.trim() || undefined
  const callerKind = human ? 'person' : 'agent'
  // The plugin making this call names it; a call naming none keeps the one it runs under.
  const pluginId = options.callerPluginId?.trim() || inherited?.pluginId
  // Once marked, every nested op of the call keeps the mark: it only lowers trust.
  const unproven = !human && (options.callerUnproven === true || inherited?.unproven === true)
  // A read runs again freely; a write runs once per call id.
  const once = callId && op.tags.readonly !== true ? callId : undefined
  // An agent's answer is held to the op's cap on the surface that prints it (answer.ts). An untyped
  // caller's `true` names no surface, so it gets the smaller one. A handler builds a part for it.
  const surface: AnswerSurface | undefined = options.forAgent ? (options.forAgent === 'mcp' ? 'mcp' : 'cli') : undefined
  // Who prints the answer to an agent, capped or not: a person's and a plugin's call has no such reader.
  const agentSurface = surface && !human && !pluginId ? surface : undefined
  const fit = agentSurface && !full && !answersWhole(op, args) ? answerFit(op, agentSurface) : undefined
  // The op ids of the writes the run sends, kept with the call (op-calls.ts unansweredWrites).
  const sentWrites: string[] = []
  // A wait its caller cannot see the end of, said so in the answer (hold-clamp.ts).
  let holdNote: string | undefined
  const run = async (): Promise<OpOutcome> => {
    const ask = (path: string) => rawRequest(base, 'GET', path, undefined, GATE_SETTING_TIMEOUT_MS, { sid: explicitSid, explicitSid, callerKind, origin, named: opCallerHeaders(op.name, args, options, pluginId) })
    // A session's words for the user in another language than his setting are not sent
    // (reply-language-gate.ts): only an agent's own tool call (forAgent), never a program's fixed
    // text. Inside the once-run: a retry of a call whose first try went out is answered from the
    // ledger, never judged again and told it was not sent.
    if (options.forAgent && !human && !pluginId && explicitSid) {
      const refusal = await replyLanguageRefusal(op.name, args, () => gateSettingFor(base, async () => {
        const r = await ask(GATE_SETTING_PATH)
        return r.ok ? { answered: true, body: r.result } : { answered: r.status !== undefined }
      }), async (taskId) => {
        const r = await ask(noteRulePath(taskId))
        return r.ok && hasNoteRule(r.result)
      })
      if (refusal) return ownRefusal(REPLY_LANGUAGE_CODE, refusal, { invalidArgs: true as const })
    }
    const prov: CallerProvenance = {
      ...(op.tags.readonly ? { readonly: true } : {}),
      sid: explicitSid,
      explicitSid,
      callerKind,
      ...(pluginId ? { pluginId } : {}),
      ...(pluginId && options.callerPluginJob?.trim() ? { pluginJob: options.callerPluginJob.trim() } : {}),
      host: options.callerHost?.trim() || undefined,
      beforeMutation: options.beforeMutation,
      origin,
      ...(options.sender ? { sender: options.sender } : {}),
      ...(!human && senderKeyOf(options.senderKey) ? { senderKey: senderKeyOf(options.senderKey) } : {}),
      ...(!human && options.callerProgram ? { program: options.callerProgram } : {}),
      ...(options.callerProof ? { proof: options.callerProof } : {}),
      ...(options.callerTrigger ? { trigger: options.callerTrigger } : {}),
      ...(options.callerJob ? { job: options.callerJob } : {}),
      ...(options.forAgent === 'mcp' && !human && !pluginId ? { mcpTool: op.name } : {}),
      ...(options.answerReader ? { reader: options.answerReader } : {}),
      ...(unproven ? { unproven: true as const } : {}),
      ...(once ? { callId: once } : {}),
      ...(idempotentByRunId(op.name, args) ? { ownRunId: true as const } : {}),
      writtenIds: sentWrites,
      named: opCallerHeaders(op.name, args, options, pluginId),
    }
    // Noted here too: an op that answers without a request of its own (a handler) reaches no logger.
    if (prov.mcpTool) noteMcpToolCall(explicitSid, prov.mcpTool)
    // Cut here, inside the once-run: the call id's copy is matched by the arguments as asked.
    const hold = clampHold(op, args, options.callerWaitsUntil, Date.now())
    const heldFrom = performance.now()
    const outcome = await humanCallerScope.run(human, () => explicitCallerScope.run({ sid: explicitSid, kind: callerKind, ...(pluginId ? { pluginId } : {}), ...(unproven ? { unproven: true as const } : {}) }, () => withAnswerPlatform(() => runOp(op, hold.args, base, prov, fit, agentSurface, options))))
    holdNote = hold.cut ? holdCutNote(op, hold.cut, performance.now() - heldFrom) : undefined
    // A handler that caught a lost or refused-for-now self-call and answered ok (a bulk op's
    // failed row): a copy must run it again, and the ledger answers the rows that applied.
    if (outcome.ok) {
      // Every write of the call was only journaled here: its result says so. A call with another write
      // (applied, refused, failed) keeps the op's own words, which name that one.
      const held = prov.awayWrites && prov.awayWrites === prov.writeCount && op.tags.readonly !== true
        ? { ...outcome, result: heldAwayResult(outcome.result, prov.awayWrites) } : outcome
      return prov.lostAny || prov.unsettled ? { ...held, retry: true } : held
    }
    // A handler that caught a lost self-call and failed another way still may have written.
    if (prov.lostAny && !outcome.lost) return { ...outcome, lost: true }
    if (prov.unsettled && !outcome.lost) return { ...outcome, retry: true }
    // A re-run whose handler stops before its write (it read the state the first try's write
    // made, say an edit already applied) is told what that first try already applied.
    return once && op.handler ? withEarlierWrites(outcome, base, prov) : outcome
  }
  // Inside its own keep mark, under its caller's: a route it reaches that says "never kept" marks both.
  const keep: KeepMark = { parent: keepScope.getStore() }
  const runMarked = async (): Promise<OpOutcome> => {
    const ran = await keepScope.run(keep, run)
    // A cut wait says so in the answer runOnce keeps, so a copy under the same call id says it too.
    const o = holdNote && ran.ok ? withNote(ran, holdNote) : ran
    return keep.notKept ? { ...o, notKept: keep.notKept } : o
  }
  const outcome = once ? await runOnce(once, op.name, args, explicitSid, runMarked, Date.now, () => sentWrites, idempotentByRunId(op.name, args) && typeof args.job_id === 'string' ? args.job_id : undefined) : await runMarked()
  // A key read under its right name, or a read-size count read as its most, says so (parseOpArgs), to every caller.
  const moved = parsed.renamed ? renameNote(op.name, parsed.renamed) : undefined
  // A refusal after a key was read under its right name says so too, or the caller cannot tell what it was told about.
  if (!outcome.ok && moved) return { ...outcome, message: `${outcome.message} (${moved})` }
  const notes = [...(moved ? [moved] : []), ...(parsed.capNote ? [parsed.capNote] : [])]
  // Text a session hands to the user gets one line back when it names an id with no link to open it (missing-links.ts).
  if (!human && !pluginId) notes.push(...await handedTextNotes(op.name, args, outcome, explicitSid))
  // Outside text (a plugin's data) reaches a model framed, before the cap: a cut inside the envelope
  // leaves it whole (outside-answer.ts). A person and a program (a plugin's own code, a check script)
  // read the data as it is; a plugin id alone is attribution, never the reader (agentReadsFramed).
  const framed = op.outside && outcome.ok && agentReadsFramed({ kind: callerKind, reader: options.answerReader })
    ? { ...outcome, result: frameOpAnswer(op.outside, outcome.result) }
    : outcome
  // An agent reads a receipt for a write and capped content for a read (answer.ts). The notes go on
  // after it: an op's own shape builds a new answer and would leave them out.
  const shaped = human || pluginId || !surface || framed.result === undefined
    ? framed
    : { ...framed, result: agentAnswer(op, args, framed.result, full, surface) }
  const clean = op.answer?.clean
  const answered = clean && shaped.ok && shaped.result !== undefined ? { ...shaped, result: clean(shaped.result) } : shaped
  return notes.length ? withNote(answered, notes.join(' ')) : answered
}

/**
 * The notes for a session's successful op, for its result's `walnut_note`: words for the user (a thread
 * summary, a letter, a Needs you ask) naming a code review, ticket or pull request with no link: add its
 * full URL; a GitHub commit link GitHub does not have: take it out, the user wants no commit links
 * (missing-links.ts; WALNUT_LINK_NOTE=0). In the session's own process (WALNUT_TASK_DIR set: its MCP
 * server, its CLI) and on the server answering a session (a gateway call); never for a person or a plugin.
 */
async function handedTextNotes(name: string, args: Record<string, unknown>, outcome: OpOutcome, sid: string | undefined): Promise<string[]> {
  if (!outcome.ok || !isPlainObject(outcome.result)) return []
  if (!sid && !process.env.WALNUT_TASK_DIR?.trim()) return []
  return process.env.WALNUT_LINK_NOTE === '0' ? [] : opLinkNotes(name, args)
}

/** `note` added to a successful object answer's `walnut_note`, after any note it already has. */
function withNote(outcome: OpOutcome, note: string): OpOutcome {
  if (!outcome.ok || !isPlainObject(outcome.result)) return outcome
  const had = typeof outcome.result.walnut_note === 'string' && outcome.result.walnut_note ? `${outcome.result.walnut_note} ` : ''
  return { ...outcome, result: { ...outcome.result, walnut_note: had + note } }
}

/**
 * A handler op's failure under a call id whose earlier try's writes applied (the try whose
 * answer was lost, before a restart too): the failure says so, with those writes, because
 * they, not this run, are what the call did. Writes this run made itself are not counted.
 */
async function withEarlierWrites(outcome: Extract<OpOutcome, { ok: false }>, base: string, prov: CallerProvenance): Promise<OpOutcome> {
  if (!prov.callId) return outcome
  const mine = new Set(prov.writtenIds ?? [])
  const read = await rawRequest(base, 'GET', `/op-calls/${encodeURIComponent(prov.callId)}`, undefined, 5_000, { origin: prov.origin, callerKind: prov.callerKind, ...(prov.sid ? { sid: prov.sid, explicitSid: prov.explicitSid } : {}), ...(prov.pluginId ? { pluginId: prov.pluginId } : {}), ...(prov.named ? { named: prov.named } : {}) })
  const writes = read.ok ? ((read.result as { writes?: Array<{ route?: string; status?: number; outcome?: string; state?: string; opId?: string }> })?.writes ?? []) : []
  const earlier = writes.filter((w) => w.state === 'recorded' && w.outcome === 'applied' && (!w.opId || !mine.has(w.opId)))
  if (!earlier.length) return outcome
  const list = earlier.map((w) => `${w.route ?? 'a write'} (${w.status ?? 'applied'})`).join(', ')
  return {
    ok: false,
    message: `${outcome.message} An earlier try of this call (${prov.callId}) already applied ${list}, whose answer was lost; that is what this call did, and likely why running it again now fails. Do not run it again.`,
    result: { ...(isPlainObject(outcome.result) ? outcome.result : {}), call_id: prov.callId, earlier_writes: earlier },
    ...(outcome.status !== undefined ? { status: outcome.status } : {}),
    ...(outcome.code !== undefined ? { code: outcome.code } : {}),
    ...(outcome.fault ? { fault: true as const } : {}),
    ...(outcome.away ? { away: true as const } : {}),
    ...(outcome.signIn ? { signIn: outcome.signIn } : {}),
    ...(outcome.retryAfterMs !== undefined ? { retryAfterMs: outcome.retryAfterMs } : {}),
    ...(outcome.hostUpdating ? { hostUpdating: true as const } : {}), ...(outcome.notSent ? { notSent: true as const } : {}),
  }
}

/**
 * A handler op's run whose self-calls got no answer from any server (refused, or reset, which is
 * also `lost`): it failed for want of one, as a bound op's call does, so a session's CLI asks its host daemon instead (tools.ts). The
 * handler's own error (or its result's) used to hide that: task_create from a session of a
 * Walnut on another port failed while task_get went through (2026-11-20).
 */
function reachedNoServer(prov: CallerProvenance): boolean {
  return prov.unreachedAny === true && prov.answeredAny !== true
}

async function runOp(
  op: WalnutOp,
  args: Record<string, unknown>,
  base: string,
  prov: CallerProvenance,
  fit: AnswerFit | undefined,
  agentSurface: AnswerSurface | undefined,
  limits: Pick<ExecuteOpOptions, 'callerWaitsUntil' | 'selfCallUntil'>,
): Promise<OpOutcome> {
  const timeoutMs = (typeof op.timeoutMs === 'function' ? op.timeoutMs(args) : op.timeoutMs) ?? REQUEST_TIMEOUT_MS
  // Each self-call's own deadline, read when it goes: never shorter than what its caller still waits,
  // and never past a cap the caller set.
  const selfCallMs = () => {
    const now = Date.now()
    const ms = selfCallTimeoutMs(timeoutMs, ambientAnswerBy(), limits.callerWaitsUntil, now)
    return limits.selfCallUntil === undefined ? ms : Math.max(1, Math.min(ms, limits.selfCallUntil - now))
  }
  if (op.handler) {
    try {
      const call = async (method: HttpBinding['method'], path: string, body?: unknown): Promise<unknown> => {
        const refused = selfCallRefusal(op.name, method, path, prov.origin)
        if (refused) { const r = localOnly(refused); throw new SelfCallError(r.message, false, r.status, r.code) }
        const r = await rawRequest(base, method, path, body, selfCallMs(), prov)
        if (!r.ok) throw new SelfCallError(r.message, r.lost === true, r.status, r.code, r.retryAfterMs, r.unreachable === true, r.hostUpdating === true, r.notSent === true)
        return r.result
      }
      // A handler that runs another op in-process (a plugin's walnut.ops.call)
      // acts for the same caller: the nested call cannot climb above this origin.
      const result = await withCallerOrigin(prov.origin, () => op.handler!(args, call, { sid: prov.explicitSid, kind: prov.callerKind, ...(prov.pluginId ? { pluginId: prov.pluginId } : {}), ...(prov.reader ? { reader: prov.reader } : {}), ...(fit ? { answer: fit } : {}), ...(prov.callId ? { callId: prov.callId } : {}) }))
      const message = op.resultError?.(result)
      return message ? { ok: false, message, result, ...resultErrorFields(op, result), ...(reachedNoServer(prov) ? { unreachable: true as const } : {}) } : { ok: true, result }
    } catch (err) {
      // A sign-in that ran out, as whoever threw it says: one answer for every op that needs one.
      const signIn = signInFailureOf(err)
      if (signIn) return ownRefusal(SIGN_IN_REQUIRED, signIn.message, { status: 409, signIn: signIn.host })
      // The handler's own refusal under a code (an `api` write of a shortened read): nothing ran.
      // One it came to because no server answered (a read of the caller that came back empty) is
      // the server being away, never the caller's argument.
      // A refusal thrown with its own status and code (lib/coded-refusal.ts: a plugin's handler, a
      // core call made in-process) is the same answer.
      const coded = err instanceof OwnRefusalError || err instanceof SelfCallError ? null : codedRefusalOf(err)
      const own = coded ? new OwnRefusalError(coded.code, coded.message, { status: coded.status, ...(isBadArgumentStatus(coded.status) ? { invalidArgs: true as const } : {}) }) : err
      if (own instanceof OwnRefusalError) {
        return reachedNoServer(prov)
          ? { ok: false, message: own.words, unreachable: true as const }
          : { ok: false, message: own.message, code: own.code, ...own.extra }
      }
      // A write of this call whose answer was lost (also inside a handler) may have applied.
      const lost = err instanceof SelfCallError && err.lost
      const status = err instanceof SelfCallError ? err.status : undefined
      const code = err instanceof SelfCallError ? err.code : undefined
      const retryAfterMs = err instanceof SelfCallError ? err.retryAfterMs : undefined
      const unreachable = reachedNoServer(prov)
      return {
        ok: false, message: err instanceof Error ? err.message : String(err), ...(lost ? { lost: true as const } : {}),
        ...(unreachable ? { unreachable: true as const } : {}),
        ...(status !== undefined ? { status } : {}), ...(code !== undefined ? { code } : {}), ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        ...(err instanceof SelfCallError && err.hostUpdating ? { hostUpdating: true as const } : {}), ...(err instanceof SelfCallError && err.notSent ? { notSent: true as const } : {}),
      }
    }
  }

  let materialized: { path: string; body: unknown }
  try {
    materialized = materializeBinding(op.bind!, args)
  } catch (err) {
    return { ok: false, message: `Invalid arguments for ${op.name}: ${err instanceof Error ? err.message : String(err)}`, invalidArgs: true }
  }
  const refused = selfCallRefusal(op.name, op.bind!.method, materialized.path, prov.origin)
  if (refused) return localOnly(refused)
  // The same provenance (the request notes what it learned on it): it carries the answer's cap for this one request.
  if (fit) prov.answerMax = fit.max
  const r = await rawRequest(base, op.bind!.method, materialized.path, materialized.body, selfCallMs(), prov)
  delete prov.answerMax
  if (!r.ok) return r
  try {
    const result = op.mapResult ? op.mapResult({ body: r.result, args, ...(fit ? { answer: fit } : {}), ...(agentSurface ? { surface: agentSurface } : {}) }) : r.result
    const message = op.resultError?.(result)
    return message ? { ok: false, message, result, ...resultErrorFields(op, result) } : { ok: true, result }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

/** How long the CLI waits for its call's record before it exits anyway. */
const OP_CALL_RECORD_TIMEOUT_MS = 2_000

/**
 * Tell the server what a session's call of a carded op said (core/sessions/op-call-log.ts),
 * so the session's chat card shows its words however the arguments reached the CLI
 * (`@file`, stdin, a subshell). Only from a session, only for an op core/op-cards.ts
 * covers; never throws, and a server that is away or too old costs nothing but the card's
 * words.
 */
export async function recordSessionOpCall(input: {
  op: string
  args: Record<string, unknown>
  result?: unknown
  ok: boolean
  error?: string
  form: string
  path?: string
}): Promise<void> {
  // A session's own CLI names its session in its env; a person's terminal has none.
  const sid = (process.env.WALNUT_SESSION_ID ?? '').trim()
  if (!sid || humanCallerScope.getStore() === true) return
  try {
    const { opCardFields } = await import('../core/op-cards.js')
    const fields = opCardFields(input.op, input.args, input.result)
    if (!fields) return
    await rawRequest(resolveApiBase(), 'POST', '/sessions/op-calls', {
      op: input.op,
      form: input.form,
      ...(input.path ? { path: input.path } : {}),
      ok: input.ok,
      ...(input.error ? { error: input.error.slice(0, 600) } : {}),
      fields,
    }, OP_CALL_RECORD_TIMEOUT_MS, { sid, explicitSid: sid, callerKind: 'agent', origin: LOCAL_ORIGIN, named: opCallerHeaders(input.op, input.args, {}) })
  } catch { /* display data only */ }
}
