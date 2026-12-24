/**
 * A rule a node dropped from its guidance on purpose (src/core/org/reflection/guidance-dropped.ts, 2026-12-24): a lead
 * took out a rule that went against the user's words, and the next pass kept the sentence in guidance-more.md again;
 * the line it had cut there by hand came back beside the whole one. Marked with its reason, it stays out.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { limitsAnswer } from '../../helpers/reflection-limits.js'

vi.mock('../../../src/constants.js', () => createMockConstants('reflection-dropped'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { takeDropped } from '../../../src/core/org/reflection/guidance-dropped.js'
import { backfillDropped, droppedLessons } from '../../../src/core/org/reflection/guidance-merge.js'
import { markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { waitingLessons, writeWaitingFile } from '../../../src/core/org/reflection/guidance-waiting.js'
import { judgePrompt, normalizeForQuote } from '../../../src/core/org/reflection/judge.js'
import { appendDayEntry, guidanceFileOf, parseDropped, parseWaiting, readGuidance, reflectionDayFileOf, renderGuidance, waitingFileOf, withoutDropped, type DayEntry } from '../../../src/core/org/reflection/records.js'
import type { StepCheck } from '../../../src/core/org/reflection/step-gate.js'
import { localDate, readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'

const NOW = Date.parse('2026-12-24T04:00:00Z')
const MIN = 60_000
const NODES = [
  { id: 'node-main', title: 'Main', org_role: 'main', phase: 'IN_PROGRESS', session_id: 's' },
  { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 's' },
] as Task[]
const BAD = 'Hold every pier rule with a counter'
const GOOD = ['fold a new lesson into an old line', 'set a day for each hand-over']
const LINE = `${BAD}; ${GOOD.join('; ')}.`
const KEPT = 'A card reads alone, the recommendation first.'

const write = async (node: Task, lines: Array<{ text: string; from?: string }>) => {
  await fs.mkdir(path.dirname(guidanceFileOf(node.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(node.id), renderGuidance(node.title, lines.map((l) => ({ ...l, ...(l.from ? { date: '2026-12-20' } : {}) })) as never))
}
const more = (node: Task) => fs.readFile(waitingFileOf(node.id), 'utf-8')
/** Every rule no line of the file holds is gone. */
const model = async (system: string, user: string) => {
  if (system.includes('"limits"')) return limitsAnswer(user)
  const [asked, file] = user.split('NEW FILE') as [string, string]
  return JSON.stringify({ lost: asked.split('\n').flatMap((l) => { const m = /^(\d+)\. (.*)$/.exec(l); return m && !file.toLowerCase().includes(m[2]!.toLowerCase().replace(/\.$/, '')) ? [Number(m[1])] : [] }) })
}
const sent: string[] = []
const passes: StepCheck = async () => ({ steps: [], why: 'fine', by: 'model' })
const pass = async (node: Task, at: number) => {
  await tellLostGuidance(node, { send: async (_t, text) => { sent.push(text); return true }, callModel: model }, at)
  await writeWaitingFile(node, node.title, {}, at)
}
const day = (node: Task, at: number) => fs.readFile(reflectionDayFileOf(node.id, localDate(at)), 'utf-8')
const start = async (node: Task, lines: Array<{ text: string; from?: string }>) => {
  await updateReflectionState(node.id, () => {}, NOW)
  await write(node, lines)
  await markGuidanceSeen(node.id, NOW)
}

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); sent.length = 0 })

describe.each(NODES)('a rule $title dropped on purpose', (node) => {
  it('marked beside the guidance, never comes back there, pass after pass; the rest of its line stays', async () => {
    await start(node, [{ text: LINE, from: 'x' }, { text: KEPT, from: 'x' }])
    await write(node, [{ text: KEPT, from: 'x' }])
    await pass(node, NOW + MIN)
    expect(await more(node)).toContain(BAD)
    expect(sent[0]).toContain('(dropped on purpose: <why>)')
    await fs.appendFile(waitingFileOf(node.id), `- ${BAD} (dropped on purpose: the user asked for a prompt, not a counter)\n`)
    let last = ''
    for (let i = 2; i < 5; i++) {
      await pass(node, NOW + i * 25 * 60 * MIN)
      const text = await more(node)
      expect(text.split(BAD)).toHaveLength(2)
      expect(text).toContain(`- ${BAD}  (dropped on purpose: the user asked for a prompt, not a counter)`)
      for (const g of GOOD) expect(text).toContain(g)
      if (last) expect(text).toBe(last)
      last = text
    }
    expect(sent.slice(1).join('\n')).not.toContain(BAD)
    expect((await readReflectionState(node.id, NOW)).droppedOnPurpose).toMatchObject([{ text: BAD, why: 'the user asked for a prompt, not a counter' }])
    expect(await fs.readFile(reflectionDayFileOf(node.id, localDate(NOW + 2 * 25 * 60 * MIN)), 'utf-8')).toContain(`Dropped on purpose, never put back: "${BAD}"`)
  })

  it('marked while it leaves the guidance is not named as lost at all', async () => {
    await start(node, [{ text: LINE, from: 'x' }, { text: KEPT, from: 'x' }])
    await write(node, [{ text: `${GOOD.join('; ')}.`, from: 'x' }, { text: KEPT, from: 'x' }])
    await fs.writeFile(waitingFileOf(node.id), `- ${BAD}. (dropped on purpose: it asks for one more check)\n`)
    await pass(node, NOW + MIN)
    expect(sent).toEqual([])
    expect((await readReflectionState(node.id, NOW)).setAside).toBeUndefined()
  })

  it('is a rule again once the guidance says it again', async () => {
    await start(node, [{ text: KEPT, from: 'x' }])
    await fs.writeFile(waitingFileOf(node.id), `- ${BAD} (dropped on purpose: x)\n`)
    expect(await takeDropped(node, node.title, NOW)).toHaveLength(1)
    await write(node, [{ text: KEPT, from: 'x' }, { text: LINE, from: 'x' }])
    await pass(node, NOW + MIN)
    const s = await readReflectionState(node.id, NOW)
    expect(s.droppedOnPurpose).toBeUndefined()
    await expect(more(node)).rejects.toThrow()
    // Walnut's own marked line stood in the file still: no note asks the node to undo what it just did.
    expect(await day(node, NOW + MIN)).not.toContain('guidance.md still says it')
  })

  it('a line of the user\'s own cannot be marked: it goes back as before', async () => {
    const his = 'Write every page title in plain English words.'
    await start(node, [{ text: his }, { text: KEPT, from: 'x' }])
    await write(node, [{ text: KEPT, from: 'x' }])
    await fs.writeFile(waitingFileOf(node.id), `- ${his} (dropped on purpose: no room)\n`)
    await pass(node, NOW + MIN)
    expect((await readGuidance(node.id)).map((l) => l.text)).toContain(his)
    expect((await readReflectionState(node.id, NOW)).droppedOnPurpose).toBeUndefined()
  })

  it.each([
    ['without its full stop', 'Write page titles in plain words; keep them short'],
    ['one rule of it', 'keep them short'],
    ['with a full stop after the bracket', 'Write page titles in plain words; keep them short.', '.'],
  ])('a line of the user\'s own stays his marked %s, and once it is no longer in the guidance', async (_n, mark, end = '') => {
    const his = 'Write page titles in plain words; keep them short.'
    await start(node, [{ text: his }, { text: KEPT, from: 'x' }])
    await write(node, [{ text: KEPT, from: 'x' }])
    await pass(node, NOW + MIN)
    // Dropped a second time it stays out, beside the file, and is still his.
    await write(node, [{ text: KEPT, from: 'x' }])
    await pass(node, NOW + 2 * MIN)
    await pass(node, NOW + 3 * MIN)
    expect((await readReflectionState(node.id, NOW)).setAside).toMatchObject([{ text: his, his: true }])
    await fs.appendFile(waitingFileOf(node.id), `- ${mark} (dropped on purpose: no room)${end}\n`)
    await pass(node, NOW + 4 * MIN)
    const st = await readReflectionState(node.id, NOW)
    expect(st.droppedOnPurpose).toBeUndefined()
    expect(st.setAside).toMatchObject([{ text: his }])
    expect((await day(node, NOW + 4 * MIN)).split('his to withdraw')).toHaveLength(2)
  })

  it('a line quoting him takes no mark', async () => {
    const his = 'Titles: "write every one of them in plain words" always.'
    await start(node, [{ text: KEPT, from: 'x' }])
    await updateReflectionState(node.id, (s) => { s.setAside = [{ at: '2026-12-24T04:00:00.000Z', text: his }] }, NOW)
    await fs.writeFile(waitingFileOf(node.id), `- ${his} (dropped on purpose: no room)\n`)
    await pass(node, NOW + MIN)
    const st = await readReflectionState(node.id, NOW)
    expect(st.droppedOnPurpose).toBeUndefined()
    expect(st.setAside).toHaveLength(1)
  })

  it('a whole line marked takes none of its rules out of another line; one written again is a rule again', async () => {
    const other = `Count the ropes; ${GOOD[1]}.`
    await start(node, [{ text: KEPT, from: 'x' }])
    await updateReflectionState(node.id, (s) => { s.setAside = [LINE, other].map((text) => ({ at: '2026-12-24T04:00:00.000Z', text })) }, NOW)
    await writeWaitingFile(node, node.title, {}, NOW)
    await fs.writeFile(waitingFileOf(node.id), (await more(node)).split('\n').map((l) => (l.startsWith(`- ${LINE}`) ? `${l} (dropped on purpose: x)` : l)).join('\n'))
    await pass(node, NOW + MIN)
    expect((await readReflectionState(node.id, NOW)).setAside?.map((x) => x.text)).toEqual([other])
    // The first good rule is written back, then lost by another rewrite: it is named and kept like any other.
    await write(node, [{ text: KEPT, from: 'x' }, { text: `Paint in June; ${GOOD[0]}.`, from: 'x' }])
    await pass(node, NOW + 2 * MIN)
    expect((await readReflectionState(node.id, NOW)).droppedOnPurpose).toMatchObject([{ text: `${BAD}; ${GOOD[1]}.` }])
    await write(node, [{ text: KEPT, from: 'x' }])
    await pass(node, NOW + 3 * MIN)
    const st = await readReflectionState(node.id, NOW)
    expect(st.setAside?.map((x) => x.text).join('\n')).toContain(GOOD[0])
    expect(st.setAside?.map((x) => x.text).join('\n')).not.toContain(BAD)
  })

  it('a waiting lesson marked is placed by no later pass, and its mark stands; one that quotes him still waits', async () => {
    const at = new Date(NOW - 60 * MIN).toISOString()
    const entry = (guidance: string, user_quote = ''): DayEntry => ({ at, signal: 'frustration', task: { id: 't', title: 'Pier page' }, finding: { guidance, user_quote }, rule: { kind: 'none', text: `not added (file_full): ${guidance}` } }) as never
    const his = 'Say which pier a change is for'
    await start(node, [{ text: KEPT, from: 'x' }])
    await appendDayEntry(node.id, node.title, localDate(NOW - 60 * MIN), entry(BAD), NOW)
    await appendDayEntry(node.id, node.title, localDate(NOW - 60 * MIN), entry(his, 'which pier is this for?'), NOW)
    expect((await droppedLessons(node.id, NOW)).map((l) => l.text).sort()).toEqual([BAD, his].sort())
    await fs.writeFile(waitingFileOf(node.id), [BAD, his].map((x) => `- ${x} (dropped on purpose: a prompt, not a counter)\n`).join(''))
    await pass(node, NOW + MIN)
    expect((await droppedLessons(node.id, NOW)).map((l) => l.text)).toEqual([his])
    await backfillDropped(node, node.title, { callModel: model, checkStep: passes } as never, NOW + 2 * MIN)
    expect((await readGuidance(node.id)).map((l) => l.text)).toEqual([KEPT, his])
    expect((await readReflectionState(node.id, NOW)).droppedOnPurpose).toMatchObject([{ text: BAD }])
  })

  it('marked while guidance.md still says it is not taken, and the day\'s record says so', async () => {
    await start(node, [{ text: LINE, from: 'x' }])
    await fs.writeFile(waitingFileOf(node.id), `- ${BAD} (dropped on purpose: x)\n`)
    await pass(node, NOW + MIN)
    expect((await readReflectionState(node.id, NOW)).droppedOnPurpose).toBeUndefined()
    expect((await day(node, NOW + MIN)).split('guidance.md still says it')).toHaveLength(2)
  })

  it.each([['with one of its two rules in guidance.md', true], ['and one of its two rules written back later', false]])('a line marked whole %s takes the other out of no other line', async (_n, before) => {
    const [bad, other] = [`${BAD}; ${GOOD[1]}.`, `Count the ropes; ${GOOD[1]}.`]
    const back = { text: `${BAD}.`, from: 'x' }
    await start(node, [{ text: KEPT, from: 'x' }, ...(before ? [back] : [])])
    await updateReflectionState(node.id, (s) => { s.setAside = [bad, other].map((text) => ({ at: '2026-12-24T04:00:00.000Z', text })) }, NOW)
    await fs.writeFile(waitingFileOf(node.id), `- ${bad} (dropped on purpose: x)\n`)
    await pass(node, NOW + MIN)
    await write(node, [{ text: KEPT, from: 'x' }, back])
    await pass(node, NOW + 2 * MIN)
    await pass(node, NOW + 3 * MIN)
    const st = await readReflectionState(node.id, NOW)
    expect(st.droppedOnPurpose).toMatchObject([{ text: `${GOOD[1]}.`, line: bad }])
    expect(st.setAside?.map((x) => x.text)).toEqual([other])
    expect(withoutDropped(bad, st.droppedOnPurpose!)).toBe('')
    // Shown as it was marked, so the rule left of it can still be marked alone, and goes everywhere then.
    expect(await more(node)).toContain(`- ${bad}  (dropped on purpose: x)`)
    await fs.appendFile(waitingFileOf(node.id), `- ${GOOD[1]} (dropped on purpose: y)\n`)
    await pass(node, NOW + 4 * MIN)
    expect((await readReflectionState(node.id, NOW)).setAside?.map((x) => x.text)).toEqual(['Count the ropes.'])
  })

  it('an edit made while the pass worked is not deleted with a file that has nothing left to say', async () => {
    const at = new Date(NOW - 60 * MIN).toISOString()
    await start(node, [{ text: KEPT, from: 'x' }])
    await appendDayEntry(node.id, node.title, localDate(NOW - 60 * MIN), { at, signal: 'frustration', task: { id: 't', title: 'Pier page' }, finding: { guidance: 'Paint at noon', user_quote: '' }, rule: { kind: 'none', text: 'not added (file_full): Paint at noon' } } as never, NOW)
    await fs.writeFile(waitingFileOf(node.id), '# old\n')
    const edit = `- ${BAD} (dropped on purpose: x)\n`
    await writeWaitingFile(node, node.title, { checkStep: async () => { await fs.writeFile(waitingFileOf(node.id), edit); return { steps: ['production_write'], why: 'x', by: 'model' } as never } }, NOW + MIN)
    expect(await more(node)).toBe(edit)
  })

  it('a lesson with a rule dropped is settled by the words left of it', async () => {
    const at = new Date(NOW - 60 * MIN).toISOString()
    const text = `${BAD}! Paint at noon.`
    await start(node, [{ text: KEPT, from: 'x' }])
    await appendDayEntry(node.id, node.title, localDate(NOW - 60 * MIN), { at, signal: 'frustration', task: { id: 't', title: 'Pier page' }, finding: { guidance: text, user_quote: '' }, rule: { kind: 'none', text: `not added (file_full): ${text}` } } as never, NOW)
    await fs.writeFile(waitingFileOf(node.id), `- ${BAD}! (dropped on purpose: x)\n`)
    await writeWaitingFile(node, node.title, { checkStep: passes }, NOW + MIN)
    const now = await waitingLessons(node.id, [KEPT], { checkStep: passes }, NOW + MIN)
    expect(now.lessons.map((l) => l.text)).toEqual(['Paint at noon.'])
    await updateReflectionState(node.id, (s) => { s.covered = [normalizeForQuote('Paint at noon.')] }, NOW)
    expect((await waitingLessons(node.id, [KEPT], { checkStep: passes }, NOW + MIN)).lessons).toEqual([])
  })
})

describe('guidance-more.md', () => {
  const node = NODES[1]!
  it('a line cut shorter there by hand is not kept twice', async () => {
    await start(node, [{ text: LINE, from: 'x' }, { text: KEPT, from: 'x' }])
    await write(node, [{ text: KEPT, from: 'x' }])
    await updateReflectionState(node.id, (s) => { s.setAside = [{ at: '2026-12-24T04:00:00.000Z', text: LINE }] }, NOW)
    await writeWaitingFile(node, node.title, {}, NOW)
    await fs.writeFile(waitingFileOf(node.id), (await more(node)).replace(`${BAD}; `, ''))
    await writeWaitingFile(node, node.title, {}, NOW + MIN)
    expect((await readReflectionState(node.id, NOW)).setAside?.map((x) => x.text)).toEqual([LINE])
  })

  it('two lines that differ by a dropped rule alone are listed once', async () => {
    const rest = `${GOOD.join('; ')}.`
    await start(node, [{ text: KEPT, from: 'x' }])
    await updateReflectionState(node.id, (s) => { s.setAside = [LINE, rest].map((text) => ({ at: '2026-12-24T04:00:00.000Z', text })) }, NOW)
    await fs.writeFile(waitingFileOf(node.id), `- ${BAD} (dropped on purpose: x)\n`)
    await writeWaitingFile(node, node.title, {}, NOW)
    expect((await readReflectionState(node.id, NOW)).setAside?.map((x) => x.text)).toEqual([rest])
  })

  it('a marked rule is no lesson for the sessions, and an older build reads none in it', async () => {
    await start(node, [{ text: KEPT, from: 'x' }])
    await fs.writeFile(waitingFileOf(node.id), `- ${BAD} (dropped on purpose: x)\n`)
    await writeWaitingFile(node, node.title, {}, NOW)
    const text = await more(node)
    expect(parseWaiting(text)).toEqual([])
    // The older build reads up to the head of what a rewrite took out, so that head is always above.
    expect(text.indexOf('## Taken out of guidance.md')).toBeGreaterThan(0)
    expect(text.indexOf('## Taken out of guidance.md')).toBeLessThan(text.indexOf('## Dropped on purpose'))
  })
})

describe('the judge', () => {
  const input = { signal: 'frustration', task: { id: 'w', title: 'Pier page' }, sessionText: 'x', userText: 'x', rulesText: '', guidance: [KEPT], replyLanguage: null } as never as Parameters<typeof judgePrompt>[0]
  it('is told what the lead dropped and why, and nothing when it dropped none', () => {
    const text = judgePrompt({ ...input, dropped: [{ text: BAD, why: 'the user asked for a prompt' }] })
    expect(text).toContain(`- ${BAD} (why: the user asked for a prompt)`)
    expect(judgePrompt(input)).not.toContain('DROPPED ON PURPOSE')
  })
})

describe('the mark', () => {
  it('is read with its variants, and a bracket in the reason or the rule is part of it', () => {
    expect(parseDropped([
      `- ${BAD} (dropped on purpose: a (small) reason).`,
      `* ${KEPT}  (from guidance.md, 2026-12-20) (Dropped on purpose)`,
      `- Paint (twice) (dropped on purpose: x)  (from guidance.md, 2026-12-20)`,
      `- ${LINE}`,
    ].join('\n'))).toEqual([
      { text: BAD, why: 'a (small) reason' }, { text: KEPT, why: '' }, { text: 'Paint (twice)', why: 'x' },
    ])
  })
})

describe('withoutDropped', () => {
  it('takes out a whole rule only, in either script', () => {
    expect(withoutDropped(LINE, [{ text: BAD }])).toBe(`${GOOD.join('; ')}.`)
    expect(withoutDropped(LINE, [{ text: 'pier rule' }])).toBe(LINE)
    expect(withoutDropped(LINE, [{ text: LINE }])).toBe('')
    // Sentences ended by other marks are rules too.
    expect(withoutDropped('Never push at night! Ask first.', [{ text: 'Never push at night' }])).toBe('Ask first.')
    expect(withoutDropped('\u522b\u63a8\uff01\u5148\u95ee\u3002', [{ text: '\u522b\u63a8\uff01' }])).toBe('\u5148\u95ee\u3002')
    // Several rules marked together leave only a line that holds them all.
    expect(withoutDropped(`${GOOD[0]}; count.`, [{ text: LINE }])).toBe(`${GOOD[0]}; count.`)
    // Test data: "paint the pier; check the rope" with the second rule dropped, then the first.
    const zh = '\u5237\u7801\u5934\uff1b\u67e5\u7ef3\u5b50\u3002'
    expect(withoutDropped(zh, [{ text: '\u67e5\u7ef3\u5b50' }])).toBe('\u5237\u7801\u5934\u3002')
    expect(withoutDropped(zh, [{ text: '\u5237\u7801\u5934\uff1b' }])).toBe('\u67e5\u7ef3\u5b50\u3002')
  })
})
