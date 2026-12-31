/**
 * The reflection's nightly note (src/core/org/reflection/nightly.ts, day-words.ts): at most every two hours a node gets every
 * new message the user wrote to its team, whole and unjudged, in one file, with the facts of its own guidance. No model
 * reads or judges anything for it (org-fast-model-guard.test.ts fails when a file here calls one).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-nightly'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { advanceHintState } from '../../../src/core/hints/hint-send.js'
import { swapStandingLines } from '../../../src/core/hints/standing-lines.js'
import { messageOf, type HisMessage, type ThreadWords } from '../../../src/core/org/reflection/day-words.js'
import { ASKS_PER_NOTE, markAsksChecked, noteOpened } from '../../../src/core/org/reflection/asks-checked.js'
import { guidanceFileOf, leftOutFileOf, waitingFileOf } from '../../../src/core/org/reflection/guidance-file.js'
import { notePersonGuidanceEdit } from '../../../src/core/org/reflection/guidance-user-edit.js'
import { ASKS_HOW, ASKS_HOW_SHORT, nightlyNote, REFLECT_HOW, REFLECT_HOW_SHORT, slotOf, wordsFileOf, type NightlyDeps } from '../../../src/core/org/reflection/nightly.js'
import { readReflectionState, stateFileOf, updateReflectionState } from '../../../src/core/org/reflection/state.js'

const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m).getTime()
const iso = (ms: number) => new Date(ms).toISOString()
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', org_duties: { reflection: { on: true, at: '2026-11-01T00:00:00Z' } } } as unknown as Task
const worker = { id: 'w-1', title: 'Upgrade the dock page', project: 'Marina', phase: 'IN_PROGRESS' } as Task

let sent: string[] = []
function deps(on: Record<string, HisMessage[]>, over: Partial<NightlyDeps> & { threads?: Record<string, Array<Omit<ThreadWords, 'id'> & { id?: string }>>; tasks?: Task[] } = {}): NightlyDeps {
  return {
    allTasks: async () => over.tasks ?? [vp, worker],
    readMessages: async (id) => on[id] ?? [],
    readThreads: async (id) => (over.threads?.[id] ?? []).map((t, i) => ({ id: `th-${id}-${i}`, ...t })),
    send: over.send ?? (async (_n, text) => { sent.push(text); return true }),
  }
}
let n = 0
const said = (ms: number, text: string, key?: string): HisMessage => ({ ids: [`m-${++n}`, ...(key ? [key] : [])], at: iso(ms), text, ...(key ? { key } : {}) })
const writeGuidance = async (...lines: string[]) => {
  await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(vp.id), `# Team guidance\n\n${lines.map((l) => `- ${l}`).join('\n')}\n`)
}

const codesOf = (i: number) => [...sent[i]!.matchAll(/ \[([0-9a-f]{8})\]$/gm)].map((m) => m[1]!)
/** The node reads every place note `i` names a question of: its card, else its task. */
const open = async (i: number, atMs = at(29, 1)) => { for (const m of sent[i]!.matchAll(/^  - .*?\(([\w-]+)(?:, card (th-[0-9a-f]+))?.* \[[0-9a-f]{8}\]$/gm)) await noteOpened(async () => vp.id, m[2] ?? m[1]!, atMs) }
/** The node reads and reports every question of note `i`. */
const check = async (i: number) => { await open(i); const r = await markAsksChecked(vp.id, codesOf(i), at(19, 21)); return { checked: r.checked.length, unknown: r.unknown.length } }

beforeEach(async () => { sent = []; await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('the note', () => {
  it('goes once with every message of his, one with no angry word included, and judges none', async () => {
    const d = deps({ [worker.id]: [said(at(19, 9), 'Could the pier list start at the top?'), said(at(19, 14), 'why is it at the bottom again')] })
    expect(await nightlyNote(vp, 'Marina VP', at(19, 19, 50), d)).toBe('sent')
    expect(await nightlyNote(vp, 'Marina VP', at(19, 20), d)).toBe('done')
    expect(await nightlyNote(vp, 'Marina VP', at(19, 22), d)).toBe('none')
    expect(sent).toHaveLength(1)
    const file = wordsFileOf(vp.id, at(19, 19, 50))
    expect(sent[0]).toContain(file)
    expect(sent[0]).toContain('(2 in 1 task)')
    const text = await fs.readFile(file, 'utf-8')
    expect(text).toContain('Could the pier list start at the top?')
    expect(text).toContain('why is it at the bottom again')
    expect(text).toContain('## Upgrade the dock page (w-1)')
  })

  it('goes every two hours he wrote in, each with the new words alone, and never for a question or a rewrite alone by day', async () => {
    expect([[19, 45], [21, 44]].map(([h, m]) => slotOf(at(19, h, m)))).toEqual([iso(at(19, 19, 45)), iso(at(19, 19, 45))])
    expect(slotOf(at(19, 0, 10))).toBe(iso(at(18, 23, 45)))
    const on: Record<string, HisMessage[]> = { [worker.id]: [said(at(19, 9), 'first')] }
    // First seen by day: its first note comes with the next two hours.
    expect(await nightlyNote(vp, 'Marina VP', at(19, 9, 30), deps(on))).toBe('done')
    await writeGuidance('Tie every boat twice.', 'Paint the pier in spring.')
    expect(await nightlyNote(vp, 'Marina VP', at(19, 9, 50), deps(on))).toBe('sent')
    on[worker.id]!.push(said(at(19, 10), 'second'))
    expect(await nightlyNote(vp, 'Marina VP', at(19, 11), deps(on))).toBe('done')
    await writeGuidance('Tie every boat twice.')
    const tasks = [vp, { ...worker, user_status: { state: 'needs', ask: 'Which rope?' } } as unknown as Task]
    expect(await nightlyNote(vp, 'Marina VP', at(19, 11, 50), deps(on, { tasks }))).toBe('sent')
    expect(sent[1]).toContain('Which rope?')
    // Just folded lines are not asked back during the day.
    expect(sent[1]).not.toContain('left the guidance')
    const text = await fs.readFile(wordsFileOf(vp.id, at(19, 11, 50)), 'utf-8')
    expect(text).toContain('second')
    expect(text).not.toContain('first')
    // The file of the note before stays: a node that was busy still reads it.
    expect(await fs.readFile(wordsFileOf(vp.id, at(19, 9, 50)), 'utf-8')).toContain('first')
    const more = [...tasks, { ...worker, id: 'w-2', title: 'The buoy', user_status: { state: 'needs', ask: 'Red buoy?' } } as unknown as Task]
    expect(await nightlyNote(vp, 'Marina VP', at(19, 14), deps(on, { tasks: more }))).toBe('none')
    expect(await nightlyNote(vp, 'Marina VP', at(19, 19, 50), deps(on, { tasks: more }))).toBe('sent')
    expect(sent[2]).toContain('Red buoy?')
    // The evening note was about no word of his to the team: the first that is tells of the line, whichever hour it comes.
    expect(sent[2]).not.toContain('left the guidance')
    on[worker.id]!.push(said(at(20, 9), 'third'))
    expect(await nightlyNote(vp, 'Marina VP', at(20, 9, 50), deps(on, { tasks: more }))).toBe('sent')
    expect(sent[3]).toContain('1 line left the guidance')
    expect(await fs.readFile(leftOutFileOf(vp.id), 'utf-8')).toContain('## 2026-11-19\n- Paint the pier in spring.')
    on[worker.id]!.push(said(at(20, 11), 'fourth'))
    expect(await nightlyNote(vp, 'Marina VP', at(20, 12), deps(on, { tasks: more }))).toBe('sent')
    expect(sent[4]).not.toContain('left the guidance')
  })

  it('says its fixed instructions whole once in a conversation, a hundred messages later still short, and whole after a compaction', async () => {
    const tasks = [vp, { ...worker, user_status: { state: 'needs', ask: 'Which rope?' } } as unknown as Task]
    await nightlyNote(vp, 'Marina VP', at(19, 20), deps({ [worker.id]: [said(at(19, 9), 'first')] }, { tasks }))
    const note = `<walnut-message>\n${sent[0]}\n</walnut-message>`
    const told = swapStandingLines(note, {}).told
    expect(Object.keys(told).sort()).toEqual(['line:reflection-asks-opened', 'line:reflection-how'])
    const rec = { hintState: advanceHintState(undefined, {}, told, { now: at(19, 20) }), lastCompactUuid: undefined as string | undefined }
    rec.hintState.sends += 100
    const next = swapStandingLines(note, rec).text
    expect(next).toContain(REFLECT_HOW_SHORT)
    expect(next).toContain(ASKS_HOW_SHORT)
    expect(next).not.toContain(REFLECT_HOW)
    expect(next).not.toContain(ASKS_HOW)
    expect(next.length).toBeLessThan(2_100)
    // Read alone, the short form still protects his limits.
    expect(REFLECT_HOW_SHORT).toMatch(/no limit he set is lost and a line quoting him stays/)
    rec.lastCompactUuid = 'c1'
    expect(swapStandingLines(note, rec).text).toBe(note)
  })

  it('lists one message filed on the task and in its thread once, and a card answer as his words with the ask apart', async () => {
    const t = at(19, 10)
    const answer = 'Answer to "Ship the pier page now?": not before I saw it'
    const d = deps({ [worker.id]: [said(t, 'move the buoy', 'k1'), said(t + 60_000, 'same words, no key'), said(t + 120_000, answer)] },
      { threads: { [worker.id]: [{ title: 'The buoy', messages: [said(t, 'move the buoy', 'k1'), said(t + 61_000, 'same words, no key')] }] } })
    await nightlyNote(vp, 'Marina VP', at(19, 20), d)
    const text = await fs.readFile(wordsFileOf(vp.id, at(19, 20)), 'utf-8')
    expect(text.match(/move the buoy/g)).toHaveLength(1)
    expect(text.match(/same words, no key/g)).toHaveLength(1)
    expect(text).toContain('in the thread "The buoy": move the buoy')
    expect(text).toMatch(/: not before I saw it\n {2}\(his answer to: Ship the pier page now\?\)/)
  })

  it('a day he wrote nothing to the team sends nothing, his words to the node alone included', async () => {
    expect(await nightlyNote(vp, 'Marina VP', at(19, 20), deps({ [vp.id]: [said(at(19, 9), 'thanks')] }))).toBe('none')
    expect(sent).toEqual([])
  })

  it('a note that did not go out: his words are in the next one', async () => {
    const on = { [worker.id]: [said(at(19, 9), 'the lantern is off again')] }
    expect(await nightlyNote(vp, 'Marina VP', at(19, 20), deps(on, { send: async () => { throw new Error('no session') } }))).toBe('failed')
    expect(await nightlyNote(vp, 'Marina VP', at(20, 20), deps(on))).toBe('sent')
    expect(await fs.readFile(wordsFileOf(vp.id, at(20, 20)), 'utf-8')).toContain('the lantern is off again')
    // Listed once it went: the one after has nothing.
    expect(await nightlyNote(vp, 'Marina VP', at(21, 20), deps(on))).toBe('none')
  })

  it('a message filed after the note with an earlier time is in the next one, and a late copy of a listed one is not', async () => {
    const first = said(at(19, 9), 'raise the pier light', 'k1')
    const on = { [worker.id]: [first] }
    await nightlyNote(vp, 'Marina VP', at(19, 20), deps(on))
    on[worker.id] = [said(at(19, 8), 'sent while the server was away'), first]
    const threads = { [worker.id]: [{ title: 'The light', messages: [said(at(19, 9), 'raise the pier light', 'k1')] }] }
    expect(await nightlyNote(vp, 'Marina VP', at(20, 20), deps(on, { threads }))).toBe('sent')
    const text = await fs.readFile(wordsFileOf(vp.id, at(20, 20)), 'utf-8')
    expect(text).toContain('sent while the server was away')
    expect(text).not.toContain('raise the pier light')
    expect(await nightlyNote(vp, 'Marina VP', at(21, 20), deps(on, { threads }))).toBe('none')
  })

  it('a machine that sleeps every evening gets the note when it runs again, once', async () => {
    const on = { [worker.id]: [said(at(19, 9), 'the buoy is upside down')] }
    expect(await nightlyNote(vp, 'Marina VP', at(19, 10), deps(on))).toBe('done')
    expect(await nightlyNote(vp, 'Marina VP', at(20, 8), deps(on))).toBe('sent')
    expect(await nightlyNote(vp, 'Marina VP', at(20, 9), deps(on))).toBe('done')
    expect(sent[0]).toContain(wordsFileOf(vp.id, at(20, 8)))
  })

  it('an answer filed in its thread without a key and delivered to the task later is one message', async () => {
    const threads = { [worker.id]: [{ title: 'The pier', messages: [said(at(19, 19, 40), 'only on weekdays')] }] }
    const on: Record<string, HisMessage[]> = {}
    expect(await nightlyNote(vp, 'Marina VP', at(19, 19, 46), deps(on, { threads }))).toBe('sent')
    on[worker.id] = [said(at(19, 19, 50), 'only on weekdays', 'k9')]
    expect(await nightlyNote(vp, 'Marina VP', at(20, 20), deps(on, { threads }))).toBe('none')
  })

  it('a task whose record cannot be read is named, and holds back no other', async () => {
    const other = { ...worker, id: 'w-2', title: 'Paint the buoy' } as Task
    const d = deps({ [worker.id]: [said(at(19, 9), 'look at the pier')] }, { tasks: [vp, worker, other] })
    expect(await nightlyNote(vp, 'Marina VP', at(19, 20), { ...d, readMessages: async (id) => { if (id === 'w-2') throw new Error('bad json'); return d.readMessages(id) } })).toBe('sent')
    expect(sent[0]).toContain('could not be read: Paint the buoy (w-2)')
  })

  it('names what the team asks him now, as recorded, and leaves out one shown elsewhere or done', async () => {
    const asks = (id: string, title: string, over: object = {}) => ({ ...worker, id, title, user_status: { state: 'needs', ask: `Paint it now? (${id})`, ...over } }) as unknown as Task
    const tasks = [vp, worker, asks('w-3', 'The buoy'), asks('w-4', 'The rope', { sameAsk: { id: 'w-3', title: 'The buoy' } }), asks('w-5', 'The lamp', { state: 'working' })]
    await nightlyNote(vp, 'Marina VP', at(19, 20), deps({ [worker.id]: [said(at(19, 9), 'look at the pier')] }, { tasks }))
    expect(sent[0]).toContain('  - The buoy (w-3): Paint it now? (w-3)')
    expect(sent[0]).not.toMatch(/w-4|w-5/)
    // Reported checked, it is named no more: a new one goes alone the next evening, on a day he wrote nothing too.
    expect(await check(0)).toEqual({ checked: 1, unknown: 0 })
    expect(await nightlyNote(vp, 'Marina VP', at(20, 20), deps({}, { tasks }))).toBe('none')
    expect(await nightlyNote(vp, 'Marina VP', at(21, 20), deps({}, { tasks: [...tasks, asks('w-6', 'The pier')] }))).toBe('sent')
    expect(sent[1]).toContain('  - The pier (w-6): Paint it now? (w-6)')
    expect(sent[1]).toContain('wrote nothing to your team since the last note; questions wait on him.')
    await check(1)
    expect(sent[1]).not.toContain('w-3')
    // The same decision in other words, after an evening its task was in a turn, is no new question.
    const kept = (ask: string, state = 'needs') => [vp, worker, asks('w-7', 'The mast', { ask, state, decision: { id: 'ask-mast', key: 'ask-mast' } })]
    expect(await nightlyNote(vp, 'Marina VP', at(22, 20), deps({}, { tasks: kept('Raise it?') }))).toBe('sent')
    await check(2)
    await nightlyNote(vp, 'Marina VP', at(23, 20), deps({ [worker.id]: [said(at(23, 9), 'and the pier')] }, { tasks: kept('Raise it?', 'working') }))
    expect(await nightlyNote(vp, 'Marina VP', at(24, 20), deps({}, { tasks: kept('Shall I raise it now?') }))).toBe('none')
  })

  it('a question is reported checked only once its card or task was read after the note that named it', async () => {
    const card = `th-${'a1'.repeat(6)}`
    const tasks = [vp, worker, { ...worker, id: 'w-8', title: 'The buoy', user_status: { state: 'needs', ask: 'Paint the buoy?' } } as unknown as Task]
    const d = () => deps({}, { tasks, threads: { [vp.id]: [{ id: card, title: 'The lamp', messages: [], asking: [{ ask: 'Which lamp?', id: 'ask-lamp' }] }] } })
    const read = (place: string, atMs: number) => noteOpened(async () => vp.id, place, atMs)
    // Read before the note only: that is what the node remembers, not what the card says now.
    await read(card, at(19, 19))
    expect(await nightlyNote(vp, 'Marina VP', at(19, 20), d())).toBe('sent')
    const [lamp, buoy] = [/Which lamp\? \[(\w{8})\]/, /Paint the buoy\? \[(\w{8})\]/].map((re) => re.exec(sent[0]!)![1]!) as [string, string]
    const first = await markAsksChecked(vp.id, [lamp, buoy, 'ffffffff'], at(19, 21))
    expect(first).toMatchObject({ checked: [], unknown: ['ffffffff'], not_opened: [{ code: lamp, read: `thread_get {"id":"${card}"}` }, { code: buoy, read: 'task_get {"id":"w-8"}' }] })
    expect(first.next).toContain('were not taken')
    // Part of its id is another task's whole one, and a read of that is not a read of this.
    await read('w-', at(19, 21))
    // Another task's read is not the node's; a report right behind its own read waits for that read to be kept.
    await noteOpened(async () => 'w-8', card, at(19, 21))
    void read(card, at(19, 21))
    expect(await markAsksChecked(vp.id, [lamp, buoy], at(19, 21))).toMatchObject({ checked: [lamp], not_opened: [{ code: buoy }] })
    // Not reported, it comes a day later, and the read of the day before does not count for that note.
    await read('w-8', at(19, 22))
    expect(await nightlyNote(vp, 'Marina VP', at(20, 20), d())).toBe('sent')
    expect(sent[1]).toContain('Paint the buoy?')
    expect(sent[1]).not.toContain('Which lamp?')
    expect((await markAsksChecked(vp.id, [buoy], at(20, 21))).checked).toEqual([])
    await read('w-8', at(20, 21))
    expect(await markAsksChecked(vp.id, [buoy], at(20, 21))).toEqual({ checked: [buoy], unknown: [] })
  })

  it('a question nobody reported checked comes again, a part of them a note, the ones named longest ago first', async () => {
    const tasks = [vp, ...Array.from({ length: ASKS_PER_NOTE + 5 }, (_, i) => ({ ...worker, id: `w-1${String(i).padStart(2, '0')}`, user_status: { state: 'needs', ask: `Paint post ${i}?` } }) as unknown as Task)]
    const posts = (i: number) => [...sent[i]!.matchAll(/Paint post (\d+)\?/g)].map((m) => Number(m[1]))
    expect(await nightlyNote(vp, 'Marina VP', at(19, 20), deps({}, { tasks }))).toBe('sent')
    expect(posts(0)).toEqual(Array.from({ length: ASKS_PER_NOTE }, (_, i) => i))
    expect(sent[0]).toContain('(5 more come with the next notes)')
    // One it did not get to is left out of its report.
    const codes = codesOf(0)
    await open(0)
    expect(await markAsksChecked(vp.id, [...codes.slice(1), 'ffffffff'], at(19, 21))).toEqual({ checked: codes.slice(1), unknown: ['ffffffff'] })
    // Two hours on it is the new ones alone, a day on the one left out too, said as named before.
    expect(await nightlyNote(vp, 'Marina VP', at(19, 22), deps({ [worker.id]: [said(at(19, 21), 'look at the pier')] }, { tasks: [...tasks, worker] }))).toBe('sent')
    expect(posts(1)).toEqual([15, 16, 17, 18, 19])
    await check(1)
    expect(await nightlyNote(vp, 'Marina VP', at(20, 20), deps({}, { tasks }))).toBe('sent')
    expect(posts(2)).toEqual([0])
    expect(sent[2]).toContain(', named before): Paint post 0?')
    await check(2)
    // Weeks later, still waiting and still checked: not named again.
    for (let day = 21; day < 30; day++) expect(await nightlyNote(vp, 'Marina VP', at(day, 20), deps({}, { tasks }))).toBe('none')
    await nightlyNote(vp, 'Marina VP', at(30, 20), deps({ [worker.id]: [said(at(30, 9), 'and the buoy')] }, { tasks: [...tasks, worker] }))
    expect(sent.at(-1)).not.toContain('Paint post')
  })

  it('what an older release named comes once more: it asked for no report', async () => {
    const tasks = [vp, { ...worker, user_status: { state: 'needs', ask: 'Which rope?' } } as unknown as Task]
    await nightlyNote(vp, 'Marina VP', at(19, 20), deps({}, { tasks }))
    await updateReflectionState(vp.id, (s) => { delete s.asksChecked })
    expect(await nightlyNote(vp, 'Marina VP', at(19, 22), deps({ [worker.id]: [said(at(19, 21), 'look at the pier')] }, { tasks }))).toBe('sent')
    expect(sent[1]).toContain('Which rope?')
  })

  it('the same answer to two letters a minute apart, in two tasks, is two', async () => {
    const other = { ...worker, id: 'w-2', title: 'The gate' } as Task
    const inThread = (ms: number, about: string) => ({ ...said(ms, 'Approve'), about })
    const threads = { [worker.id]: [{ title: 'Buy the lamp', messages: [inThread(at(19, 9), 'Buy the lamp')] }], 'w-2': [{ title: 'Close the gate', messages: [inThread(at(19, 9, 1), 'Close the gate')] }] }
    const on = { [worker.id]: [said(at(19, 9), 'Approve', 'k-1')], 'w-2': [said(at(19, 9, 1), 'Approve', 'k-2')] }
    await nightlyNote(vp, 'Marina VP', at(19, 20), deps(on, { threads, tasks: [vp, worker, other] }))
    expect(sent[0]).toContain('(2 in 2 tasks)')
    expect(await fs.readFile(wordsFileOf(vp.id, at(19, 20)), 'utf-8')).not.toContain('also filed')
  })

  it('one message in two tasks, for its Thread moved, is listed once, where he wrote it; the same word to two tasks is two', async () => {
    const other = { ...worker, id: 'w-2', title: 'The buoy' } as Task
    const moved = said(at(19, 9), 'the buoy leans', 'k-buoy')
    const threads = { 'w-2': [{ title: 'The leaning buoy', messages: [{ ...moved, ids: ['tm-1', 'k-buoy'] }] }] }
    const on = { [worker.id]: [moved, said(at(19, 10), 'yes', 'k-1')], 'w-2': [said(at(19, 10), 'yes', 'k-2')] }
    expect(await nightlyNote(vp, 'Marina VP', at(19, 20), deps(on, { threads, tasks: [vp, other, worker] }))).toBe('sent')
    expect(sent[0]).toContain('(3 in 2 tasks)')
    const text = await fs.readFile(wordsFileOf(vp.id, at(19, 20)), 'utf-8')
    expect(text.match(/the buoy leans/g)).toHaveLength(1)
    expect(text).toMatch(/## Upgrade the dock page \(w-1\)\n\n- \S+ in the thread "The leaning buoy" \(also filed in task w-2\): the buoy leans/)
    // Neither copy comes in a later note.
    expect(await nightlyNote(vp, 'Marina VP', at(20, 20), deps({}, { threads, tasks: [vp, other, worker] }))).toBe('none')
  })

  it('names each card that waits on his decision, the lead\'s own too, and a question that a card and its task both hold once', async () => {
    // 2026-12-28, the first evening: the list was read from the tasks' status alone, and none of the lead's own cards was on it.
    const task = { ...worker, id: 'w-8', title: 'The sail', user_status: { state: 'needs', ask: 'Red sail?', source: 'session', decision: { id: 'ask-sail', key: 'ask-sail|1' } } } as unknown as Task
    const onThread = { ...worker, id: 'w-9', title: 'The keel', user_status: { state: 'needs', ask: 'Oak keel?', source: 'thread' } } as unknown as Task
    const threads = {
      [vp.id]: [{ id: 'th-own', title: 'The harbour light', messages: [], asking: [{ ask: 'Green light?', id: 'ask-light', at: iso(at(17, 9)) }, { ask: 'And the bell?', id: 'ask-bell' }] }, { id: 'th-sail', title: 'The sail', messages: [], asking: [{ ask: 'Red sail?', id: 'ask-sail' }] }],
      'w-9': [{ id: 'th-keel', title: 'The keel', messages: [], asking: [{ ask: 'Oak keel?', id: 'ask-keel' }] }, { id: 'th-read', title: 'Read', messages: [] }],
    }
    const lead = { ...vp, user_status: { state: 'waiting', kind: 'you', chatAsk: 'Which rope?' } } as unknown as Task
    expect(await nightlyNote(lead, 'Marina VP', at(19, 20), deps({}, { tasks: [lead, worker, task, onThread], threads }))).toBe('sent')
    expect(sent[0]).toContain('  - Your own (vp-marina, card th-own, 2d ago): Green light?')
    expect(sent[0]).toContain('  - Your own (vp-marina, card th-sail): Red sail?')
    expect(sent[0]).toContain('  - The keel (w-9, card th-keel): Oak keel?')
    expect(sent[0]).toContain('  - Your own (vp-marina, card th-own): And the bell?')
    expect(sent[0]).toContain('  - Your own (vp-marina): Which rope?')
    expect(sent[0].match(/ {2}- /g)).toHaveLength(5)
  })

  it('a picture sent alone is listed; two different ones at one moment are two', async () => {
    const pic = (id: string, file: string) => messageOf({ id, at: iso(at(19, 9)), text: '', images: [file] })[0]!
    await nightlyNote(vp, 'Marina VP', at(19, 20), deps({ [worker.id]: [pic('a', '/shots/pier.png'), pic('b', '/shots/buoy.png')] }))
    const text = await fs.readFile(wordsFileOf(vp.id, at(19, 20)), 'utf-8')
    expect(text).toContain('/shots/pier.png')
    expect(text).toContain('/shots/buoy.png')
    expect(messageOf({ id: 'c', at: iso(at(19, 9)), text: '' })).toEqual([])
  })

  it('a team another reflecting node leads is left to that node', async () => {
    const main = { id: 'main-1', title: 'Main', org_role: 'main', phase: 'IN_PROGRESS' } as Task
    const on = { [worker.id]: [said(at(19, 9), 'not the red buoy')] }
    const tasks = [main, vp, worker]
    expect(await nightlyNote(main, 'CEO', at(19, 20), deps(on, { tasks }))).toBe('none')
    expect(await nightlyNote(vp, 'Marina VP', at(19, 20), deps(on, { tasks }))).toBe('sent')
  })

  it('a credential he pasted is not copied into the file', async () => {
    const madeUp = 'example'.repeat(2)
    await nightlyNote(vp, 'Marina VP', at(19, 20), deps({ [worker.id]: [said(at(19, 9), `the pier login is password=${madeUp} for now`)] }))
    expect(await fs.readFile(wordsFileOf(vp.id, at(19, 20)), 'utf-8')).not.toContain(madeUp)
  })
})

describe('what the note says of the guidance', () => {
  const on = (day: number) => ({ [worker.id]: [said(at(day, 9), 'look at the pier')] })

  it('names the lines past the room, the lessons still waiting, and keeps what a rewrite took out', async () => {
    await writeGuidance('Tie every boat twice.', 'Paint the pier in spring.')
    await nightlyNote(vp, 'Marina VP', at(19, 20), deps(on(19)))
    expect(sent[0]).toMatch(/2 lines\.\n- Room: 1800 characters in all, \d+ still free/)
    await writeGuidance('Tie every boat twice.', ...Array.from({ length: 14 }, (_, i) => `${i} ${'a long rule about the pier '.repeat(6)}`))
    await fs.writeFile(waitingFileOf(vp.id), '## New lessons, waiting for a place in guidance.md\n- Count the ropes.\n')
    await nightlyNote(vp, 'Marina VP', at(20, 20), deps(on(20)))
    expect(sent[1]).toMatch(/\d+ too many now\. A session reads 3000 at most, for lines only he may shorten\.\n/)
    await writeGuidance(...Array.from({ length: 24 }, (_, i) => `${i} ${'a long rule about the pier '.repeat(6)}`))
    await nightlyNote(vp, 'Marina VP', at(21, 20), deps(on(21)))
    expect(sent[2]).toContain('the last lines reach no session now')
    expect(sent[1]).toContain('1 older lesson waits')
    expect(sent[1]).toContain('1 line left the guidance since you were last told')
    expect(await fs.readFile(leftOutFileOf(vp.id), 'utf-8')).toContain('- Paint the pier in spring.')
  })

  it('a line he deleted himself is named as his, and is no line a rewrite lost', async () => {
    await writeGuidance('Tie every boat twice.', 'Paint the pier in spring.')
    await nightlyNote(vp, 'Marina VP', at(19, 20), deps(on(19)))
    const before = await fs.readFile(guidanceFileOf(vp.id), 'utf-8')
    await writeGuidance('Tie every boat twice.')
    expect(await notePersonGuidanceEdit(guidanceFileOf(vp.id), before, await fs.readFile(guidanceFileOf(vp.id), 'utf-8'), at(20, 8))).toBe(1)
    await nightlyNote(vp, 'Marina VP', at(20, 20), deps(on(20)))
    expect(sent[1]).toContain('never write them again:\n  - Paint the pier in spring.')
    await expect(fs.stat(leftOutFileOf(vp.id))).rejects.toThrow()
  })
})

describe('his own edits of the guidance', () => {
  const save = async (from: string[], to: string[], ms: number) => {
    await writeGuidance(...from)
    const before = await fs.readFile(guidanceFileOf(vp.id), 'utf-8')
    await writeGuidance(...to)
    return notePersonGuidanceEdit(guidanceFileOf(vp.id), before, await fs.readFile(guidanceFileOf(vp.id), 'utf-8'), ms)
  }
  const [boat, pier] = ['Tie every boat twice.', 'Paint the pier in spring.']

  it('a line he put back is not called deleted, and is kept when a rewrite drops it later', async () => {
    await save([boat, pier], [boat], at(19, 9))
    await save([boat], [boat, pier], at(19, 9, 1))
    const on = (day: number) => ({ [worker.id]: [said(at(day, 9), `look at the pier ${day}`)] })
    await nightlyNote(vp, 'Marina VP', at(19, 20), deps(on(19)))
    expect(sent[0]).not.toContain('deleted these himself')
    expect((await readReflectionState(vp.id)).userRemoved).toEqual([])
    await writeGuidance(boat)
    await nightlyNote(vp, 'Marina VP', at(20, 20), deps(on(20)))
    expect(sent[1]).toContain('1 line left the guidance')
    expect(await fs.readFile(leftOutFileOf(vp.id), 'utf-8')).toContain(`- ${pier}`)
  })

  it('a rewording saved while he types names the old line alone, never a half-typed one', async () => {
    expect(await save([boat], ['Tie every boat tw'], at(19, 9))).toBe(1)
    expect(await save(['Tie every boat tw'], ['Tie every boat three'], at(19, 9, 1))).toBe(0)
    expect(await save(['Tie every boat three'], ['Tie every boat three times.'], at(19, 9, 2))).toBe(0)
    expect((await readReflectionState(vp.id)).hisDeleted?.map((x) => x.text)).toEqual([boat])
  })
})

describe('what a note that did not go out would have said', () => {
  it('his delete and the lines a rewrite took out are told by the next one, then never again', async () => {
    const on = (day: number) => ({ [worker.id]: [said(at(day, 9), `look at the pier ${day}`)] })
    await writeGuidance('Tie every boat twice.', 'Paint the pier in spring.', 'Count the ropes at dusk.')
    await nightlyNote(vp, 'Marina VP', at(19, 20), deps(on(19)))
    const before = await fs.readFile(guidanceFileOf(vp.id), 'utf-8')
    await writeGuidance('Tie every boat twice.', 'Count the ropes at dusk.')
    await notePersonGuidanceEdit(guidanceFileOf(vp.id), before, await fs.readFile(guidanceFileOf(vp.id), 'utf-8'), at(20, 8))
    await writeGuidance('Tie every boat twice.')
    expect(await nightlyNote(vp, 'Marina VP', at(20, 20), deps(on(20), { send: async () => false }))).toBe('failed')
    await nightlyNote(vp, 'Marina VP', at(21, 20), deps(on(21)))
    expect(sent[1]).toContain('- Paint the pier in spring.')
    expect(sent[1]).toContain('1 line left the guidance since you were last told')
    await nightlyNote(vp, 'Marina VP', at(22, 20), deps(on(22)))
    expect(sent[2]).not.toMatch(/Paint the pier|left the guidance/)
  })
})

describe('the state an older release wrote', () => {
  it('its lines he deleted are named once and still kept as it reads them; its copy of the guidance is compared', async () => {
    await updateReflectionState(vp.id, (s) => {
      s.userRemoved = ['paint the pier in spring.']
      s.guidanceSeen = { lines: ['Tie every boat twice.', 'Paint the pier in spring.', 'Count the ropes at dusk.'] }
    })
    await writeGuidance('Tie every boat twice.')
    const on = { [worker.id]: [said(at(19, 9), 'look at the pier')] }
    await nightlyNote(vp, 'Marina VP', at(19, 20), deps(on))
    expect(sent[0]).toContain('  - paint the pier in spring.')
    expect(sent[0]).toContain('1 line left the guidance')
    expect((await readReflectionState(vp.id)).hisDeleted).toEqual([{ at: '', text: 'paint the pier in spring.', told: true }])
    await notePersonGuidanceEdit(guidanceFileOf(vp.id), '- Tie every "boat" twice.', '', at(20, 8))
    expect((await readReflectionState(vp.id)).userRemoved).toEqual(['paint the pier in spring.', 'tie every boat twice.'])
  })

  it('keeps every field this release does not know', async () => {
    await fs.mkdir(path.dirname(stateFileOf(vp.id)), { recursive: true })
    await fs.writeFile(stateFileOf(vp.id), JSON.stringify({ version: 1, since: 'x', seen: { a: { at: 'y', verdict: 'judged' } }, nightly: '2026-11-18' }))
    await updateReflectionState(vp.id, (s) => { s.listFrom = 'z' })
    expect(JSON.parse(await fs.readFile(stateFileOf(vp.id), 'utf-8'))).toMatchObject({ seen: { a: { verdict: 'judged' } }, listFrom: 'z' })
    expect((await readReflectionState(vp.id)).nightly).toBe('2026-11-18')
  })
})
