/**
 * What a session shipped while the leader was away, read before its held close runs
 * (offline-merge/held-close-ships.ts catchUpShips), through the REAL transcript read
 * (session-history.ts over the local reader). Round 1 review, finding 2: it read the last 4 MiB
 * counted from the file's end, never a subagent's commands, passed the gate when the transcript or
 * the session record was missing, and read a land whose result was cut short as done.
 *
 *   stretch   the whole stretch from `since` (the leader's clock, moved to the host's) to the close's
 *             call is read: an early land in a long transcript, and in one over the read ceiling
 *             (read back window by window); a land before `since` or after the call is not counted
 *   subagent  a subagent's land counts, as the online hook counts it (the stream carries a subagent's
 *             calls); a team agent (`name@team`) runs as its own session and is not read here
 *   unknown   a session the leader has no record of, a transcript not found, a subagent's transcript
 *             not found, a read past its deadline: ShipsUnknown, never a pass
 *   cut       a land whose result the transcript keeps cut short counts as shipped unless its head
 *             says it failed; a land seen started and settled now is settled
 *   owner     a ship recorded for another task (the session's work before) stays that task's
 *   one read  one read per held close at a time: a try while it runs starts none, the next try uses
 *             its result; past its deadline it stops at its next step, and only then is it read anew
 *   not yet   a read its host cannot answer now, or one that has not ended, is marked not yet (the
 *             drain takes no try for it); a read that failed for itself, or ended past its deadline, is not
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-held-close-ships'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const CWD = '/tmp/held-close-ships-project'
const known = vi.hoisted(() => new Set<string>())
vi.mock('../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async (sid: string) => (known.has(sid) ? { claudeSessionId: sid, taskId: 'mtaskaaa-0001', cwd: '/tmp/held-close-ships-project' } : null),
}))
vi.mock('../../src/core/usage-watch/runtime.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/usage-watch/runtime.js')>()), realUseOn: async () => true,
}))

import { CLAUDE_HOME } from '../../src/constants.js'
import { encodeProjectPath, _resetHistoryCacheForTesting } from '../../src/core/session-history.js'
import { recordShip, shipsOf } from '../../src/core/usage-watch/ships.js'
import { ShipsUnknown, catchUpShips, _setHeldCloseReadersForTesting, type ShipStretch } from '../../src/core/offline-merge/held-close-ships.js'
import type { SessionHistoryMessage } from '../../src/core/history-parse.js'

const OWN = 'mtaskaaa-0001'
const tmpBase = CLAUDE_HOME as string
const prevLimit = process.env.WALNUT_MAX_FILE_READ_BYTES
const T0 = Date.parse('2026-12-08T01:00:00.000Z')
const SINCE = T0 + 10 * 60_000
const CALL = T0 + 6 * 60 * 60_000
let n = 0

const iso = (ms: number) => new Date(ms).toISOString()
const dirOf = (sid: string) => path.join(tmpBase, 'projects', encodeProjectPath(CWD))
async function writeJsonl(file: string, lines: unknown[]): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  await fsp.writeFile(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}
const said = (text: string, at: number) => ({ type: 'assistant', uuid: `a-${++n}`, timestamp: iso(at), message: { role: 'assistant', id: `msg_${n}`, content: [{ type: 'text', text }] } })
/** A Bash call and its result: two lines, as Claude Code writes them. */
function bash(id: string, command: string, result: string, at: number): unknown[] {
  return [
    { type: 'assistant', uuid: `a-${++n}`, timestamp: iso(at), message: { role: 'assistant', id: `msg_${n}`, content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } },
    { type: 'user', uuid: `u-${++n}`, timestamp: iso(at + 1_000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: result }] } },
  ]
}
/** A subagent call (Task) whose result names its transcript's agent id. */
function task(id: string, agentId: string, at: number): unknown[] {
  return [
    { type: 'assistant', uuid: `a-${++n}`, timestamp: iso(at), message: { role: 'assistant', id: `msg_${n}`, content: [{ type: 'tool_use', id, name: 'Task', input: { description: 'land it', prompt: 'Land the change.', subagent_type: 'general-purpose' } }] } },
    { type: 'user', uuid: `u-${++n}`, timestamp: iso(at + 60_000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Landed.\nagentId: ${agentId} (for resuming to continue this agent's work if needed)` }] } },
  ]
}
/** Turns of talk, about `bytes` long, between `from` and `to`. */
function talk(bytes: number, from: number, to: number): unknown[] {
  const count = Math.max(1, Math.ceil(bytes / 600))
  return Array.from({ length: count }, (_, i) => said(`working ${i} ${'z'.repeat(480)}`, from + Math.floor(((to - from) * i) / count)))
}
async function session(lines: unknown[]): Promise<string> {
  const sid = `5e55a0${String(++n).padStart(2, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`
  known.add(sid)
  await writeJsonl(path.join(dirOf(sid), `${sid}.jsonl`), lines)
  return sid
}
const catchUp = (sid: string, over: Partial<Parameters<typeof catchUpShips>[0]> = {}) =>
  catchUpShips({ sid, taskId: OWN, untilHostMs: CALL, sinceMs: SINCE, offsetMs: 0, ...over })
const shipped = () => shipsOf(OWN).map((s) => [s.key, s.state]).sort()
/** Transcript rows as the reader parses them (history-parse.ts), for the readers' seam. */
const landRow = (id: string, at: number): SessionHistoryMessage => ({
  role: 'assistant', text: 'Landing.', timestamp: iso(at), tools: [{ name: 'Bash', input: { command: 'walnut-dev land' }, toolUseId: id, result: 'land: main now holds the commit' }],
} as SessionHistoryMessage)
const agentRow = (id: string, agentId: string): SessionHistoryMessage => ({
  role: 'assistant', text: 'Delegating.', timestamp: iso(SINCE + 60_000), tools: [{ name: 'Task', input: {}, toolUseId: id, agentId }],
} as SessionHistoryMessage)

beforeEach(async () => {
  await fsp.rm(tmpBase, { recursive: true, force: true })
  await fsp.mkdir(tmpBase, { recursive: true })
  _resetHistoryCacheForTesting()
  // The real readers; a try waits for the read to end (a slow host read here is load, not the case under test).
  _setHeldCloseReadersForTesting({ waitMs: 60_000 })
  const { usageDb } = await import('../../src/core/usage-watch/store.js')
  usageDb(undefined, (d) => { d.prepare('DELETE FROM ships').run() })
})
afterEach(async () => {
  _setHeldCloseReadersForTesting(null)
  if (prevLimit === undefined) delete process.env.WALNUT_MAX_FILE_READ_BYTES
  else process.env.WALNUT_MAX_FILE_READ_BYTES = prevLimit
  await fsp.rm(tmpBase, { recursive: true, force: true }).catch(() => {})
})

describe('the ships of the away stretch, read whole from `since` to the close\'s call', () => {
  it('a land early in a long transcript is counted; one before `since` or after the call is not', async () => {
    const sid = await session([
      ...bash('toolu_before', 'walnut-dev land', 'land: main now holds the commit', SINCE - 60_000),
      ...bash('toolu_early', 'walnut-dev land', 'land: main now holds the commit', SINCE + 60_000),
      // Past the 4 MiB a tail read took.
      ...talk(5 * 1024 * 1024, SINCE + 120_000, CALL - 60_000),
      ...bash('toolu_after', 'walnut-dev land', 'land: main now holds the commit', CALL + 60_000),
    ])
    expect(await catchUp(sid)).toBe(1)
    expect(shipped()).toEqual([['toolu_early', 'done']])
  }, 60_000)

  it('a transcript over the read ceiling is read back window by window to `since`', async () => {
    process.env.WALNUT_MAX_FILE_READ_BYTES = '16384'
    const sid = await session([
      ...talk(4_000, T0, SINCE - 120_000),
      ...bash('toolu_early', 'walnut-dev land', 'land: main now holds the commit', SINCE + 60_000),
      ...talk(120_000, SINCE + 120_000, CALL - 60_000),
    ])
    expect(await catchUp(sid)).toBe(1)
    expect(shipped()).toEqual([['toolu_early', 'done']])
  }, 60_000)

  it('the leader\'s `since` is moved to the host\'s clock by the drain\'s offset', async () => {
    const sid = await session([...bash('toolu_skewed', 'walnut-dev land', 'land: main now holds the commit', SINCE - 60_000)])
    // The host's clock runs 2 minutes behind: its land a minute before `since` (its time) is after it.
    expect(await catchUp(sid, { offsetMs: 120_000 })).toBe(1)
  })

  it('a subagent\'s land counts, as the online hook counts it; its transcript not found is not a pass', async () => {
    const sid = await session([...task('toolu_task', 'a1b2c3d4', SINCE + 60_000)])
    await writeJsonl(path.join(dirOf(sid), sid, 'subagents', 'agent-a1b2c3d4.jsonl'), bash('toolu_sub_land', 'walnut-dev land', 'land: main now holds the commit', SINCE + 90_000))
    expect(await catchUp(sid)).toBe(1)
    expect(shipped()).toEqual([['toolu_sub_land', 'done']])
    const lost = await session([...task('toolu_task2', 'e5f6a7b8', SINCE + 60_000)])
    await expect(catchUp(lost)).rejects.toThrow(ShipsUnknown)
    await expect(catchUp(lost)).rejects.toThrow('the transcript of its subagent e5f6a7b8 was not found')
  })

  it('not knowing is no pass: no session record, no transcript, a read past its deadline', async () => {
    await expect(catchUp('5e55a0ff-0000-4000-8000-000000000000')).rejects.toThrow(/has no record of session/)
    known.add('5e55a0fe-0000-4000-8000-000000000000')
    await expect(catchUp('5e55a0fe-0000-4000-8000-000000000000')).rejects.toThrow('its transcript was not found')
    const sid = await session([...bash('toolu_x', 'walnut-dev land', 'ok', SINCE + 60_000)])
    _setHeldCloseReadersForTesting({ stretch: () => new Promise(() => {}), deadlineMs: 50, waitMs: 300 })
    await expect(catchUp(sid)).rejects.toThrow(/did not answer within/)
    // A stretch read that could not reach back to `since` either.
    _setHeldCloseReadersForTesting({ stretch: async () => ({ rows: [], found: true, covers: false }) })
    await expect(catchUp(sid)).rejects.toThrow('could not be read back to when the server went away')
  })

  it('a land whose result is cut short counts as shipped unless its head says it failed', async () => {
    const long = `land: checks running\n${'.'.repeat(6_000)}\nland refused: a guard failed`
    const sid = await session([
      ...bash('toolu_cut', 'walnut-dev land', long, SINCE + 60_000),
      ...bash('toolu_cut_exit', 'walnut-dev land', `Exit code 1\n${'.'.repeat(6_000)}`, SINCE + 120_000),
      ...bash('toolu_whole', 'walnut-dev land', 'land refused: a guard failed', SINCE + 180_000),
    ])
    expect(await catchUp(sid)).toBe(3)
    expect(shipped()).toEqual([['toolu_cut', 'done']])
  })

  // Round 2 review, N2: the deadline answered the try and left the read running, so each try of the
  // drain started one more read of the same transcript (up to four at once).
  // 2026-12-09: a leader back after 135 minutes spent its close's three tries in 31 s while its host
  // answered no read yet, and gave the close up. A read that could not be made yet says so.
  it('a read its host cannot answer now, or one that has not ended, is marked not yet; a read that failed for itself, or ended past its deadline, is not', async () => {
    const { HistoryReadFailedError } = await import('../../src/core/session-history.js')
    const sid = await session([])
    const thrown = async () => await catchUp(sid).then(() => null, (e: unknown) => e) as ShipsUnknown
    _setHeldCloseReadersForTesting({ stretch: async () => { throw new HistoryReadFailedError('the host devbox does not answer reads now', true) } })
    const away = await thrown()
    expect(away).toBeInstanceOf(ShipsUnknown)
    expect(away.message).toContain('the host devbox does not answer reads now')
    expect(away.notYet).toBe(true)
    _setHeldCloseReadersForTesting({ stretch: async () => { throw new HistoryReadFailedError('the host devbox answered gone') } })
    expect((await thrown()).notYet).toBeUndefined()
    _setHeldCloseReadersForTesting({ stretch: () => new Promise(() => {}), waitMs: 20, deadlineMs: 60_000 })
    expect((await thrown()).notYet).toBe(true)
    // Past its deadline and not ended (it stops only at its next step): still not here yet.
    _setHeldCloseReadersForTesting({ stretch: () => new Promise(() => {}), deadlineMs: 30, waitMs: 300 })
    const late = await thrown()
    expect(late.message).toMatch(/did not answer within/)
    expect(late.notYet).toBe(true)
    // Ended past its deadline, stopped at its next step: the read was made and failed, a try.
    _setHeldCloseReadersForTesting({
      stretch: (_w, _from, halt) => new Promise((resolve, reject) => setTimeout(() => { try { halt(); resolve({ rows: [], found: true, covers: true }) } catch (e) { reject(e) } }, 120)),
      deadlineMs: 30, waitMs: 5_000,
    })
    const ended = await thrown()
    expect(ended.message).toMatch(/did not answer within/)
    expect(ended.notYet).toBeUndefined()
  }, 10_000)

  it('one read per held close at a time: a try while it runs starts no second one, and the next try uses its result', async () => {
    let answer: (s: ShipStretch) => void = () => {}
    let reads = 0
    _setHeldCloseReadersForTesting({ stretch: () => { reads++; return new Promise((r) => { answer = r }) }, waitMs: 20, deadlineMs: 60_000 })
    const sid = await session([])
    await expect(catchUp(sid)).rejects.toThrow(ShipsUnknown)
    await expect(catchUp(sid)).rejects.toThrow('its transcript was still being read')
    expect(reads).toBe(1)
    answer({ rows: [landRow('toolu_slow', SINCE + 60_000)], found: true, covers: true })
    expect(await catchUp(sid)).toBe(1)
    expect(reads).toBe(1)
    expect(shipped()).toEqual([['toolu_slow', 'done']])
  }, 10_000)

  it('past its deadline the read stops at its next step (the subagent after it is never read), and only once it stopped does a try read again', async () => {
    const subagents: string[] = []
    let answerFirst: (rows: SessionHistoryMessage[] | null) => void = () => {}
    _setHeldCloseReadersForTesting({
      stretch: async () => ({ rows: [agentRow('toolu_t1', 'aaaa1111'), agentRow('toolu_t2', 'bbbb2222')], found: true, covers: true }),
      // The first subagent's read answers only when the test says; any later one never does.
      subagent: (_w, agentId) => { subagents.push(agentId); return subagents.length === 1 ? new Promise((r) => { answerFirst = r }) : new Promise(() => {}) },
      deadlineMs: 30, waitMs: 20,
    })
    const sid = await session([])
    // Each try while it runs says so; past the deadline it says that, and none starts a second read.
    await vi.waitFor(() => expect(catchUp(sid)).rejects.toThrow(/did not answer within/), { timeout: 5_000, interval: 20 })
    expect(subagents).toEqual(['aaaa1111'])
    answerFirst([])
    // The read stops there: its second subagent is never read. The try after it stopped reads anew.
    await vi.waitFor(async () => { await catchUp(sid).catch(() => undefined); expect(subagents.length).toBe(2) }, { timeout: 5_000, interval: 20 })
    expect(subagents).toEqual(['aaaa1111', 'aaaa1111'])
  }, 10_000)

  it('a land the runner saw start is settled now; a key recorded for another task stays that task\'s', async () => {
    recordShip({ taskId: OWN, key: 'toolu_started', at: SINCE + 60_000, how: 'walnut-dev land', state: 'started' })
    recordShip({ taskId: 'mtaskbbb-0002', key: 'toolu_theirs', at: SINCE + 30_000, how: 'walnut-dev land', state: 'done' })
    const sid = await session([
      ...bash('toolu_theirs', 'walnut-dev land', 'land: main now holds the commit', SINCE + 30_000),
      ...bash('toolu_started', 'walnut-dev land', 'Exit code 1\nland refused', SINCE + 60_000),
    ])
    expect(await catchUp(sid)).toBe(1)
    expect(shipped()).toEqual([])
    expect(shipsOf('mtaskbbb-0002').map((s) => s.key)).toEqual(['toolu_theirs'])
  })
})
