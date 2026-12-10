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
import { sendMessageToSession } from '../../src/core/session-message-queue.js'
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
 * read. `lines`: the read a turn's thread write causes, which asks for the held rows' lines.
 */
export async function deltaRows(holding?: Row[], opts: { lines?: boolean } = {}): Promise<Delta> {
  const anchor = [...(holding ?? [])].reverse().find((r) => r.msgId)?.msgId
  const q = holding ? `?since=${holding.length}${anchor ? `&anchorMsgId=${encodeURIComponent(anchor)}` : ''}${opts.lines ? '&lines=1' : ''}` : ''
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
