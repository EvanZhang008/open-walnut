/**
 * After a leader restart, an older page takes the window still being written from its copy on disk
 * only when every row up to the held one, that row included, is frozen: no later line can change it
 * (src/core/sessions/host-history-final-range.ts heldRowWindow, rowsFrozen). A row still in the CLI's
 * queue moves to where the CLI takes it, the newest reply can gain lines, a tool waits for its result,
 * a background agent's run ends with a later notification: a copy holding one of these up to the held
 * row is not the file's answer now, and the page asks its host for the window.
 *
 * Both ends are real in one process (tests/core/sessions/final-range-fixture.ts).
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-history-held-row-frozen'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const hostRows = vi.hoisted(() => new Map<string, Record<string, unknown>>())
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getSessionByClaudeId: async (sid: string) => hostRows.get(sid) ?? null,
}))

import fsp from 'node:fs/promises'
import { readSessionHistoryBefore } from '../../../src/core/session-history-pages.js'
import { heldAtCompaction, rowsFrozen } from '../../../src/core/sessions/host-history-final-range.js'
import { _resetKeptHostAnswersForTesting } from '../../../src/core/sessions/host-history-kept.js'
import { newPageTally, runWithPageTally } from '../../../src/core/hosts/read-progress.js'
import type { SessionHistoryMessage } from '../../../src/core/session-history.js'
import {
  CWD, HELD, HOST, SID, TURNS, WINDOW, heldTs, local, probe, reads, restartLeader, sent, transcriptPath, turns, useFinalRangeFixture, want,
} from './final-range-fixture.js'

useFinalRangeFixture(hostRows)
const line = (o: Record<string, unknown>) => JSON.stringify(o)
/** A moment of the fixture's session: turn i's question is at(i * 2000), its answer at(i * 2000 + 1000). */
const at = (ms: number) => new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + ms).toISOString()
const WINDOW_ASK = [[2 * WINDOW, 3 * WINDOW]]

/** The page before `beforeId` after a leader restart, with what it asked of its host and its tally. */
async function pageAfterRestart(beforeId: string, before: string): Promise<{ asked: unknown[]; heldCopies: number }> {
  await restartLeader()
  await probe()
  sent.length = 0
  const tally = newPageTally()
  await runWithPageTally(tally, () => readSessionHistoryBefore(SID, CWD, HOST, before, want(beforeId)))
  return { asked: reads().map((s) => s.args), heldCopies: tally.heldCopies }
}

describe('after a leader restart, a window copy holding a row a later line still changes is not taken', () => {
  it('a background agent run before the held row: the window is asked', async () => {
    const agent = [
      line({ type: 'assistant', uuid: 'fbg-a', parentUuid: 'fa2400', timestamp: at(2400 * 2000 + 1500), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_bg1', name: 'Agent', input: { description: 'look around', prompt: 'look' } }] } }),
      line({ type: 'user', uuid: 'fbg-u', parentUuid: 'fbg-a', timestamp: at(2400 * 2000 + 1600), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bg1', content: 'Async agent launched' }] } }),
    ].join('\n') + '\n'
    await fsp.writeFile(transcriptPath(), turns(0, 2401) + agent + turns(2401, TURNS))
    await probe()
    const first = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    expect(first?.messages.some((m) => m.tools?.some((t) => t.toolUseId === 'toolu_bg1' && !t.bgTaskFinished))).toBe(true)
    expect(await pageAfterRestart(`fu${HELD}`, heldTs())).toEqual({ asked: WINDOW_ASK, heldCopies: 0 })
  })

  it('a tool still waiting for its result before the held row: the window is asked', async () => {
    const waiting = line({ type: 'assistant', uuid: 'fw-a', parentUuid: 'fa2400', timestamp: at(2400 * 2000 + 1500), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_w1', name: 'Bash', input: { command: 'sleep 1' } }] } }) + '\n'
    await fsp.writeFile(transcriptPath(), turns(0, 2401) + waiting + turns(2401, TURNS))
    await probe()
    const first = await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    expect(first?.messages.some((m) => m.tools?.some((t) => t.toolUseId === 'toolu_w1' && t.result === undefined))).toBe(true)
    expect(await pageAfterRestart(`fu${HELD}`, heldTs())).toEqual({ asked: WINDOW_ASK, heldCopies: 0 })
  })

  it('the held row itself the newest reply when the copy was taken (it can still gain lines): the window is asked', async () => {
    await fsp.writeFile(transcriptPath(), turns(0, HELD + 1))
    const held = `fa${HELD}`
    const heldAt = at(HELD * 2000 + 1000)
    expect((await local(2 * WINDOW, 3 * WINDOW))?.messages.find((m) => m.msgId === held)?.unsettled).toBe(true)
    await probe()
    expect((await readSessionHistoryBefore(SID, CWD, HOST, heldAt, want(held)))?.messages.length).toBeGreaterThan(0)
    // The session goes on: the reply is settled now, the copy says otherwise.
    await fsp.appendFile(transcriptPath(), turns(HELD + 1, TURNS))
    expect(await pageAfterRestart(held, heldAt)).toEqual({ asked: WINDOW_ASK, heldCopies: 0 })
  })

  it('the held row itself still in the CLI\'s queue, the reply before it the newest: the window is asked', async () => {
    const LATER = 'and one more thing'
    const op = (operation: string, ms: number, content?: string) => line({ type: 'queue-operation', operation, timestamp: at(ms), sessionId: SID, ...(content ? { content } : {}) })
    // The CLI logs where it takes a queued line (a dequeue before the held turn), and the later send waits.
    const lines = turns(0, HELD).split('\n').filter(Boolean)
    const heldTurn = turns(HELD, HELD + 1).split('\n').filter(Boolean)
    const userText = (JSON.parse(heldTurn[0]!) as { message: { content: string } }).message.content
    const text = [...lines, op('enqueue', HELD * 2000, userText), op('dequeue', HELD * 2000), ...heldTurn, op('enqueue', HELD * 2000 + 500, LATER)].join('\n') + '\n'
    await fsp.writeFile(transcriptPath(), text)
    const queued = (await local(2 * WINDOW, 3 * WINDOW))?.messages.find((m) => m.queued)
    expect(queued).toMatchObject({ role: 'user', text: LATER, unsettled: true })
    await probe()
    expect((await readSessionHistoryBefore(SID, CWD, HOST, queued!.timestamp, want(queued!.msgId!)))?.messages.length).toBeGreaterThan(0)
    // The CLI takes it, and the session goes on.
    await fsp.appendFile(transcriptPath(), [
      op('dequeue', HELD * 2000 + 1500),
      line({ type: 'user', uuid: 'fq-u', parentUuid: `fa${HELD}`, timestamp: at(HELD * 2000 + 1500), message: { role: 'user', content: LATER } }),
    ].join('\n') + '\n' + turns(HELD + 1, TURNS))
    // The window is asked first (the held id is gone from it now: the page looks again from a new probe).
    const page = await pageAfterRestart(queued!.msgId!, queued!.timestamp)
    expect({ first: page.asked[0], heldCopies: page.heldCopies }).toEqual({ first: WINDOW_ASK[0], heldCopies: 0 })
  })

  // 2026-12-12 review: the host's confirmation of this run outlives the copy (the idle drop, the
  // budget). With none in memory and none vouched on disk, the page threw reading the missing copy.
  it('the window confirmed in this run, its copy gone from memory and from disk: the window is asked, the page never fails', async () => {
    await probe()
    await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    await _resetKeptHostAnswersForTesting()
    await probe()
    sent.length = 0
    const tally = newPageTally()
    const page = await runWithPageTally(tally, () => readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`)))
    expect(page?.messages.length).toBeGreaterThan(0)
    expect({ asked: reads().map((s) => s.args), heldCopies: tally.heldCopies }).toEqual({ asked: WINDOW_ASK, heldCopies: 0 })
  })

  it('every row up to the held one frozen (the control): the window comes from its copy', async () => {
    await probe()
    await readSessionHistoryBefore(SID, CWD, HOST, heldTs(), want(`fu${HELD}`))
    expect(await pageAfterRestart(`fu${HELD}`, heldTs())).toEqual({ asked: [], heldCopies: 1 })
  })
})

describe('heldAtCompaction: a page held at a compaction asks its host', () => {
  const row = (o: Partial<SessionHistoryMessage> = {}): SessionHistoryMessage => ({ role: 'assistant', text: 'x', ...o }) as SessionHistoryMessage
  const boundary = row({ role: 'system', systemVariant: 'compact', text: 'Context compacted' } as never)
  const summary = row({ role: 'user', injected: true, text: 'This session is being continued' } as never)
  // The CLI writes the boundary, the summary, then the /compact line, shown above the boundary: a
  // copy taken between those writes lacks that line.
  const rows = [row(), row(), boundary, summary, row()]
  it.each([
    ['the boundary', 2, true],
    ['the summary after it', 3, true],
    ['the row after the summary', 4, false],
    ['a row before the boundary', 1, false],
    ['the first row', 0, false],
  ] as const)('held at %s: %s', (_what, at, held) => {
    expect(heldAtCompaction(rows, at)).toBe(held)
  })
})

describe('rowsFrozen: rows no later line changes', () => {
  const row = (o: Partial<SessionHistoryMessage> = {}): SessionHistoryMessage => ({ role: 'assistant', text: 'x', ...o }) as SessionHistoryMessage
  const tool = (o: Record<string, unknown>) => row({ tools: [{ name: 'Bash', toolUseId: 'toolu_1', input: {}, ...o }] as never })
  it.each([
    ['settled rows', [row(), tool({ result: 'ok' })], true],
    ['a background agent proven stopped', [row({ tools: [{ name: 'Agent', toolUseId: 'toolu_2', input: {}, result: 'launched', bgTaskFinished: true }] as never })], true],
    ['a row still in the CLI\'s queue', [row(), row({ role: 'user', queued: true })], false],
    ['a row marked unsettled only (the newest reply)', [row({ unsettled: true }), row()], false],
    ['a tool waiting for its result', [tool({})], false],
    ['a background agent not proven stopped', [row({ tools: [{ name: 'Agent', toolUseId: 'toolu_2', input: {}, result: 'launched' }] as never })], false],
  ] as const)('%s: %s', (_what, rows, frozen) => {
    expect(rowsFrozen(rows as unknown as SessionHistoryMessage[])).toBe(frozen)
  })
})
