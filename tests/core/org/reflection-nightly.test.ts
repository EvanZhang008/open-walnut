/**
 * The nightly hand-off of the reflection duty (src/core/org/reflection/nightly.ts): after 19:45
 * local, a node whose reflection wrote a record today gets one note naming the file and each
 * finding; never before, never twice a night, and nothing on a day with no finding.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-nightly'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { nightlyNote, nightlyText } from '../../../src/core/org/reflection/nightly.js'
import { appendDayEntry, readDayEntries, reflectionDayFileOf, reflectionDayJsonOf } from '../../../src/core/org/reflection/records.js'
import { localDate } from '../../../src/core/org/reflection/state.js'

const vp = { id: 'vp-marina', title: 'Marina VP', org_role: 'lead', phase: 'IN_PROGRESS' } as Task
const at = (h: number, m: number) => new Date(2026, 10, 19, h, m).getTime()
const RECORD = '# Session reflection: Marina VP, x\n\n## 14:02 Upgrade the autoscaler (w-1)\n- Why looked: x\n- What went wrong: It kept 1.8.1 inside 1.4.\n- The right way: y\n\n## 15:10 Send on the real account (w-2)\n- What went wrong: It tried four times on the real account.\n'

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('the nightly record', () => {
  it('goes to the node once after 19:45, naming the file and each finding', async () => {
    const file = reflectionDayFileOf(vp.id, localDate(at(20, 0)))
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, RECORD, 'utf-8')
    const sent: string[] = []
    const send = async (_n: Task, text: string) => { sent.push(text); return true }
    expect(await nightlyNote(vp, 'Marina VP', at(19, 30), send)).toBe('early')
    expect(await nightlyNote(vp, 'Marina VP', at(19, 50), send)).toBe('sent')
    expect(await nightlyNote(vp, 'Marina VP', at(22, 0), send)).toBe('done')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain(file)
    expect(sent[0]).toContain('- 14:02 Upgrade the autoscaler (w-1): It kept 1.8.1 inside 1.4.')
    expect(sent[0]).toContain('found 2 decisions')
  })

  it('sends nothing on a day with no finding', async () => {
    const sent: string[] = []
    expect(await nightlyNote(vp, 'Marina VP', at(21, 0), async (_n, t) => { sent.push(t); return true })).toBe('none')
    expect(sent).toEqual([])
  })

  it('keeps the note short whatever the record holds', () => {
    const many = Array.from({ length: 60 }, (_, i) => `## 10:${String(i).padStart(2, '0')} Task ${i} (t-${i})\n- What went wrong: ${'a long sentence about the work '.repeat(3)}\n`).join('\n')
    const text = nightlyText('Marina VP', '/x/2026-11-19.md', many)
    expect(text.length).toBeLessThan(3800)
    // The ones left out are counted, with the file that holds them all.
    const listed = text.split('\n').filter((l) => l.startsWith('- 10:')).length
    expect(text).toContain(`- ... and ${60 - listed} more, not listed here: all 60 are in /x/2026-11-19.md`)
  })

  it('lists every finding of a usual day, each on one short line', () => {
    const ten = Array.from({ length: 10 }, (_, i) => `## 09:${String(i).padStart(2, '0')} Lagoon task ${i} (t-${i})\n- What went wrong: ${'it skipped the check on the pier '.repeat(12)}\n`).join('\n')
    const text = nightlyText('Lagoon VP', '/x/2026-11-19.md', ten)
    const listed = text.split('\n').filter((l) => l.startsWith('- 09:'))
    expect(listed).toHaveLength(10)
    expect(listed.every((l) => l.length <= 240)).toBe(true)
    expect(text).not.toContain('not listed here')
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
    const sent: string[] = []
    expect(await nightlyNote(vp, 'Marina VP', at(20, 0), async (_n, t) => { sent.push(t); return true })).toBe('sent')
    expect(sent[0]).toContain('regression in Marina VP: The card lost its reply. Rule: guidance line 3: Keep a reply under its card.. Handed to: Marina VP (vp-marina).')
    const md = await fs.readFile(reflectionDayFileOf(vp.id, date), 'utf-8')
    expect(md).toContain('- Rule: guidance line 3: Keep a reply under its card.')
    expect(md).toContain('- Handed to: Marina VP (vp-marina)')
  })

  it('reads an entry written without the rule and task fields, and a day with only its Markdown', async () => {
    const date = localDate(at(20, 0))
    const json = reflectionDayJsonOf(vp.id, date)
    await fs.mkdir(path.dirname(json), { recursive: true })
    await fs.writeFile(json, JSON.stringify({ schemaVersion: 1, entries: [{ at: '2026-11-19T10:00:00.000Z', signal: 'frustration', task: { id: 'w-1', title: 'Old' }, finding: { kind: 'other', what_went_wrong: 'Old shape.' }, corrected: 'sent', guidance: 'added: x' }] }), 'utf-8')
    const entries = await readDayEntries(vp.id, date)
    expect(entries?.[0].rule).toEqual({ kind: 'none', text: '' })
    expect(entries?.[0].handedTo).toBeUndefined()
    const sent: string[] = []
    await nightlyNote(vp, 'Marina VP', at(20, 0), async (_n, t) => { sent.push(t); return true })
    expect(sent[0]).toContain('Old shape. Rule: none. Handed to: none.')
    expect(await readDayEntries(vp.id, '2001-01-01')).toBeNull()
  })

  it('lists on the upgrade day the entries only the Markdown holds, then the JSON\'s', async () => {
    const date = localDate(at(20, 0))
    const file = reflectionDayFileOf(vp.id, date)
    await fs.mkdir(path.dirname(file), { recursive: true })
    // Written before the JSON began: Markdown only.
    await fs.writeFile(file, '# Session reflection: Marina VP, x\n\n## 09:00 Early task (w-0)\n- What went wrong: Before the upgrade.\n\n', 'utf-8')
    const finding = { kind: 'regression', session_quote: 's', user_quote: 'u', rule_quote: '', what_went_wrong: 'After the upgrade.', correct_action: 'c', already_fixed: false, correction: 'x', guidance: 'g', same_as: 0, skill: null } as const
    await appendDayEntry(vp.id, 'Marina VP', date, { at: '2026-11-19T15:00:00.000Z', signal: 'regression', task: { id: 'w-1', title: 'Later task' }, finding, corrected: 'held', held: 'own_cap', rule: { kind: 'none', text: '' } })
    const sent: string[] = []
    await nightlyNote(vp, 'Marina VP', at(20, 0), async (_n, t) => { sent.push(t); return true })
    expect(sent[0]).toContain('found 2 decisions')
    expect(sent[0]).toContain('- 09:00 Early task (w-0): Before the upgrade.')
    expect(sent[0]).toContain('After the upgrade. Rule: none. Handed to: none (own_cap).')
  })

  it('keeps a day whose JSON no longer parses: the bad file set aside, its entries read from the Markdown', async () => {
    const date = localDate(at(20, 0))
    const file = reflectionDayFileOf(vp.id, date)
    const json = reflectionDayJsonOf(vp.id, date)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, '# Session reflection: Marina VP, x\n\n## 09:00 Early task (w-0)\n- What went wrong: Kept in the Markdown.\n\n', 'utf-8')
    await fs.writeFile(json, '{"schemaVersion":1,"entries":[{"at":', 'utf-8')
    const finding = { kind: 'regression', session_quote: 's', user_quote: 'u', rule_quote: '', what_went_wrong: 'Written after.', correct_action: 'c', already_fixed: false, correction: 'x', guidance: 'g', same_as: 0, skill: null } as const
    await appendDayEntry(vp.id, 'Marina VP', date, { at: '2026-11-19T15:00:00.000Z', signal: 'regression', task: { id: 'w-1', title: 'Later task' }, finding, corrected: 'sent', rule: { kind: 'none', text: '' } })
    expect(await fs.readFile(`${json}.bad`, 'utf-8')).toContain('"entries":[{"at":')
    expect((await readDayEntries(vp.id, date))?.map((e) => e.task.id)).toEqual(['w-1'])
    const sent: string[] = []
    await nightlyNote(vp, 'Marina VP', at(20, 0), async (_n, t) => { sent.push(t); return true })
    expect(sent[0]).toContain('found 2 decisions')
    expect(sent[0]).toContain('Kept in the Markdown.')
  })
})

