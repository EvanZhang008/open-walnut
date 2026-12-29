/**
 * The reflection's nightly note (src/core/org/reflection/nightly.ts, day-words.ts): once a night a node gets every
 * message the user wrote to its team, whole and unjudged, in one file, with the facts of its own guidance. No model
 * reads or judges anything for it (org-fast-model-guard.test.ts fails when a file here calls one).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-nightly'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { messageOf, type HisMessage, type ThreadWords } from '../../../src/core/org/reflection/day-words.js'
import { guidanceFileOf, leftOutFileOf, waitingFileOf } from '../../../src/core/org/reflection/guidance-file.js'
import { notePersonGuidanceEdit } from '../../../src/core/org/reflection/guidance-user-edit.js'
import { nightlyNote, wordsFileOf, type NightlyDeps } from '../../../src/core/org/reflection/nightly.js'
import { localDate, readReflectionState, stateFileOf, updateReflectionState } from '../../../src/core/org/reflection/state.js'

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

beforeEach(async () => { sent = []; await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('the nightly note', () => {
  it('goes once after 19:45 with every message of his, one with no angry word included, and judges none', async () => {
    const d = deps({ [worker.id]: [said(at(19, 9), 'Could the pier list start at the top?'), said(at(19, 14), 'why is it at the bottom again')] })
    // First seen in the day: its first note comes that evening.
    expect(await nightlyNote(vp, 'Marina VP', at(19, 9, 30), d)).toBe('done')
    expect(await nightlyNote(vp, 'Marina VP', at(19, 19, 30), d)).toBe('done')
    expect(await nightlyNote(vp, 'Marina VP', at(19, 19, 50), d)).toBe('sent')
    expect(await nightlyNote(vp, 'Marina VP', at(19, 22), d)).toBe('done')
    expect(sent).toHaveLength(1)
    const file = wordsFileOf(vp.id, localDate(at(19, 20)))
    expect(sent[0]).toContain(file)
    expect(sent[0]).toContain('(2 in 1 task)')
    const text = await fs.readFile(file, 'utf-8')
    expect(text).toContain('Could the pier list start at the top?')
    expect(text).toContain('why is it at the bottom again')
    expect(text).toContain('## Upgrade the dock page (w-1)')
  })

  it('lists one message filed on the task and in its thread once, and a card answer as his words with the ask apart', async () => {
    const t = at(19, 10)
    const answer = 'Answer to "Ship the pier page now?": not before I saw it'
    const d = deps({ [worker.id]: [said(t, 'move the buoy', 'k1'), said(t + 60_000, 'same words, no key'), said(t + 120_000, answer)] },
      { threads: { [worker.id]: [{ title: 'The buoy', messages: [said(t, 'move the buoy', 'k1'), said(t + 61_000, 'same words, no key')] }] } })
    await nightlyNote(vp, 'Marina VP', at(19, 20), d)
    const text = await fs.readFile(wordsFileOf(vp.id, localDate(at(19, 20))), 'utf-8')
    expect(text.match(/move the buoy/g)).toHaveLength(1)
    expect(text.match(/same words, no key/g)).toHaveLength(1)
    expect(text).toContain('in the thread "The buoy": move the buoy')
    expect(text).toMatch(/: not before I saw it\n {2}\(his answer to: Ship the pier page now\?\)/)
  })

  it('a day he wrote nothing to the team sends nothing, his words to the node alone included', async () => {
    expect(await nightlyNote(vp, 'Marina VP', at(19, 20), deps({ [vp.id]: [said(at(19, 9), 'thanks')] }))).toBe('none')
    expect(sent).toEqual([])
  })

  it('a note that did not go out: his words are in the next night\'s', async () => {
    const on = { [worker.id]: [said(at(19, 9), 'the lantern is off again')] }
    expect(await nightlyNote(vp, 'Marina VP', at(19, 20), deps(on, { send: async () => { throw new Error('no session') } }))).toBe('failed')
    expect(await nightlyNote(vp, 'Marina VP', at(20, 20), deps(on))).toBe('sent')
    expect(await fs.readFile(wordsFileOf(vp.id, localDate(at(20, 20))), 'utf-8')).toContain('the lantern is off again')
    // Listed once it went: the night after has nothing.
    expect(await nightlyNote(vp, 'Marina VP', at(21, 20), deps(on))).toBe('none')
  })

  it('a message filed after the note with an earlier time is in the next one, and a late copy of a listed one is not', async () => {
    const first = said(at(19, 9), 'raise the pier light', 'k1')
    const on = { [worker.id]: [first] }
    await nightlyNote(vp, 'Marina VP', at(19, 20), deps(on))
    on[worker.id] = [said(at(19, 8), 'sent while the server was away'), first]
    const threads = { [worker.id]: [{ title: 'The light', messages: [said(at(19, 9), 'raise the pier light', 'k1')] }] }
    expect(await nightlyNote(vp, 'Marina VP', at(20, 20), deps(on, { threads }))).toBe('sent')
    const text = await fs.readFile(wordsFileOf(vp.id, localDate(at(20, 20))), 'utf-8')
    expect(text).toContain('sent while the server was away')
    expect(text).not.toContain('raise the pier light')
    expect(await nightlyNote(vp, 'Marina VP', at(21, 20), deps(on, { threads }))).toBe('none')
  })

  it('a machine that sleeps every evening gets the note when it runs again, once', async () => {
    const on = { [worker.id]: [said(at(19, 9), 'the buoy is upside down')] }
    expect(await nightlyNote(vp, 'Marina VP', at(19, 10), deps(on))).toBe('done')
    expect(await nightlyNote(vp, 'Marina VP', at(20, 8), deps(on))).toBe('sent')
    expect(await nightlyNote(vp, 'Marina VP', at(20, 9), deps(on))).toBe('done')
    expect(sent[0]).toContain(wordsFileOf(vp.id, localDate(at(19, 20))))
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
    // Named once: a new one goes alone the next evening, on a day he wrote nothing too, and an unchanged list goes not at all.
    expect(await nightlyNote(vp, 'Marina VP', at(20, 20), deps({}, { tasks }))).toBe('none')
    expect(await nightlyNote(vp, 'Marina VP', at(21, 20), deps({}, { tasks: [...tasks, asks('w-6', 'The pier')] }))).toBe('sent')
    expect(sent[1]).toContain('  - The pier (w-6): Paint it now? (w-6)')
    expect(sent[1]).toContain('(1 more you were told of before still wait)')
    expect(sent[1]).toContain('wrote nothing to your team since the last note; new questions wait on him.')
    expect(sent[1]).not.toContain('w-3')
    // The same decision in other words, after an evening its task was in a turn, is no new question.
    const kept = (ask: string, state = 'needs') => [vp, worker, asks('w-7', 'The mast', { ask, state, decision: { id: 'ask-mast', key: 'ask-mast' } })]
    expect(await nightlyNote(vp, 'Marina VP', at(22, 20), deps({}, { tasks: kept('Raise it?') }))).toBe('sent')
    await nightlyNote(vp, 'Marina VP', at(23, 20), deps({ [worker.id]: [said(at(23, 9), 'and the pier')] }, { tasks: kept('Raise it?', 'working') }))
    expect(await nightlyNote(vp, 'Marina VP', at(24, 20), deps({}, { tasks: kept('Shall I raise it now?') }))).toBe('none')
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
    const text = await fs.readFile(wordsFileOf(vp.id, localDate(at(19, 20))), 'utf-8')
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
    expect(await fs.readFile(wordsFileOf(vp.id, localDate(at(19, 20))), 'utf-8')).not.toContain(madeUp)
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
    expect(sent[1]).toMatch(/\d+ too many now, so the last lines reach no session/)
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
