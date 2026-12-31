/**
 * The board's round-two side state (src/core/boards/board-items.ts) and the
 * html readers it relies on (board-html.ts): the point hash, choice options,
 * the project / check / choice / reminder / section-seen writers with their caps,
 * and an old board file read by this build. Real files in an isolated home.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { slowerBy } from '../../helpers/wall-clock-cures.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-board-items'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus, type BusEvent } from '../../../src/core/event-bus.js'
import {
  BoardError,
  _boardFilePath,
  getBoard,
  BOARD_MESSAGE_MAX_BYTES,
  postBoardMessage,
  setBoardHtml,
  type BoardFile,
} from '../../../src/core/boards/board-store.js'
import { checkContentHash, checkHashes, choiceSpecs, parsePairs } from '../../../src/core/boards/board-html.js'
import { threadHeading } from '../../../src/core/boards/board-delivery.js'
import { DECISION_ACK_TEXT } from '../../../src/core/org/decision-ack.js'
import {
  BOARD_MAX_CHECKS,
  BOARD_MAX_PROJECTS,
  BOARD_MAX_SECTION_SEEN,
  BOARD_PROJECT_MAX_TASKS,
  boardCheckStates,
  patchBoardReminder,
  setBoardCheck,
  setBoardChoice,
  setBoardProject,
  setBoardReminder,
  setBoardSectionSeen,
  writeBoardProject,
} from '../../../src/core/boards/board-items.js'

const T = 'mt0abc12-aaaa'
const HOUR = 3_600_000

async function boardError(fn: () => Promise<unknown> | unknown): Promise<BoardError> {
  try {
    await fn()
  } catch (err) {
    expect(err).toBeInstanceOf(BoardError)
    return err as BoardError
  }
  throw new Error('expected a BoardError')
}

async function rawFile(): Promise<string | null> {
  return fs.readFile(_boardFilePath(T), 'utf-8').catch(() => null)
}

async function writeRaw(board: Partial<BoardFile>): Promise<void> {
  await fs.mkdir(path.dirname(_boardFilePath(T)), { recursive: true })
  await fs.writeFile(_boardFilePath(T), JSON.stringify(board))
}

const PAGE = [
  '<section data-project="cause-a">',
  '<walnut-check id="fact-1">Cache TTL is <b>5 min</b></walnut-check>',
  '<walnut-check id="fix-1">Raise the TTL</walnut-check>',
  '<walnut-choice id="when" title="Deploy timing" options="wait:Wait for the deploy,now:Run it now" recommended="wait"></walnut-choice>',
  '<walnut-thread id="cause-a" title="Cause A"></walnut-thread>',
  '</section>',
].join('\n')

let events: BusEvent[] = []

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  events = []
  bus.subscribe('test-board-items-spy', (e) => { events.push(e) }, { global: true, interest: ['board:'] })
})

afterEach(async () => {
  bus.unsubscribe('test-board-items-spy')
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('checkHashes', () => {
  it('hashes the inner html: whitespace runs do not count, any other change does', () => {
    const a = checkHashes('<walnut-check id="p1">Cache  TTL\n  is <b>5</b> </walnut-check>').p1
    expect(a).toMatch(/^[0-9a-f]{12}$/)
    expect(checkHashes('<walnut-check id="p1">  Cache TTL is <b>5</b></walnut-check>').p1).toBe(a)
    expect(checkHashes('<walnut-check id="p1">Cache TTL is <b>6</b></walnut-check>').p1).not.toBe(a)
    expect(checkHashes('<walnut-check id="p1">Cache TTL is <i>5</i></walnut-check>').p1).not.toBe(a)
    expect(a).toBe(checkContentHash('Cache TTL is <b>5</b>'))
  })

  it('reads id in any attribute position and quote style; the first occurrence of an id wins; bad ids are skipped', () => {
    const html = [
      '<walnut-check class="x" id=\'p1\' data-id="nope">First</walnut-check>',
      '<WALNUT-CHECK title="id=\'p9\'" id=p2>Second</WALNUT-CHECK>',
      '<walnut-check id="p1">Duplicate</walnut-check>',
      '<walnut-check id="-bad">Never tickable</walnut-check>',
      '<walnut-check>No id</walnut-check>',
    ].join('')
    const out = checkHashes(html)
    expect(Object.keys(out)).toEqual(['p1', 'p2'])
    expect(out.p1).toBe(checkContentHash('First'))
    expect(out.p2).toBe(checkContentHash('Second'))
  })

  it('nests the way a browser does, and an unclosed tag neither counts nor goes quadratic', async () => {
    const nested = checkHashes('<walnut-check id="outer">A <walnut-check id="inner">B</walnut-check> C</walnut-check>')
    expect(nested.inner).toBe(checkContentHash('B'))
    expect(nested.outer).toBe(checkContentHash('A <walnut-check id="inner">B</walnut-check> C'))
    expect(checkHashes('<walnut-check id="open">never closed')).toEqual({})
    const many = '<walnut-check id="x">'.repeat(20_000) + 'tail'
    expect(checkHashes(many)).toEqual({})
    // A hundred times the open tags of a short line: linear work about 100x the time, quadratic 10,000x.
    const few = '<walnut-check id="x">'.repeat(200) + 'tail'
    expect(await slowerBy(() => checkHashes(few), () => checkHashes(many))).toBeLessThan(1_000)
  })
})

describe('choiceSpecs and parsePairs', () => {
  it('parses options like walnut-mark states: spaces, non-ASCII and entities in labels; recommended only when it is an option', () => {
    const html = '<walnut-choice task="mt1aaaa-0009" id="when" options="a:Wait for the \u00e9t\u00e9 deploy, b : Run it now &amp; watch,c" '
      + 'recommended="b" title="Deploy &#8220;timing&#8221;"></walnut-choice>'
      + '<walnut-choice id="other" options="x:\u4e0a\u7ebf" recommended="zz"></walnut-choice>'
      + '<walnut-choice id="when" options="z:Second copy"></walnut-choice>'
      + '<walnut-choice id="empty"></walnut-choice>'
    const specs = choiceSpecs(html)
    expect(specs.when).toEqual({
      options: [
        { value: 'a', label: 'Wait for the \u00e9t\u00e9 deploy' },
        { value: 'b', label: 'Run it now & watch' },
        { value: 'c', label: 'c' },
      ],
      recommended: 'b',
      title: 'Deploy \u201ctiming\u201d',
      task: 'mt1aaaa-0009',
    })
    expect(specs.other).toEqual({ options: [{ value: 'x', label: '\u4e0a\u7ebf' }] })
    expect(specs.empty).toEqual({ options: [] })
  })

  it('parsePairs is the frame core\'s twin: empty keys dropped, a bare part is its own label, duplicates kept', () => {
    expect(parsePairs('a:A,,b, :Nameless,a:Again')).toEqual([
      { key: 'a', label: 'A' }, { key: 'b', label: 'b' }, { key: 'a', label: 'Again' },
    ])
    expect(parsePairs(undefined)).toEqual([])
  })
})

describe('an old board file', () => {
  it('reads with empty new maps, and the next write keeps what it had', async () => {
    await writeRaw({ task_id: T, html: '<p>old</p>', version: 4, updated_at: '2026-09-30T00:00:00.000Z', updated_by: 'human',
      threads: { t: [{ id: 'bm-0b7d4261eca6', author: 'user', text: 'hi', ts: '2026-09-30T00:00:00.000Z' }] }, marks: {} })
    const board = await getBoard(T)
    expect(board).toMatchObject({ version: 4, projects: {}, checks: {}, choices: {}, reminders: {}, section_seen: {} })
    const next = await setBoardHtml(T, PAGE, { by: 'human' })
    expect(next.threads.t).toHaveLength(1)
    expect(next.version).toBe(5)
  })

  it('a whole-document set keeps every side map', async () => {
    await setBoardHtml(T, PAGE, { by: 'human' })
    await setBoardProject(T, 'cause-a', { status: 'wip' }, { by: 'human' })
    await setBoardCheck(T, 'fix-1', { read: true, hash: checkHashes(PAGE)['fix-1'] })
    await setBoardChoice(T, 'when', { option: 'now' })
    await setBoardReminder(T, 'cause-a', { at: new Date(Date.now() + HOUR).toISOString() }, { by: 'human' })
    await setBoardSectionSeen(T, 'cause-a', { hash: 'h1' })
    const after = await setBoardHtml(T, `${PAGE}<p>more</p>`, { by: 'task:lead' })
    expect(Object.keys(after.projects)).toEqual(['cause-a'])
    expect(Object.keys(after.checks)).toEqual(['fix-1'])
    expect(Object.keys(after.choices)).toEqual(['when'])
    expect(Object.keys(after.reminders)).toEqual(['cause-a'])
    expect(Object.keys(after.section_seen)).toEqual(['cause-a'])
  })
})

describe('projects', () => {
  beforeEach(async () => { await setBoardHtml(T, PAGE, { by: 'human' }) })

  it('partial updates keep the rest; tasks are a full replacement (deduped); "" clears; empty or delete removes', async () => {
    expect(await setBoardProject(T, 'cause-a', { title: '  Cache TTL ', status: 'decide' }, { by: 'human' }))
      .toMatchObject({ title: 'Cache TTL', status: 'decide', updated_by: 'human' })
    expect(await setBoardProject(T, 'cause-a', { tasks: ['t1', 't2', 't1'] }, { by: 'task:lead' }))
      .toMatchObject({ title: 'Cache TTL', status: 'decide', tasks: ['t1', 't2'], updated_by: 'task:lead' })
    expect(await setBoardProject(T, 'cause-a', { tasks: ['t3'], status: 'wip' }, { by: 'human' }))
      .toMatchObject({ status: 'wip', tasks: ['t3'] })
    const noStatus = await setBoardProject(T, 'cause-a', { status: '', tasks: [] }, { by: 'human' })
    expect(noStatus).toEqual({ title: 'Cache TTL', updated_at: expect.any(String), updated_by: 'human' })
    expect(await setBoardProject(T, 'cause-a', { title: null }, { by: 'human' })).toBeNull()
    expect((await getBoard(T))!.projects).toEqual({})
    await setBoardProject(T, 'p2', { status: 'done' }, { by: 'human' })
    expect(await setBoardProject(T, 'p2', { delete: true }, { by: 'human' })).toBeNull()
    expect((await getBoard(T))!.projects).toEqual({})
    expect(events.filter((e) => (e.data as { kind: string }).kind === 'project')).toHaveLength(7)
    // The html version never moves.
    expect((await getBoard(T))!.version).toBe(1)
  })

  it('card text: trimmed, kept by later writes, "" clears; latest_at moves only when latest does; text alone keeps a project', async () => {
    const first = await setBoardProject(T, 'cause-a', {
      title: 'Shelf labels', summary: '  The returns box hides its own label. ', latest: 'Labels are printed.', next: 'Paint the shelf.', waiting: '3 labels', meta: '6 shelves',
    }, { by: 'task:lead' })
    expect(first).toMatchObject({ summary: 'The returns box hides its own label.', latest: 'Labels are printed.', next: 'Paint the shelf.', waiting: '3 labels', meta: '6 shelves' })
    expect(first!.latest_at).toBe(first!.updated_at)
    await new Promise((r) => setTimeout(r, 5))
    // Another field, or the same latest again: the stamp stays.
    const same = await setBoardProject(T, 'cause-a', { status: 'wait', latest: 'Labels are printed.' }, { by: 'task:lead' })
    expect(same).toMatchObject({ status: 'wait', summary: 'The returns box hides its own label.', latest_at: first!.latest_at })
    await new Promise((r) => setTimeout(r, 5))
    const moved = await setBoardProject(T, 'cause-a', { latest: 'Labels are on the shelf.' }, { by: 'task:lead' })
    expect(moved!.latest_at).not.toBe(first!.latest_at)
    expect(moved!.latest_at).toBe(moved!.updated_at)
    const cleared = await setBoardProject(T, 'cause-a', { latest: '', next: null, waiting: '' }, { by: 'task:lead' })
    expect(cleared).not.toHaveProperty('latest')
    expect(cleared).not.toHaveProperty('latest_at')
    expect(cleared).not.toHaveProperty('next')
    expect(cleared).not.toHaveProperty('waiting')
    expect(cleared).toMatchObject({ summary: 'The returns box hides its own label.', meta: '6 shelves' })
    // Text alone is a project; with the text gone too it is removed.
    expect(await setBoardProject(T, 'cause-a', { title: '', status: '' }, { by: 'task:lead' })).toMatchObject({ summary: 'The returns box hides its own label.' })
    expect(await setBoardProject(T, 'cause-a', { summary: '', meta: '' }, { by: 'task:lead' })).toBeNull()
    // Too long, or not a string: refused, nothing written.
    const before = await rawFile()
    expect(await boardError(() => setBoardProject(T, 'p', { waiting: 'x'.repeat(121) }, { by: 'human' }))).toMatchObject({ code: 'bad_request', statusCode: 400 })
    expect(await boardError(() => setBoardProject(T, 'p', { summary: 7 as unknown as string }, { by: 'human' }))).toMatchObject({ code: 'bad_request' })
    expect(await setBoardProject(T, 'p', { summary: 'x'.repeat(2000) }, { by: 'human' })).toMatchObject({ summary: 'x'.repeat(2000) })
    expect(before).not.toBe(await rawFile())
  })

  it('bad status, long title, too many tasks, bad id, a 201st project; nothing written', async () => {
    expect(await boardError(() => setBoardProject(T, 'p', { status: 'blocked' }, { by: 'human' }))).toMatchObject({ code: 'bad_status', statusCode: 400 })
    expect(await boardError(() => setBoardProject(T, 'p', { title: 'x'.repeat(201) }, { by: 'human' }))).toMatchObject({ code: 'bad_request' })
    const tasks = Array.from({ length: BOARD_PROJECT_MAX_TASKS + 1 }, (_, i) => `t${i}`)
    expect(await boardError(() => setBoardProject(T, 'p', { tasks }, { by: 'human' }))).toMatchObject({ code: 'too_many', statusCode: 400 })
    expect(await setBoardProject(T, 'p', { tasks: tasks.slice(1) }, { by: 'human' })).toMatchObject({ tasks: tasks.slice(1) })
    expect(await boardError(() => setBoardProject(T, 'a/b', { title: 'x' }, { by: 'human' }))).toMatchObject({ code: 'bad_id' })
    expect(await boardError(() => setBoardProject('mt0abc12-none', 'p', { title: 'x' }, { by: 'human' }))).toMatchObject({ code: 'no_board' })

    const projects = Object.fromEntries(Array.from({ length: BOARD_MAX_PROJECTS }, (_, i) => [`p${i}`, { status: 'wip', updated_at: 'x', updated_by: 'human' }]))
    await writeRaw({ ...(await getBoard(T))!, projects })
    const before = await rawFile()
    expect(await boardError(() => setBoardProject(T, 'one-more', { status: 'wip' }, { by: 'human' }))).toMatchObject({ code: 'too_many' })
    expect(await rawFile()).toBe(before)
    // An existing one still updates at the cap.
    expect(await setBoardProject(T, 'p0', { status: 'done' }, { by: 'human' })).toMatchObject({ status: 'done' })
  })

  it('an id like `constructor` is just an id', async () => {
    expect(await setBoardProject(T, 'constructor', { status: 'wip' }, { by: 'human' })).toMatchObject({ status: 'wip' })
    expect(await setBoardProject(T, 'toString', { title: 'x' }, { by: 'human' })).toMatchObject({ title: 'x' })
  })

  it('records who set the status; a status the user picked stays theirs until a session overrides it', async () => {
    const lead = { by: 'task:lead' } as const
    const first = await writeBoardProject(T, 'cause-a', { title: 'Cache TTL', status: 'wip' }, lead)
    expect(first).toMatchObject({ previous: null, statusChanged: true, project: { status: 'wip', status_by: 'task:lead' } })
    const picked = await writeBoardProject(T, 'cause-a', { status: 'wait' }, { by: 'human' })
    expect(picked.statusChanged).toBe(true)
    expect(picked.previous).toMatchObject({ status: 'wip', status_by: 'task:lead' })
    expect(picked.project).toMatchObject({ status: 'wait', status_by: 'human', status_at: expect.any(String) })
    const pickedAt = picked.project!.status_at

    // A session that would change or remove it is refused, and nothing is written.
    const before = await rawFile()
    for (const input of [{ status: 'wip' }, { status: '' }, { delete: true }, { title: null, status: null, tasks: null }]) {
      expect(await boardError(() => setBoardProject(T, 'cause-a', input, lead)))
        .toMatchObject({ code: 'status_set_by_user', statusCode: 409, details: { project: 'cause-a', status: 'wait', status_at: pickedAt } })
    }
    expect(await rawFile()).toBe(before)
    expect((await boardError(() => setBoardProject(T, 'cause-a', { status: 'done' }, lead))).message)
      .toMatch(/^The user set project "cause-a" to wait \(Waiting\) at .+override_user: true/)

    // Title, tasks and the same status go through, and the pick stays the user's.
    const kept = await writeBoardProject(T, 'cause-a', { title: 'Cache TTL (prod)', tasks: ['t1'], status: 'wait' }, lead)
    expect(kept.statusChanged).toBe(false)
    expect(kept.project).toMatchObject({ title: 'Cache TTL (prod)', tasks: ['t1'], status: 'wait', status_by: 'human', status_at: pickedAt, updated_by: 'task:lead' })

    // Saying so replaces it; from then on the status is the session's again.
    expect(await setBoardProject(T, 'cause-a', { status: 'wip' }, { ...lead, overrideUser: true }))
      .toMatchObject({ status: 'wip', status_by: 'task:lead' })
    expect(await setBoardProject(T, 'cause-a', { status: 'done' }, lead)).toMatchObject({ status: 'done', status_by: 'task:lead' })
    // The user changes theirs at will; a cleared status forgets who set it.
    expect(await setBoardProject(T, 'cause-a', { status: 'decide' }, { by: 'human' })).toMatchObject({ status_by: 'human' })
    const cleared = await setBoardProject(T, 'cause-a', { status: '' }, { by: 'human' })
    expect(cleared).not.toHaveProperty('status_by')
    expect(cleared).not.toHaveProperty('status_at')
    expect(await setBoardProject(T, 'cause-a', { status: 'wip' }, lead)).toMatchObject({ status_by: 'task:lead' })
  })
})

describe('threadHeading', () => {
  it('names a thread the page shows by its title, and a project\'s own thread by the project', async () => {
    const html = '<walnut-thread id="t1" title="Cache talk"></walnut-thread>'
    const projects = { 'cause-a': { title: 'Shelf labels' }, 'cause-c': {} }
    expect(await threadHeading(html, 't1', projects)).toBe('Board thread "Cache talk"')
    expect(await threadHeading(html, 'cause-a', projects)).toBe('Board project "Shelf labels" (thread cause-a)')
    expect(await threadHeading(html, 'cause-c', projects)).toBe('Board project "cause-c" (thread cause-c)')
    expect(await threadHeading(html, 'cause-b', projects)).toBe('Board thread "cause-b"')
    expect(await threadHeading(html, 'cause-a')).toBe('Board thread "cause-a"')
  })
})

describe('checks', () => {
  beforeEach(async () => { await setBoardHtml(T, PAGE, { by: 'human' }) })

  it('read with the current hash, idempotent; the states follow an edit; read false removes', async () => {
    const hash = checkHashes(PAGE)['fact-1']
    const first = await setBoardCheck(T, 'fact-1', { read: true, hash })
    expect(first).toEqual({ check: { hash, read_at: expect.any(String) }, hash })
    expect((await setBoardCheck(T, 'fact-1', { read: true, hash })).check).toEqual(first.check)
    let board = (await getBoard(T))!
    expect(boardCheckStates(board)).toEqual({
      'fact-1': { hash, read: true, read_at: first.check!.read_at },
      'fix-1': { hash: checkHashes(PAGE)['fix-1'], read: false },
    })
    board = await setBoardHtml(T, PAGE.replace('<b>5 min</b>', '<b>1 min</b>'), { by: 'task:lead' })
    const changed = boardCheckStates(board)['fact-1']
    expect(changed).toEqual({ hash: expect.any(String), read: false, read_at: first.check!.read_at, changed: true })
    const stale = await boardError(() => setBoardCheck(T, 'fact-1', { read: true, hash }))
    expect(stale).toMatchObject({ code: 'check_changed', statusCode: 409, details: { check: 'fact-1', hash: changed.hash } })
    expect(await setBoardCheck(T, 'fact-1', { read: false })).toEqual({ check: null, hash: changed.hash })
    expect((await getBoard(T))!.checks).toEqual({})
  })

  it('unknown id 404; missing hash 400; at the cap, ticks on points no longer on the page go first', async () => {
    expect(await boardError(() => setBoardCheck(T, 'nope', { read: true, hash: 'x' }))).toMatchObject({ code: 'check_not_found', statusCode: 404 })
    expect(await boardError(() => setBoardCheck(T, 'fact-1', { read: true }))).toMatchObject({ code: 'bad_request' })
    const stale = Object.fromEntries(Array.from({ length: BOARD_MAX_CHECKS }, (_, i) => [`gone-${i}`, { hash: 'h', read_at: 'x' }]))
    await writeRaw({ ...(await getBoard(T))!, checks: stale })
    await setBoardCheck(T, 'fix-1', { read: true, hash: checkHashes(PAGE)['fix-1'] })
    expect(Object.keys((await getBoard(T))!.checks)).toEqual(['fix-1'])

    const pageOf = (n: number) => Array.from({ length: n }, (_, i) => `<walnut-check id="c${i}">${i}</walnut-check>`).join('')
    const big = pageOf(BOARD_MAX_CHECKS + 1)
    const hashes = checkHashes(big)
    const full = Object.fromEntries(Array.from({ length: BOARD_MAX_CHECKS }, (_, i) => [`c${i}`, { hash: hashes[`c${i}`], read_at: 'x' }]))
    await writeRaw({ ...(await getBoard(T))!, html: big, checks: full })
    const last = `c${BOARD_MAX_CHECKS}`
    expect(await boardError(() => setBoardCheck(T, last, { read: true, hash: hashes[last] }))).toMatchObject({ code: 'too_many' })
  })

  it('an agent ticks a point: the tick and its state carry by and by_name; the user ticking it again makes it theirs', async () => {
    const hash = checkHashes(PAGE)['fact-1']
    const ceo = { by: 'task:main-1' as const, by_name: 'the CEO' }
    const byAgent = await setBoardCheck(T, 'fact-1', { read: true, hash }, { writer: ceo })
    expect(byAgent.check).toEqual({ hash, read_at: expect.any(String), by: 'task:main-1', by_name: 'the CEO' })
    expect(boardCheckStates((await getBoard(T))!)['fact-1'])
      .toEqual({ hash, read: true, read_at: byAgent.check!.read_at, by: 'task:main-1', by_name: 'the CEO' })
    // The same agent again keeps its tick; the user's tick replaces it with the user's own (no by).
    expect((await setBoardCheck(T, 'fact-1', { read: true, hash }, { writer: ceo })).check).toEqual(byAgent.check)
    const mine = await setBoardCheck(T, 'fact-1', { read: true, hash }, { writer: { by: 'human' } })
    expect(mine.check).toEqual({ hash, read_at: expect.any(String) })
    expect(boardCheckStates((await getBoard(T))!)['fact-1']).not.toHaveProperty('by')
  })

  it('an agent ticking or unticking a point the user already read keeps the user\'s tick and answers it', async () => {
    const hash = checkHashes(PAGE)['fact-1']
    const mine = await setBoardCheck(T, 'fact-1', { read: true, hash }, { writer: { by: 'human' } })
    const ceo = { by: 'task:main-1' as const, by_name: 'the CEO' }
    const byAgent = await setBoardCheck(T, 'fact-1', { read: true, hash }, { writer: ceo })
    expect(byAgent).toEqual({ check: mine.check, hash })
    expect((await getBoard(T))!.checks['fact-1']).toEqual(mine.check)
    expect(boardCheckStates((await getBoard(T))!)['fact-1']).not.toHaveProperty('by')
    events = []
    expect(await setBoardCheck(T, 'fact-1', { read: false }, { writer: ceo })).toEqual({ check: mine.check, hash })
    expect((await getBoard(T))!.checks['fact-1']).toEqual(mine.check)
    expect(events).toEqual([])
    // An agent's own tick it may take back; the user takes back their own.
    const fix = checkHashes(PAGE)['fix-1']
    await setBoardCheck(T, 'fix-1', { read: true, hash: fix }, { writer: ceo })
    expect((await setBoardCheck(T, 'fix-1', { read: false }, { writer: ceo })).check).toBeNull()
    expect((await setBoardCheck(T, 'fact-1', { read: false })).check).toBeNull()
  })
})

describe('choices', () => {
  beforeEach(async () => { await setBoardHtml(T, PAGE, { by: 'human' }) })

  it('stores the label; the same option again changes nothing and emits nothing; another changes; "" clears', async () => {
    const first = await setBoardChoice(T, 'when', { option: 'now' })
    expect(first).toMatchObject({ changed: true, choice: { option: 'now', label: 'Run it now' } })
    events = []
    const again = await setBoardChoice(T, 'when', { option: 'now' })
    expect(again).toMatchObject({ changed: false, choice: first.choice })
    expect(events).toEqual([])
    expect((await setBoardChoice(T, 'when', { option: 'wait' })).choice).toMatchObject({ option: 'wait', label: 'Wait for the deploy' })
    expect(await setBoardChoice(T, 'when', { option: '' })).toMatchObject({ changed: true, choice: null })
    expect((await getBoard(T))!.choices).toEqual({})
  })

  it('whileOpen (his words already in the session, boards/choice-follow-up.ts): answers an open choice, the same answer again is a repeat, another answer is refused under the lock', async () => {
    expect(await setBoardChoice(T, 'when', { option: 'now' }, { whileOpen: true })).toMatchObject({ changed: true, choice: { option: 'now' } })
    expect(await setBoardChoice(T, 'when', { option: 'now' }, { whileOpen: true })).toMatchObject({ changed: false })
    expect(await boardError(() => setBoardChoice(T, 'when', { option: 'wait' }, { whileOpen: true }))).toMatchObject({ code: 'choice_answered', statusCode: 409 })
    expect(await boardError(() => setBoardChoice(T, 'when', { text: 'Only after the backup.' }, { whileOpen: true }))).toMatchObject({ code: 'choice_answered' })
    expect((await getBoard(T))!.choices?.when).toMatchObject({ option: 'now' })
  })

  it('his Acknowledge closes an open choice, never an answered one; a pick after it takes its place whole', async () => {
    expect(await setBoardChoice(T, 'when', { text: DECISION_ACK_TEXT })).toMatchObject({ choice: { option: '', text: DECISION_ACK_TEXT } })
    const picked = (await setBoardChoice(T, 'when', { option: 'now' })).choice
    expect(picked).toMatchObject({ option: 'now' })
    expect(picked?.text ?? '').toBe('')
    expect(await boardError(() => setBoardChoice(T, 'when', { text: DECISION_ACK_TEXT }))).toMatchObject({ code: 'choice_answered', statusCode: 409 })
    expect((await getBoard(T))!.choices?.when).toMatchObject({ option: 'now' })
  })

  it('two of his answers kept through one outage land in the order he made them; one older than an answer given since is refused', async () => {
    await setBoardHtml(T, PAGE, { by: 'human' })
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
    expect(await setBoardChoice(T, 'when', { option: 'now' }, { pressedAt: at(10) })).toMatchObject({ changed: true })
    expect(await setBoardChoice(T, 'when', { text: 'After lunch' }, { pressedAt: at(9) })).toMatchObject({ choice: { option: 'now', text: 'After lunch' } })
    expect(await setBoardChoice(T, 'when', { option: 'wait' }, { pressedAt: at(8) })).toMatchObject({ choice: { option: 'wait' } })
    expect(await boardError(() => setBoardChoice(T, 'when', { option: 'now' }, { pressedAt: at(9) }))).toMatchObject({ code: 'choice_answered' })
  })

  it('an option not on the element is 400 bad_option; a choice not on the page is 404', async () => {
    expect(await boardError(() => setBoardChoice(T, 'when', { option: 'later' })))
      .toMatchObject({ code: 'bad_option', statusCode: 400, details: { options: ['wait', 'now'] } })
    expect(await boardError(() => setBoardChoice(T, 'nope', { option: 'now' }))).toMatchObject({ code: 'choice_not_found', statusCode: 404 })
  })

  it('answering clears a DUE reminder on that choice in the same write; a pending one stays', async () => {
    const now = Date.now()
    await setBoardReminder(T, 'when', { at: new Date(now - 1_000).toISOString() }, { by: 'human', nowMs: now - 2_000 })
    await setBoardChoice(T, 'when', { option: 'now' })
    expect((await getBoard(T))!.reminders).toEqual({})
    await setBoardReminder(T, 'when', { at: new Date(now + HOUR).toISOString() }, { by: 'human' })
    await setBoardChoice(T, 'when', { option: 'wait' })
    expect((await getBoard(T))!.reminders).toHaveProperty('when')
  })

  it('the user\'s own words alone answer a choice, trimmed, with no option', async () => {
    const out = await setBoardChoice(T, 'when', { text: '  Only after the backup finishes.\n' })
    expect(out.changed).toBe(true)
    expect(out.choice).toMatchObject({ option: '', text: 'Only after the backup finishes.' })
    expect(out.choice!.label).toBeUndefined()
    expect(out.choice!.text_at).toEqual(out.choice!.at)
    expect((await getBoard(T))!.choices.when).toEqual(out.choice)
    events = []
    expect(await setBoardChoice(T, 'when', { text: 'Only after the backup finishes.' })).toMatchObject({ changed: false })
    expect(events).toEqual([])
  })

  it('a pick and words live side by side: each write replaces its part and keeps the other', async () => {
    const picked = await setBoardChoice(T, 'when', { option: 'now' })
    const worded = await setBoardChoice(T, 'when', { text: 'But water the beds first.' })
    expect(worded.choice).toMatchObject({ option: 'now', label: 'Run it now', at: picked.choice!.at, text: 'But water the beds first.' })
    // Another pick keeps the words; the same pick again is no change at all.
    const repicked = await setBoardChoice(T, 'when', { option: 'wait' })
    expect(repicked.choice).toMatchObject({ option: 'wait', label: 'Wait for the deploy', text: 'But water the beds first.', text_at: worded.choice!.text_at })
    expect((await setBoardChoice(T, 'when', { option: 'wait' })).changed).toBe(false)
    // Both at once, in one write.
    const both = await setBoardChoice(T, 'when', { option: 'now', text: 'Changed my mind.' })
    expect(both.choice).toMatchObject({ option: 'now', text: 'Changed my mind.' })
    // Taking the pick back leaves the words as the answer; taking the words back too clears it.
    expect((await setBoardChoice(T, 'when', { option: '' })).choice).toMatchObject({ option: '', text: 'Changed my mind.' })
    expect(await setBoardChoice(T, 'when', { text: '' })).toMatchObject({ changed: true, choice: null })
    expect((await getBoard(T))!.choices).toEqual({})
  })

  it('words: a string up to the size of a thread message; a bad option still fails with words beside it', async () => {
    expect(await boardError(() => setBoardChoice(T, 'when', { text: 'x'.repeat(BOARD_MESSAGE_MAX_BYTES + 1) })))
      .toMatchObject({ code: 'answer_too_long', statusCode: 413 })
    expect(await boardError(() => setBoardChoice(T, 'when', {}))).toMatchObject({ code: 'bad_request', statusCode: 400 })
    expect(await boardError(() => setBoardChoice(T, 'when', { text: 7 as unknown as string }))).toMatchObject({ code: 'bad_request' })
    expect(await boardError(() => setBoardChoice(T, 'when', { option: 'later', text: 'Hm.' }))).toMatchObject({ code: 'bad_option' })
    expect((await getBoard(T))!.choices).toEqual({})
    // CJK and emoji count as UTF-8 bytes, like a thread message.
    const words = '\u5148\u5907\u4efd\u518d\u4e0a\u7ebf \ud83d\ude80'
    expect((await setBoardChoice(T, 'when', { text: words })).choice).toMatchObject({ text: words })
  })

  it('an agent answers: by / by_name on the pick, text_by / text_by_name on the words, each part keeps its own writer', async () => {
    const vp = { by: 'task:lead-1' as const, by_name: 'the Growth VP' }
    const picked = await setBoardChoice(T, 'when', { option: 'now' }, { writer: vp })
    expect(picked.choice).toEqual({ option: 'now', label: 'Run it now', at: expect.any(String), by: 'task:lead-1', by_name: 'the Growth VP' })
    // The user adds words: the pick stays the VP's, the words are the user's.
    const worded = await setBoardChoice(T, 'when', { text: 'Water the beds first.' })
    expect(worded.choice).toEqual({ ...picked.choice, text: 'Water the beds first.', text_at: expect.any(String), was: picked.choice })
    // An unnamed agent rewrites the user's words because the user asked: only the words change hands.
    const agent = { by: 'agent' as const, by_name: 'an agent' }
    const rewritten = await setBoardChoice(T, 'when', { text: 'Prune the hedge.' }, { writer: agent, overrideUser: true })
    expect(rewritten.choice).toMatchObject({ by: 'task:lead-1', text: 'Prune the hedge.', text_by: 'agent', text_by_name: 'an agent' })
    // The user's own pick takes the pick back as theirs; the agent's words stay the agent's.
    const mine = await setBoardChoice(T, 'when', { option: 'wait' })
    expect(mine.choice).not.toHaveProperty('by')
    expect(mine.choice).toMatchObject({ option: 'wait', text_by: 'agent' })
    expect((await getBoard(T))!.choices.when).toEqual(mine.choice)
  })

  it('answer text keeps its writing session through option changes and clears it when the person takes over', async () => {
    const writer = { by: 'task:lead-1' as const };
    const first = await setBoardChoice(T, 'when', { text: '/repo/a.ts' }, { writer, sessionId: 'sid-first' });
    expect(first.choice).toMatchObject({ text_session_id: 'sid-first' });
    const pick = await setBoardChoice(T, 'when', { option: 'now' }, { writer, sessionId: 'sid-other' });
    expect(pick.choice).toMatchObject({ text_session_id: 'sid-first' });
    const next = await setBoardChoice(T, 'when', { text: '/repo/b.ts' }, { writer, sessionId: 'sid-other' });
    expect(next.choice).toMatchObject({ text_session_id: 'sid-other' });
    const human = await setBoardChoice(T, 'when', { text: '/repo/b.ts' });
    expect(human.choice).not.toHaveProperty('text_session_id');
    expect(human.choice).not.toHaveProperty('text_by');
    expect((await getBoard(T))!.choices.when).toEqual(human.choice);
  });

  it('the user\'s answer stays theirs: an agent changing or clearing a part the user gave is 409 user_wrote unless it says the user asked', async () => {
    const ceo = { by: 'task:main-1' as const, by_name: 'the CEO' }
    const mine = await setBoardChoice(T, 'when', { option: 'wait', text: 'After the deploy.' })
    const attempts: Array<[{ option?: string; text?: string }, string]> = [
      [{ option: 'now' }, 'option'], [{ option: '' }, 'option'], [{ text: '' }, 'text'], [{ text: 'Now.' }, 'text'], [{ option: '', text: '' }, 'option'],
    ]
    for (const [input, part] of attempts) {
      const err = await boardError(() => setBoardChoice(T, 'when', input, { writer: ceo }))
      expect([err.statusCode, err.code, err.details], JSON.stringify(input)).toEqual([409, 'user_wrote', { choice: 'when', part, author: 'user' }])
      expect(err.message).toContain('override_user')
    }
    expect((await getBoard(T))!.choices.when).toEqual(mine.choice)
    // The same parts again change nothing and keep the user's; with override_user the agent's pick lands.
    expect((await setBoardChoice(T, 'when', { option: 'wait' }, { writer: ceo })).choice).toEqual(mine.choice)
    const over = await setBoardChoice(T, 'when', { option: 'now' }, { writer: ceo, overrideUser: true })
    expect(over).toMatchObject({ changed: true, choice: { option: 'now', by: 'task:main-1', text: 'After the deploy.' } })
    expect(over.choice).not.toHaveProperty('text_by')
    // A part an agent gave, another agent may change.
    const vp = { by: 'task:lead-1' as const, by_name: 'the Growth VP' }
    expect((await setBoardChoice(T, 'when', { option: 'wait' }, { writer: vp })).choice).toMatchObject({ option: 'wait', by: 'task:lead-1' })
  })

  it('the user giving an agent\'s part again takes it over: no longer the agent\'s, not a change to deliver', async () => {
    const ceo = { by: 'task:main-1' as const, by_name: 'the CEO' }
    await setBoardChoice(T, 'when', { option: 'now', text: 'Run it tonight.' }, { writer: ceo })
    events = []
    const pick = await setBoardChoice(T, 'when', { option: 'now' })
    expect(pick.changed).toBe(false)
    expect(pick.choice).not.toHaveProperty('by')
    expect(pick.choice).toMatchObject({ option: 'now', text: 'Run it tonight.', text_by: 'task:main-1' })
    const words = await setBoardChoice(T, 'when', { text: 'Run it tonight.' })
    expect(words.changed).toBe(false)
    expect(words.choice).not.toHaveProperty('text_by')
    expect((await getBoard(T))!.choices.when).toEqual(words.choice)
    expect(events.map((e) => (e.data as { kind: string }).kind)).toEqual(['choice', 'choice'])
    // Once it is the user's, the same again is a plain no-op.
    expect((await setBoardChoice(T, 'when', { option: 'now', text: 'Run it tonight.' })).choice).toEqual(words.choice)
  })

  it('words answer a choice in the reminder sense too: a due reminder on it is cleared', async () => {
    const now = Date.now()
    await setBoardReminder(T, 'when', { at: new Date(now - 1_000).toISOString() }, { by: 'human', nowMs: now - 2_000 })
    await setBoardChoice(T, 'when', { text: 'Wait until Monday.' })
    expect((await getBoard(T))!.reminders).toEqual({})
  })
})

describe('reminders', () => {
  beforeEach(async () => { await setBoardHtml(T, PAGE, { by: 'human' }) })

  it('a reminder the user set stays theirs: an agent replacing or clearing it is 409 user_wrote unless it says the user asked', async () => {
    const mine = await setBoardReminder(T, 'when', { at: new Date(Date.now() + HOUR).toISOString(), note: 'after lunch' }, { by: 'human' })
    for (const at of [new Date(Date.now() + 2 * HOUR).toISOString(), null]) {
      const err = await boardError(() => setBoardReminder(T, 'when', { at }, { by: 'task:main-1' }))
      expect([err.statusCode, err.code, err.details]).toEqual([409, 'user_wrote', { target: 'when', author: 'user' }])
    }
    expect((await getBoard(T))!.reminders.when).toEqual(mine)
    // An agent's own reminder it replaces freely; the user's with override_user.
    await setBoardReminder(T, 'cause-a', { at: new Date(Date.now() + HOUR).toISOString() }, { by: 'task:lead' })
    expect(await setBoardReminder(T, 'cause-a', { at: null }, { by: 'task:main-1' })).toBeNull()
    expect(await setBoardReminder(T, 'when', { at: null }, { by: 'task:main-1', overrideUser: true })).toBeNull()
    expect((await getBoard(T))!.reminders).toEqual({})
  })

  it('on a choice or a thread, in the future, at most 90 days out; replaced by a new one; cleared by null', async () => {
    const at = new Date(Date.now() + HOUR).toISOString()
    expect(await setBoardReminder(T, 'when', { at, note: ' after lunch ' }, { by: 'human' }))
      .toEqual({ at, set_at: expect.any(String), set_by: 'human', note: 'after lunch' })
    expect(await setBoardReminder(T, 'cause-a', { at }, { by: 'task:lead' })).toMatchObject({ set_by: 'task:lead' })
    expect(await setBoardReminder(T, 'when', { at: new Date(Date.now() + 2 * HOUR).toISOString() }, { by: 'human' })).not.toHaveProperty('note')
    expect(await setBoardReminder(T, 'when', { at: null }, { by: 'human' })).toBeNull()
    expect(Object.keys((await getBoard(T))!.reminders)).toEqual(['cause-a'])
    for (const bad of [new Date(Date.now() - 1).toISOString(), new Date(Date.now() + 91 * 24 * HOUR).toISOString(), 'soon']) {
      expect(await boardError(() => setBoardReminder(T, 'when', { at: bad }, { by: 'human' })), bad).toMatchObject({ code: 'bad_time', statusCode: 400 })
    }
    expect(await boardError(() => setBoardReminder(T, 'fact-1', { at }, { by: 'human' }))).toMatchObject({ code: 'target_not_found', statusCode: 404 })
  })

  it('a reminder whose element left the page can still be cleared', async () => {
    await setBoardReminder(T, 'when', { at: new Date(Date.now() + HOUR).toISOString() }, { by: 'human' })
    await setBoardHtml(T, '<p>rebuilt</p>', { by: 'task:lead' })
    expect(await setBoardReminder(T, 'when', { at: null }, { by: 'human' })).toBeNull()
    expect(await boardError(() => setBoardReminder(T, 'when', { at: null }, { by: 'human' }))).toMatchObject({ code: 'target_not_found' })
  })

  it('the user posting in the thread clears a due one; a session posting does not; a pending one stays', async () => {
    const now = Date.now()
    await setBoardReminder(T, 'cause-a', { at: new Date(now - 1_000).toISOString() }, { by: 'human', nowMs: now - 2_000 })
    await postBoardMessage(T, 'cause-a', { author: 'task:lead', text: 'Noted' })
    expect((await getBoard(T))!.reminders).toHaveProperty('cause-a')
    await postBoardMessage(T, 'cause-a', { author: 'user', text: 'Done with it' })
    expect((await getBoard(T))!.reminders).toEqual({})
    await setBoardReminder(T, 'cause-a', { at: new Date(now + HOUR).toISOString() }, { by: 'human' })
    await postBoardMessage(T, 'cause-a', { author: 'user', text: 'Not yet' })
    expect((await getBoard(T))!.reminders).toHaveProperty('cause-a')
  })

  it('patchBoardReminder applies only to the reminder the clock read', async () => {
    const r = await setBoardReminder(T, 'when', { at: new Date(Date.now() + HOUR).toISOString() }, { by: 'human' })
    expect(await patchBoardReminder(T, 'when', 'some-other-set', { fired_at: 'x' })).toBeNull()
    expect(await patchBoardReminder(T, 'when', r!.set_at, { attempts: 1 })).toMatchObject({ attempts: 1 })
    expect(await patchBoardReminder('mt0abc12-none', 'when', r!.set_at, { attempts: 1 })).toBeNull()
  })
})

describe('sections seen', () => {
  beforeEach(async () => { await setBoardHtml(T, PAGE, { by: 'human' }) })

  it('stores the frame\'s hash, forgets on "", and drops the oldest past the cap', async () => {
    expect(await setBoardSectionSeen(T, 'cause-a', { hash: 'abc' })).toEqual({ hash: 'abc', at: expect.any(String) })
    expect(await setBoardSectionSeen(T, 'cause-a', { hash: '' })).toBeNull()
    expect((await getBoard(T))!.section_seen).toEqual({})
    expect(await boardError(() => setBoardSectionSeen(T, 'cause-a', { hash: 'h'.repeat(129) }))).toMatchObject({ code: 'bad_request' })
    expect(await boardError(() => setBoardSectionSeen(T, '-bad', { hash: 'h' }))).toMatchObject({ code: 'bad_id' })
    const seen = Object.fromEntries(Array.from({ length: BOARD_MAX_SECTION_SEEN }, (_, i) => [
      `s${i}`, { hash: 'h', at: new Date(Date.UTC(2026, 0, 1, 0, 0, i === 7 ? 0 : 10 + i)).toISOString() },
    ]))
    await writeRaw({ ...(await getBoard(T))!, section_seen: seen })
    await setBoardSectionSeen(T, 'fresh', { hash: 'h2' })
    const after = (await getBoard(T))!.section_seen
    expect(Object.keys(after)).toHaveLength(BOARD_MAX_SECTION_SEEN)
    expect(after).not.toHaveProperty('s7')
    expect(after).toHaveProperty('fresh')
  })

  it('an agent marking a section seen leaves its by in its own map; the user\'s baseline survives it', async () => {
    const mine = await setBoardSectionSeen(T, 'cause-a', { hash: 'abd' }, { by: 'human' })
    expect(mine).toEqual({ hash: 'abd', at: expect.any(String) })
    const agent = await setBoardSectionSeen(T, 'cause-a', { hash: 'abc' }, { by: 'task:main-1' })
    expect(agent).toEqual({ hash: 'abc', at: expect.any(String), by: 'task:main-1' })
    let board = (await getBoard(T))!
    expect(board.section_seen).toEqual({ 'cause-a': mine })
    expect(board.section_seen_agent).toEqual({ 'cause-a': agent })
    // An agent forgetting forgets its own mark only.
    expect(await setBoardSectionSeen(T, 'cause-a', { hash: '' }, { by: 'task:main-1' })).toBeNull()
    board = (await getBoard(T))!
    expect(board.section_seen).toEqual({ 'cause-a': mine })
    expect(board).not.toHaveProperty('section_seen_agent')
  })
})
