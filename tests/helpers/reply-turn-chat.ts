/**
 * A node's chat as tests/e2e/reply-turn-threads.test.ts drives it on a real server: his words typed
 * into it, the rows its CLI writes, what the runner streams and says at a turn's end, and the reads
 * the web, the phone and a client holding rows make. The test file mocks constants.js and the daemon
 * file reader itself, before it imports this, and sets `chat` (its session, server and lead task).
 */
import { expect } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { markProcessing, removeProcessed, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { applyRowLines, type RowLine } from '../../src/core/org/row-lines.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { buildWalnutMessage } from '../../src/core/peers/walnut-message-tag.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { ReplyThread } from '../../src/core/org/reply-thread.js'

/** The session, the server's base URL (a restart changes it) and the node's task. */
export const chat = { sid: '', base: '', leadId: '' }

export interface Row { role: string; text: string; msgId?: string; thread?: ReplyThread; wrote?: ReplyThread[] }

/** His words typed into the chat (routes/session-chat.ts' own steps): Walnut files them as a thread; `threadId`: sent on that thread (its card). */
export async function typeIntoChat(text: string, threadId?: string): Promise<string> {
  const record = await getSessionByClaudeId(chat.sid)
  const prepared = await prepareHintedSend(chat.sid, record, text, { sentBy: 'person', ...(threadId ? { threadId } : {}) })
  await sendMessageToSession(chat.sid, text, { source: 'ui', taskId: record?.taskId, enqueueMessage: prepared.enqueueText, hinted: true })
  await prepared.commit()
  return prepared.enqueueText
}

let n = 0
/**
 * Rows as the CLI writes them; the next write's time comes after them. Answers the assistant rows'
 * message ids. `op`: an assistant row that is the session's Bash call of that Walnut op, with its
 * call id `call`; `meta`: a line the CLI injected (a Stop hook's sent-back note).
 */
export async function writeChat(rows: Array<{ type: 'user' | 'assistant'; text: string; op?: string; call?: string; meta?: true }>): Promise<string[]> {
  const lines = rows.map((r) => {
    n += 1
    const content = r.op
      ? [{ type: 'tool_use', id: `toolu_turn_${n}`, name: 'Bash', input: { command: `walnut tools call ${r.op} '{"_call_id":"${r.call}"}'` } }]
      : [{ type: 'text', text: r.text }]
    return {
      type: r.type, uuid: `77777777-0000-4000-8000-${String(n).padStart(12, '0')}`, timestamp: new Date().toISOString(),
      // As Claude Code writes an injected line: isMeta, its text a string.
      ...(r.meta ? { isMeta: true } : {}),
      message: r.type === 'user'
        ? { role: 'user', content: r.meta ? r.text : [{ type: 'text', text: r.text }] }
        : { id: `msg-turn-${n}`, role: 'assistant', content },
    }
  })
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME))
  await fs.mkdir(dir, { recursive: true })
  await fs.appendFile(path.join(dir, `${chat.sid}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  // The next write's time comes after every row written.
  await new Promise((r) => setTimeout(r, 5))
  return lines.flatMap((l) => ('id' in l.message ? [l.message.id] : []))
}

/** A peer's note in the envelope Walnut really frames it in (a delivery, never a person's turn). */
export const peerNote = (text: string) => buildWalnutMessage({ kind: 'peer-note', attrs: { from: 'Seed trays [0000beef]' }, body: text })

let turnGen = 0
/** The runner streams a message of the turn to the turn-end hook's record, under its row's message id. */
export const streams = (delta: string, msgId: string | undefined) => bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: chat.sid, taskId: chat.leadId, delta, msgId }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
/** The runner says the turn's result: its end, with its last words. */
export const resultSaid = (result: string | undefined) => bus.emit(EventNames.SESSION_RESULT, { sessionId: chat.sid, taskId: chat.leadId, turnGen: ++turnGen, result, isError: false, totalCost: 0.01, costDelta: 0.01, duration: 1000 }, ['main-ai', 'session-runner'], { source: 'session-runner' })

export async function webRows(): Promise<Row[]> {
  const res = await fetch(`${chat.base}/api/sessions/${chat.sid}/history`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { messages: Row[] }).messages
}

export type Delta = { messages: Row[]; delta?: boolean; rowLines?: RowLine[]; rowLinesFrom?: string }
/**
 * A delta read from the rows a client holds (`?since=` and its newest row's id); none held: a full
 * read. `lines`: the read a turn's thread write causes, which asks for the held rows' lines; `wide`:
 * the read a change that moved where lines point causes, over every held row in reach.
 */
export async function deltaRows(holding?: Row[], opts: { lines?: boolean | 'wide' } = {}): Promise<Delta> {
  const anchor = [...(holding ?? [])].reverse().find((r) => r.msgId)?.msgId
  const q = holding ? `?since=${holding.length}${anchor ? `&anchorMsgId=${encodeURIComponent(anchor)}` : ''}${opts.lines ? `&lines=${opts.lines === 'wide' ? 'wide' : '1'}` : ''}` : ''
  const res = await fetch(`${chat.base}/api/sessions/${chat.sid}/history${q}`)
  expect(res.status).toBe(200)
  return (await res.json()) as Delta
}

/** The rows a client holds after folding a delta in (the client's own fold, row-lines.ts applyRowLines). */
export const folded = (holding: Row[], d: Delta): Row[] => [...applyRowLines(holding, d.rowLines, d.rowLinesFrom), ...d.messages]

/** The phone's history read (the frozen /api/v1 one; its transcript read gains no field). */
export async function phoneRows(): Promise<Row[]> {
  const res = await fetch(`${chat.base}/api/v1/sessions/${chat.sid}/history`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { messages: Row[] }).messages
}

export async function threads(): Promise<OrgThread[]> {
  return ((await (await fetch(`${chat.base}/api/v1/tasks/${chat.leadId}/threads`)).json()) as { threads: OrgThread[] }).threads
}

/** The switches a reply's thread lines need on a node's chat. */
export const REPLY_CHAT_FLAGS = { reply_thread_line: true, reply_turn_threads: true, threads_reply_tag: true, threads_kept_by_walnut: true }

/** The switches of REPLY_CHAT_FLAGS and `extra`, through the config route. */
export async function setChatFlags(extra: Record<string, boolean> = {}): Promise<void> {
  const put = await fetch(`${chat.base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { ...REPLY_CHAT_FLAGS, ...extra } }) })
  expect(put.status).toBe(200)
}

/** A turn's card line for `thread`, answered. */
export const answeredLine = (thread: string, summary: string) => `<walnut-card thread="${thread}" state="answered" summary="${summary}"/>`

/** His words typed into the chat, taken by the CLI and acknowledged: the thread Walnut filed them in (found by `word`). */
export async function hisThread(text: string, word: string): Promise<string> {
  await writeChat([{ type: 'user', text: await typeIntoChat(text) }])
  // The CLI took his line: it leaves the queue, so the turns below answer after it.
  await removeProcessed(chat.sid, (await markProcessing(chat.sid, undefined, { tracked: true })).map((r) => r.id))
  await writeChat([{ type: 'assistant', text: 'I will look at it.' }])
  return (await threads()).find((t) => t.messages.some((m) => m.text.includes(word)))!.id
}

/** `from` merged into `into` through the thread route: by the session when `sid` is given, else by him. Answers the route's body. */
export async function mergeThread(from: string, into: string, sid?: string): Promise<{ merged_on?: { task: string } }> {
  const res = await fetch(`${chat.base}/api/v1/tasks/${chat.leadId}/threads/${from}`, { method: 'PATCH', headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify({ merge_into: into, left_open: 'none' }) })
  expect(res.status, await res.clone().text()).toBe(200)
  return await res.json() as { merged_on?: { task: string } }
}
