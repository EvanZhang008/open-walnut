/**
 * One request path on the cloud companion (docs/plan/walnut-control-plane.md,
 * "One request path on the companion"): the companion is the same server as
 * the Mac plus a public address. While the Mac answers, a phone's /api/v1 call
 * to the companion is carried to the Mac and answered there, as if the phone
 * had reached the Mac directly; while it does not, the companion answers from
 * its own copy, which is what it always did.
 *
 * This module is the part both boxes agree on: which routes the companion keeps
 * for itself, which headers cross, and how big a call may be. The companion
 * reads it to decide whether to forward (proxy.ts); the Mac reads it again
 * before it runs a forwarded call (target.ts), so a call the companion should
 * never have sent is refused there too. Imports only small readers of a header or an id: both sides load it.
 */
import { ownerOfApprovalId } from '../../core/approvals/approval-owner.js'
import { AUTOMATED_CLIENT_HEADER, automatedClientOf } from '../../core/sessions/automated-client.js'
import { SEND_CLIENT_HEADER, sendClientOf } from '../../core/sessions/sent-from.js'
import type { IncomingHttpHeaders } from 'node:http'
import { CALLER_HEADER, CALLER_TASK_HEADER } from '../../lib/caller-name.js'
import { CALLER_KIND_HEADER } from '../../lib/cli-sender.js'
import { CALLER_UNPROVEN_HEADER } from '../../lib/caller-unproven.js'
import { callerNameOf } from '../middleware/caller-log-fields.js'

/** The methods a forwarded call may use. */
export const FORWARD_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])

/** A request body larger than this stays on the companion (uploads have their own routes). */
export const MAX_FORWARD_REQUEST_BYTES = 1024 * 1024

/**
 * A reply larger than this is not carried back: the companion answers from its
 * own copy instead. The bridge's uplink from the Mac is where large frames were
 * lost (docs/reference/cloud-sync.md "Why bulk uploads leave the bridge").
 */
export const MAX_FORWARD_RESPONSE_BYTES = 256 * 1024

/** How long the Mac waits on its own route before it gives up on a forwarded call. */
export const FORWARD_TARGET_TIMEOUT_MS = 20_000

/** Why the companion answers a route itself, whoever else is up. */
export type CompanionReason =
  | 'stream' | 'send' | 'chat' | 'identity' | 'bytes' | 'device-data' | 'task-copy' | 'paged' | 'launch' | 'secret'
  | 'feature-nodes'

interface CompanionRoute {
  methods?: readonly string[]
  re: RegExp
  /** A path the rule would match that it leaves to the Mac anyway. */
  unless?: RegExp
  why: CompanionReason
}

/**
 * Paths are relative to /api/v1. Everything not listed here goes to the Mac
 * while it answers: new routes need nothing to work through the companion.
 */
/** A task's own reads the companion's task copy answers: each reads the task record alone. */
export const TASK_COPY_READS = ['agent-memory', 'brief', 'watch'] as const

/** A read under one task (`/tasks/<id>/<sub>...`, not `/tasks/meta/...`) of anything but TASK_COPY_READS. */
const TASK_COPY_ELSEWHERE = new RegExp(`^/tasks/(?!meta/)[^/]+/(?!(?:${TASK_COPY_READS.join('|')})$)`)

export const COMPANION_ROUTES: readonly CompanionRoute[] = [
  // The companion holds these streams, and the sends that feed them go from it
  // to the host's daemon directly (a session's host is not always the Mac).
  { re: /^\/events(\/|$)/, why: 'stream' },
  { re: /^\/(sessions|conversations)\/[^/]+\/stream$/, why: 'stream' },
  { methods: ['POST'], re: /^\/(sessions|conversations)\/[^/]+\/messages$/, why: 'send' },
  // The phone messages the companion holds are its own state (send-queue.ts), so
  // what reads or fences them stays here too: a held send's status (the Mac
  // holds none and answers 404), the queue list that shows held sends beside
  // the Mac's rows, and a stop, which is noted here before it is relayed so a
  // held send never runs past it (session-stop-v1.ts, cloud-stop-fence.ts).
  { methods: ['GET'], re: /^\/sessions\/[^/]+\/messages\/[^/]+$/, why: 'send' },
  { methods: ['GET'], re: /^\/sessions\/[^/]+\/queue$/, why: 'send' },
  { methods: ['POST'], re: /^\/sessions\/[^/]+\/terminate$/, why: 'send' },
  // A context a later send asks for by id (`object-context`, core/hints/hint-context.ts) lives in
  // the memory of the server that renders that send's hints: for the console that is this one
  // (its /ws session:send). Stored on the Mac, the id rendered nothing here and the doc comments'
  // paths and how to answer them never reached the model (2026-11-10 review).
  { methods: ['POST'], re: /^\/hints\/context$/, why: 'send' },
  // The Personal AI chat has its own relay to the Mac, and its message list
  // carries the turns the companion answered alone, so the Mac adopts them.
  { re: /^\/conversations(\/|$)/, why: 'chat' },
  // Who the phone is talking to, and who the phone is: the companion speaks for itself.
  { re: /^\/(devices|setup)(\/|$)/, why: 'identity' },
  { re: /^\/(status|canary|me|instance|routes|client-logs)(\/|$)/, why: 'identity' },
  // The host network's machine list and invites are the companion's own (routes/net-v1.ts).
  { re: /^\/net(\/|$)/, why: 'identity' },
  // The feature nodes attached to the companion, and so their connection journal, are its own.
  { methods: ['GET'], re: /^\/feature-nodes\/connections$/, why: 'feature-nodes' },
  // File and media bytes do not ride the bridge. The speech vocabulary is a word
  // list, not bytes: the Mac answers it and takes its words (the box reads its copy
  // only while away, and a word added there needs the Mac: routes/stt.ts).
  // A warm-up carries no audio: it loads the engine the take will be heard on, the Mac's.
  { re: /^\/(media|stt|file-content|file-raw)(\/|$)/, unless: /^\/stt\/(vocab|warmup)$/, why: 'bytes' },
  { re: /^\/notes\/attachment(\/|$)/, why: 'bytes' },
  // A letter's document (up to 100 MB) has its own chunked relay.
  { re: /^\/human-inbox\/[^/]+\/body$/, why: 'bytes' },
  // Data the Mac takes only from the phone's own device token.
  { re: /^\/(health|places)(\/|$)/, why: 'device-data' },
  { re: /^\/time\/heartbeats$/, why: 'device-data' },
  // Passwords never cross the companion, which would see them in the clear between
  // its TLS and the bridge: it answers vault_not_here (routes/vault-v1.ts). The one
  // exception is the vault's ciphertext for a device that opens it itself (the iPhone,
  // routes/vault-sealed-v1.ts): nothing in it is readable without the master password
  // and the Secret Key, neither of which ever crosses here.
  { re: /^\/vault(\/|$)/, unless: /^\/vault\/sealed(\/items)?$/, why: 'secret' },
  // The companion's exact copy of the task store: its reads are as fresh as the
  // Mac's. Its writes go to the Mac while it answers (one writer, replica plan
  // WP13); away, the companion's own route applies them and queues them by field.
  // Only a task's reads made from its record alone stay here (TASK_COPY_READS); every
  // other read under a task (its board, threads, sessions, wake sources, transfer
  // options) is of a store the copy does not keep, so the Mac answers it (2026-11-06:
  // the copy answered a VP's Threads with none, and the phone said there were none).
  { methods: ['GET'], re: /^\/(tasks|focus)(\/|$)/, unless: TASK_COPY_ELSEWHERE, why: 'task-copy' },
  // Long pages with their own paged relays.
  { methods: ['GET'], re: /^\/sessions$/, why: 'paged' },
  { methods: ['GET'], re: /^\/sessions\/[^/]+\/(transcript|history)$/, why: 'paged' },
  // A session launch has its own relay, which rides out a bridge redial.
  { re: /^\/sessions\/launch-options$/, why: 'launch' },
  { methods: ['POST'], re: /^\/sessions$/, why: 'launch' },
]

/**
 * The path a rule reads. Express matches routes without regard to case, so the Mac answers
 * `/Vault/items` with the vault's own route: every rule here matches the lowercased path, or a
 * case variant of a kept path would go to the Mac (every literal in the rules is lowercase).
 */
function ruleKey(rel: string): string {
  return rel.toLowerCase()
}

/**
 * A write the companion forwards to the Mac whose result its task copy shows (the
 * copy's reads stay on the companion): the Mac then sends the copy a round at once
 * (task-replica.ts taskReplicaRoundNow), not after the 3 s debounce.
 */
export function isTaskCopyWrite(method: string, rel: string): boolean {
  rel = ruleKey(rel)
  const m = method.toUpperCase()
  if (m === 'GET' || m === 'HEAD') return false
  // The start check (task_start_check) is a POST that writes nothing: no copy round for it.
  if (rel === '/tasks/start-check') return false
  return /^\/(tasks|focus)(\/|$)/.test(rel) && !/^\/tasks\/[^/]+\/board(\/|$)/.test(rel)
}

/**
 * The calls that must not reach the Mac past a change the companion still holds for it:
 * `task-writes` (a task write: the Mac would take a newer write of a field before the older
 * one, which reads as two writers), `inbox` (any inbox call: the Mac's letter would come back
 * without the held reply, and a new reply would reach the session ahead of it), `session-patch`
 * (a session's metadata patch: the Mac takes those by arrival, so the held older one would win),
 * `approvals` (the list, and an ask of the Mac's he answered here: the Mac would show it as still
 * waiting, and he would answer it a second time).
 */
export type HeldFamily = 'task-writes' | 'inbox' | 'session-patch' | 'approvals'

/**
 * Every kind the companion's journal holds for the Mac (core/companion-journal.ts), with the
 * calls a waiting record of it keeps on the companion (`family`, proxy.ts heldHere), or why no
 * forwarded call can pass it (`none`). A new kind is classed here before it ships: the test
 * tests/web/routes/v1-forward-held.test.ts reads the journal's kinds from its source.
 */
export const HELD_FOR_MAC: Readonly<Record<string, { family: HeldFamily } | { none: string }>> = {
  'task-fields': { family: 'task-writes' },
  'task-create': { family: 'task-writes' },
  // A start the Mac runs after the drain (offline-merge/asked-starts.ts): it looks at the task when it runs, so a
  // forwarded start or close of it meanwhile wins (a task already started or closed is not started again).
  'start-asked': { none: 'the Mac runs it after the drain and skips a task already started or closed by then' },
  // A kept start called off: it only drops the Mac's kept start of the task, which a forwarded call never makes.
  'start-given': { none: 'it only names the machine whose journal is read before the task starts on this server; it writes nothing of the task' },
  'start-dropped': { none: 'it only drops the start the Mac kept for the task; a forwarded start or close meanwhile is not undone by it' },
  // A send already in its session, filed in the Threads by its message id: a thread write meanwhile is not undone by it.
  'session-send-direct': { none: 'the Mac files it by its message id; a thread call meanwhile is not undone by the late record' },
  // A led ask's state for the Mac's mirror: the ask itself is never the Mac's to answer, so no forwarded call passes it.
  'approval-state': { none: 'a call on a led ask is answered here whoever leads (ownAskIdOf), and the Mac relays its own here; the record only keeps its mirror' },
  // The person's answer to an ask of the Mac's own, given here while the Mac was away.
  'approval-answer': { family: 'approvals' },
  'inbox-reply': { family: 'inbox' },
  'inbox-reply-pictures': { family: 'inbox' },
  'inbox-reply-direct': { family: 'inbox' },
  'inbox-state': { family: 'inbox' },
  'session-meta': { family: 'session-patch' },
  'chat-turn': { none: 'the Personal AI chat is answered here (chat)' },
  'conversation-edit': { none: 'the chat list is answered here (chat)' },
  // Merged by the Mac whatever came first: a forwarded write is never undone by the late record.
  note: { none: 'the Mac merges the change against the base it was made on, its own newer edit included (offline-merge/notes.ts)' },
  memory: { none: 'the Mac merges the save against the base it was made on, its own newer edit included (apply-memory.ts)' },
  'note-move': { none: 'the Mac finds the note by its id and keeps its own place on a clash (apply-note-move.ts)' },
  'note-attachment': { none: 'the Mac never overwrites a picture at the path; a clash is kept beside it (apply-note-attachment.ts)' },
}

/** The held family a call belongs to (beside task writes, isTaskCopyWrite), or null. `rel` is under /api/v1. */
export function heldCallOf(method: string, rel: string): { family: 'inbox' } | { family: 'session-patch'; sessionId: string } | { family: 'approvals'; approvalId?: string } | null {
  const key = ruleKey(rel)
  if (/^\/human-inbox(\/|$)/.test(key)) return { family: 'inbox' }
  const read = ['GET', 'HEAD'].includes(method.toUpperCase())
  if (read && /^\/approvals\/?$/.test(key)) return { family: 'approvals' }
  const approvalId = macAskAnswerOf(method, rel) ?? (read ? macAskAnswerOf('POST', `${rel}/answer`) : null)
  if (approvalId) return { family: 'approvals', approvalId }
  const session = /^\/sessions\/([^/]+)$/i.exec(rel)
  if (session && method.toUpperCase() === 'PATCH') {
    try { return { family: 'session-patch', sessionId: decodeURIComponent(session[1]) } } catch { return null }
  }
  return null
}

/** The journal kinds whose waiting records keep `family`'s calls on the companion. */
export function heldKindsOf(family: HeldFamily): Set<string> {
  return new Set(Object.entries(HELD_FOR_MAC).filter(([, c]) => 'family' in c && c.family === family).map(([k]) => k))
}

/** A forwarded task write ran here and was answered 2xx: the follower copies get it now. */
export function noteForwardedTaskWrite(method: string, rel: string, status: number): void {
  if (status < 200 || status >= 300 || !isTaskCopyWrite(method, rel)) return
  void import('../../core/replication/task-replica.js').then((m) => m.taskReplicaRoundNow()).catch(() => {})
}

/**
 * A phone's read or answer of one approval this box made itself (a led ask, core/approvals/led-asks.ts):
 * its owner answers it whoever leads, the Mac holds no such ask. Keyed on the id's owner alone;
 * the companion applies it only to an ask it serves (proxy.ts servesLedAsk: the switch on, or the
 * ask still in its store), so a box without them forwards as before. `rel` is the path under
 * /api/v1, as it came (an id is case-sensitive). The id, or null when the call is not one.
 */
export function ownAskIdOf(method: string, rel: string): string | null {
  const m = /^\/approvals\/([^/]+)(\/answer)?$/i.exec(rel)
  if (!m) return null
  const verb = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase()
  if (verb !== (m[2] ? 'POST' : 'GET')) return null
  let id: string
  try { id = decodeURIComponent(m[1]!) } catch { return null }
  return ownerOfApprovalId(id) === 'companion' ? id : null
}

/**
 * A person's answer to an ask of the Mac's own (`/approvals/:id/answer`), with its id, or null. The one
 * write that may be taken here after it went out unanswered (proxy.ts): the Mac's store keeps one
 * answer per ask, so the one kept here for it is that same answer again, never a second one.
 */
export function macAskAnswerOf(method: string, rel: string): string | null {
  const m = method.toUpperCase() === 'POST' ? /^\/approvals\/([^/]+)\/answer$/i.exec(rel) : null
  if (!m) return null
  try {
    const id = decodeURIComponent(m[1]!)
    return ownerOfApprovalId(id) === 'mac' ? id : null
  } catch { return null }
}

/**
 * A voice cut (routes/voice-v1.ts, `POST /sessions/:id/voice/cut`), with its session, or null. The
 * Mac answers it like any route not listed above, and the companion notes it too before it carries
 * it (proxy.ts): the hint it becomes is added by the box that prepares the session's next message,
 * and that is not always the Mac (a phone's send is relayed and prepared there, the console's
 * `session:send` here is prepared here). `rel` is the path under /api/v1, as it came.
 */
export function voiceCutCallOf(method: string, rel: string): { sessionId: string } | null {
  if (method.toUpperCase() !== 'POST') return null
  const m = /^\/sessions\/([^/]+)\/voice\/cut$/i.exec(rel)
  if (!m) return null
  let sessionId: string
  try { sessionId = decodeURIComponent(m[1]!) } catch { return null }
  return /^[A-Za-z0-9_-]+$/.test(sessionId) ? { sessionId } : null
}

/**
 * A call about what is being said aloud right now (`voice/cut`, `voice/aside`, and the `stt/warmup` of a take that
 * began): late, it helps nobody, and carried to a Mac that just fell asleep it would wait out the whole write
 * (proxy.ts), so the Mac is asked first whether it answers.
 */
export function isSpokenNowCall(method: string, rel: string): boolean {
  return method.toUpperCase() === 'POST' && /^\/(sessions\/[^/]+\/voice\/(cut|aside)|stt\/warmup)$/i.test(rel)
}

/**
 * The session a call is about: `/sessions/:id` and everything under it, or a row's whole text
 * (`/activity/detail?ref=`, whose ref names its session; `refSession` reads it). A session this box
 * runs itself is answered here (proxy.ts ownSession): the Mac holds no such session and answers 404.
 * `rel` is the path under /api/v1, as it came. A list under /sessions (`recent`, `summaries`) reads as
 * an id no session has.
 */
export function sessionCallOf(rel: string, ref?: unknown, refSession?: (ref: string) => string | null): string | null {
  if (/^\/activity\/detail$/i.test(rel)) return typeof ref === 'string' ? refSession?.(ref) ?? null : null
  const m = /^\/sessions\/([^/]+)(\/|$)/i.exec(rel)
  if (!m) return null
  try {
    const id = decodeURIComponent(m[1]!)
    return /^[A-Za-z0-9_-]+$/.test(id) ? id : null
  } catch { return null }
}

/** Why the companion answers this call itself, or null when the Mac should. `rel` is the path under /api/v1. */
export function companionAnswers(method: string, rel: string): CompanionReason | null {
  // Express answers a HEAD with the GET handler, so a GET route kept here keeps its HEAD.
  const m = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase()
  rel = ruleKey(rel)
  for (const r of COMPANION_ROUTES) {
    if (r.methods && !r.methods.includes(m)) continue
    if (!r.re.test(rel)) continue
    if (r.unless && r.unless.test(rel)) continue
    return r.why
  }
  return null
}

/**
 * A phone read the companion keeps for itself that reads one of its copies: the chat
 * list and a chat's messages. With that kind turned off for the box (Settings), the call
 * is the Mac's while it answers; the Mac takes it only when its own choice for the box
 * says the kind is off (target.ts). Returns the kind and its choice key, or null.
 */
const PHONE_COPY_READS: ReadonlyArray<{ re: RegExp; kind: string; choice: string }> = [
  { re: /^\/conversations$/, kind: 'conversations', choice: 'conversations' },
  { re: /^\/conversations\/[^/]+\/messages$/, kind: 'conversation-bodies', choice: 'conversation_bodies' },
]

export function phoneCopyReadOf(method: string, rel: string): { kind: string; choice: string } | null {
  const m = method.toUpperCase()
  if (m !== 'GET' && m !== 'HEAD') return null
  const key = ruleKey(rel)
  const hit = PHONE_COPY_READS.find((r) => r.re.test(key))
  return hit ? { kind: hit.kind, choice: hit.choice } : null
}

const V1_PREFIX = '/api/v1'

function hasDotSegment(pathname: string): boolean {
  let p = pathname
  for (let depth = 0; depth < 4; depth++) {
    if (p.replace(/\\/g, '/').split('/').some((s) => s === '.' || s === '..')) return true
    let decoded: string
    try { decoded = decodeURIComponent(p) } catch { return true }
    if (decoded === p) return false
    p = decoded
  }
  return true
}

/**
 * The path and query of a forwarded call, checked: under /api/v1, no dot
 * segments (also encoded), no doubled slash, no backslash, NUL, fragment or line
 * break. Returns the path under /api/v1 and the query, or null.
 */
export function parseForwardUrl(url: unknown): { rel: string; pathname: string; search: string } | null {
  if (typeof url !== 'string' || url.length === 0 || url.length > 4096) return null
  if (/[\0#\\\r\n]/.test(url)) return null
  const q = url.indexOf('?')
  const pathname = q === -1 ? url : url.slice(0, q)
  const search = q === -1 ? '' : url.slice(q)
  if (!pathname.startsWith(`${V1_PREFIX}/`) || pathname.includes('//') || hasDotSegment(pathname)) return null
  return { rel: pathname.slice(V1_PREFIX.length), pathname, search }
}

/**
 * A call no replica can answer: a task's Threads are kept on the leader alone, with no copy
 * (org-threads-v1.ts). The forward waits out a short drop of the bridge for these (proxy.ts).
 */
export function onlyLeaderAnswers(url: string): boolean {
  const u = parseForwardUrl(url)
  return !!u && /^\/tasks\/[^/]+\/threads(\/|$)/.test(ruleKey(u.rel))
}

/**
 * The web console's task-store writes (web/src/api/tasks.ts, focus.ts) that the companion
 * forwards while the Mac answers, so the Mac is their one writer (replica plan WP13):
 * create, update, delete, complete or reopen, phase, reorder, and the focus moves. Exact
 * method and full path, never a prefix. Everything else under /api/tasks and /api/focus
 * (a parse, telemetry, plugin fields and sync, folders, a merge, custom tiers) is not on
 * the list: the Mac's door refuses it and the companion keeps its own path, as before. A
 * route added there later is refused until it is listed here on purpose
 * (tests/web/routes/v1-forward-console-writes.test.ts walks both routers).
 */
export const CONSOLE_TASK_WRITES: ReadonlyArray<{ method: string; route: string }> = [
  { method: 'POST', route: '/api/tasks' },
  { method: 'PATCH', route: '/api/tasks/reorder' },
  { method: 'POST', route: '/api/tasks/batch/phase' },
  { method: 'PATCH', route: '/api/tasks/:id' },
  { method: 'DELETE', route: '/api/tasks/:id' },
  { method: 'POST', route: '/api/tasks/:id/complete' },
  { method: 'POST', route: '/api/tasks/:id/toggle-complete' },
  { method: 'POST', route: '/api/tasks/:id/notes' },
  { method: 'PUT', route: '/api/tasks/:id/note' },
  { method: 'PUT', route: '/api/tasks/:id/description' },
  { method: 'PUT', route: '/api/tasks/:id/summary' },
  { method: 'PUT', route: '/api/tasks/:id/depends-on' },
  { method: 'POST', route: '/api/focus/batch' },
  { method: 'POST', route: '/api/focus/tasks/:id' },
  { method: 'DELETE', route: '/api/focus/tasks/:id' },
  { method: 'PUT', route: '/api/focus/reorder' },
  { method: 'PUT', route: '/api/focus/tasks/:id/tier' },
]

const CONSOLE_WRITE_RES = CONSOLE_TASK_WRITES.map((w) => ({
  method: w.method,
  re: new RegExp(`^${w.route.split('/').map((s) => (s === ':id' ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}$`),
}))

/**
 * A console task write (CONSOLE_TASK_WRITES) as a forwarded call, or null. The same
 * checks as parseForwardUrl, and no query string: none of these writes takes one, and
 * a delete's `?force=true` stops the task's sessions, which stays the Mac's own call.
 * `rel` is the path under /api, the shape isTaskCopyWrite reads.
 */
export function parseConsoleTaskWrite(method: unknown, url: unknown): { rel: string; pathname: string; search: '' } | null {
  if (typeof method !== 'string' || typeof url !== 'string' || url.length === 0 || url.length > 4096) return null
  if (/[\0#\\\r\n?]/.test(url) || url.includes('//') || hasDotSegment(url)) return null
  const m = method.toUpperCase()
  if (!CONSOLE_WRITE_RES.some((w) => w.method === m && w.re.test(url))) return null
  return { rel: url.slice('/api'.length), pathname: url, search: '' }
}

/**
 * The console's calls the companion carries to the Mac while it answers, when its copy does
 * not hold what they read or write: notes, memory or skills turned off for the companion, a
 * folder or a note left out of its copy (core/companion-forward.ts;
 * docs/plan/walnut-companion-unified-replica.md, 4f). These paths only, the reads by GET or
 * HEAD and the writes by their exact method; a copy that keeps everything never sends one.
 */
const CONSOLE_COPY_READS: ReadonlyArray<{ re: RegExp; kind?: string }> = [
  { re: /^\/api\/notes-v2\/?$/ },
  { re: /^\/api\/notes-v2\/(list|tags|search)$/ },
  { re: /^\/api\/notes-v2\/(content|backlinks|links)\/.+$/ },
  { re: /^\/api\/notes-v2\/tags\/[^/]+\/notes$/ },
  { re: /^\/api\/notes\/global$/ },
  { re: /^\/api\/memory(\/.*)?$/ },
  { re: /^\/api\/skills(\/.*)?$/ },
  // The console's search, when this box's copy leaves notes, memory or skills out (search-kept.ts).
  { re: /^\/api\/search$/ },
  // The console's reads of a copy kind (kinds/*.ts): carried while that kind is off for the box.
  { re: /^\/api\/ui-prefs$/, kind: 'prefs' },
  { re: /^\/api\/favorites(\/.*)?$/, kind: 'prefs' },
  { re: /^\/api\/stt\/vocab$/, kind: 'stt-vocab' },
  { re: /^\/api\/agents\/[^/]+\/conversations$/, kind: 'conversations' },
  { re: /^\/api\/sessions\/ask-walnut-launch$/, kind: 'personas' },
  { re: /^\/api\/chat\/history$/, kind: 'conversation-bodies' },
  { re: /^\/api\/sessions\/host-model-catalogs$/, kind: 'model-catalogs' },
  // The main Walnut on Settings > Remote Hosts (routes/leader-hosts.ts): the leader's own facts, read as a caller off
  // it; away, the box answers from the standby watch's notes at its witness.
  { re: /^\/api\/leader-hosts$/ },
]

/** The copy kind a console read reads (CONSOLE_COPY_READS), or null: what the companion's forward checks is off. */
export function consoleReadKindOf(pathname: string): string | null {
  for (const r of CONSOLE_COPY_READS) if (r.kind && r.re.test(pathname)) return r.kind
  return null
}
const CONSOLE_COPY_WRITES: ReadonlyArray<{ methods: readonly string[]; re: RegExp }> = [
  { methods: ['PUT', 'DELETE'], re: /^\/api\/notes-v2\/content\/.+$/ },
  { methods: ['POST'], re: /^\/api\/notes-v2\/(move|tags\/rename)$/ },
  { methods: ['PUT'], re: /^\/api\/notes\/global$/ },
  // Every memory write route (routes/memory.ts; a ratchet walks it): MEMORY.md and USER.md
  // (their saves go here only with memory off for the box: kept, the box journals them for
  // the Mac, companion-copy-routes.ts) and the daily log compaction.
  { methods: ['PUT'], re: /^\/api\/memory\/(global|user)$/ },
  { methods: ['POST'], re: /^\/api\/memory\/daily-log\/compact$/ },
  // A skill is changed on the Mac: the box's copy holds it as one document.
  { methods: ['POST'], re: /^\/api\/skills\/?$/ },
  { methods: ['PUT', 'PATCH', 'DELETE'], re: /^\/api\/skills\/[^/]+$/ },
]

/**
 * A console copy call (CONSOLE_COPY_READS, CONSOLE_COPY_WRITES) as a forwarded call, or
 * null: the checks of parseForwardUrl; a read may carry a query (a search's words), a write
 * none. `rel` is the path under /api.
 */
export function parseConsoleCopyCall(method: unknown, url: unknown): { rel: string; pathname: string; search: string } | null {
  if (typeof method !== 'string' || typeof url !== 'string' || url.length === 0 || url.length > 4096) return null
  const m = method.toUpperCase()
  if (/[\0#\\\r\n]/.test(url)) return null
  const q = url.indexOf('?')
  const pathname = q === -1 ? url : url.slice(0, q)
  const search = q === -1 ? '' : url.slice(q)
  if (pathname.includes('//') || hasDotSegment(pathname)) return null
  const read = m === 'GET' || m === 'HEAD'
  if (read ? !CONSOLE_COPY_READS.some((r) => r.re.test(pathname)) : search !== '' || !CONSOLE_COPY_WRITES.some((w) => w.methods.includes(m) && w.re.test(pathname))) return null
  return { rel: pathname.slice('/api'.length), pathname, search }
}

/**
 * The request headers that cross: what a route reads to understand the body and the cache,
 * a test window's marker (core/test-run.ts), so what a test run writes through the
 * companion is a test object on the Mac too, never the user's (2026-10-31: prefs), and an op's
 * own-call marker (ops/executor.ts OP_CALL_HEADER), so the Mac's real-use numbers count it under
 * its tool, never as a route's request, and a browser under automation's mark (forwardRequestHeaders).
 * None grants anything.
 */
const REQUEST_HEADERS = new Set([
  'accept', 'accept-language', 'content-type',
  'if-match', 'if-none-match', 'if-modified-since', 'if-unmodified-since',
  'x-walnut-test-run', 'x-walnut-op-call',
  // Which program asked and for which op and task, for the Mac's request log (lib/caller-name.ts): labels only.
  'x-walnut-caller', 'x-walnut-caller-op', 'x-walnut-caller-task',
])

/**
 * The response headers that come back. Never the framing (content-length,
 * transfer-encoding, content-encoding: the reply is re-sent whole and the
 * companion compresses it itself), never a cookie.
 */
const RESPONSE_HEADERS = new Set([
  'cache-control', 'content-disposition', 'content-language', 'content-type',
  'etag', 'expires', 'last-modified', 'location', 'retry-after', 'vary',
])

function pick(input: unknown, keep: (name: string) => boolean): Record<string, string> {
  const out: Record<string, string> = {}
  if (!input || typeof input !== 'object') return out
  for (const [rawName, rawValue] of Object.entries(input as Record<string, unknown>)) {
    const name = rawName.toLowerCase()
    if (!keep(name)) continue
    const value = Array.isArray(rawValue) ? rawValue.join(', ') : rawValue
    if (typeof value !== 'string' || value.length > 4096 || /[\r\n\0]/.test(value)) continue
    out[name] = value
  }
  return out
}

/**
 * How the phone takes an answer packed. It crosses on a stream only, whose answer is passed on as the bytes it
 * is, its `content-encoding` with it: a server.http frame carries the body as text, so nothing on it is packed.
 * Each side sends it only when it knows it, so an older Mac or companion talks plain, as before.
 */
export function acceptEncodingOf(headers: IncomingHttpHeaders): Record<string, string> {
  return pick(headers, (n) => n === 'accept-encoding')
}
export function contentEncodingOf(headers: IncomingHttpHeaders): Record<string, string> {
  return pick(headers, (n) => n === 'content-encoding')
}

/**
 * What says a caller is not the person: the session it names, a session its host could not prove, a
 * script's mark. A forwarded call with none of them reads as the person on the Mac
 * (routes/person-caller.ts), so dropping them silently made a session's call through the companion his.
 */
const NOT_THE_PERSON = ['x-walnut-caller-sid', CALLER_UNPROVEN_HEADER, CALLER_KIND_HEADER]

/**
 * Only the content and cache headers and the test-run marker: never a credential, a cookie, or a Walnut
 * header that grants anything; a caller's name crosses as a label for the log. A caller that says it is
 * not the person crosses as an automation, never by its session id: nothing checked that id on the way,
 * and many a route gives a named session its task's own rights (the host commands its task was granted).
 */
export function forwardRequestHeaders(input: unknown): Record<string, string> {
  const out = pick(input, (n) => REQUEST_HEADERS.has(n))
  if (Object.keys(pick(input, (n) => NOT_THE_PERSON.includes(n))).length) out[CALLER_KIND_HEADER] = 'automation'
  // A browser under automation stays one on the Mac (core/sessions/automated-client.ts): its mark
  // crosses, and a headless browser's agent string, which does not, is named by it. It only lowers.
  const kind = input && typeof input === 'object' ? automatedClientOf(input as Record<string, string | string[] | undefined>) : undefined
  if (kind) out[AUTOMATED_CLIENT_HEADER] = kind
  // The app the phone's request came from crosses too (its user agent does not): a send says it (core/sessions/sent-from.ts).
  const client = input && typeof input === 'object' ? sendClientOf(input as Record<string, string | string[] | undefined>) : undefined
  if (client) out[SEND_CLIENT_HEADER] = client
  // Any other name the request gave (an app extension's agent string, a browser's metadata) crosses as
  // its caller name, for the Mac's request log only (middleware/caller-log-fields.ts).
  const named = !client && !out[CALLER_HEADER] && input && typeof input === 'object' ? callerNameOf(input as IncomingHttpHeaders, false) : undefined
  if (named) out[CALLER_HEADER] = named.caller
  if (named?.task) out[CALLER_TASK_HEADER] = named.task
  return out
}

/** The content and cache headers of the Mac's reply, and the server-written x-walnut-* ones. */
export function forwardResponseHeaders(input: unknown): Record<string, string> {
  return pick(input, (n) => RESPONSE_HEADERS.has(n) || (n.startsWith('x-walnut-') && n !== 'x-walnut-origin'))
}
