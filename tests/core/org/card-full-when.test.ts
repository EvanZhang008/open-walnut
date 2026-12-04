/**
 * When the answered card read runs, and when what it finds is told (src/core/org/card-full.ts; 2026-12-04,
 * production: three tellings in twenty minutes, three wrong). One card was told the same gap twice, in other
 * words, once per line its writer wrote; another was read when the status answer that ended it put it back
 * in his sight on words a day old (its close refused, the fallback written answered). So:
 *   - a line that closes a thread, and a thread only Walnut moved, are not read (linesToRead);
 *   - the same face as a card's last read is not read again;
 *   - a gap told already for a card is not told again in other words (sameGap).
 * The model is stubbed through the thread check's read seam `whole`. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-full-when'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js'
import { cardFullSettled, clearCardFull, linesToRead, opCardRead, readAnswered } from '../../../src/core/org/card-full.js'
import { mergeFullTold, normalizeFullTold, sameGap } from '../../../src/core/org/card-full-told.js'
import { clearWholeVerdicts } from '../../../src/core/org/card-whole.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { emptyThreads, openThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { readThreads } from '../../../src/core/org/threads-store.js'
import { applyThreadLines } from '../../../src/core/sessions/status-threads.js'
import { clearRiding } from '../../../src/core/sessions/status-riding.js'
import { resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { resetLineAsks } from '../../../src/core/sessions/status-thread-asked.js'

const AT = '2026-12-04T10:00:00.000Z'
const TASK = 'garden-when-task'
const BY = `task:${TASK}`
const REVIEWS = 'The drip-line timer change is finished: it waters at 6 am instead of 7. It started four reviews of its own; their conclusions are awaited.'

let calls = 0
let gap = 'the four reviews it started are not named or described'
beforeEach(async () => {
  setExperimentConfigReader(async () => ({ experimental: { threads_card_full: true, threads_card_whole: true } }))
  calls = 0
  gap = 'the four reviews it started are not named or described'
  setAuditReadOverride('whole', async () => { calls++; return `Cannot place: reviews\nMISSING: ${gap}` })
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(() => { setAuditReadOverride('whole', null); clearWholeVerdicts(); clearCardFull(); clearRiding(); resetToldRefusals(); resetLineAsks() })
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

const answered = (reply: string): OrgThread =>
  openThread(emptyThreads('vp'), { title: 'Drip-line timer change', text: 'The timer change starts today.', from: 'task', state: 'answered', reply }, BY, AT).thread

describe('the same gap in other words (sameGap)', () => {
  it('two wordings of one gap are one; another thing of the same count or kind is not', () => {
    expect(sameGap('the four reviews it started are not named or described', 'which 4 reviews it opened, and what each covers')).toBe(true)
    expect(sameGap('which 2 reviewers were messaged', 'the two reviewers the title says were messaged, not named')).toBe(true)
    expect(sameGap('which 2 reviewers were messaged', 'the 2 checks that still fail')).toBe(false)
    expect(sameGap('which 2 tickets wait for approval', 'which 3 tickets were dropped')).toBe(false)
    // Too few words that say which thing, or a script with no spaces: never the same, so it is told as before.
    expect(sameGap('which ones', 'which ones')).toBe(false)
    expect(sameGap('\u54ea\u56db\u4e2a\u8bc4\u5ba1', '\u56db\u4e2a\u8bc4\u5ba1\u662f\u4ec0\u4e48')).toBe(false)
  })

  it('the gaps told are kept with the card; a record an older version wrote (no gaps) reads as before', () => {
    expect(normalizeFullTold({ count: 1, sigs: ['a'], at: AT })).toEqual({ count: 1, sigs: ['a'], at: AT })
    expect(normalizeFullTold({ count: 1, sigs: ['a'], gaps: ['which 4 reviews', 7], at: AT })).toEqual({ count: 1, sigs: ['a'], gaps: ['which 4 reviews'], at: AT })
    const later = new Date(Date.parse(AT) + 60_000).toISOString()
    expect(mergeFullTold({ count: 1, sigs: ['a'], gaps: ['which 4 reviews'], at: AT }, { count: 2, sigs: ['b'], gaps: ['who the approver is'], at: later }))
      .toEqual({ count: 2, sigs: ['a', 'b'], gaps: ['which 4 reviews', 'who the approver is'], at: later })
  })
})

describe('a card told a gap is not told it again in other words, nor read again on the same words', () => {
  it('the writer\'s next line, the same gap in other words: read, not told; another gap: told', async () => {
    const t = answered(REVIEWS)
    expect((await opCardRead({ taskId: TASK, by: BY, before: undefined, after: t, door: 'thread_update' })).card_note).toMatch(/four reviews/)
    const next = { ...t, reply: 'No news yet: the change still waits for the four reviews it opened.' }
    gap = 'which 4 reviews it opened, and what each covers'
    expect(await readAnswered({ taskId: TASK, before: t, after: next, door: 'card_line' })).toEqual({ note: null, verdict: 'missing' })
    expect(calls).toBe(2)
    gap = 'who approves the merge'
    const third = { ...t, reply: `${REVIEWS} Someone approves the merge after them.` }
    expect((await readAnswered({ taskId: TASK, before: next, after: third, door: 'card_line' })).note).toMatch(/who approves the merge/)
  })

  it('a gap told, then read whole, then back: news again, told', async () => {
    const t = answered(REVIEWS)
    expect((await opCardRead({ taskId: TASK, by: BY, before: undefined, after: t, door: 'thread_update' })).card_note).toMatch(/four reviews/)
    setAuditReadOverride('whole', async () => { calls++; return 'Cannot place: nothing\nWHOLE' })
    expect(await opCardRead({ taskId: TASK, by: BY, before: t, after: { ...t, reply: `${REVIEWS} Each is named in the next card.` }, door: 'thread_update' })).toEqual({ card_whole: true })
    setAuditReadOverride('whole', async () => { calls++; return `Cannot place: reviews\nMISSING: ${gap}` })
    expect((await opCardRead({ taskId: TASK, by: BY, before: t, after: { ...t, reply: `${REVIEWS} Again.` }, door: 'thread_update' })).card_note).toMatch(/four reviews/)
  })

  it('the same face as its last read is not read again: no model call', async () => {
    gap = ''
    setAuditReadOverride('whole', async () => { calls++; return 'Cannot place: nothing\nWHOLE' })
    const t = answered(REVIEWS)
    expect(await readAnswered({ taskId: TASK, before: { ...t, state: 'pending' }, after: t, door: 'status_line' })).toMatchObject({ verdict: 'whole' })
    clearWholeVerdicts()
    expect(await readAnswered({ taskId: TASK, before: { ...t, state: 'working' }, after: t, door: 'status_line' })).toEqual({ note: null, verdict: 'skipped' })
    expect(calls).toBe(1)
  })

  it('a gap read but never told settles nothing: the same words are read again', async () => {
    const t = answered(REVIEWS)
    expect((await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'status_line' })).note).toMatch(/four reviews/)
    expect((await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'status_line' })).note).toMatch(/four reviews/)
    expect(calls).toBe(2)
  })
})

describe('which threads a write\'s lines changed are read (linesToRead)', () => {
  it('a thread a line wrote words, a state or a title on, or opened; never a close, a mark alone or Walnut\'s own move', () => {
    const had = new Set(['th-a', 'th-b', 'th-c', 'th-d', 'th-e'])
    const writes = [
      { id: 'th-a', patch: { state: 'answered' as const, reply: 'Done.' } },
      { id: 'th-b', patch: { close: 'dropped' as const } },
      { id: 'th-c', patch: { known: 'all' as const } },
      { id: 'th-e', patch: { title: 'Shed roof, re-felted' } },
    ]
    // th-d: only the ask's place moved (Walnut's own); th-new: opened by the answer.
    expect(linesToRead(['th-a', 'th-b', 'th-c', 'th-d', 'th-e', 'th-new'], writes, had)).toEqual(['th-a', 'th-e', 'th-new'])
  })

  it('a done line whose close the card refuses: the fallback brings it back answered on its old words, and it is not read', async () => {
    // A subject the task opened, his question on it answered a day ago and no reaction since; it waits, out of his sight.
    const DAY_AGO = new Date(Date.now() - 86_400_000).toISOString()
    const id = 'th-0000c1d0e1'
    const t = {
      id, title: 'Two reviewers on the seed team messaged for approval', titled: true, state: 'pending', reply: 'The change is merged; it goes out in Saturday\'s update window.', replyAt: DAY_AGO, reply_by: BY,
      opener: { text: 'Asking two reviewers for approval.', at: DAY_AGO, by: BY, from: 'task' },
      messages: [{ id: 'tm-c1d0e1', at: DAY_AGO, text: 'who did you ask?', via: 'chat', answer: { text: 'Two reviewers of the seed team.', at: DAY_AGO } }],
      createdAt: DAY_AGO, updatedAt: DAY_AGO, by: 'agent',
    } as unknown as OrgThread
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, `${TASK}.json`), JSON.stringify({ version: 1, taskId: TASK, threads: [t] } satisfies ThreadsFile))
    const changed = await applyThreadLines(TASK, { threads: [{ id, title: t.title, state: 'done' }] }, undefined, undefined, 'garden-when-session')
    await cardFullSettled()
    const now = (await readThreads(TASK)).threads.find((x) => x.id === id)!
    // The close was refused and the fallback wrote it answered, its words as they stood: the write changed it, the read never ran.
    expect(changed).toContain(id)
    expect(now.closed).toBeUndefined()
    expect(now.state).toBe('answered')
    expect(now.reply).toBe(t.reply)
    expect(calls).toBe(0)
  })
})
