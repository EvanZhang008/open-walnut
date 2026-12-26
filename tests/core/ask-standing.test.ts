/**
 * Which of two places that ask him one decision gives way (src/core/ask-standing.ts), the note it is
 * told with (src/core/sessions/standing-asks.ts standingBody), and the guard that the pass reads the
 * same places as the write check. Pure parts only; the pass is held by tests/e2e/ask-standing.test.ts.
 * Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { HisAnswer } from '../../src/core/ask-repeat.js'
import { keepersFor, pairKey, placeKey, retells, sameTaskKeepers, standingOrder } from '../../src/core/ask-standing.js'
import { signInCardId } from '../../src/core/human-inbox/sign-in-card.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { endedHow, followsNothing, standingBody, type StandingAsk } from '../../src/core/sessions/standing-asks.js'
import type { Task } from '../../src/core/types.js'

const NOW = Date.parse('2026-06-10T12:00:00.000Z')
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString()
const ASK = 'Water the tomato beds tonight, or wait for the forecast rain to do it?'

const open = (node: string, over: Partial<HisAnswer> = {}): HisAnswer => ({
  node, threadId: `th-${node.replace(/[^a-f0-9]/g, '').padEnd(6, '0')}`, title: 'Tomato beds watering', ask: ASK, decision: 'open', certain: false,
  chose: '', open: true, at: ago(20), tasks: [node], ...over,
})
const task = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, project: 'Orchard', source: 'local', phase: 'IN_PROGRESS', ...over } as Task)
const ctx = (...tasks: Task[]) => ({ byId: new Map(tasks.map((t) => [t.id, t] as const)), projects: { Orchard: { source: 'local' }, Allotment: { source: 'local' } }, everything: tasks })

/** Whether `x` gives way to `y` among `open`: `y` is before it in the one order. */
const givesWay = (x: HisAnswer, y: HisAnswer, open: HisAnswer[] = [x, y]): boolean => { const o = standingOrder(open); return o.indexOf(y) < o.indexOf(x) }

describe('which place keeps a decision: one order over all of them', () => {
  it('the later one gives way to the one that asked first, and never the other way', () => {
    const first = open('a1', { at: ago(30) })
    const later = open('b2', { at: ago(2) })
    expect(givesWay(later, first)).toBe(true)
    expect(givesWay(first, later)).toBe(false)
  })

  it('a card that lists the other place\'s task gives way to it, though it asked first', () => {
    const lead = open('1ead', { at: ago(300), tasks: ['1ead', 'a1'] })
    const own = open('a1', { at: ago(290) })
    expect(retells(lead, own)).toBe(true)
    expect(givesWay(lead, own)).toBe(true)
    expect(givesWay(own, lead)).toBe(false)
  })

  it('three places, a lead\'s card first, another team second, the lead\'s task last: one keeps it and nobody gives way in a ring', () => {
    const lead = open('1ead', { at: ago(300), tasks: ['1ead', 'a1'] })
    const other = open('b2', { at: ago(200) })
    const own = open('a1', { at: ago(100) })
    const all = [lead, other, own]
    expect(standingOrder(all).map((a) => a.node)).toEqual(['b2', 'a1', '1ead'])
    const c = ctx(task('1ead'), task('a1'), task('b2'))
    const order = standingOrder(all)
    expect(keepersFor(other, order, c)).toEqual([])
    expect(keepersFor(own, order, c)).toEqual([other])
    expect(keepersFor(lead, order, c)).toEqual([other, own])
  })

  it('every order of the same asks gives the same one order, the same instant and each listing the other included', () => {
    const sets: HisAnswer[][] = [
      [open('a1'), open('b2'), open('c3')],
      [open('a1', { tasks: ['a1', 'b2'] }), open('b2', { tasks: ['b2', 'a1'] })],
      [open('a1', { at: ago(5), tasks: ['a1', 'b2'] }), open('b2', { at: ago(9), tasks: ['b2', 'a1'] }), open('c3', { at: ago(1) })],
    ]
    for (const set of sets) expect(standingOrder([...set].reverse()).map(placeKey)).toEqual(standingOrder(set).map(placeKey))
  })

  it('a place is its card, or its status with the decision its report holds: never the words of its question', () => {
    expect(placeKey(open('a1'))).not.toBe(placeKey(open('a1', { threadId: '' })))
    expect(placeKey(open('a1'))).toBe(placeKey(open('a1', { ask: 'The same card, asked in other words after a turn?' })))
    const status = open('a1', { threadId: '', statusId: 'ask-11aa22' })
    expect(placeKey(status)).toBe(placeKey({ ...status, ask: 'Reworded at the next turn end, the same decision?' }))
    expect(placeKey(status)).not.toBe(placeKey({ ...status, statusId: 'ask-33cc44' }))
  })
})

describe('the places an ask would give way to', () => {
  const first = open('a1', { at: ago(30) })
  const later = open('b2', { at: ago(2) })
  const order = standingOrder([first, later])

  it('an earlier ask of another team', () => {
    expect(keepersFor(later, order, ctx(task('a1'), task('b2')))).toEqual([first])
    expect(keepersFor(first, order, ctx(task('a1'), task('b2')))).toEqual([])
  })

  it('never two asks of one node', () => {
    const one = open('a1', { threadId: 'th-000001', at: ago(9) })
    const two = open('a1', { threadId: 'th-000002', at: ago(1) })
    expect(keepersFor(two, standingOrder([one, two]), ctx(task('a1')))).toEqual([])
  })

  const held = { sync_hold: { reason: 'private', at: ago(1) } } as Partial<Task>
  it('two tasks of different projects, one of them private: neither is told the other\'s words', () => {
    expect(keepersFor(later, order, ctx(task('a1', { project: 'Allotment' }), task('b2', held)))).toEqual([])
    expect(keepersFor(later, order, ctx(task('a1', { ...held, project: 'Allotment' }), task('b2')))).toEqual([])
  })

  it('two tasks of one project are read against each other whichever is private; not across areas, nor in the Inbox', () => {
    for (const [a, b] of [[held, {}], [{}, held], [held, held]] as Array<[Partial<Task>, Partial<Task>]>) {
      expect(keepersFor(later, order, ctx(task('a1', a), task('b2', b)))).toEqual([first])
      expect(keepersFor(later, order, ctx(task('a1', { ...a, router_area_id: 'area-mail' }), task('b2', b)))).toEqual([])
      expect(keepersFor(later, order, ctx(task('a1', { ...a, project: '' }), task('b2', { ...b, project: '' })))).toEqual([])
    }
  })

  it('nor in the other direction, since the one that gives way is told to send the keeper what its ask says', () => {
    const projects = { Orchard: { source: 'local' as const }, Allotment: { source: 'tracker' as never } }
    // The one that gives way is in a project that syncs nowhere, the keeper in one that syncs out: its words must not go there.
    const c = { ...ctx(task('a1', { project: 'Allotment', source: 'tracker' as never }), task('b2')), projects }
    expect(keepersFor(later, order, c)).toEqual([])
    // The giver's card lists a private task: nothing of that card is sent on to another project.
    const withPrivate = open('b2', { at: ago(2), tasks: ['b2', 'sub'] })
    expect(keepersFor(withPrivate, standingOrder([first, withPrivate]), ctx(task('a1', { project: 'Allotment' }), task('b2'), task('sub', held)))).toEqual([])
  })

  it('never a status question of its own tree (the fold of every read holds those); a card there counts', () => {
    const lead = task('1ead')
    const child = task('a1', { parent_task_id: '1ead' })
    const card = open('1ead', { at: ago(2) })
    const status = open('a1', { threadId: '', at: ago(30) })
    expect(keepersFor(card, standingOrder([card, status]), ctx(lead, child))).toEqual([])
    const own = open('a1', { at: ago(30) })
    expect(keepersFor(card, standingOrder([card, own]), ctx(lead, child))).toEqual([own])
  })

  it('a writer gone from the store gives way to nothing', () => {
    expect(keepersFor(later, order, ctx(task('a1')))).toEqual([])
  })
})

describe('two cards of one task (found for the log alone)', () => {
  const one = open('a1', { threadId: 'th-000001', at: ago(9) })
  const two = open('a1', { threadId: 'th-000002', at: ago(1) })
  const c = ctx(task('a1'), task('b2'))
  const of = (gives: HisAnswer, ...all: HisAnswer[]) => sameTaskKeepers(gives, standingOrder(all), c)

  it('the later card is read against the one before it, never the other way, and never against another task\'s', () => {
    const other = open('b2', { at: ago(20) })
    expect(of(two, one, two, other)).toEqual([one])
    expect(of(one, one, two, other)).toEqual([])
    expect(of(other, one, two, other)).toEqual([])
  })

  it('never the task\'s own status question, nor a card he snoozed, on either side', () => {
    const status = open('a1', { threadId: '', at: ago(9) })
    expect(of(two, status, two)).toEqual([])
    expect(of({ ...status, at: ago(0) }, one, status)).toEqual([])
    const put = { ...one, snoozed: true as const }
    expect(of(two, put, two)).toEqual([])
    const late = { ...two, snoozed: true as const }
    expect(of(late, one, late)).toEqual([])
  })

  it('a private task\'s cards, and a card that lists one, are read like any other of a project; never those of a private task of no project, nor a card that lists a task of another area', () => {
    const held = { sync_hold: { reason: 'private', at: ago(1) } } as Partial<Task>
    const lists = { ...one, tasks: ['a1', 'sub'] }
    expect(sameTaskKeepers(two, standingOrder([one, two]), ctx(task('a1', held)))).toEqual([one])
    expect(sameTaskKeepers(two, standingOrder([lists, two]), ctx(task('a1'), task('sub', held)))).toEqual([lists])
    expect(sameTaskKeepers(two, standingOrder([one, two]), ctx(task('a1', { ...held, project: '' })))).toEqual([])
    expect(sameTaskKeepers(two, standingOrder([lists, two]), ctx(task('a1'), task('sub', { router_area_id: 'area-mail' })))).toEqual([])
  })

  it('a pair of one task is one key either way round; a pair of two tasks keeps who gives way', () => {
    expect(pairKey(one, two)).toBe(pairKey(two, one))
    const other = open('b2')
    expect(pairKey(one, other)).toBe(`${placeKey(one)}|${placeKey(other)}`)
    expect(pairKey(other, one)).not.toBe(pairKey(one, other))
  })
})

describe('the note', () => {
  const lead = open('1ead', { title: 'Own delivery account?', tasks: ['1ead', 'a1'] })
  const own = open('a1', { title: 'Seed orders', ask: 'Apply for full automatic ordering, or keep today\'s way?' })

  it('names both places, why this one gives way, and how to take the ask off him', () => {
    const body = standingBody(lead, own, 'meaning', 'Seed orders task')
    expect(body).toContain(`(${lead.threadId})`)
    expect(body).toContain(`(${own.threadId}) of Seed orders task (a1)`)
    expect(body).toContain('What looks like the same decision')
    expect(body).toContain(`Read that card first (thread_get {"id":"${own.threadId}","task":"a1"}). `)
    expect(body).toContain('Send that task what its card lacks (task_send, expect_reply=false)')
    expect(body).toContain('keep only the part it does not ask')
    expect(body).toContain('Your card lists that task')
    expect(body).toContain(`thread_update ${lead.threadId}`)
    expect(body).toContain('you are told this once')
  })

  it('the same words: said as the same decision, with no read first; a status ask gives way by naming the place', () => {
    const status = open('b2', { threadId: '' })
    const body = standingBody(status, open('a1', { at: ago(40) }), 'words', 'Watering task')
    expect(body).toContain('in your status (Needs you)')
    expect(body).toContain('The same decision waits on him')
    expect(body).not.toContain('first (thread_get')
    expect(body).toContain('That place asked first')
    // The one way that takes it off him: needs, naming the place (standing-pointer.ts).
    expect(body).toContain('report needs with same_as a1 (task_report_set, or name it as the same decision in Walnut\'s status question after your turn)')
    expect(body).toContain('Walnut tells you his answer')
  })

  it('never a code or a password of the other team\'s ask', () => {
    const body = standingBody(lead, open('a1', { ask: 'Use the gate code 4821-7793 password: hunter2secret to open the shed tonight?' }), 'meaning', 'Shed task')
    expect(body).not.toContain('hunter2secret')
  })
})

/**
 * The class this guards: a place that can put a decision in front of him and is read by the write
 * check but not by the pass over the asks already there (or the reverse). Both must take the one
 * read, so a new kind of place joins both at once.
 */
describe('guard: the pass reads the places the write check reads', () => {
  const src = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8')

  it('ask-repeat.ts reads the places in one function, used by the lookup and by openAsksNow, and nowhere else calls the two readers', () => {
    const repeat = src('src/core/ask-repeat.ts')
    expect(repeat.match(/await readPlaces\(everything\)/g) ?? []).toHaveLength(2)
    expect(repeat.match(/\bopenOn\(/g) ?? [], 'openOn is called in readPlaces only').toHaveLength(1)
    expect(repeat.match(/\bopenStatusAsks\(/g) ?? [], 'openStatusAsks is called in readPlaces only').toHaveLength(1)
    const body = repeat.slice(repeat.indexOf('async function readPlaces('), repeat.indexOf('/** An open ask counts while its task is at work. */'))
    expect(body).toContain('openOn(')
    expect(body).toContain('openStatusAsks(')
  })

  it('the pass takes its asks from openAsksNow and reads no thread record or status itself', () => {
    const pass = src('src/core/sessions/standing-asks.ts')
    // Which places ask him now: the one read, in both passes, and nowhere a list of the pass's own.
    for (const [p, text] of [['src/core/sessions/standing-asks.ts', pass], ['src/core/ask-standing.ts', src('src/core/ask-standing.ts')]] as const) {
      expect(text, p).not.toMatch(/\bopenOn\(|\bopenStatusAsks\(/)
    }
    expect(pass.match(/await openAsksNow\(nowMs\)/g) ?? []).toHaveLength(2)
    // The pass that finds two places reads no record at all; only what follows ONE place it already
    // knows reads that place's own record (its card's id, and whether it ended: endedHow).
    const finds = pass.slice(pass.indexOf('async function standingPass('), pass.indexOf('/** The mark\'s decision said again by'))
    expect(finds.length).toBeGreaterThan(500)
    expect(finds).not.toMatch(/\breadThreads\(|user_status|status_report/)
  })

  it('the pass runs on the re-check clock, never from a copy of Walnut', () => {
    const clock = src('src/core/sessions/needs-recheck.ts')
    const at = clock.indexOf("import('./standing-asks.js')")
    expect(at).toBeGreaterThan(0)
    // Inside the list only a server that is not a copy runs.
    const list = clock.lastIndexOf('...(ephemeral ? [] : [', at)
    expect(list).toBeGreaterThan(0)
    expect(clock.slice(list, at)).not.toContain('])')
  })
})

describe('the main agent\'s sign-in card as a place', () => {
  const LETTER = 'lt-g4rd3n-5h3d01'
  const id = signInCardId(LETTER)
  const place = (over: Partial<HisAnswer> = {}) => open('1ead', { threadId: id, title: 'Sign in again on this computer', ask: 'Sign in again on this computer', signIn: [LETTER], ...over })
  const mark: StandingAsk = { ask: 'a1:status', with: `1ead:${id}`, at: ago(5), node: '1ead', threadId: id, said: 'Sign in again on this computer' }

  it('gives way to no other ask, whoever asked first; a later ask gives way to it', () => {
    const c = ctx(task('1ead'), task('a1'))
    const early = open('a1', { at: ago(40) })
    const late = open('a1', { at: ago(2) })
    expect(keepersFor(place(), standingOrder([early, place()]), c)).toEqual([])
    const all = [place(), late]
    expect(keepersFor(late, standingOrder(all), c)).toEqual([all[0]])
  })

  it('written again as the time passes and machines join, it asks the same still', () => {
    const WORDS = 'Sign-in runs out as early as 23:40 tonight: sign in again on the potting shed and this computer before bed'
    const card = { id, title: WORDS, ask: WORDS, state: 'needs', createdAt: ago(9), updatedAt: ago(1), messages: [], opener: { text: '', at: ago(9), from: 'letter', ref: LETTER } } as unknown as OrgThread
    expect(endedHow(mark, { task: task('1ead'), threads: [card] }, [])).toBeNull()
    expect(endedHow(mark, { task: task('1ead'), threads: [{ ...card, opener: { ...card.opener!, ref: 'lt-g4rd3n-5h3d02' } }] }, [])).toMatchObject({ how: 'reasked' })
  })

  it('a task that points at a letter the card shows follows the card no more: the letter\'s note is its one note', () => {
    const pointing = (letter: string) => task('a1', { status_report: { state: 'needs', ask: 'x', at: ago(1), decision_owner: { taskId: letter, letter, askKey: 'x' } } } as never)
    expect(followsNothing(pointing(LETTER), mark, { open: [] })).toBe(true)
    expect(followsNothing(pointing('lt-g4rd3n-5h3d02'), mark, { open: [place()] })).toBe(false)
    expect(followsNothing(pointing('lt-g4rd3n-5h3d02'), mark, { open: [place({ signIn: [LETTER, 'lt-g4rd3n-5h3d02'] })] })).toBe(true)
  })
})
