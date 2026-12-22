/**
 * A card line naming a thread merged into another (src/core/org/reply-card-named.ts), through the real
 * write path: his two threads on a real server, one merged into the other by the thread route, then
 * turn ends through the real applyReplyCards. 2026-12-15: a line `thread=<merged> title= apart=`
 * rewrote the target's title and summary. Now, at the target:
 *   a. without apart: its title stays; the line's state and summary are written (the matter is one now);
 *   b. with apart: nothing of the line is written there, and the session is told to thread_split it;
 *   in both, the merged thread stays merged (Walnut undoes no merge by itself).
 * Only the Claude CLI is mocked and the local daemon's file reader. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-named-line'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { getTask } from '../../src/core/task-manager.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { chat, hisThread, mergeThread, peerNote, setChatFlags, threads, writeChat } from '../helpers/reply-turn-chat.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import type { Task } from '../../src/core/types.js'

const SID = '77777777-6666-4777-8888-dddddddddddd'
chat.sid = SID

let fence = ''
let shed = ''
/** The fence's title: Walnut's stand-in from his message (no session titled it, the 2026-12-15 shape). */
let fenceTitle = ''

/** A turn whose reply ends with `line`, ended as the turn-end hook ends it: what applyReplyCards answered. */
async function turn(words: string, line: string) {
  const reply = `${words}\n${line}`
  const id = (await writeChat([{ type: 'user', text: peerNote('the shed and the fence') }, { type: 'assistant', text: reply }])).at(-1)!
  return applyReplyCards({ task: (await getTask(chat.leadId)) as Task, sessionId: SID, reply, replyIds: [id], endedAt: new Date().toISOString() })
}
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
/** What the turn refused, without the label note on a written line (its thread has no description yet: reply-card-told.ts `described`). */
const refusedNotWritten = <R extends { reason?: string }>(refused: readonly R[]): R[] => refused.filter((r) => !/: your line was written; /.test(r.reason ?? ''))

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  chat.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  chat.leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, chat.leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  await setChatFlags()
  fence = await hisThread('how tall should the orchard fence be?', 'orchard fence')
  shed = await hisThread('and the shed door wants paint, which colour?', 'shed door')
  expect(fence).not.toBe(shed)
  const first = await turn('Two metres keeps the deer out.', `<walnut-card thread="${fence}" state="answered" summary="Two metres keeps the deer out."/>`)
  expect(refusedNotWritten(first.refused)).toEqual([])
  expect(await thread(fence)).toMatchObject({ reply: 'Two metres keeps the deer out.' })
  fenceTitle = (await thread(fence)).title
  expect(fenceTitle).not.toBe('Shed door paint')
  await mergeThread(shed, fence, SID)
  expect((await thread(shed)).mergedInto?.id).toBe(fence)
}, 60_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
})

describe('a line naming a merged thread, on the thread it went into', () => {
  it('without apart: its state and summary are written there, never its title; the merged thread stays merged', async () => {
    const out = await turn('Fence first, then the shed door in blue.', `<walnut-card thread="${shed}" state="answered" title="Shed door paint" summary="Fence posts Monday, the shed door in blue after."/>`)
    expect(refusedNotWritten(out.refused).filter((r) => r.thread === fence).map((r) => r.reason)).toEqual([expect.stringContaining(`${shed} was merged into ${fence}`)])
    expect(await thread(fence)).toMatchObject({ title: fenceTitle, state: 'answered', reply: 'Fence posts Monday, the shed door in blue after.' })
    expect((await thread(shed)).mergedInto?.id).toBe(fence)
  })

  it('with apart: nothing of it is written there, the session is told to thread_split it; the merged thread stays merged', async () => {
    const before = await thread(fence)
    const out = await turn('The shed door is its own job.', `<walnut-card thread="${shed}" state="working" title="Shed door paint" summary="Sanding the shed door first." apart="painting the shed is its own job"/>`)
    const told = refusedNotWritten(out.refused).filter((r) => r.thread === fence).map((r) => r.reason)
    expect(told).toEqual([expect.stringContaining('thread_split')])
    expect(told[0]).toContain(shed)
    const after = await thread(fence)
    expect(after).toMatchObject({ title: fenceTitle, state: before.state, reply: 'Fence posts Monday, the shed door in blue after.' })
    expect((await thread(shed)).mergedInto?.id).toBe(fence)
  })
})
