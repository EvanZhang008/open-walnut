/**
 * `walnut mcp-server` — Walnut's ops as an MCP stdio server, on any host.
 *
 * The hub's `open-walnut mcp` (src/mcp/server.ts) runs the op registry itself and
 * calls the server's HTTP API on 127.0.0.1:3456, so it only works on the Mac that
 * runs Walnut. A session on another host (and every session's own `walnut` CLI)
 * reaches Walnut through its host daemon's gateway socket instead. This server
 * speaks MCP on stdio and answers each request with one gateway request, the
 * same one `walnut tools list` / `walnut tools call` send: the same op catalog,
 * the same caller (`WALNUT_SESSION_ID`), the same per-host refusals and write
 * budget. Only the transport differs: typed arguments, no shell quoting, and one
 * long-lived process instead of a CLI start per call.
 *
 * Hand-rolled JSON-RPC (newline-delimited, the MCP stdio transport) instead of
 * the SDK: the daemon builds carry this file, and four methods are all a client
 * needs. Tools carry no `anthropic/alwaysLoad`, so Claude Code lists them by name
 * and loads a schema only when the model asks for it (ToolSearch): the whole
 * catalog costs about 2K tokens at session start, against about 76K for every
 * schema up front (measured 2026-11-01).
 *
 * STDOUT PURITY: stdout carries JSON-RPC frames and nothing else.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { GatewayError, GatewayOp, GatewayResponse } from './gateway-core.js'
import { GATEWAY_WAIT_NOTICE_MS, MCP_CALL_WAIT_MS, waitNoticeText } from './gateway-request.js'
import { GATEWAY_INLINE_ARGS_MAX_BYTES } from './tool-args-source.js'
import { walnutMcpInstructions } from '../mcp/instructions.js'
import { toolAnswerContent } from '../lib/tool-answer-fit.js'
import { awayLines, brokeAfterSend, callerRunId, dropRunId, idempotentByRunId, lostRunLines, neverSent, refusedRunId } from './host-exec-run-id.js'
import { CALL_ID_ARG, callIdFor, lostCallLines, newCallId } from '../lib/op-call-id.js'
import { withToolUseId } from '../lib/tool-use-id.js'
import { NoAnswerLog, hubAnswered, spoolNoAnswer, tellSpooledNoAnswers } from '../lib/no-answer-report.js'
import { LOST_FOLLOW_MS, callStarted, followWithinWaitMs, gatewayRelayOnLinkOf, keptWords, lostDetailShown, recoverLostCall, stoppedUnderCall } from './lost-call-follow.js'
import { argsWithWaitLeft, clientDefaultWaitMs } from '../ops/wait-args.js'
import { HEX16_NAME } from '../lib/tool-list-name.js'

/** MCP protocol versions this server speaks; the first is offered when the client's is unknown. */
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const

/** How long `tools/list` waits on the hub's catalog (the client waits on it to connect). */
export const MCP_LIST_TIMEOUT_MS = 15_000

/**
 * The build this server runs (the daemon build's version, defined at build time; 'dev' from source).
 * Claude Code shows it in `mcp_status` (serverInfo.version), so a session's runner can tell a server
 * started from an older build than its host now runs and restart it between turns (2026-11-29: two
 * servers started on 11-26 and 11-28 still ran the code before the fix for lost tool lists).
 */
export const MCP_SERVER_VERSION = process.env.DAEMON_VERSION || 'dev'

/** How long the word that this session was given a short list (tellShort) may take; nobody waits on it. */
export const MCP_SHORT_REPORT_MS = 5_000

/** The slowest pace a list that came back short (no hub, an older hub) is asked for again at. */
export const MCP_LIST_RETRY_MS = 60_000

/**
 * The first ask again after a short list, doubled each time up to MCP_LIST_RETRY_MS: a leader away
 * for a few seconds (a cold start, a restart, a deploy) or one whose answer could not go up in time
 * is asked again within seconds, and one away for an hour about once a minute. 2026-12-17 07:03Z,
 * the Mac's cold start: two sessions started on a dev box got no list (the leader's 89 KB answer
 * judged too slow for the link, the other timed out) and ran 60 s with no Walnut tool, the whole
 * list there at the first ask again.
 */
export const MCP_LIST_RETRY_FIRST_MS = 2_000

/**
 * How soon a list the hub marked `partial` (its plugins still loading) is asked for again: a boot's
 * walk takes about 20 s, and the hub itself waits a little for it, so this never spins.
 */
export const MCP_PARTIAL_RETRY_MS = 10_000

/**
 * The longest a first `tools/list` waits for the hub before it answers what there is (the list
 * kept from an earlier process of this session, else none) and completes it later. A ride over a
 * daemon restart can take 75 s, and Claude Code neither retries a tools/list that timed out nor
 * takes its late answer: the session would have no Walnut tools until the list changed.
 */
export const MCP_LIST_ANSWER_MS = 20_000

/**
 * The early answer's wait in this process: MCP_LIST_ANSWER_MS, or 2 s under the client's own
 * MCP_TIMEOUT (Claude Code's, in ms) when that is shorter.
 */
export function mcpListAnswerMs(env: Record<string, string | undefined> = process.env): number {
  const client = Number(env.MCP_TIMEOUT)
  return Number.isFinite(client) && client > 0 ? Math.max(1_000, Math.min(MCP_LIST_ANSWER_MS, client - 2_000)) : MCP_LIST_ANSWER_MS
}

/**
 * A machine suspended while the client waits on our first tools/list: at the wake the client's own
 * timer can fire before our answer goes out, and it takes no late answer (2026-11-28 and 29, a dark
 * wake of the Mac). The server reads the wall clock every MCP_SUSPEND_TICK_MS from initialize
 * (the client may have written its tools/list before the machine slept, unread) until MCP_SUSPEND_WINDOW_MS after its answer; a jump past MCP_SUSPEND_JUMP_MS between two
 * reads is a suspend, and the client is told the list changed, once, so it reads it again. The wall
 * clock, never a monotonic one: whether that one runs through a sleep differs between runtimes.
 */
export const MCP_SUSPEND_TICK_MS = 1_000
export const MCP_SUSPEND_JUMP_MS = 5_000
export const MCP_SUSPEND_WINDOW_MS = 60_000

/** `signal`: the client cancelled the call; the request's socket closes, so a daemon still holding it for a server drops it unsent. */
export type GatewayRequestFn = (op: GatewayOp, args: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal) => Promise<GatewayResponse>

export interface WalnutMcpDeps {
  /**
   * One gateway request on this host's daemon socket (wn-cli.ts mcpGatewayRequest, built by
   * gateway-request.ts). Its third argument: a list's answer time, or the time a call must be
   * answered within (by default it waits for a server as long as the MCP call wait, mcpWaitMs).
   */
  request: GatewayRequestFn
  /** Error lines the CLI prints for a gateway error (wn-cli formatErrorLines). */
  formatError: (error: GatewayError) => string[]
  /** Tell the client about a call it gave a progressToken (notifications/progress params). */
  progress?: (params: Record<string, unknown>) => void
  /** How long a call waits for a server (what the request fn gives it), for the waiting notice. */
  callWaitMs?: number
  /** Overrides GATEWAY_WAIT_NOTICE_MS (tests). */
  waitNoticeMs?: number
  /** Where a payload too big to inline is staged for the hub to pull. */
  tmpDir?: string
  /** Send a notification to the client (tools/list_changed after a short list is completed). */
  notify?: (method: string) => void
  /** Overrides MCP_LIST_RETRY_MS (tests). */
  listRetryMs?: number
  /** Overrides MCP_PARTIAL_RETRY_MS (tests). */
  partialRetryMs?: number
  /** Where an answer too big for one tool result is written (tests); default tool-answer-fit's. */
  answerDir?: string
  /** Overrides LOST_FOLLOW_MS (lost-call-follow.ts; tests). */
  lostFollowMs?: number
  /** Overrides the pause before a lost read goes again (lost-call-follow.ts READ_RESEND_PAUSE_MS; tests). */
  lostPauseMs?: number
  /** One line for this server's own log (its stderr, which the client keeps apart from the model's answer). */
  log?: (line: string) => void
  /** The last list this session was given, never one cut short, kept across its processes (fileToolListCache). */
  listCache?: ToolListCache
  /** The names of the lists this session may start with, its own first, from its spawner (tool-listing-key.ts, env WALNUT_MCP_LISTING); none: no host list is read. */
  listingKeys?: readonly string[]
  /** Overrides mcpListAnswerMs() (tests). */
  listAnswerMs?: number
  /** The wall clock the suspend watch reads, and its pace (tests); default Date.now and MCP_SUSPEND_*. */
  suspend?: { now?: () => number; tickMs?: number; jumpMs?: number; windowMs?: number }
  /**
   * The session's no-answer spool (lib/no-answer-report.ts noAnswerSpoolFile), shared with its CLI
   * and its later processes: a call no Walnut answered is kept there, and whichever of them gets the
   * next call through tells it. Left out (an outside caller), they are kept in this process only.
   */
  noAnswerSpool?: string | null
}

type McpTool = Record<string, unknown>

/** Why a session was given fewer tools than its whole list (tellShort). */
export type ShortWhy = 'away' | 'slow' | 'partial' | 'short'

/** Where a session's last whole tool list is kept, so a process started while the hub is away still lists it. */
export interface ToolListCache {
  read(): McpTool[] | null
  /** `key`: the list's name the hub gave it (tool-listing-key.ts), kept as the host's last list of that name too. */
  write(tools: McpTool[], key?: string): void
  /**
   * The host's last whole list of this name, whichever session of the host was given it: what a new
   * session given that name starts with, the hub's own list following (tool-listing-key.ts says what
   * makes a name, and which names a session is given).
   */
  readHost?(key: string): McpTool[] | null
}


/** How long a session's kept list is kept after its last write. */
const LIST_CACHE_KEEP_MS = 14 * 24 * 3600_000

/** The refs of the host's last whole list of each name (fileToolListCache readHost): swept as every ref is. */
const HOST_LIST_REF_PREFIX = 'host-'

/** Files of the cache older than this are an unfinished write (`.tmp`) or a list no ref names any more. */
const LIST_CACHE_STALE_MS = 3600_000

const hash16 = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16)

/**
 * A ToolListCache in `dir` (owner-only), for session `sid`: `<hash of sid>.ref` names the list by
 * its content's hash, `<hash>.json` holds it, so the sessions of one role share one file. Every
 * failure reads as no list and writes nothing: the cache only ever adds tools to an answer.
 */
export function fileToolListCache(dir: string, sid: string): ToolListCache {
  // The id is hashed: a file name never carries a caller's id as it is.
  const ref = path.join(dir, `${hash16(`session\n${sid}`)}.ref`)
  // The host's last whole list of one name, whichever session wrote it (readHost).
  const hostRef = (key: string) => path.join(dir, `${HOST_LIST_REF_PREFIX}${key}.ref`)
  // Tool descriptions are what the model is told: only a directory of this user's own, closed to others.
  const ownDir = (): boolean => {
    const st = fs.lstatSync(dir)
    const uid = typeof process.getuid === 'function' ? process.getuid() : -1
    return st.isDirectory() && (uid < 0 || st.uid === uid) && (st.mode & 0o077) === 0
  }
  const readRef = (file: string): McpTool[] | null => {
    try {
      if (!ownDir()) return null
      const hash = fs.readFileSync(file, 'utf-8').trim()
      if (!HEX16_NAME.test(hash)) return null
      const tools = JSON.parse(fs.readFileSync(path.join(dir, `${hash}.json`), 'utf-8')) as unknown
      return Array.isArray(tools) && tools.length > 0 && tools.every((t) => !!t && typeof t === 'object' && typeof (t as McpTool).name === 'string')
        ? tools as McpTool[]
        : null
    } catch { return null }
  }
  return {
    read: () => readRef(ref),
    readHost: (key) => (HEX16_NAME.test(key) ? readRef(hostRef(key)) : null),
    write(tools, key) {
      try {
        const body = JSON.stringify(tools)
        const hash = hash16(body)
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        if (!ownDir()) return
        const list = path.join(dir, `${hash}.json`)
        const put = (file: string, text: string) => {
          const tmp = `${file}.${process.pid}.tmp`
          fs.writeFileSync(tmp, text, { encoding: 'utf-8', mode: 0o600 })
          fs.renameSync(tmp, file)
        }
        // A list already there is touched, so no sweep takes it as one no ref names.
        if (fs.existsSync(list)) { const now = new Date(); fs.utimesSync(list, now, now) } else put(list, body)
        put(ref, hash)
        if (key && HEX16_NAME.test(key)) put(hostRef(key), hash)
        sweepToolListCache(dir, Date.now())
      } catch { /* a list not kept costs only the next cold start */ }
    },
  }
}

/**
 * Refs unwritten for LIST_CACHE_KEEP_MS go, then every list no ref names and every unfinished write,
 * each once an hour old (so one being written stays).
 */
export function sweepToolListCache(dir: string, nowMs: number): void {
  const names = fs.readdirSync(dir)
  const named = new Set<string>()
  for (const name of names) {
    if (!name.endsWith('.ref')) continue
    const file = path.join(dir, name)
    try {
      if (nowMs - fs.statSync(file).mtimeMs > LIST_CACHE_KEEP_MS) fs.unlinkSync(file)
      else named.add(fs.readFileSync(file, 'utf-8').trim())
    } catch { /* gone meanwhile */ }
  }
  for (const name of names) {
    const stale = name.endsWith('.tmp') || (name.endsWith('.json') && !named.has(name.slice(0, -5)))
    if (!stale) continue
    const file = path.join(dir, name)
    try { if (nowMs - fs.statSync(file).mtimeMs > LIST_CACHE_STALE_MS) fs.unlinkSync(file) } catch { /* gone meanwhile */ }
  }
}

interface JsonRpcRequest { jsonrpc?: string; id?: string | number | null; method?: unknown; params?: unknown }
type JsonRpcReply = Record<string, unknown>

interface HubOpRow {
  name: string
  title?: string
  description?: string
  readonly?: boolean
  /** A core read (capability-router.ts): a lost call of it goes again at once (lost-call-follow.ts). */
  resendsLost?: boolean
  destructive?: boolean
  inputSchema?: Record<string, unknown>
  signature?: string
}

/** What a tool's text content says for an op result: compact JSON, since a model reads it
 *  (pretty-printing cost up to a fifth more characters on a task list, measured 2026-11-10). */
function text(payload: unknown): string {
  return JSON.stringify(payload)
}

/** One MCP tool row from a hub catalog row. An older hub sends no schema: accept any object. */
export function mcpToolOf(row: HubOpRow): Record<string, unknown> {
  const description = row.inputSchema || !row.signature
    ? (row.description ?? '')
    : `${row.description ?? ''}\n\nArguments: ${row.signature}`
  return {
    name: row.name,
    ...(row.title ? { title: row.title } : {}),
    description,
    inputSchema: row.inputSchema ?? { type: 'object', additionalProperties: true },
    annotations: {
      ...(row.readonly ? { readOnlyHint: true } : {}),
      ...(row.destructive !== undefined ? { destructiveHint: row.destructive } : {}),
    },
  }
}

/** The protocol version to answer an initialize with. */
export function negotiateProtocol(requested: unknown): string {
  return typeof requested === 'string' && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : MCP_PROTOCOL_VERSIONS[0]
}

/**
 * Build the request handler. Returns the reply for a request, or null for a
 * notification (no id) or a method that needs no answer.
 */
export function createWalnutMcpHandler(deps: WalnutMcpDeps): (msg: JsonRpcRequest) => Promise<JsonRpcReply | null> {
  const replyOk = (id: JsonRpcRequest['id'], result: unknown): JsonRpcReply => ({ jsonrpc: '2.0', id: id ?? null, result })
  const replyErr = (id: JsonRpcRequest['id'], code: number, message: string): JsonRpcReply =>
    ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
  const toolError = (message: string, detail?: unknown) => ({
    isError: true,
    content: [{ type: 'text', text: detail === undefined ? message : `${text(detail)}\n${message}` }],
  })

  // The catalog is fetched once and kept. One that came back short (the Mac away,
  // so a host serves its small offline set; an older hub, so no schemas; a hub still
  // loading its plugins) is asked for again until a full one arrives, and the client
  // is told the list changed: Claude Code reads a list once and refreshes it only then.
  // 2026-11-22: sessions started while the Mac was away or Walnut restarted got an empty
  // or short list and ran turns without their Walnut tools until it came.
  let fullList: Record<string, unknown>[] | null = null
  /** The core reads the hub's catalog named (`resendsLost`): a lost call of one goes again at once. */
  const lostReads = new Set<string>()
  /** Each op's schema default for wait_ms, from the same catalog: a resent read waits only what is left of it. */
  const waitDefaults = new Map<string, number>()
  const listAnswerMs = deps.listAnswerMs ?? mcpListAnswerMs()
  let retry: ReturnType<typeof setTimeout> | null = null
  /** Asks again so far after a short list: each waits twice the last (MCP_LIST_RETRY_FIRST_MS). */
  let retries = 0
  let spillSeq = 0
  const fetchList = async (): Promise<{ tools: McpTool[]; full: boolean; partial: boolean; offline: boolean; key?: string } | { error: string; away: boolean }> => {
    let resp: GatewayResponse
    try {
      // `listing: 'role'`: this server's instructions say how to reach a tool it does not list, so
      // the hub may list only the session's role's tools (experiment mcp_tools_by_role). An older
      // hub ignores it and lists everything; every tool still runs by name (callTool below).
      resp = await deps.request('tools.list', { schemas: true, listing: 'role' }, MCP_LIST_TIMEOUT_MS)
    } catch (err) {
      return { error: `Walnut's tool list did not arrive: ${err instanceof Error ? err.message : String(err)}`, away: false }
    }
    if (!resp.ok) return { error: deps.formatError(resp.error).join('\n'), away: resp.error.code === 'hub_unreachable' }
    const rows = Array.isArray(resp.result.ops) ? resp.result.ops as HubOpRow[] : []
    for (const r of rows) {
      if (typeof r.name !== 'string') continue
      if (r.resendsLost === true) lostReads.add(r.name)
      const d = ((r.inputSchema?.properties as Record<string, { default?: unknown }> | undefined)?.wait_ms)?.default
      if (typeof d === 'number') waitDefaults.set(r.name, d)
    }
    // `partial`: read while the hub's plugins load (capability-router.ts), so their tools are missing.
    const partial = resp.result.partial === true
    const key = typeof resp.result.listingKey === 'string' ? resp.result.listingKey : undefined
    return { tools: rows.map(mcpToolOf), full: rows.length > 0 && rows.every((r) => r.inputSchema) && !partial, partial, offline: resp.result.offline === true, ...(key ? { key } : {}) }
  }
  // The client was given fewer tools than its whole list (none, or a list without the plugins'
  // tools, and nothing kept to fill it): the session runs without them until the list changes.
  // Once the whole list is here the hub is told (tellShort), and the real-use monitor counts it
  // (usage_watch errors, usage-watch/gateway-record.ts) with why: `away` (the hub said it is
  // away, or a host's offline set answered), `slow` (no answer within the early wait), `partial`
  // (its plugins still loading), `short` (anything else). 2026-11-23: a daily count read every
  // list change Claude Code records (a role's shorter list, a retired tool) as lost tools; on that
  // day none of its 71 changes left a session without them. Only this side knows it at the source.
  // A process that ends before the whole list comes tells nothing: such a gap is not counted.
  // A kept list shorter than the hub's whole one (written before an upgrade, or a plugin added tools)
  // is not counted as short: the gap lasts until the hub answers, and it ran without them before too.
  let short: { at: number; given: ReadonlySet<string>; why: ShortWhy } | null = null
  /** The list the client was last given in a tools/list answer: a later whole one is told only when it differs. */
  let given: McpTool[] | null = null
  const answerList = (id: JsonRpcRequest['id'], tools: McpTool[]) => {
    given = tools
    return replyOk(id, { tools })
  }
  const answerShort = (id: JsonRpcRequest['id'], tools: McpTool[], why: ShortWhy) => {
    short ??= { at: Date.now(), given: new Set(tools.map((t) => String(t.name))), why }
    return answerList(id, tools)
  }
  const tellShort = (full: McpTool[]) => {
    const s = short
    short = null
    // Of its own tools, not of any: another role's list may be as long and still lack some.
    const had = s ? full.filter((t) => s.given.has(String(t.name))).length : 0
    if (!s || had >= full.length) return
    // A word for the monitor, never waited on: an older hub ignores `report` and answers its catalog.
    void deps.request('tools.list', { report: { short_list: { given: had, full: full.length, ms: Date.now() - s.at, why: s.why } } }, MCP_SHORT_REPORT_MS).catch(() => {})
  }
  /** A whole list arrived: it is the list from now on, and kept for this session's next process. */
  const gotFull = (tools: McpTool[], key?: string) => {
    fullList = tools
    // Whatever whole list this host's hub gave (a follower's may be smaller than the leader's) is kept,
    // and as the host's last list of its name when the hub named it.
    deps.listCache?.write(tools, key)
    tellShort(tools)
  }
  /**
   * Ask again later: soon for a hub still loading its plugins, else first within seconds and twice
   * as long each time after, up to the slow pace (MCP_LIST_RETRY_FIRST_MS).
   */
  const scheduleRetry = (partial = false) => {
    if (retry || !deps.notify) return
    const slow = deps.listRetryMs ?? MCP_LIST_RETRY_MS
    const backoff = Math.min(slow, MCP_LIST_RETRY_FIRST_MS * 2 ** Math.min(retries, 16))
    // A hub loading its plugins answered: only a list that did not come moves the backoff on.
    if (!partial) retries += 1
    retry = setTimeout(async () => {
      retry = null
      if (fullList) return
      settle(await fetchList())
    }, partial ? deps.partialRetryMs ?? MCP_PARTIAL_RETRY_MS : backoff)
    retry.unref?.()
  }
  /**
   * A list that came after the client was answered: a whole one replaces it, and the client is told
   * when it differs from what it was given; else ask again.
   */
  const settle = (got: Awaited<ReturnType<typeof fetchList>>) => {
    if (fullList) return
    if (!('tools' in got) || !got.full) return scheduleRetry('tools' in got && got.partial)
    gotFull(got.tools, got.key)
    if (given === null || JSON.stringify(got.tools) !== JSON.stringify(given)) deps.notify?.('notifications/tools/list_changed')
  }

  // The suspend watch (MCP_SUSPEND_*): from initialize (a client may write its tools/list and the
  // machine sleep before we read it) until a while after the first list's answer.
  let suspendTimer: ReturnType<typeof setInterval> | null = null
  let suspendWatched = false
  let suspendUntil = Infinity
  const wallNow = deps.suspend?.now ?? Date.now
  const watchSuspend = () => {
    if (suspendWatched || !deps.notify) return
    suspendWatched = true
    let last = wallNow()
    const stop = () => { if (suspendTimer) clearInterval(suspendTimer); suspendTimer = null }
    suspendTimer = setInterval(() => {
      const now = wallNow()
      if (now - last > (deps.suspend?.jumpMs ?? MCP_SUSPEND_JUMP_MS)) {
        stop()
        deps.notify?.('notifications/tools/list_changed')
        return
      }
      last = now
      if (now > suspendUntil) stop()
    }, deps.suspend?.tickMs ?? MCP_SUSPEND_TICK_MS)
    suspendTimer.unref?.()
  }
  /**
   * The first answer to tools/list in this process, before a whole list is here. The list this
   * session was last given answers at once, and the hub's list follows (the client is told when it
   * differs): a first tools/list that waits on the hub can outlive the client's own timeout when the
   * machine sleeps in between, and at the wake the client gives up first, takes no late answer, and
   * drops every Walnut tool until the list changes (2026-11-28 and 29, two sessions resumed in a dark
   * wake of the Mac: "Failed to fetch tools: Request timed out", then our answer 0.1 s late, 16 minutes
   * with no Walnut tool). A kept list is answered even while the hub loads its plugins: their new
   * core tools come with the whole list, about 10 s later. With no way to tell the client later (no
   * notify), it waits for the hub.
   */
  const firstList = async (id: JsonRpcRequest['id']): Promise<JsonRpcReply> => {
    // A new session has none of its own: the host's last whole list of the first of its names it has
    // (listingKeys, from its spawner) answers, as a kept one does; a session not named gets none
    // (2026-12-17 07:03Z: two new sessions on a dev box got none while the leader's answer could not
    // go up in time after its cold start, though other sessions there held the whole list).
    const own = deps.notify ? deps.listCache?.read() ?? null : null
    const [first, ...others] = deps.listingKeys ?? []
    const hostList = (key: string | undefined) => (key && deps.notify ? deps.listCache?.readHost?.(key) ?? null : null)
    const kept = own ?? hostList(first)
    const standIn = kept ? null : others.reduce<McpTool[] | null>((found, key) => found ?? hostList(key), null)
    if (kept?.length || standIn?.length) {
      // From now on the list this session was last given: a process of it that its host brings back on
      // its own is named no list (host-port.ts), and may start before the hub's own came.
      if (!own?.length) deps.listCache?.write((kept ?? standIn)!)
      void fetchList().then(settle).catch(() => scheduleRetry())
      // Another role's list that lacks some of this session's tools is told as short once its own came.
      return kept?.length ? answerList(id, kept) : answerShort(id, standIn!, 'short')
    }
    const fetching = fetchList()
    // No answer within the client's patience: answer now, and take the late list when it lands.
    const got = await Promise.race([
      fetching,
      new Promise<null>((resolve) => { const t = setTimeout(() => resolve(null), listAnswerMs); t.unref?.() }),
    ])
    if (got && 'tools' in got && got.full) {
      gotFull(got.tools, got.key)
      return answerList(id, got.tools)
    }
    if (got) scheduleRetry('tools' in got && got.partial)
    else void fetching.then(settle).catch(() => scheduleRetry())
    // Answer with what there is (an error would leave the session with no server at all), and
    // complete it later: the short list, else none.
    if (got && 'tools' in got) return answerShort(id, got.tools, got.offline ? 'away' : got.partial ? 'partial' : 'short')
    if (!deps.notify && got) return replyErr(id, -32603, got.error)
    return answerShort(id, [], !got ? 'slow' : got.away ? 'away' : 'short')
  }

  /** The first list answer is out: the watch goes on for its window, then stops. */
  const answered = <T>(reply: T): T => {
    if (suspendUntil === Infinity && suspendWatched) suspendUntil = wallNow() + (deps.suspend?.windowMs ?? MCP_SUSPEND_WINDOW_MS)
    return reply
  }


  /** One progress notification after GATEWAY_WAIT_NOTICE_MS, only for a call whose client gave a progressToken. */
  const waitingNotice = (meta: unknown): ReturnType<typeof setTimeout> | undefined => {
    const token = (meta as { progressToken?: unknown } | null | undefined)?.progressToken
    if (!deps.progress || (typeof token !== 'string' && typeof token !== 'number')) return undefined
    const timer = setTimeout(() => {
      deps.progress?.({ progressToken: token, progress: 0, message: `Walnut: ${waitNoticeText(deps.callWaitMs ?? MCP_CALL_WAIT_MS)}` })
    }, deps.waitNoticeMs ?? GATEWAY_WAIT_NOTICE_MS)
    timer.unref?.()
    return timer
  }

  // The calls no Walnut answered (this host's daemon or the server away: a restart), told to the hub
  // with the next call that gets through (lib/no-answer-report.ts): the session hook counts a failed
  // call only while the server reads the session live, and these fail exactly while it does not.
  const noAnswers = new NoAnswerLog()
  const spool = deps.noAnswerSpool ?? null
  const noAnswer = (op: string, code: string) => { if (!spoolNoAnswer(spool, op, code, 'mcp')) noAnswers.note(op, code, 'mcp') }
  // A word for the monitor, never waited on: an older hub ignores `report` and answers its catalog.
  const sendReport = (report: unknown[]) => deps.request('tools.list', { report: { no_answer: report } }, MCP_SHORT_REPORT_MS)
  const tellNoAnswers = () => {
    // The spool's lines leave the file only once the server took them, one report of a spool at a
    // time across the session's clients (lib/no-answer-report.ts tellSpooledNoAnswers).
    void tellSpooledNoAnswers(spool, sendReport)
    // What only this process holds (its spool could not be written): kept again unless a server took it.
    if (!noAnswers.size) return
    const here = noAnswers.take()
    // Nothing left to tell (each one past its age): dropped, never kept again.
    if (!here.report.length) return
    void sendReport(here.report).then((r) => { if (!hubAnswered(r)) here.putBack() }, () => here.putBack())
  }

  // Calls still running, by the client's request id: `notifications/cancelled` aborts one.
  const running = new Map<string, AbortController>()
  const requestKey = (id: unknown): string | null => (typeof id === 'string' || typeof id === 'number' ? `${typeof id}:${id}` : null)

  const callTool = async (params: Record<string, unknown>, signal?: AbortSignal) => {
    const name = typeof params.name === 'string' ? params.name : ''
    if (!name) return toolError('tools/call needs a tool name')
    const given = params.arguments ?? {}
    if (typeof given !== 'object' || given === null || Array.isArray(given)) return toolError('arguments must be an object')
    // A run's id chosen here (host_exec), so an answer lost on the way back still leaves one to read.
    // The chat's tool call it runs for, from Claude Code's _meta (src/lib/tool-use-id.ts).
    const args = withToolUseId(name, { ...given } as Record<string, unknown>, params._meta)
    // Every call's id (src/lib/op-call-id.ts): a resend runs it at most once, and op_result reads
    // what it did when its answer is lost. A model re-running a lost call passes "_call_id".
    // A re-run under an earlier call's id is never followed: op_result may still hold that earlier
    // run's answer while this one waits to start.
    const rerun = Object.prototype.hasOwnProperty.call(args, CALL_ID_ARG)
    const chosen = callIdFor(args)
    if (chosen.bad) return toolError(chosen.bad)
    let callId = chosen.callId
    let runId = callerRunId(name, args)
    const lost = (lines: string) => [lines, ...(runId ? lostRunLines(name, args, runId) : []), ...lostCallLines(name, args, callId)].join('\n')
    // A payload the gateway line cannot carry goes as a file the hub pulls, as the CLI's does.
    const raw = JSON.stringify(args)
    let spilled: string | undefined
    if (Buffer.byteLength(raw, 'utf-8') > GATEWAY_INLINE_ARGS_MAX_BYTES) {
      // Calls run concurrently, so the name carries a counter as well as the time.
      spilled = path.join(deps.tmpDir ?? os.tmpdir(), `walnut-mcp-args-${process.pid}-${Date.now().toString(36)}-${++spillSeq}.json`)
      fs.writeFileSync(spilled, raw, { encoding: 'utf-8', mode: 0o600 })
    }
    // While the daemon holds the call for a server (a restart), a client that asked for progress
    // hears it is waiting. Out of band only: the model's answer never carries a notice.
    const notice = waitingNotice(params._meta)
    // When it went out: what a lost call's resend measures the caller's wait from (recoverLostCall).
    const startedAt = callStarted()
    let runUnknown = false
    // This host's Walnut stopped under the call with no word (its socket broke): a lost answer too.
    let broke: unknown = null
    const orBroken = (sent: Promise<GatewayResponse>) => sent.catch((err: unknown): GatewayResponse => {
      if (!brokeAfterSend(err)) throw err
      broke = err
      return stoppedUnderCall(err, 'the Walnut server on this host went away before it answered')
    })
    try {
      // `client` lets the hub measure the answer as this server prints it (lib/tool-answer-size.ts).
      let resp = await orBroken(deps.request('tools.call', spilled ? { name, argsFile: spilled, callId, client: 'mcp' } : { name, args, callId, client: 'mcp' }, undefined, signal))
      // A server older than the run id refused it before anything ran: the same call without it.
      if (!resp.ok && runId && !spilled && refusedRunId(name, resp.error.message)) {
        dropRunId(name, args)
        runId = null
        // Other arguments, so another call: nothing of the first ran.
        callId = newCallId()
        if (signal?.aborted) return toolError('walnut: the call was cancelled before it was sent again')
        resp = await orBroken(deps.request('tools.call', { name, args, callId, client: 'mcp' }, undefined, signal))
      }
      // Never more than an agent's tool result takes, whatever the op (tool-answer-fit.ts).
      if (resp.ok) {
        // Only after an answer of a server: one this host's daemon gave while its Walnut is away would take no report.
        if (hubAnswered(resp)) tellNoAnswers()
        return { content: toolAnswerContent(resp.result, { op: name, dir: deps.answerDir }) }
      }
      if (resp.error.code === 'hub_timeout') {
        // The call may have run: what it did is the answer, a success included; or, when nothing of it
        // can apply twice, the same call again under its id (lost-call-follow.ts, the one rule).
        const readOnly = resp.error.readOnly === true || lostReads.has(name)
        const waitMs = deps.callWaitMs ?? MCP_CALL_WAIT_MS
        const end = await recoverLostCall({
          callId, startedAt, rerun, readOnly, idempotent: idempotentByRunId(name, args), relayOnLink: gatewayRelayOnLinkOf(resp),
          waitMs, ...(broke ? { followMs: Math.max(LOST_FOLLOW_MS, followWithinWaitMs(startedAt, waitMs, true)) } : {}),
          read: (_id, ms) => deps.request('tools.call', { name: 'op_result', args: { call_id: callId }, callId: newCallId(), client: 'mcp' }, ms),
          ...(deps.lostFollowMs !== undefined ? { followMs: deps.lostFollowMs } : {}),
          ...(deps.lostPauseMs !== undefined ? { pauseMs: () => deps.lostPauseMs! } : {}),
          // A read waits only what is left of its wait_ms; any other call goes as it went (its call id matches it).
          resend: (leftMs, spentMs) => {
            const again = readOnly ? argsWithWaitLeft(args, spentMs, clientDefaultWaitMs(name, args, waitDefaults.get(name))) : args
            return signal?.aborted ? Promise.reject(new Error('cancelled')) : deps.request('tools.call', spilled ? { name, argsFile: spilled, callId, client: 'mcp' } : { name, args: again, callId, client: 'mcp' }, leftMs, signal)
          },
          ...(deps.log ? { note: deps.log } : {}),
        })
        // A restart cut it, and the server's record says what its writes did: that is the answer.
        if (end?.kind === 'kept') {
          noAnswer(name, 'hub_timeout')
          return toolError(`walnut: ${keptWords(name, callId, end.state, end.writes)}`)
        }
        // Nothing says what it did: the broken socket's own words, as before.
        if (!end && broke) throw broke
        const again = end?.resp
        if (again?.ok) return { content: toolAnswerContent(again.result, { op: name, dir: deps.answerDir }) }
        // It ran and failed: its own words, not a loss.
        if (again && end?.kind === 'answered') return toolError(again.error.message)
        // A run-id write sent again that did not return its run (a refusal, no server) leaves the first call's run
        // unknown: the lines that name it (job id, call id, "do not run it again") stay with the answer.
        if (again) { resp = again; runUnknown = end?.kind === 'resent' && idempotentByRunId(name, args) }
      }
      const message = deps.formatError(resp.error).join('\n')
      if (resp.error.code === 'hub_timeout' || runUnknown) {
        if (resp.error.code === 'hub_timeout') noAnswer(name, 'hub_timeout')
        return toolError(lost(message), lostDetailShown(resp.error.detail))
      }
      if (resp.error.code === 'hub_unreachable') noAnswer(name, 'hub_unreachable')
      const away = resp.error.code === 'hub_unreachable' ? awayLines(name, args) : []
      return toolError([message, ...away].join('\n'), resp.error.detail)
    } catch (err) {
      // The words usage-watch sorts by (normalize.ts): a leader-side build older than this host knows only these.
      const message = `walnut: no answer from the Walnut daemon: ${err instanceof Error ? err.message : String(err)}`
      noAnswer(name, 'no_daemon')
      // Refused before a byte left: nothing ran. A socket that broke after the request went: it may have.
      if (neverSent(err)) return toolError([message, ...awayLines(name, args, "this host's Walnut server")].join('\n'))
      return toolError(lost(message))
    } finally {
      clearTimeout(notice)
      if (spilled) { try { fs.unlinkSync(spilled) } catch { /* already gone */ } }
    }
  }

  return async (msg) => {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null
    const method = typeof msg.method === 'string' ? msg.method : ''
    const isRequest = msg.id !== undefined && msg.id !== null
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>
    if (!isRequest) {
      // A call the client gave up on (the user pressed Esc during a server restart): its socket
      // closes, and a daemon still holding it for a server drops it, so it never runs late.
      if (method === 'notifications/cancelled') {
        const key = requestKey(params.requestId)
        if (key) running.get(key)?.abort()
      }
      return null // notifications/initialized, ...
    }
    switch (method) {
      case 'initialize':
        watchSuspend()
        return replyOk(msg.id, {
          protocolVersion: negotiateProtocol(params.protocolVersion),
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'walnut', version: MCP_SERVER_VERSION },
          instructions: walnutMcpInstructions(),
        })
      case 'ping':
        return replyOk(msg.id, {})
      case 'tools/list': {
        if (fullList) return answerList(msg.id, fullList)
        watchSuspend()
        return answered(await firstList(msg.id))
      }
      case 'tools/call': {
        const key = requestKey(msg.id)
        const ctl = new AbortController()
        if (key) running.set(key, ctl)
        try {
          const answer = await callTool(params, ctl.signal)
          // A cancelled request gets no answer (MCP: the receiver should not send one).
          return ctl.signal.aborted ? null : replyOk(msg.id, answer)
        } finally {
          if (key && running.get(key) === ctl) running.delete(key)
        }
      }
      case 'resources/list':
        return replyOk(msg.id, { resources: [] })
      case 'prompts/list':
        return replyOk(msg.id, { prompts: [] })
      default:
        return replyErr(msg.id, -32601, `Method not found: ${method}`)
    }
  }
}

/** Serve MCP on this process's stdin/stdout until stdin closes. */
export function runWalnutMcpStdio(deps: WalnutMcpDeps): Promise<number> {
  const write = (reply: JsonRpcReply) => { process.stdout.write(JSON.stringify(reply) + '\n') }
  const handle = createWalnutMcpHandler({
    ...deps,
    notify: (method) => write({ jsonrpc: '2.0', method }),
    progress: (params) => write({ jsonrpc: '2.0', method: 'notifications/progress', params }),
    log: deps.log ?? ((line) => { process.stderr.write(`walnut mcp-server: ${line}\n`) }),
  })
  return new Promise<number>((resolve) => {
    let buf = ''
    let pending = 0
    let ended = false
    const maybeExit = () => { if (ended && pending === 0) resolve(0) }
    const onLine = (line: string) => {
      if (!line.trim()) return
      let msg: JsonRpcRequest
      try {
        msg = JSON.parse(line) as JsonRpcRequest
      } catch {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
        return
      }
      const id = msg && typeof msg === 'object' ? msg.id : undefined
      pending++
      handle(msg)
        .then((reply) => { if (reply) write(reply) })
        .catch((err) => {
          if (id !== undefined && id !== null) {
            write({ jsonrpc: '2.0', id, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } })
          }
        })
        .finally(() => { pending--; maybeExit() })
    }
    process.stdin.setEncoding('utf-8')
    // setEncoding decodes UTF-8 across chunk edges; the newline search starts where
    // the last one stopped, so a multi-megabyte line is one pass, not one per chunk.
    let scanFrom = 0
    process.stdin.on('data', (chunk: string) => {
      buf += chunk
      let nl: number
      while ((nl = buf.indexOf('\n', scanFrom)) !== -1) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        scanFrom = 0
        onLine(line)
      }
      scanFrom = buf.length
    })
    process.stdin.on('end', () => { if (buf.trim()) onLine(buf); buf = ''; ended = true; maybeExit() })
  })
}
