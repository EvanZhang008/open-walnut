/**
 * A real turn end, walked the way the tests of a reply's card lines need it
 * (tests/e2e/reply-card-real-flow.test.ts, tests/e2e/reply-card-one-decision.test.ts): nothing is
 * called by hand. He types through the phone's send route, the line leaves the queue as when a CLI
 * takes and answers it, the turn ends with the event the runner emits (its data, its destinations),
 * and the status question is the one the turn-complete hook arms, five seconds later, asked of a
 * session that records what it is asked and answers what the test set.
 *
 * One flow per test file (a file's modules are its own). The file mocks constants.js and the daemon
 * file reader itself, before it imports this.
 */
import type { BoxWire } from '../../src/core/org/box-ref.js'
import { expect, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { runnerStandIn } from './runner-stand-in.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { settledEndAt } from '../../src/core/sessions/turn-ends.js'
import { markProcessing, removeProcessed, type QueuedMessage } from '../../src/core/session-message-queue.js'
import { awaitAnswer, awaitLine, takeAnswering, takeLine } from '../../src/providers/line-consumption.js'
import { noteLinesTaken } from '../../src/providers/lines-taken-since.js'
import { parseHinted } from '../../src/core/hints/hint-format.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { readMsFor } from '../../src/core/org/thread-view.js'
import { settleStatusQuestion, STATUS_SETTLE_MS, _setStatusSettleForTesting } from '../../src/core/sessions/status-question.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import type { StatusReport } from '../../src/core/user-status.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import '../../src/ops/index.js'

/** Each status question the session was asked: its words, when, and the task's threads and stored report as they were at that moment. */
export interface Asked { prompt: string; at: number; threads: OrgThread[]; report?: StatusReport }

/** The flow's server, task and session, and what the session answers the status question with. */
export const flow = {
  base: '',
  taskId: '',
  sid: '',
  asked: [] as Asked[],
  /** The session's answer to the next status questions: its lines, or what it answers to the question's own words. */
  statusAnswer: 'FOR_USER_STATE: working\nFOR_USER_NOW: Planning the garden.' as string | ((prompt: string) => string),
}

/**
 * For startFlow's `settleMs`: a turn's end waited out one second before its status question. In use it is STATUS_SETTLE_MS, for a
 * turn the CLI starts by itself, and that is the default here: some files tell two turns apart by it. A file of many turns that
 * does not may take this (thread-answered-in-chat.test.ts took ten minutes, 2026-12-27, and its CI leg was cancelled).
 */
export const SHORT_SETTLE_MS = 1_000
let flowSettleMs = STATUS_SETTLE_MS
/** The settle time from now on, for a file only some of whose cases may take SHORT_SETTLE_MS. */
export function settleAfter(ms: number = STATUS_SETTLE_MS): void {
  flowSettleMs = ms
  _setStatusSettleForTesting(ms)
}

/** The questions questionAfter gave to a test already. */
const handedOut = new WeakSet<Asked>()
let turnGen = 0
let seq = 0

/** A server, a task he turned Threads on for, and its session, which records each status question. */
/** `task`: the chat's task made on the started server (its base URL), as the walk needs it (a project's lead, a task below it); a plain task of the project by default. */
export async function startFlow(opts: { sid: string; title: string; project: string; task?: (base: string) => Promise<string>; settleMs?: number }): Promise<void> {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  settleAfter(opts.settleMs)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  flow.sid = opts.sid
  flow.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  flow.taskId = opts.task ? await opts.task(flow.base) : (await addTask({ title: opts.title, project: opts.project })).task.id
  await createSessionRecord(flow.sid, flow.taskId, opts.project, WALNUT_HOME)
  await updateSessionRecord(flow.sid, { process_status: 'idle' })
  await updateTaskRaw(flow.taskId, { phase: 'IN_PROGRESS', session_id: flow.sid }, { source: 'test' })
  // He turns Threads on for the task, as its menu does.
  const on = await fetch(`${flow.base}/api/tasks/${flow.taskId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threads_on: true }) })
  expect(on.status).toBe(200)
  const fake = runnerStandIn(flow.sid, async (prompt: string) => {
    const report = (await getTask(flow.taskId).catch(() => null))?.status_report
    flow.asked.push({ prompt, at: Date.now(), threads: structuredClone((await readThreads(flow.taskId)).threads), ...(report ? { report: structuredClone(report) } : {}) })
    return typeof flow.statusAnswer === 'function' ? flow.statusAnswer(prompt) : flow.statusAnswer
  })
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(flow.sid, fake)
}

/**
 * The leader restarts on the same data: its server stops, `forget` drops what only its memory held
 * (as a new process starts with none; it may write what changed on disk while the server was down),
 * and a new server starts on the same home and session.
 */
export async function restartFlow(forget: () => void | Promise<void>): Promise<void> {
  await settleStatusQuestion(flow.sid, 10_000)
  const fake = (sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.get(flow.sid)
  await stopServer()
  await forget()
  const server = await startServer({ port: 0, dev: true })
  flow.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  if (fake) (sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(flow.sid, fake)
}

/** A host's turn ends while the leader is not there to hear it: only its transcript holds `rows` and the reply. Answers its runner turn and when it ended. */
export async function hostTurnWrites(rows: QueuedMessage[], reply: string): Promise<{ gen: number; at: number }> {
  await writeChat([...rows.map((r) => ({ type: 'user' as const, text: r.message })), { type: 'assistant' as const, text: reply }])
  turnGen += 1
  return { gen: turnGen, at: Date.now() }
}

/** The leader's channel says a host's turn end it missed, read back late with its own time. */
export function hostSaysLate(reply: string, end: { gen: number; at: number }): void {
  bus.emit(EventNames.SESSION_RESULT, { sessionId: flow.sid, taskId: flow.taskId, turnGen: end.gen, result: reply, isError: false, totalCost: 0.01 * end.gen, costDelta: 0.01, duration: 1200 }, ['main-ai', 'session-runner'], { source: 'host-channel', late: true, timestamp: end.at })
}

export async function stopFlow(): Promise<void> {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await settleStatusQuestion(flow.sid, 10_000)
  _setStatusSettleForTesting()
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.delete(flow.sid)
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}

/** The experiment, with the reminder switch as the test wants it (on: what production runs with the tag). */
export async function setTag(on: boolean, more: Record<string, boolean> = {}): Promise<void> {
  const put = await fetch(`${flow.base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_reply_tag: on, ...more } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { }, { timeout: 5000 })
}

/** He types in the task's chat (the phone's send route). The message waits in the session's queue. */
export async function say(text: string, threadId?: string, box: BoxWire = {}): Promise<void> {
  const res = await fetch(`${flow.base}/api/v1/sessions/${flow.sid}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, ...(threadId ? { threadId } : {}), ...box }) })
  expect(res.status, await res.clone().text()).toBe(202)
}

/** Each line the runner wrote into the CLI, by its rows' ids: the line's uuid in the runner's registry. */
const lineOfRow = new Map<string, string>()

/**
 * The runner writes what waits into the CLI (one line of every waiting row), a CLI that reports its
 * queue (`lineTracked`, as a current Claude Code): the rows it now holds, as it read them. The line
 * is registered as written and not taken yet, as the runner's own registry has it
 * (providers/line-consumption.ts awaitLine), until the CLI takes it (cliStarts) or answers it
 * (cliAnswers): a line written while a turn runs is unread by that turn (org/reply-queued.ts queuedLines).
 */
export async function cliTakes(): Promise<QueuedMessage[]> {
  const rows = await markProcessing(flow.sid, undefined, { tracked: true })
  expect(rows.length).toBeGreaterThan(0)
  const uuid = `line-${rows[0]!.id}`
  awaitLine(flow.sid, uuid, rows)
  for (const r of rows) lineOfRow.set(r.id, uuid)
  return rows
}

/**
 * The CLI takes the lines and answers them at once: they leave the queue before the turn's Stop hook
 * and its ops run, as the runner settles a line on its answer (claude-code-session.ts
 * awaitLineAnswer). For a flow that checks the reply's Stop hook or an op of the turn while his
 * lines are not under test: a line still held then is unread (org/reply-queued.ts fenceTurn).
 */
export async function cliTakesAndAnswers(): Promise<QueuedMessage[]> {
  const rows = await cliTakes()
  await cliAnswers(rows)
  return rows
}

/**
 * The CLI took the line carrying `rows` (its `started`): off the runner's list of lines written and
 * not taken yet, the rows still in the queue until its answer settles them (cliAnswers).
 */
export function cliStarts(rows: QueuedMessage[]): void {
  for (const uuid of new Set(rows.map((r) => lineOfRow.get(r.id)).filter((u): u is string => !!u))) {
    const line = takeLine(flow.sid, uuid)
    noteLinesTaken(flow.sid, line)
    // Its answer is pending: the runner's word that the CLI took it (line-consumption.ts takenRowIds).
    if (line.length) awaitAnswer(flow.sid, uuid, line, null, 0)
  }
}

/**
 * The turn that took `rows` ends before their removal is done (the CLI answered, its rows leave the
 * queue a moment after its words): its transcript holds the reply, the result is said, and only
 * then do the rows leave. Answers when it ended.
 */
export async function turnEndsBeforeRowsLeave(rows: QueuedMessage[], reply: string): Promise<number> {
  cliStarts(rows)
  const at = await turnEndsOn(rows.map((r) => r.message), reply)
  return at
}

/** The words of the `threads` hint on a line the CLI read. */
export const hintOf = (row: QueuedMessage): string => parseHinted(row.message).hints.find((h) => h.kind === 'threads')?.text ?? ''
/**
 * The thread a hint files his message under: the first id it names, before any "Closed since:" list. A
 * message held as chat is filed under none, whatever other ids its hint names (a decision that waits on
 * him, a thread closed since: thread-capture.ts).
 */
const homeNamed = (hint: string): string | undefined => {
  if (/ is chat until a thread takes it\./.test(hint)) return undefined
  return /th-[0-9a-f]{6,32}/.exec(hint.replace(/ Closed since: [^.]*\./, ''))?.[0]
}

/**
 * The thread his message went to: the one its hint files it under. A message held as chat names none
 * (thread-capture.ts: no id is offered beside his chat); its thread is read from the store by
 * `filedUnderNow`.
 */
export const filedUnder = (row: QueuedMessage): string => {
  const m = homeNamed(hintOf(row))
  if (!m) throw new Error(`no thread named in (a message held as chat: use filedUnderNow):\n${row.message}`)
  return m
}

/** The fewest characters a message's words may be matched by containment alone (filedUnderNow's fallback). */
const CONTAINED_MIN = 12

/**
 * The thread his message went to, for any message: the one its hint names, else the one open thread
 * of the flow's node (or `taskId`) whose messages hold his words (his chat held while the turn runs
 * names no id). Exactly one: two open threads holding the same words fail the test, never one picked
 * (review 2026-12-20 C15); held chat is looked for on held threads first. Matched whole first; by
 * containment only for words of CONTAINED_MIN or more.
 */
export async function filedUnderNow(row: QueuedMessage, taskId: string = flow.taskId): Promise<string> {
  const named = homeNamed(hintOf(row))
  if (named) return named
  // His own words: Walnut's notices on the same line (a <walnut-message> quotes his earlier words) are not his.
  const words = parseHinted(row.message).text.replace(/<walnut-message\b[\s\S]*?<\/walnut-message>/g, '').trim()
  if (!words) throw new Error(`no words of his in:\n${row.message}`)
  const open = (await readThreads(taskId)).threads.filter((t) => !t.closed && !t.mergedInto && !t.movedTo)
  // A message held as chat lies on a held thread: one of his earlier messages with the same words (a card
  // now) is not it. Only when none is held are the cards read.
  const heldOnes = open.filter((t) => t.chatOnly)
  const threads = heldOnes.some((t) => t.messages.some((m) => m.text.trim() === words)) ? heldOnes : open
  const one = (holders: typeof threads, how: string): string | undefined => {
    if (holders.length > 1) throw new Error(`his words are on ${holders.length} open threads (${how}: ${holders.map((t) => t.id).join(', ')}):\n${row.message}`)
    return holders[0]?.id
  }
  const whole = one(threads.filter((t) => t.messages.some((m) => m.text.trim() === words)), 'whole')
  if (whole) return whole
  const contains = (a: string, b: string) => b.length >= CONTAINED_MIN && a.includes(b)
  const held = one(threads.filter((t) => t.messages.some((m) => contains(words, m.text.trim()) || contains(m.text, words))), 'contained')
  if (!held) throw new Error(`no thread holds his words:\n${row.message}`)
  return held
}

/**
 * The card his message is on, as a session makes it now (only the agent files his messages, 2026-12-19):
 * the thread its hint names, or, for his chat held while the turn runs, the held thread opened by
 * thread_create from chat as the session would (its id stays). With request numbers on it takes that
 * message alone ("#n"); else every message of his still held this turn. Its title is his words, cut.
 */
export async function cardOf(row: QueuedMessage, on: { base: string; taskId: string; sid: string } = flow): Promise<string> {
  const named = homeNamed(hintOf(row))
  if (named) return named
  // A session opens his message only once its CLI read the line (takenByOpen); a line already taken stays as it is.
  if (on === flow) cliStarts([row])
  const held = await filedUnderNow(row, on.taskId)
  const t = (await readThreads(on.taskId)).threads.find((x) => x.id === held)!
  if (!t.chatOnly) return held
  const req = t.messages[0]?.req
  const words = parseHinted(row.message).text.replace(/<walnut-message\b[\s\S]*?<\/walnut-message>/g, '').trim()
  const title = words.length > 40 ? `${words.slice(0, 39)}\u2026` : words
  const res = await fetch(`${on.base}/api/v1/tasks/${on.taskId}/threads/open`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': on.sid },
    body: JSON.stringify({ from: 'chat', title, tldr: `${title}: not answered yet.`, description: `His message: ${title}`, ...(req !== undefined ? { messages: [`#${req}`] } : {}) }),
  })
  const body = await res.text()
  expect(res.status, body).toBe(201)
  return (JSON.parse(body) as { thread: { id: string } }).thread.id
}

/** The cards several messages of his are on, in their order (cardOf, one open after the other). */
export async function cardsOf(rows: readonly QueuedMessage[]): Promise<string[]> {
  const ids: string[] = []
  for (const r of rows) ids.push(await cardOf(r))
  return ids
}

/**
 * The flow's session joins thread `from` into `into` during its turn, by the call (thread_update
 * merge_into): a card line's merge= merges nothing (thread-agent-files-switch.ts mergeLineRefused).
 */
export async function mergesThread(from: string, into: string, on: { base: string; taskId: string; sid: string } = flow): Promise<void> {
  const res = await fetch(`${on.base}/api/v1/tasks/${on.taskId}/threads/${from}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': on.sid },
    body: JSON.stringify({ merge_into: into, left_open: 'none' }),
  })
  expect(res.status, await res.clone().text()).toBe(200)
}

/**
 * The flow's session opens a thread for his chat of this turn, as a session does: thread_create
 * {from: "chat"} (src/core/org/thread-explicit-open.ts), with a separate reason so it opens even beside
 * open threads. His held chat names no id a line could write (a status answer's line naming it is
 * dropped: src/core/sessions/status-threads.ts notOnHeldChat; a reply's own line still writes it). Call it once the CLI took his line (cliStarts or
 * cliTakesAndAnswers): a line still waiting is not his message of this turn, and the open makes a thread of
 * its own beside it. `on`: another server, task and session than the
 * flow's (`base`: the server root). Answers the opened thread's id.
 */
export async function opensHisChat(title: string, more: { tldr?: string; description?: string; separate_reason?: string } = {}, on: { base: string; taskId: string; sid: string } = flow): Promise<string> {
  const res = await fetch(`${on.base}/api/v1/tasks/${on.taskId}/threads/open`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': on.sid },
    body: JSON.stringify({
      from: 'chat', title, tldr: more.tldr ?? `${title}: not answered yet.`, description: more.description ?? `His question about ${title.toLowerCase()}.`,
      separate_reason: more.separate_reason ?? 'A matter of its own, none of the open ones.',
    }),
  })
  const body = await res.text()
  expect(res.status, body).toBe(201)
  return (JSON.parse(body) as { thread: { id: string } }).thread.id
}

/** The chat as its CLI writes it: his lines as they reached the model, then the answer (`error`: Claude Code's own error reply, as its transcript marks it). */
async function writeChat(rows: Array<{ type: 'user' | 'assistant'; text: string; error?: true; tool?: true; meta?: true }>): Promise<void> {
  const lines = rows.map((r) => {
    seq += 1
    return {
      type: r.type, uuid: `${flow.sid.slice(0, 8)}-0000-4000-8000-${String(seq).padStart(12, '0')}`, timestamp: new Date(Date.now() + seq).toISOString(),
      ...(r.error ? { isApiErrorMessage: true } : {}),
      // A line the CLI injected (a Stop hook's reason) is written as Claude Code writes it: isMeta, its text a string.
      ...(r.meta ? { isMeta: true } : {}),
      message: r.type === 'user' ? { role: 'user', content: r.meta ? r.text : [{ type: 'text', text: r.text }] }
        : { id: `msg-${seq}`, role: 'assistant', ...(r.error ? { model: '<synthetic>' } : {}),
          content: r.tool ? [{ type: 'tool_use', id: `toolu_${seq}`, name: 'Bash', input: { command: r.text } }] : [{ type: 'text', text: r.text }] },
    }
  })
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME))
  await fs.mkdir(dir, { recursive: true })
  await fs.appendFile(path.join(dir, `${flow.sid}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

/** The CLI starts answering the lines it holds: the runner settles them, and they leave the queue (before the Stop hook runs). */
export async function cliAnswers(rows: QueuedMessage[]): Promise<void> {
  for (const r of rows) {
    const uuid = lineOfRow.get(r.id)
    if (uuid) { noteLinesTaken(flow.sid, takeLine(flow.sid, uuid)); takeAnswering(flow.sid, uuid); lineOfRow.delete(r.id) }
  }
  await removeProcessed(flow.sid, rows.map((r) => r.id))
}

/**
 * The turn ends as a real one does: the CLI answered the lines it held, so they leave the queue
 * (the runner settles them before the result), its transcript holds the reply, and the runner emits
 * the result with the turn's last words. Answers when it ended.
 */
export async function turnEnds(rows: QueuedMessage[], reply: string): Promise<number> {
  return turnEndsOn(rows.map((r) => r.message), reply, () => cliAnswers(rows))
}

/**
 * A turn no message of his started ends: a teammate's notice woke the node (`notice`, a Walnut
 * envelope as it reaches the model), and the turn ends on `reply`. Answers when it ended.
 */
export async function noticeTurnEnds(notice: string, reply: string): Promise<number> {
  return turnEndsOn([notice], reply)
}

/**
 * A turn the CLI started itself (a background task's notification woke it) ends with no result event,
 * as production saw it on 2026-12-03 (src/providers/claude-code-session.ts, the task-notification
 * result branch): the reply streams, the session goes idle, and the end reaches the hooks as a
 * settle. `as`: 'snapshot', the settle a snapshot makes when it sees the idle (no text of its own,
 * the streamed messages only); 'followup', the settle the runner says with the follow-up's result
 * text (a host's session whose streamed messages never reached this leader: `streamed` false).
 * `withheld`: the runner still held work open when the follow-up ended (a helper still ran): its
 * card lines only, the turn's own end comes later (resultEnds). `gen`: the runner's turn the settle
 * names (runnerGen; null: an older host or server that names none). Answers when it ended.
 */
export async function followupTurnEnds(notice: string, reply: string, opts: { as: 'snapshot' | 'followup'; streamed?: boolean; withheld?: true; gen?: number | null }): Promise<number> {
  await writeChat([{ type: 'user', text: notice }, { type: 'assistant', text: reply }])
  if (opts.streamed !== false) bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: flow.sid, taskId: flow.taskId, delta: reply, msgId: `msg-${seq}` }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
  const at = Date.now()
  if (opts.as === 'followup') {
    bus.emit(EventNames.SESSION_TURN_SETTLED, { sessionId: flow.sid, taskId: flow.taskId, source: 'followup-result', result: reply, ...genOf(opts.gen), ...(opts.withheld ? { withheld: true } : {}) }, ['*'], { source: 'session-runner' })
  } else await snapshotSettles({ gen: opts.gen })
  return at
}

/**
 * The runner's turn now running: the generation the next resultEnds carries, which a settle of the
 * same turn names too (ClaudeCodeSession turnGen, derive/session.ts heardBefore).
 */
export const runnerGen = (): number => turnGen + 1
/** The runner's next turn starts with no send here (a wakeup, a cron in the CLI): the turn a settle ended is over. */
export function nextRunnerTurn(): void { turnGen += 1 }
const genOf = (gen: number | null | undefined) => gen === null ? {} : { turnGen: gen ?? runnerGen() }

/**
 * A snapshot sees the session go idle while no live runner said so: a settle with no text of its own
 * (`gen` as followupTurnEnds). As the snapshot that ends a turn writes it (session-snapshot-apply.ts:
 * it says the settle only when it moved the record from running to idle, stamped with its time): the
 * hooks date this end at that idle (turn-ends.ts settledEndAt). A record left idle since an earlier
 * turn, or stopped since, dated the end before his message, and the turn's words were filed under
 * none of his messages (2026-12-14, CI red on tests/e2e/reply-card-turn-end-once.test.ts S2 and MF1;
 * guard: tests/core/sessions/turn-end-announcers-guard.test.ts). Answers when it was heard.
 */
export async function snapshotSettles(opts: { gen?: number | null } = {}): Promise<number> {
  const by = { status_reason: 'snapshot_projection', status_changed_by: 'snapshot' } as const
  await updateSessionRecord(flow.sid, { process_status: 'running', last_status_change: new Date().toISOString(), ...by })
  const idleAt = Date.now()
  await updateSessionRecord(flow.sid, { process_status: 'idle', last_status_change: new Date(idleAt).toISOString(), ...by })
  const at = Date.now()
  // The record dates this end at the idle just written, as the hooks will read it.
  expect(settledEndAt(await getSessionByClaudeId(flow.sid), at)).toBe(idleAt)
  bus.emit(EventNames.SESSION_TURN_SETTLED, { sessionId: flow.sid, taskId: flow.taskId, source: 'daemon-push', v: seq, ...genOf(opts.gen) }, ['*'], { source: 'snapshot:daemon-push' })
  return at
}

/**
 * One message of a turn still running reaches Walnut as the CLI writes it: its transcript holds his
 * lines it answers (`rows`) and the message, and the stream hands the message, with an id of its own,
 * to the turn-end hook's record. resultEnds ends that turn.
 */
export async function streamMessage(reply: string, rows: QueuedMessage[] = []): Promise<void> {
  await writeChat([...rows.map((r) => ({ type: 'user' as const, text: r.message })), { type: 'assistant' as const, text: reply }])
  bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: flow.sid, taskId: flow.taskId, delta: reply, msgId: `msg-${seq}` }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
}

/**
 * The same message reaching Walnut as the CLI streams it: in `pieces`, one delta each under one
 * message id, as the runner forwards them; the transcript holds it whole once it is written.
 */
export async function streamPieces(pieces: readonly string[], rows: QueuedMessage[] = []): Promise<void> {
  await writeChat([...rows.map((r) => ({ type: 'user' as const, text: r.message })), { type: 'assistant' as const, text: pieces.join('') }])
  for (const delta of pieces) bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: flow.sid, taskId: flow.taskId, delta, msgId: `msg-${seq}` }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
}

/**
 * A Stop hook that is not Walnut's sends the turn on (its reason reaches the model as a user line, as
 * Claude Code records it: isMeta, the text a string): in the transcript only, between two messages
 * of the same turn; the turn goes on with its next message (streamMessage) and ends on its result (resultEnds).
 */
export async function stopHookContinues(reason: string): Promise<void> {
  await writeChat([{ type: 'user', text: `Stop hook feedback:\n${reason}`, meta: true }])
}

/** A message of the turn that reached only its transcript (the leader's link to the host was down while it streamed). */
export async function transcriptMessage(reply: string): Promise<void> {
  await writeChat([{ type: 'assistant', text: reply }])
}

/** A tool call of the turn, between its messages: in the transcript only (the stream's text record has none). */
export async function toolCall(command: string): Promise<void> {
  await writeChat([{ type: 'assistant', text: command, tool: true }])
}

/** The turn whose messages streamed (streamMessage) ends on its result, `reply` its last message; `rows` leave the queue first. Answers when it ended. */
export async function resultEnds(rows: QueuedMessage[], reply: string): Promise<number> {
  await cliAnswers(rows)
  turnGen += 1
  const at = Date.now()
  bus.emit(EventNames.SESSION_RESULT, { sessionId: flow.sid, taskId: flow.taskId, turnGen, result: reply, isError: false, totalCost: 0.01 * turnGen, costDelta: 0.01, duration: 1200 }, ['main-ai', 'session-runner'], { source: 'session-runner' })
  return at
}

/**
 * A host runs the session (session-channel): its CLI starts the line carrying `rows`, as the
 * leader's channel says that fact (source 'host-channel', the rows the line carries).
 */
export function hostLineStarts(rows: QueuedMessage[]): void {
  bus.emit(EventNames.SESSION_USER_LINE, { sessionId: flow.sid, taskId: flow.taskId, uuid: `line-${rows[0]!.id}`, rowIds: rows.map((r) => r.id) }, ['main-ai'], { source: 'host-channel', urgency: 'urgent' })
}

/**
 * A host's turn ends: its transcript holds `rows` and the reply, and the leader's channel says its
 * result (source 'host-channel'; `late`: read back long after it happened). Then, in the same tick
 * as the channel's batch would, the facts in `next` (the next line's start). `endedAt`: when the
 * late fact happened (its time as the channel says it), else now. Answers when it ended.
 */
export async function hostTurnEnds(rows: QueuedMessage[], reply: string, opts: { late?: true; next?: () => void; endedAt?: number } = {}): Promise<number> {
  await writeChat([...rows.map((r) => ({ type: 'user' as const, text: r.message })), { type: 'assistant' as const, text: reply }])
  turnGen += 1
  const at = opts.endedAt ?? Date.now()
  bus.emit(EventNames.SESSION_RESULT, { sessionId: flow.sid, taskId: flow.taskId, turnGen, result: reply, isError: false, totalCost: 0.01 * turnGen, costDelta: 0.01, duration: 1200 }, ['main-ai', 'session-runner'], { source: 'host-channel', ...(opts.late ? { late: true } : {}), ...(opts.endedAt !== undefined ? { timestamp: opts.endedAt } : {}) })
  opts.next?.()
  return at
}

async function turnEndsOn(lines: string[], reply: string, answered?: () => Promise<void>): Promise<number> {
  await writeChat([...lines.map((text) => ({ type: 'user' as const, text })), { type: 'assistant' as const, text: reply }])
  await answered?.()
  turnGen += 1
  const at = Date.now()
  bus.emit(EventNames.SESSION_RESULT, { sessionId: flow.sid, taskId: flow.taskId, turnGen, result: reply, isError: false, totalCost: 0.01 * turnGen, costDelta: 0.01, duration: 1200 }, ['main-ai', 'session-runner'], { source: 'session-runner' })
  return at
}

/**
 * The turn ends on Claude Code's own error reply (a refusal by the model's safeguards, an API
 * error): the transcript holds what the turn said first (`before`: words, or a tool call), then the
 * CLI's marked line; the runner emits that line live (cliError), then the result with the CLI's
 * words, an error or not as the CLI said (`isError`). Answers when it ended.
 */
export async function errorTurnEnds(rows: QueuedMessage[], error: string, opts: { isError?: boolean; before?: Array<{ text: string; tool?: true }> } = {}): Promise<number> {
  await writeChat([
    ...rows.map((r) => ({ type: 'user' as const, text: r.message })),
    ...(opts.before ?? []).map((b) => ({ type: 'assistant' as const, ...b })),
    { type: 'assistant', text: error, error: true },
  ])
  await cliAnswers(rows)
  turnGen += 1
  const at = Date.now()
  bus.emit(EventNames.SESSION_SYSTEM_EVENT, { sessionId: flow.sid, taskId: flow.taskId, variant: 'error', message: `Claude Code: ${error}`, cliError: true }, ['main-ai'], { source: 'session-runner' })
  bus.emit(EventNames.SESSION_RESULT, { sessionId: flow.sid, taskId: flow.taskId, turnGen, result: error, isError: opts.isError ?? true, totalCost: 0.01 * turnGen, costDelta: 0, duration: 900 }, ['main-ai', 'session-runner'], { source: 'session-runner' })
  return at
}

/** The status question the turn-complete hook armed for the turn that just ended, once it is asked and its answer stored. */
export async function questionAfter(endedAt: number, maxMs = 15_000): Promise<Asked> {
  // By when it was asked, not by how many there were at this call: what a test does after the turn's end may outlast the settle time.
  const q = await vi.waitFor(() => {
    const next = flow.asked.find((a) => a.at >= endedAt && !handedOut.has(a))
    expect(next, 'the status question of the turn that ended').toBeDefined()
    return next!
  }, { timeout: maxMs, interval: 100 })
  handedOut.add(q)
  // The armed one: it waits out the settle time, which no call made by hand does.
  expect(q.at - endedAt).toBeGreaterThanOrEqual(flowSettleMs - 250)
  await settleStatusQuestion(flow.sid, 10_000)
  return q
}

/** The session's Stop hook asks Walnut whether the turn may end, with the shape of the reply's last lines. */
export async function stopHook(tail: string): Promise<{ decision?: string; reason?: string }> {
  const r = await executeOp('open_items', { hook: 'stop', last_lines: tail }, { apiBase: `${flow.base}/api/v1`, callerSid: flow.sid, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: { decision?: string; reason?: string } }).result
}

export const of = (threads: OrgThread[], id: string) => threads.find((t) => t.id === id)
/** Every reply the thread holds, under all its requests, in the order his page lists them. */
export const repliesOf = (t: OrgThread): string[] => requestsOf(t).flatMap((r) => r.replies.map((x) => x.text))

/**
 * He reads `text` before he writes again. The leader stamps an answer with its own time when it
 * files it (ThreadAnswer.filedAt), here when his Threads are read, and a later message of his counts
 * as having read it only its read time after that stamp (thread-view.ts readAfter). A real wait
 * after the attach is the only honest way: a message dated later than now would sit outside the
 * turn that answers it. Every test on this flow that attaches an answer and then asserts his
 * reaction to it waits here (tests/core/org/read-time-after-attach-guard.test.ts).
 */
export const readTime = (text: string): Promise<void> => new Promise((r) => setTimeout(r, readMsFor(text) + 600))
/** The threads the question lists (`t1 "its title" (its state, ...)`), by the title it shows each under. */
export const listed = (prompt: string): string[] => [...prompt.matchAll(/\bt\d+ "([^"]*)" \(/g)].map((m) => m[1])
