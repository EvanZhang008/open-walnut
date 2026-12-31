/**
 * Walnut operation registry — the ONE declaration of the agent-facing surface.
 *
 * Every operation (an "op") is declared once here and rendered everywhere:
 *   - the stdio MCP server (src/mcp/tools.ts registers each op as an MCP tool)
 *   - the CLI (`walnut tools list | help <op> | call <op> '{json}'`)
 *   - the in-session `walnut tools ...` gateway path (remote hosts, via the daemon)
 *   - generated docs (the walnut skill's command tables)
 *
 * Design (docs/plan/unified-cli-mcp.md): the registry deliberately duplicates
 * endpoint knowledge — that duplication IS the curation layer (LLM-friendly
 * names, descriptions, guidance). A parity test keeps the bindings honest
 * against the real Express route table, and the `api` passthrough op keeps
 * capability at 100% for anything not yet curated.
 *
 * Keep op modules PURE: declaring an op must not do I/O. Execution happens in
 * executor.ts against a transport (HTTP today, gateway relay in P2).
 */

import { z } from 'zod'
import { OwnedRegistry } from '../core/plugins/owned-registry.js'
import type { Disposable } from '../core/plugins/disposable.js'
import type { AnswerFit, AnswerSurface, OpAnswer } from './answer.js'
import type { OutsideSource } from '../core/outside-content.js'
import { callerInputShape } from './count-cap.js'

/**
 * An op's outside source (WalnutOp.outside). `fields`: the answer's top-level keys an outside party
 * wrote (an MCP tool's `text`); the rest is Walnut's own (status, call id, outcome, next) and stays
 * beside the frame. An answer with none of them (a call still running) is not framed. Left out, the
 * whole answer is framed.
 */
export type OpOutside = OutsideSource & { fields?: readonly string[] }

/** How an op reaches the server when it has no custom handler. */
export interface HttpBinding {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /**
   * v1 path template. `:name` segments are filled from the op's input args
   * (URI-encoded); the SAME arg must exist in the input schema. Args not used
   * in the path become the query string (GET/DELETE) or the JSON body (POST/
   * PUT/PATCH) unless `query`/`body` overrides say otherwise.
   */
  path: string
  /** Args forced into the query string regardless of method. */
  query?: readonly string[]
  /** Args forced into the JSON body regardless of method. */
  body?: readonly string[]
}

export interface OpResultContext {
  /** Raw parsed response body from the server. */
  body: unknown
  /** Validated input args the op was called with. */
  args: Record<string, unknown>
  /**
   * Set when the answer goes to an agent through the op's shape (answer.ts): the cap it is held to.
   * A part asked for (a document's page) is built for it, so no later cut shortens it.
   */
  answer?: AnswerFit
  /**
   * The surface that prints the answer to an agent, set whether or not it is capped (`answer` is
   * left out for `_full` and an answer the op keeps whole). Left out, a person, a plugin's code or a
   * program reads the result.
   */
  surface?: AnswerSurface
}

/** Who reads an answer when the caller's kind does not say it (OpCaller.reader). */
export type AnswerReader = 'program' | 'model'

/** Who a handler runs for. */
export interface OpCaller {
  sid?: string
  kind: 'person' | 'agent'
  /** The plugin the call is made through: attribution only, never who reads the answer (`reader`). */
  pluginId?: string
  /**
   * Who reads the answer, when the caller's kind does not say it (ops/outside-answer.ts
   * agentReadsFramed): `program` for a plugin's own code or a trigger check script, which parse it
   * (a check's output reaches a session only through the fire's frame); `model` for a model that
   * reads it whatever the caller's kind (the in-process tool belt on a person's turn).
   */
  reader?: AnswerReader
  /**
   * Set when the answer goes to an agent through the op's shape (answer.ts): the cap it is held to,
   * on the surface that prints it. A part the handler builds itself (a document's page) is built
   * for it; left out, the caller reads the result as it is (a person, server code, `_full`).
   */
  answer?: AnswerFit
  /**
   * The call id a write op runs under (op-calls.ts runs it once per id). A handler that hands the
   * call on to another machine (a placed plugin's forward, backend-op-forward.ts) passes it, so the
   * sends made there for this call are named by it and a copy of the call is never sent twice.
   */
  callId?: string
}

/**
 * Whose a failure an op answers inside its result is: its code, whether it is Walnut's own fault,
 * and `away` when a server it needed did not answer or was away (neither side's).
 */
export interface ResultErrorKind { code: string; fault: boolean; away?: boolean }

export interface WalnutOp {
  /** Snake_case tool name, e.g. 'task_get'. Stable — it is the public contract. */
  name: string
  /** A compatibility call still runs, but the op no longer appears in the default tool catalog. */
  deprecated?: string
  /** Short human title (MCP `title`, CLI list column). */
  title: string
  /** LLM-facing description: what it does, when to use it, result shape hints. */
  description: string
  /**
   * Zod OBJECT shape (not z.object(...) itself) — the MCP SDK's registerTool
   * wants the raw shape, and the CLI builds its JSON validation from the same.
   */
  input: Record<string, z.ZodTypeAny>
  /**
   * Fields this op once took that an older caller may still send: a session
   * whose prompt predates the change, or a write a host queued while the server
   * was away and replays later. Dropped before validation (any other unknown
   * key is still refused) and never shown in the catalog. `list[].field` names
   * a field of every object in the list `list`.
   */
  retiredInput?: readonly string[]
  /**
   * Retired fields whose text an older caller's write still needs, kept under the field that took
   * their place when the caller did not send that one (cut to `max` characters): `{ from, to, max }`,
   * with `list[].field` paths as in retiredInput. Applied before retiredInput drops `from`.
   * With no `max`: another name agents send for `to`, moved as it came (any value, never cut, no
   * retiredInput entry needed) and judged by `to`'s schema; given under both names with different
   * values, the call is refused. Every move is named in the answer's walnut_note. Spellings and the
   * usual names of a task, thread or letter id need no entry here (src/ops/arg-hints.ts).
   */
  renamedInput?: readonly { from: string; to: string; max?: number }[]
  /** Default executor: one HTTP call against /api/v1. */
  bind?: HttpBinding
  /**
   * Custom executor for ops that one HTTP call can't express (multi-step,
   * result reshaping). Receives a `call` function that performs bound-style
   * requests. Wins over `bind` when both are present.
   */
  handler?: (
    args: Record<string, unknown>,
    call: (method: HttpBinding['method'], path: string, body?: unknown) => Promise<unknown>,
    caller?: OpCaller,
  ) => Promise<unknown>
  /**
   * The endpoints a `handler` op reaches (templates shaped like `bind.path`),
   * plus any sibling route that does the same thing (task_delete's batch route).
   * Every `remote: 'deny'` op declares them, so the `api` passthrough refuses the
   * same endpoints to a caller the op itself refuses (ops/origin-policy.ts). A
   * test runs each such handler and holds it to this list.
   */
  routes?: ReadonlyArray<Pick<HttpBinding, 'method' | 'path'>>
  /** With `localHostGateway`: the refusal a caller off this Mac gets. */
  localOnlyMessage?: string
  /** For a `remote: 'deny'` op: what a session on another host does instead (said in the refusal). */
  remoteDenyNext?: string
  /** Reshape a successful bound result (e.g. attach the task-ref citation). */
  mapResult?: (ctx: OpResultContext) => unknown
  /**
   * What an agent reads back (answer.ts): a write answers a receipt, a read answers
   * content up to a cap. Left out, a write is a receipt of 2,000 characters and a read
   * is content of 8,000. A write that returns what it ran (a command's output) says
   * `kind: 'content'`; an op with a known large object gives its compact `shape`.
   */
  answer?: OpAnswer
  /**
   * The answer carries text an outside party wrote (every plugin op unless its spec frames its own
   * answers, and the core ops that relay an MCP tool's answer): an agent caller reads it inside an
   * `external_content` envelope with this source (ops/outside-answer.ts, applied by executor.ts); a
   * person or a plugin reads it as it is.
   */
  outside?: OpOutside
  /** When a write partly succeeds the result is kept, but every entry point must clearly report the op as failed. */
  resultError?: (result: unknown) => string | undefined
  /**
   * Whose a resultError is, for real use (core/usage-watch/normalize.ts failureClass): its code, and
   * whether it is Walnut's own fault (a session that did not start, tasks that did not move) or a
   * refusal by design (settings a rule refused). Every op with a resultError names it
   * (tests/core/usage-watch/caller-side.test.ts). One that can be Walnut's fault is a function of
   * the result, never a fixed fault: the same op's failure can be either (task_create: a start no host
   * had room for is by design, one that broke is not; tests/core/usage-watch/result-error-kinds.test.ts).
   */
  resultErrorKind?: ResultErrorKind | ((result: unknown) => ResultErrorKind)
  /**
   * Per-op HTTP timeout override (ms). Search ops need more than the 10s
   * default: a cold embedding model + semantic legs measured 10s+, and a
   * timeout there reads as "search is broken" when the answer was coming.
   * A function reads the call's args (trigger_test waits as long as the check's own limit).
   */
  timeoutMs?: number | ((args: Record<string, unknown>) => number)
  /**
   * Its route answers by its caller's deadline (the self-call's x-walnut-answer-by, src/lib/answer-by.ts):
   * it ends a long wait then and answers what it has, saying it still runs (host_exec_read,
   * subagent_read), or bounds its own work to that deadline (host_http's request). The executor then
   * leaves its `wait_ms` as asked (hold-clamp.ts cuts any other op's to what its caller still waits).
   * Ratchets: tests/unit/ops/client-hold-cap.test.ts (which ops need it), and that each marked op's
   * route reads the deadline.
   */
  holdsToAnswerBy?: true
  /** A write whose wait_ms the executor cut (hold-clamp.ts): how its caller follows it from there. */
  waitCutNext?: string
  tags: {
    /** Read-only ops are advertised in --readonly mode and never prompt. */
    readonly: boolean
    /**
     * Remote (gateway/daemon) policy. 'allow' = callable from a remote
     * session through the daemon relay; 'deny' = local HTTP only (destructive
     * ops). Reads default to allow; writes must choose explicitly. A PLUGIN op
     * with 'deny' is still served to the Walnut host's own daemon: a Mac session
     * has no other way to an op that only the server process holds.
     */
    remote: 'allow' | 'deny'
    /**
     * With `remote: 'deny'`: the gateway still serves a session on the Walnut host
     * ITSELF (the primary's local daemon) and refuses every remote host. For data
     * that must never leave this machine but that local sessions (Ask Walnut, a
     * routine) need to read, such as Apple Health. The executor refuses such an
     * op for ANY caller off this Mac (src/lib/caller-origin.ts), not only a host.
     */
    localHostGateway?: boolean
    /** MCP destructiveHint (irreversible data loss). */
    destructive?: boolean
    /** Its server route rejects replicas; exposed for discovery and generated docs. */
    primaryOnly?: boolean
  }
}

const ops = new OwnedRegistry<WalnutOp>()

function validateOp(op: WalnutOp): void {
  if (!op.bind && !op.handler) throw new Error(`op ${op.name} needs bind or handler`)
}

/**
 * Declare one core op. Throws on a core-vs-core duplicate — names are the public
 * contract, and two core declarations of one name is a programmer error.
 *
 * A name a PLUGIN holds is EVICTED instead, because core must win that name and
 * throwing here would take the whole process down with it: the op modules are
 * imported lazily on first use, and plugins load long before that, so a plugin
 * squatting `task_get` gets here FIRST. ESM caches a failed module evaluation, so
 * one throw at import time permanently breaks every later
 * `import('./index.js')` — the actions route, the gateway `walnut tools` path,
 * and the plugin op routes would all stay dead until restart.
 */
export function defineOp<I extends WalnutOp['input']>(op: WalnutOp & { input: I }): WalnutOp & { input: I } {
  validateOp(op)
  const existing = ops.getEntry(op.name)
  if (existing) {
    if (existing.owner === 'core') throw new Error(`duplicate op name: ${op.name}`)
    ops.remove(existing.owner, op.name)
    // Plain console on purpose: the structured logger would drag constants + the
    // log writer onto the CLI's and the MCP server's op-registry import path, and
    // both route every console channel to stderr anyway.
    console.warn(`walnut: evicted op "${op.name}" registered by plugin "${existing.owner}" — core owns that name`)
  }
  ops.register('core', op.name, op)
  return op
}

/**
 * Declare one op on behalf of a plugin. Dispose the handle to withdraw it.
 *
 * Refuses ANY name already taken, whatever the owner: an op name is the public
 * contract for every surface, so a plugin must never shadow `task_get` (nor a
 * second plugin's op) and quietly change what it means.
 */
export function definePluginOp(owner: string, op: WalnutOp): Disposable {
  validateOp(op)
  const existing = ops.getEntry(op.name)
  if (existing) throw new Error(`op "${op.name}" is already defined by ${existing.owner}`)
  return ops.register(owner, op.name, op)
}

/** Bulk withdrawal for one owner. The loader calls this when it tears a plugin down. */
export function removePluginOps(owner: string): number {
  return ops.removeOwner(owner)
}

/**
 * How many ops one owner currently holds. DERIVED, never a tally a caller keeps:
 * an owner sweep or a core eviction removes entries without telling the caller,
 * and a stale counter would refuse a legitimate registration forever.
 */
export function countOwnerOps(owner: string): number {
  return ops.ownedBy(owner).length
}

/** The names of the ops one owner (a plugin id) holds now. */
export function opNamesOwnedBy(owner: string): string[] {
  return ops.ownedBy(owner).map((entry) => entry.key)
}

/** By default list only current ops; old names still run through getOp. */
export function listOps(options: { includeDeprecated?: boolean } = {}): WalnutOp[] {
  return ops.values().filter((op) => options.includeDeprecated || !op.deprecated)
}

/** Ops with their owner ('core', or the plugin id), in declaration order. */
export function listOpEntries(): Array<{ owner: string; op: WalnutOp }> {
  return ops.entries().map((entry) => ({ owner: entry.owner, op: entry.value }))
}

export function getOp(name: string): WalnutOp | undefined {
  return ops.get(name)
}

/** Who declared an op: 'core', a plugin id, or undefined for an unknown name. */
export function getOpOwner(name: string): string | undefined {
  return ops.getEntry(name)?.owner
}

/** Names only — convenience for allowlists and tests. */
export function opNames(filter?: { readonly?: boolean }): string[] {
  return listOps()
    .filter((o) => filter?.readonly === undefined || o.tags.readonly === filter.readonly)
    .map((o) => o.name)
}

/** The schema a caller checks before it sends: a read-size count shows no most (count-cap.ts). */
export function opInputJsonSchema(op: WalnutOp): Record<string, unknown> {
  const schema = z.toJSONSchema(z.object(callerInputShape(op)), { target: 'draft-7', io: 'input' }) as Record<string, unknown>
  delete schema.$schema
  return schema
}
