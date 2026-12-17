/**
 * The turn end with threads_chat_first on (src/core/org/thread-chat-first.ts, called by
 * thread-for-now.ts settleForNow), on a real threads store: his chat-only thread is opened by a line
 * naming it, joins the one thread the turn writes, or is removed as chat with one reminder; a join
 * onto a thread waiting on his decision leaves it as chat and no remembered join; a message the turn
 * never read keeps its mark, and so does every message of an end with no reply words; a write of the
 * node's on a chat-only thread (thread_update) makes it a card the end keeps; a merge line the store
 * already made still names the turn's one thread; with the switch off, the marks left go and the
 * threads stay as cards.
 * Made-up garden data (compost, tomato, acme).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-for-now-agent-files'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { emptyThreads, fileMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { mergeThread, patchThread, readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { owedMessage } from '../../../src/core/org/reply-card-stop.js'
import { setJoinLater, setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { forNowAtStop, settleForNow } from '../../../src/core/org/thread-for-now.js'
import { setAgentFiles, setChatFirst } from '../../../src/core/org/thread-agent-files.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { clearRiding, pendingRiding } from '../../../src/core/sessions/status-riding.js'
import { log } from '../../../src/logging/index.js'

const SID = 'sess-garden-chat-first'
const T0 = Date.parse('2026-12-16T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
/** The turn that read his messages: from minute 30 to minute 50. */
const turn = { sid: SID, after: at(30), upTo: at(50) }
let n = 0

/** A node with his answered compost thread, and his new chat messages of this turn (each at its minute), each its own chat-only thread. */
async function node(texts: Array<[string, number]>, more: (f: ThreadsFile) => ThreadsFile = (f) => f): Promise<{ taskId: string; compost: string; fresh: string[] }> {
  n += 1
  const taskId = `garden-chat-first-${n}`
  const one = fileMessage(emptyThreads(taskId), { text: 'Which compost suits the tomato beds?', via: 'chat', sid: SID, at: at(0) })
  let file: ThreadsFile = { ...one.file, threads: one.file.threads.map((t) => { const { forNow: _f, chatOnly: _c, ...rest } = t; return { ...rest, title: 'Compost', state: 'answered' as const } }) }
  file = more(file)
  const fresh: string[] = []
  for (const [text, min] of texts) {
    const r = fileMessage(file, { text, via: 'chat', sid: SID, at: at(min) })
    expect(r.created, text).toBe(true)
    expect(r.thread.chatOnly, text).toBe(at(min))
    file = r.file
    fresh.push(r.thread.id)
  }
  await writeThreadsFor(taskId, () => ({ file, out: undefined }))
  return { taskId, compost: one.thread.id, fresh }
}
const threadOf = async (taskId: string, id: string): Promise<OrgThread | undefined> => (await readThreads(taskId)).threads.find((t) => t.id === id)
const rows = (taskId: string) => vi.mocked(log.task.info).mock.calls.filter(([m, d]) => m === 'one matter: placed' && (d as { taskId?: string }).taskId === taskId).map(([, d]) => d as Record<string, unknown>)
const end = (taskId: string, reply: string | undefined, more: Partial<Parameters<typeof settleForNow>[0]> = {}) =>
  settleForNow({ taskId, sessionId: SID, reply, stopRan: false, after: at(30), turn, judge: true, ...more })
/** What rides the session's next message, taken as that message would (status-riding.ts). */
const riding = (): string => { const p = pendingRiding(SID); p?.markTold(); return p?.text ?? '' }

let judged = 0
beforeAll(async () => {
  closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  setOneMatter(true); setReplyTag(true); setAgentFiles(true); setChatFirst(true); setJoinLater(true)
  // No judge runs with the switch on: any call is counted, and answers nothing.
  setAuditReadOverride('join', async () => { judged += 1; return '' })
  vi.spyOn(log.task, 'info')
})
afterEach(() => { vi.mocked(log.task.info).mockClear(); setChatFirst(true); setAgentFiles(true); riding() })
afterAll(async () => {
  setOneMatter(false); setReplyTag(false); setAgentFiles(false); setChatFirst(false); setJoinLater(false); setAuditReadOverride('join', null); clearRiding()
  vi.restoreAllMocks(); _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the turn end places his chat-only messages by the turn\'s lines alone', () => {
  it('no line: the thread is removed, one row how chat, one reminder that rides once', async () => {
    const { taskId, compost, fresh: [p] } = await node([['thanks, how is the weather', 40]])
    await end(taskId, 'Sunny all week.')
    expect(await threadOf(taskId, p!)).toBeUndefined()
    expect(await threadOf(taskId, compost)).toBeDefined()
    expect(rows(taskId)).toEqual([expect.objectContaining({ provisional: p, by: 'none', how: 'chat' })])
    const first = riding()
    expect(first).toContain('On no thread, kept as chat: "thanks, how is the weather"')
    expect(riding(), 'once').toBe('')
    // The same end read again (a second settle of that turn) rides nothing new: nothing is left to remove.
    await end(taskId, 'Sunny all week.')
    expect(riding()).toBe('')
    expect(judged).toBe(0)
  })

  it('one line for the compost thread: both messages of the turn join it as his open requests, named once in the reminder', async () => {
    const { taskId, compost, fresh } = await node([['also fix the tomato label', 40], ['and the acme order', 41]])
    await end(taskId, `Done, both.\n\n<walnut-card thread="${compost}" state="answered" summary="Label fixed; acme order placed."/>`)
    const file = await readThreads(taskId)
    for (const id of fresh) expect(file.threads.find((t) => t.id === id)?.mergedInto?.id, id).toBe(compost)
    const c = file.threads.find((t) => t.id === compost)!
    expect(c.messages.map((m) => m.text)).toEqual(['Which compost suits the tomato beds?', 'also fix the tomato label', 'and the acme order'])
    // No line named them: they join with no reply turn, so they read as his open request there (review F4).
    expect(c.state, 'his words joined with no reply turn: the node\'s turn again').toBe('working')
    const line = riding()
    expect(line).toContain(`- Put on ${compost}: "also fix the tomato label"; "and the acme order".`)
    expect(riding(), 'once').toBe('')
    // The normal case owes no line for them: the reply that ended read them, and its line on compost came after (reply-card-stop.ts owedMessage).
    expect(owedMessage(c, SID, Date.parse(at(52)), turn.upTo)).toBeNull()
    expect(forNowAtStop(file, [], SID, turn.upTo)).toEqual([])
  })

  it('a merge line the store already made: the turn\'s one thread still takes his other message (review F2)', async () => {
    const { taskId, compost, fresh: [p1, p2] } = await node([['the compost lid is loose', 40], ['and the tomato stakes', 41]])
    // The reply's line merged p1 into compost before the end settles (reply-card.ts applyReplyCards, then settleForNow).
    await mergeThread(taskId, p1!, compost, `task:${taskId}`)
    await end(taskId, `Same matter.\n\n<walnut-card thread="${p1}" merge="${compost}"/>`)
    const file = await readThreads(taskId)
    expect(file.threads.find((t) => t.id === p2)?.mergedInto?.id, 'joined, not removed as chat').toBe(compost)
    expect(riding()).toContain(`- Put on ${compost}: "and the tomato stakes".`)
  })

  it('a line on the offered id opens it: a card, its marks gone', async () => {
    const { taskId, fresh: [p] } = await node([['when do we turn the compost heap?', 40]])
    await end(taskId, `Every two weeks.\n\n<walnut-card thread="${p}" state="answered" title="Turning the heap"/>`)
    const t = await threadOf(taskId, p!)
    expect(t).toBeDefined()
    expect(t!.forNow).toBeUndefined()
    expect(t!.chatOnly).toBeUndefined()
    expect(rows(taskId)).toEqual([expect.objectContaining({ provisional: p, by: 'session', how: 'opened' })])
  })

  it('the one thread written waits on his decision: chat, no remembered join left', async () => {
    let decision = ''
    const { taskId, fresh: [p] } = await node([['and the acme invoice', 40]], (f) => {
      const d = fileMessage(f, { text: 'Should we order from acme?', via: 'chat', sid: 'other', at: at(5) })
      decision = d.thread.id
      return { ...d.file, threads: d.file.threads.map((t) => (t.id === decision ? (({ forNow: _f, chatOnly: _c, ...rest }) => ({ ...rest, state: 'needs' as const, options: ['Order', 'Wait'] }))(t) : t)) }
    })
    await end(taskId, `<walnut-card thread="${decision}" state="needs" ask="Order from acme?" options="Order; Wait" kind="decision" why="spend"/>`)
    expect(await threadOf(taskId, p!)).toBeUndefined()
    const file = await readThreads(taskId)
    expect(file.threads.some((t) => t.joinAfter), 'no joinAfter mark').toBe(false)
    expect(file.threads.find((t) => t.id === decision)!.messages).toHaveLength(1)
  })

  it('a message the turn never read keeps its mark; an end cut off or with no words keeps it too; the next end with words places it', async () => {
    const { taskId, fresh: [p] } = await node([['the tomato stakes too', 55]])
    await end(taskId, 'Sunny all week.')
    expect((await threadOf(taskId, p!))?.chatOnly).toBe(at(55))
    expect(rows(taskId)).toEqual([expect.objectContaining({ provisional: p, how: 'unread' })])
    const next = { turn: { sid: SID, after: at(50), upTo: at(60) }, after: at(50) }
    // Cut off, failed or settled only (judge false), and an end with no reply words: nothing said of it yet (review F5).
    await end(taskId, undefined, { judge: false, ...next })
    await end(taskId, '  ', next)
    expect((await threadOf(taskId, p!))?.chatOnly).toBe(at(55))
    expect(rows(taskId).slice(1)).toEqual([expect.objectContaining({ provisional: p, how: 'next_end' }), expect.objectContaining({ provisional: p, how: 'next_end' })])
    expect(riding()).toBe('')
    await end(taskId, 'Stakes ordered.', next)
    expect(await threadOf(taskId, p!)).toBeUndefined()
  })

  it('a message still queued keeps its mark, whenever the mark was set (review F3)', async () => {
    const { taskId, fresh: [p] } = await node([['the acme hose too', 40]])
    const id = (await threadOf(taskId, p!))!.messages[0]!.id
    // A later end of the turn, past the mark, with his message still in the session's queue.
    await end(taskId, 'Working on it.', { after: at(45), turn: { ...turn, after: at(45), queued: [id] } })
    expect((await threadOf(taskId, p!))?.chatOnly).toBe(at(40))
    expect(rows(taskId)).toEqual([expect.objectContaining({ provisional: p, how: 'unread' })])
  })

  it('the node\'s thread_update on a chat-only thread makes it a card: the end keeps it, with no judge (review F1)', async () => {
    const { taskId, fresh: [p] } = await node([['pick a venue for the acme offsite', 40]])
    await patchThread(taskId, p!, { title: 'Offsite venue', state: 'working', add_tasks: ['task-acme-helper'] }, `task:${taskId}`)
    const patched = (await threadOf(taskId, p!))!
    expect(patched.chatOnly, 'the write took the chat-only mark off').toBeUndefined()
    expect(patched.forNow, 'forNow goes by the end\'s own rules').toBe(at(40))
    await end(taskId, 'On it.')
    const t = await threadOf(taskId, p!)
    expect(t, 'never removed').toBeDefined()
    expect(t!.forNow).toBeUndefined()
    expect(t!.tasks).toContain('task-acme-helper')
    expect(rows(taskId)).toEqual([expect.objectContaining({ provisional: p, how: 'card' })])
    expect(riding()).toBe('')
    expect(judged).toBe(0)
  })

  it('a thread that gained the node\'s own summary meanwhile is kept as a card, its marks gone', async () => {
    const { taskId, fresh: [p] } = await node([['how deep is the tomato bed?', 40]], (f) => f)
    const summary = (cur: ThreadsFile) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === p ? { ...t, reply: 'Thirty centimetres.', replyAt: at(45) } : t)) }, out: undefined })
    // Any write that changes it takes the chat-only mark off at once (thread-chat-only-write.ts): the end keeps it as a card.
    await writeThreadsFor(taskId, summary)
    expect((await threadOf(taskId, p!))!.chatOnly).toBeUndefined()
    await end(taskId, 'Thirty centimetres.')
    expect((await threadOf(taskId, p!))!.forNow).toBeUndefined()
    expect(rows(taskId)).toEqual([expect.objectContaining({ provisional: p, how: 'card' })])
    // The second check (stillChat): a change the write path let keep the mark is still seen by the removal's own locked read.
    vi.mocked(log.task.info).mockClear()
    const { taskId: t2, fresh: [q] } = await node([['how deep is the tomato bed?', 40]], (f) => f)
    await writeThreadsFor(t2, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === q ? { ...t, reply: 'Thirty centimetres.', replyAt: at(45) } : t)) }, out: undefined }), { keepsChatOnly: true })
    await end(t2, 'Thirty centimetres.')
    const t = await threadOf(t2, q!)
    expect(t).toBeDefined()
    expect(t!.forNow).toBeUndefined()
    expect(t!.chatOnly).toBeUndefined()
    expect(rows(t2)).toEqual([expect.objectContaining({ provisional: q, how: 'own' })])
  })

  it('the Stop check holds nothing for a chat-only thread', async () => {
    const { taskId } = await node([['also the compost bin lid', 40]])
    expect(forNowAtStop(await readThreads(taskId), [], SID, at(30))).toEqual([])
  })
})

describe('switched off with chat-only marks left', () => {
  it('threads_chat_first off: the marks go at the end and the thread stays a card', async () => {
    const { taskId, fresh: [p] } = await node([['when is the acme delivery?', 40]])
    setChatFirst(false)
    await end(taskId, 'Thursday.', { judge: false })
    const t = await threadOf(taskId, p!)
    expect(t).toBeDefined()
    expect(t!.forNow).toBeUndefined()
    expect(t!.chatOnly).toBeUndefined()
  })

  it('threads_one_matter off: the off branch clears both marks, nothing removed', async () => {
    const { taskId, fresh: [p] } = await node([['the tomato seeds arrived', 40]])
    setOneMatter(false)
    try { await end(taskId, 'Good.') } finally { setOneMatter(true) }
    const t = await threadOf(taskId, p!)
    expect(t).toBeDefined()
    expect(t!.chatOnly).toBeUndefined()
  })
})
