/**
 * What a task is told of the open asks and the news around it (src/core/same-ask-tree.ts,
 * src/core/sessions/matter-news.ts), by the one rule of a card's words (sessions/card-end.ts mayBeToldIn).
 *
 * A task that was told of a place by its ids alone, because its words may not leave their area, read those same
 * words in the question at its next turn end, in a refusal, or in the note about another team's news. So for each
 * text here: a task of its own area is told in full, of whatever project and kept local or not, and nothing is said of
 * one of another area. A task below the reader is told to it: a lead reads the asks of its own subtasks.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('told-tree-asks', { IS_EPHEMERAL: true }))

import { WALNUT_HOME } from '../../src/constants.js'
import { log } from '../../src/logging/index.js'
import { refuseSameAsk, sameAskQuestionFor, toldIn } from '../../src/core/same-ask-tree.js'
import { matterNewsBody } from '../../src/core/sessions/matter-news.js'
import { addTask, taskStoreSnapshot, updateTaskRaw } from '../../src/core/task-manager.js'

const PRIVATE = { sync_hold: { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' } }
const now = () => new Date().toISOString()
let n = 0

async function task(title: string, over: Record<string, unknown> = {}, tags: string[] = []): Promise<string> {
  n += 1
  const id = (await addTask({ title: `${title} ${n}`, project: 'Terraces', ...(tags.length ? { tags } : {}) } as never)).task.id
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', ...over } as never, { source: 'test' })
  return id
}
const asks = (ask: string) => ({ phase: 'NEED_ACTION', user_status: { state: 'needs', source: 'session', ask, at: now() }, status_report: { state: 'needs', ask, at: now() } })
const refusal = (p: Promise<void>): Promise<string> => p.then(() => '', (err: Error) => err.message)

/** The other task: where it stands to the reader, which may read its words. */
const PAIRS: Array<[string, Record<string, unknown>]> = [
  ['of the same project, kept local', { ...PRIVATE }],
  ['of another project, kept local', { project: 'Sheds', ...PRIVATE }],
  ['of another project, with no mark', { project: 'Sheds' }],
]
/** Of another area: no text here says a word of it. */
const WALLED = { project: 'Sheds', router_area_id: 'area-kitchen' }
const ASK = 'Lay slate or gravel on the lower terrace path before the frost?'

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
}, 60_000)
beforeEach(() => { vi.restoreAllMocks() })
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }) })

/** A reader, and a task of another team that asks him about the ticket the reader works on. */
async function sameTicket(over: Record<string, unknown>): Promise<{ reader: string; other: string; ask: string }> {
  const ticket = `TKT-${8000 + n}`, ask = `Lay slate or gravel on the lower terrace path for ${ticket}?`
  const reader = await task('Wall repair', {}, [`ticket:${ticket}`])
  const top = await task('Path works', { project: over.project ?? 'Terraces' })
  return { reader, ask, other: await task('Lower path', { ...asks(ask), parent_task_id: top, ...over }, [`ticket:${ticket}`]) }
}

/** A reader and another task beside it, under one lead that asks nothing. */
async function beside(over: Record<string, unknown>, reader: Record<string, unknown> = {}): Promise<{ reader: string; other: string; lead: string }> {
  const lead = await task('Terrace lead')
  const other = await task('Lower path', { ...asks(ASK), parent_task_id: lead, ...over })
  return { lead, other, reader: await task('Terrace plan', { parent_task_id: lead, ...reader }) }
}

describe.each(PAIRS)('an open ask of a task beside it %s', (_pair, over) => {
  it('is listed with its words in the question at a turn\'s end', async () => {
    const info = vi.spyOn(log.task, 'info')
    const { reader, other } = await beside(over)
    const q = await sameAskQuestionFor(reader)
    for (const word of [ASK, 'Lower path', other]) expect(q).toContain(word)
    const left = info.mock.calls.filter(([, d]) => JSON.stringify(d ?? {}).includes(other))
    expect(left).toHaveLength(0)
  })

  it('is named with its words in the refusal of an ask about the same ticket', async () => {
    const { reader, other, ask } = await sameTicket(over)
    const why = await refusal(refuseSameAsk(reader, ask, 'report'))
    expect(why).toContain('already asks the user about')
    for (const word of [other, 'Lower path', `"${ask}"`]) expect(why).toContain(word)
    expect(why).not.toContain(`(task_get {"id":"${other}"} reads it)`)
  })

  it('its title is told to the task folded under it, and the list never says that nothing is open', async () => {
    const { lead, other } = await beside(over)
    for (const answered of [false, true]) {
      const reader = await task('Terrace plan', { parent_task_id: lead, user_status: { state: 'waiting', source: 'session', at: now(), sameAsk: { id: other, title: 'Lower path', ask: ASK, ...(answered ? { answered: true } : {}) } } })
      const q = await sameAskQuestionFor(reader)
      expect(q).toContain(answered ? 'The user answered your ask through [' : 'Walnut shows your ask as the same as the one of [')
      expect(q).toContain(`[${other}]`)
      expect(q).toContain('Lower path')
      expect(q).not.toContain('\n- (none you may be told of)\n')
      expect(q).not.toContain('none open now')
    }
  })
})

it('a list with nothing left out and nothing open says so', async () => {
  const lead = await task('Terrace lead')
  const other = await task('Lower path', { parent_task_id: lead })
  const reader = await task('Terrace plan', { parent_task_id: lead, user_status: { state: 'waiting', source: 'session', at: now(), sameAsk: { id: other, title: 'Lower path', ask: ASK, answered: true } } })
  expect(await sameAskQuestionFor(reader)).toContain('\n- (none open now)\n')
})

it('an open ask of a task of another area: no word of it in the question, and no refusal for it', async () => {
  const { reader, other } = await beside(WALLED)
  const q = await sameAskQuestionFor(reader)
  for (const word of [ASK, 'Lower path', other]) expect(q).not.toContain(word)
  const ticket = await sameTicket(WALLED)
  expect(await refusal(refuseSameAsk(ticket.reader, ticket.ask, 'report'))).toBe('')
})

describe('an open ask of a task below it', () => {
  it.each(PAIRS)('is told with its words in the question, and the same words asked by the reader are written: a subtask %s', async (_pair, over) => {
    const reader = await task('Terrace plan')
    const other = await task('Lower path', { ...asks(ASK), parent_task_id: reader, ...over })
    const q = await sameAskQuestionFor(reader)
    expect(q).toContain(`- [${other}] Lower path`)
    expect(q).toContain(`(your subtask): "${ASK}"`)
    expect(await refusal(refuseSameAsk(reader, ASK, 'report'))).toBe('')
  })

  it('a lead in the Inbox reads its own subtask kept local, and a task beside it kept local; none of another area', async () => {
    const top = await task('Garden year', { project: 'Inbox' })
    const lead = await task('Terrace plan', { project: 'Inbox', parent_task_id: top })
    const below = await task('Lower path', { project: 'Inbox', parent_task_id: lead, ...asks(ASK), ...PRIVATE })
    const apart = await task('Birthday bench', { project: 'Inbox', parent_task_id: top, ...asks('Paint the bench green or blue?'), ...PRIVATE })
    const walled = await task('Orchard gate', { project: 'Inbox', parent_task_id: top, ...asks('Paint the gate red or white?'), router_area_id: 'area-orchard' })
    const q = await sameAskQuestionFor(lead)
    expect(q).toContain(`- [${below}] Lower path`)
    expect(q).toContain(ASK)
    expect(q).toContain(`- [${apart}] Birthday bench`)
    expect(q).not.toContain(walled)
    expect(q).not.toMatch(/Orchard gate|red or white/)
  })
})

describe.each(PAIRS)('news on the same matter from a task %s', (_pair, over) => {
  const SAID = 'The drain under the wall is clear again since noon'
  async function pair(): Promise<{ reader: string; other: string; ticket: string }> {
    const ticket = `TKT-${7000 + n}`
    // Another team: no task above both, and no lead of either project.
    const reader = await task('Wall repair', asks(`Dig up the wall drain for ${ticket}?`), [`ticket:${ticket}`])
    const top = await task('Water works', { project: over.project ?? 'Terraces' })
    const other = await task('Drain watch', { parent_task_id: top, user_status: { state: 'working', source: 'session', now: SAID, at: now() }, ...over }, [`ticket:${ticket}`])
    return { reader, other, ticket }
  }

  it('is quoted in the question at a turn\'s end', async () => {
    const { reader, other } = await pair()
    const q = await sameAskQuestionFor(reader)
    for (const word of [SAID, 'Drain watch', other]) expect(q).toContain(word)
  })

  it('is quoted in a refusal', async () => {
    const { reader, other, ticket } = await pair()
    const why = await refusal(refuseSameAsk(reader, `May a neighbour open the manhole for ${ticket}?`, 'report'))
    expect(why).toContain('same_ask_reason: one line saying what you checked there')
    for (const word of [other, SAID, 'Drain watch']) expect(why).toContain(word)
    expect(why).not.toContain(`(task_get {"id":"${other}"} reads it)`)
  })
})

describe('the note about another team\'s news (matterNewsBody)', () => {
  const report = { taskId: 'aaaaaaaa-1111', title: 'Drain watch', matter: 'tkt-7100', said: 'The drain is clear', at: '2026-12-26T09:00:00.000Z' }
  it('quotes it to a task that may be told, and gives any other its id and the call that reads it', () => {
    const full = matterNewsBody('Dig up the drain?', 'in your status (Needs you)', report, true)
    expect(full).toContain('Since then "Drain watch" (aaaaaaaa-1111), in another team')
    expect(full).toContain('\n"The drain is clear"\n')
    const ids = matterNewsBody('Dig up the drain?', 'in your status (Needs you)', report, false)
    expect(ids).toContain('Since then the task aaaaaaaa-1111, in another team')
    expect(ids).toContain('task_get {"id":"aaaaaaaa-1111"}')
    expect(ids).not.toMatch(/Drain watch|drain is clear/)
    expect(ids).toContain('You asked the user in your status (Needs you): "Dig up the drain?"')
  })
})

describe('an ask written for another task', () => {
  it.each([...PAIRS.map(([pair, over]) => [pair, over, true] as const), ['of another area', WALLED, false] as const])('of the decision answered for it is refused to the writer as that one may be told: a task %s', async (_pair, over, told) => {
    const board = await task('Garden board')
    // Its own ask in the same words is no reason: the choice is a decision of its own.
    const about = await task('Lower path', { ...asks(ASK), ...over })
    expect(await refusal(refuseSameAsk(about, ASK, 'choice', null, [], null, board))).toBe('')
    // An answer given to that task in the user's place is that task's too.
    const answered = await task('Upper path', { ...over, ask_answered: { ask: ASK, askId: 'ask-path01', text: 'Gravel, it drains', by: board, byTitle: 'Garden desk', at: now() } })
    const again = await refusal(refuseSameAsk(answered, ASK, 'report', null, [], { id: 'ask-path01' }, board))
    expect(again).toContain('already answered')
    expect(again.includes('Gravel, it drains')).toBe(told)
    expect(again.includes(answered)).toBe(!told)
    // Its words alone, with no id or under another, are a decision of their own.
    expect(await refusal(refuseSameAsk(answered, ASK, 'choice', null, [], null, board))).toBe('')
    expect(await refusal(refuseSameAsk(answered, ASK, 'report', null, [], { id: 'ask-path02' }, board))).toBe('')
    // A letter of that same task carries no id, so its very words say it.
    expect((await refusal(refuseSameAsk(answered, ASK, 'letter', null, [], null, board))).replace('Not sent', 'Not put on the user')).toBe(again)
  })

  it('a letter in the words of an ask answered for him is refused as the report is; from another task, or in other words, it goes out', async () => {
    const lead = await task('Terrace lead')
    const given = { ask: ASK, askId: 'ask-path01', text: 'Gravel, it drains', by: lead, byTitle: 'Terrace lead', at: now() }
    const self = await task('Upper path', { asks_answered: [given] })
    const report = await refusal(refuseSameAsk(self, ASK, 'report', null, [], { id: 'ask-path01' }))
    expect(report).toContain('Gravel, it drains')
    const letter = async (id: string, words: string) => (await refusal(refuseSameAsk(id, words, 'letter'))).replace('Not sent', 'Not put on the user')
    for (const words of [ASK, ASK.replace('?', ''), ASK.replace('?', '!')]) {
      expect(await letter(self, words), words).toBe(report)
      expect(await refusal(refuseSameAsk(self, words, 'report', null, [], { id: 'ask-path01' })), words).toBe(report)
    }
    for (const words of [`Please ${ASK}`, 'Lay gravel or slate on the lower terrace path before the frost?']) expect(await letter(self, words), words).toBe('')
    expect(await letter(await task('Lower path', { parent_task_id: self }), ASK)).toBe('')
    // A week on it is a new decision, as in a report.
    expect(await letter(await task('Side path', { asks_answered: [{ ...given, at: '2026-11-01T00:00:00.000Z' }] }), ASK)).toBe('')
  })

  it('a letter in the very words of an ask he withdrew for good is refused as the report is; other words go out', async () => {
    const gone = { ask: ASK, askId: 'ask-path01', text: 'Do not ask me again', by: 'human', byTitle: 'The user', at: '2026-11-01T00:00:00.000Z', withdrawn: true }
    const self = await task('Upper path', { asks_answered: [gone] })
    const report = await refusal(refuseSameAsk(self, ASK, 'report', null, [], { id: 'ask-path01' }))
    expect(report).toContain('Do not ask me again')
    for (const words of [ASK, ASK.replace('?', '')]) expect((await refusal(refuseSameAsk(self, words, 'letter'))).replace('Not sent', 'Not put on the user'), words).toBe(report)
    for (const words of ['Lay slate or gravel on the lower terrace path before the frost, please?', 'Lay slate on the lower terrace path?']) {
      expect(await refusal(refuseSameAsk(self, words, 'letter')), words).toBe('')
    }
    expect(await refusal(refuseSameAsk(self, ASK, 'letter', { same_ask_reason: 'The path was dug up since he said so.' }))).toBe('')
  })
})

describe('the one answer for every place around a task (toldIn)', () => {
  it('asks of the tasks a card or a letter names too, and of nothing for the reader\'s own and a named sign-in letter', async () => {
    const reader = await task('Terrace plan')
    const beside = await task('Lower path', PRIVATE)
    const apart = await task('Shed notes', { project: 'Sheds', ...PRIVATE })
    const open = await task('Shed roof', { project: 'Sheds' })
    const walled = await task('Orchard gate', { router_area_id: 'area-orchard' })
    const everything = await taskStoreSnapshot()
    const may = await toldIn(everything.find((t) => t.id === reader)!, everything)
    expect(may({ taskId: beside })).toBe(true)
    // Between two tasks of one project a listed task that was deleted counts for nothing; one behind an area's wall does.
    expect(may({ taskId: beside, lists: ['gone-1'] })).toBe(true)
    expect(may({ taskId: beside, lists: [walled] })).toBe(false)
    expect(may({ taskId: open })).toBe(true)
    expect(may({ taskId: open, lists: [apart] })).toBe(true)
    expect(may({ taskId: open, lists: [walled] })).toBe(false)
    expect(may({ taskId: open, lists: ['gone-1'] })).toBe(false)
    expect(may({ taskId: apart })).toBe(true)
    expect(may({ taskId: walled })).toBe(false)
    // A task below it is told, also when its card lists one deleted since; never past an area's wall.
    const below = await task('Shed key', { project: 'Sheds', parent_task_id: reader, ...PRIVATE })
    const later = await taskStoreSnapshot()
    const mayNow = await toldIn(later.find((t) => t.id === reader)!, later)
    expect(mayNow({ taskId: below })).toBe(true)
    expect(mayNow({ taskId: below, lists: [apart, 'gone-1'] })).toBe(true)
    expect(mayNow({ taskId: below, lists: [walled] })).toBe(false)
    // Its own, in the Inbox and kept local.
    const own = await task('Inbox notes', { project: 'Inbox', ...PRIVATE })
    const all = await taskStoreSnapshot()
    expect((await toldIn(all.find((t) => t.id === own)!, all))({ taskId: own })).toBe(true)
  })
})
