/**
 * A line that would make a Done card with nothing for him goes back to the node, once, in the same
 * turn (experiment threads_done_has_result; src/core/org/done-has-result.ts, reply-card-stop.ts), on
 * a real server with the CLI and the fast model faked:
 *
 *   - off: an answered line whose summary only says it was handed on holds nothing;
 *   - on: one read for all of a reply's answered or done lines with a summary; a line read as
 *     handed, merged, ack or asks goes back with the one text that says what to send, a result or
 *     unsure passes; the held line is still written at the turn's end when the session gives no
 *     other; the same summary is never read again (the node has the last word), and its fixed line
 *     with the result passes;
 *   - a read past the Stop check's wait, or one that fails: nothing held, inside the check's time
 *     (a verdict after it is told at the turn's end: tests/e2e/done-late.test.ts);
 *   - every read is counted on the thread check's day row.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-done-has-result'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// This file plays the session's CLI itself, so the server's runner takes no row here (tests/core/hand-played-cli-guard.test.ts).
// The Stop check's wait for the read, counted by how it ended: the read answered, or the wait gave up on it.
const doneWaits = vi.hoisted(() => ({ answered: 0, gaveUp: 0 }))
vi.mock('../../src/core/org/done-read.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/org/done-read.js')>()
  return {
    ...real,
    doneInTime: (async (read) => {
      let settled = false
      void read?.run.then(() => { settled = true }, () => { settled = true })
      const got = await real.doneInTime(read)
      await Promise.resolve()
      if (read) { if (settled) doneWaits.answered++; else doneWaits.gaveUp++ }
      return got
    }) as typeof real.doneInTime,
  }
})
vi.mock('../../src/core/session-message-queue.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-message-queue.js')>()
  return { ...real, markProcessing: (async () => []) as typeof real.markProcessing }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { threadsKeptNow } from '../../src/core/org/threads-kept.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { applyReplyCards, resetHeldCards } from '../../src/core/org/reply-card.js'
import { CARD_STOP_LINES, resetCardNudges } from '../../src/core/org/reply-card-stop.js'
import { joinWords } from '../../src/core/org/thread-agent-files-switch.js'
import { resetCarded } from '../../src/core/sessions/status-thread-carded.js'
import { resetDoneReads, setDoneJudgeOverride, setDoneReadTimes } from '../../src/core/org/done-has-result.js'
import { doneLateSettled } from '../../src/core/org/done-read.js'
import { dayOf, readAudit } from '../../src/core/org/thread-audit-store.js'
import { cardTagLine } from '../../src/lib/card-tag.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Task } from '../../src/core/types.js'
import '../../src/ops/index.js'

const SID = '55555555-5555-6666-7777-0000000000d1'
let base = ''
let taskId = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

const POTS = 'th-d0e0c0d1'
const HOSE = 'th-d0e0c0d2'
const HANDED = 'Handed to the nursery task; it reports back here.'
const RESULT = 'Bought 12 clay pots; the receipt is at /tmp/orchard/pots-receipt.pdf'

function fixture(): OrgThread[] {
  // Both answered long ago with nothing of his since: no line is owed for either.
  return [
    { id: POTS, title: 'Clay pots', titled: true, state: 'working', reply: 'Looking.', replyAt: ago(30), createdAt: ago(40), updatedAt: ago(30), by: 'task:x',
      messages: [{ id: 'tm-d0e0c0d1', at: ago(40), text: 'Buy a dozen clay pots.', via: 'chat', sid: SID, answer: { text: 'On it.', at: ago(30) } }] },
    { id: HOSE, title: 'Garden hose', titled: true, state: 'working', reply: 'Checking sizes.', replyAt: ago(25), createdAt: ago(35), updatedAt: ago(25), by: 'task:x',
      messages: [{ id: 'tm-d0e0c0d2', at: ago(35), text: 'Which hose length fits the beds?', via: 'chat', sid: SID, answer: { text: 'Measuring.', at: ago(25) } }] },
  ] as OrgThread[]
}

const answered = (thread: string, summary: string) => `<walnut-card thread="${thread}" state="answered" summary="${summary}"/>`

async function setFlags(doneOn: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_kept_by_walnut: true, threads_reply_tag: true, threads_done_has_result: doneOn } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(threadsKeptNow()).toBe(true); expect(replyTagNow()).toBe(true) }, { timeout: 5000 })
}

async function stop(tail: string): Promise<{ decision?: string; reason?: string }> {
  const r = await executeOp('open_items', { hook: 'stop', last_lines: tail }, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: { decision?: string; reason?: string } }).result
}
const fresh = () => { resetCardNudges(); resetHeldCards(); resetCarded(); resetDoneReads() }
const threadOf = async (id: string) => (await readThreads(taskId)).threads.find((t) => t.id === id)!

/** The fast model: each card's class by its summary, and how many calls came. */
const model = { calls: 0, inputs: [] as string[], kindOf: (summary: string) => (summary.startsWith('Handed') ? 'handed' : 'result') }
function judgeByWords(): void {
  setDoneJudgeOverride(async (input) => {
    model.calls++
    model.inputs.push(input)
    return input.split('\n').filter((l) => l.startsWith('{')).map((l) => {
      const c = JSON.parse(l) as { id: string; summary: string }
      return JSON.stringify({ id: c.id, kind: model.kindOf(c.summary), why: 'by its words' })
    }).join('\n')
  })
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Garden VP', project: 'Garden' })).task.id
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', session_id: SID, org_role: 'lead' }, { source: 'test' })
  await createSessionRecord(SID, taskId, 'Garden', '/repo/garden', { title: 'Garden VP' })
  await updateSessionRecord(SID, { process_status: 'idle' })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${taskId}.json`), JSON.stringify({ version: 1, taskId, threads: fixture() }))
}, 30_000)

afterAll(async () => {
  setDoneJudgeOverride(null)
  await settleStatusQuestion(SID, 10_000)
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a Done card holds something for him', () => {
  it('off: a line that only says it was handed on holds nothing, and no read is made', async () => {
    await setFlags(false)
    fresh()
    judgeByWords()
    model.calls = 0
    expect(JSON.stringify(await stop(`x\n\n${answered(POTS, HANDED)}`))).not.toContain('card line')
    expect(model.calls).toBe(0)
  })

  it('on: one read for both lines; the handed one goes back with what to send, the result passes', async () => {
    await setFlags(true)
    fresh()
    judgeByWords()
    model.calls = 0
    const held = await stop(`x\n\n${answered(POTS, HANDED)}\n${answered(HOSE, 'The 15 m hose fits every bed; the plan is at /tmp/orchard/beds.png')}`)
    expect(model.calls).toBe(1)
    // Both cards in the one call, his last message beside each, between the marker lines.
    expect(model.inputs.at(-1)).toContain(POTS)
    expect(model.inputs.at(-1)).toContain(HOSE)
    expect(model.inputs.at(-1)).toContain('Buy a dozen clay pots.')
    expect(held.decision).toBe('block')
    expect(held.reason).toContain(CARD_STOP_LINES.nothing(POTS, 'handed'))
    expect(held.reason).not.toContain(HOSE)
    // The one call it names is a merge (a card line's merge= merges nothing); its state goes on a line.
    expect(held.reason!.replaceAll(joinWords(POTS), '')).not.toContain('thread_update')
    // The session gives no other line: the verdict wins (2026-12-12), so the handed one is not written
    // (it holds the work: nothing_to_read, told), and the result is.
    const before = await threadOf(POTS)
    const done = await applyReplyCards({ task: await getTask(taskId) as Task, sessionId: SID, reply: 'Nothing more.' })
    expect(done.applied).toContain(HOSE)
    expect(done.applied).not.toContain(POTS)
    expect(JSON.stringify(done.refused)).toMatch(/nothing_to_read/)
    // Its telling of a late verdict runs on its own: done before the next test forgets what was read.
    await doneLateSettled(SID)
    const after = await threadOf(POTS)
    expect(after?.state).toBe(before?.state)
    expect(after?.reply).toEqual(before?.reply)
  })

  it('a verdict sent back that the session heard (a later Stop check: it wrote again) is not told again at the turn\'s end (review r1 of the fix, M3)', async () => {
    fresh()
    judgeByWords()
    const held = await stop(`x\n\n${answered(POTS, HANDED)}`)
    expect(held.reason).toContain(CARD_STOP_LINES.nothing(POTS, 'handed'))
    // The session heard it and wrote again, with the same line: its Stop check comes after the one that sent it back.
    await stop(`y\n\n${answered(POTS, HANDED)}`)
    const before = await threadOf(POTS)
    const done = await applyReplyCards({ task: await getTask(taskId) as Task, sessionId: SID, reply: `y\n\n${answered(POTS, HANDED)}` })
    await doneLateSettled(SID)
    expect(done.applied).not.toContain(POTS)
    expect(JSON.stringify(done.refused)).not.toMatch(/nothing_to_read/)
    const after = await threadOf(POTS)
    expect(after?.state).toBe(before?.state)
    expect(after?.reply).toEqual(before?.reply)
  })

  it('the node has the last word: the same summary is never read again, and its line with the result passes', async () => {
    fresh()
    judgeByWords()
    // resetDoneReads above forgot the earlier read: read once now, then never again.
    expect((await stop(`x\n\n${answered(POTS, HANDED)}`)).decision).toBe('block')
    const calls = model.calls
    resetCardNudges()
    expect(JSON.stringify(await stop(`x\n\n${answered(POTS, HANDED)}`))).not.toContain('card line')
    expect(model.calls).toBe(calls)
    // Its fixed line: read, a result, nothing held.
    expect(JSON.stringify(await stop(`x\n\n${answered(POTS, RESULT)}`))).not.toContain('card line')
    expect(model.calls).toBe(calls + 1)
  })

  it('a line with no summary, a working line or a merge line is not read', async () => {
    fresh()
    judgeByWords()
    const calls = model.calls
    expect(JSON.stringify(await stop(`x\n\n${cardTagLine(POTS, 'answered')}\n${cardTagLine(HOSE, 'working')}`))).not.toContain('card line')
    expect(model.calls).toBe(calls)
  })

  it('the time the read adds to the stop check, with an answer at once (what the check itself costs, the model aside)', async () => {
    const time = async (on: boolean) => {
      await setFlags(on)
      const ms: number[] = []
      for (let i = 0; i < 5; i++) {
        fresh()
        judgeByWords()
        const t0 = Date.now()
        await stop(`x\n\n${answered(HOSE, `The 15 m hose fits every bed, run ${i}.`)}`)
        ms.push(Date.now() - t0)
      }
      return ms.sort((a, b) => a - b)[2]
    }
    const off = await time(false)
    const on = await time(true)
    console.info(`[done-has-result] stop check median: off ${off} ms, on ${on} ms (model answering at once)`)
    expect(on - off).toBeLessThan(500)
  }, 30_000)

  it('a read past the Stop check\'s wait, or one that fails: nothing held, within the check\'s time', async () => {
    fresh()
    // A shortened wait: the Stop check waits 300 ms. The read is held until the stop has answered, and
    // its cap (20 s) outlasts this test, so only that wait can let the stop go on without it: the wait
    // gave up on it (a wait that waited for the read, or for its cap, never ends before the stop does).
    setDoneReadTimes({ stopWaitMs: 300 })
    let release = () => {}
    setDoneJudgeOverride(() => new Promise<string>((_, reject) => { release = () => reject(new Error('released after the stop answered')) }))
    const before = { ...doneWaits }
    try {
      expect(JSON.stringify(await stop(`x\n\n${answered(POTS, 'Handed on to the potting task.')}`))).not.toContain('card line')
      expect({ answered: doneWaits.answered - before.answered, gaveUp: doneWaits.gaveUp - before.gaveUp }).toEqual({ answered: 0, gaveUp: 1 })
    } finally {
      release()
    }
    setDoneReadTimes()
    fresh()
    setDoneJudgeOverride(async () => { throw new Error('no model here') })
    expect(JSON.stringify(await stop(`x\n\n${answered(POTS, 'Handed on to the potting task.')}`))).not.toContain('card line')
  }, 15_000)

  it('every read is counted on the day row of org/thread-audit.json, by the class it gave', async () => {
    await vi.waitFor(async () => {
      const row = (await readAudit()).days[dayOf(Date.now())]?.[taskId]
      expect(row?.done?.handed ?? 0).toBeGreaterThanOrEqual(2)
      expect(row?.done?.result ?? 0).toBeGreaterThanOrEqual(2)
      expect(row?.done?.none ?? 0).toBeGreaterThanOrEqual(2)
    }, { timeout: 5000 })
  })
})
