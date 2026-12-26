/**
 * What the reflection itself may not drop without a word (2026-12-24 audit), for every node that reflects:
 * - a rule its own compaction or merge left out of the guidance: kept word for word beside it and named to the node that
 *   night, once; one the lead puts back is told to the next edit's check;
 * - a lesson let go of after its day record left the days read every pass: it waits again;
 * - the end of a judge's sentence: a field past its length is refused, never cut.
 * All data below is invented.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('reflection-own-loss'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { EDIT_CHECK_SYSTEM } from '../../../src/core/org/reflection/guidance-check.js'
import { COMPACT_SYSTEM, compactGuidance } from '../../../src/core/org/reflection/guidance-compact.js'
import { LIMITS_UNREAD_MAX, LOST_SYSTEM, lostInMeaning, markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { backfillDropped, droppedLessons, MERGE_SYSTEM, mergeGuidance } from '../../../src/core/org/reflection/guidance-merge.js'
import { weighOwnLosses } from '../../../src/core/org/reflection/guidance-own-loss.js'
import { settleCovered } from '../../../src/core/org/reflection/guidance-tidy.js'
import { waitingLessons, writeWaitingFile } from '../../../src/core/org/reflection/guidance-waiting.js'
import { FIELD_MAX, judge, normalizeForQuote, verifyFinding } from '../../../src/core/org/reflection/judge.js'
import { nightlyNote } from '../../../src/core/org/reflection/nightly.js'
import { appendDayEntry, guidanceFileOf, readGuidance, renderGuidance, waitingFileOf, type DayEntry } from '../../../src/core/org/reflection/records.js'
import { localDate, readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import type { StepCheck } from '../../../src/core/org/reflection/step-gate.js'

const NOW = new Date(2026, 11, 24, 12).getTime()
const NIGHT = new Date(2026, 11, 24, 20).getTime()
const DAY = 24 * 3600_000
const NODES = [
  { id: 'node-main', title: 'Main', org_role: 'main', phase: 'IN_PROGRESS', session_id: 's' },
  { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 's' },
] as Task[]
const passes: StepCheck = async () => ({ steps: [], why: 'fine', by: 'model' })
const GONE = 'list the measured time of every step when he asks why it is slow'
const TOPICS = ['pier', 'anchor', 'harvest', 'lantern', 'canvas', 'bridge', 'orchard', 'violin', 'kettle', 'saddle', 'marble', 'thicket', 'compass', 'ledger']
const LONG = `Check a fact at its source before you report it; ${GONE}; read the live state of the dock before you name it; say where each number comes from.`
const SHORT = 'Check a fact at its source before you report it, the live state of the dock included, and say where each number comes from.'

const write = async (node: Task, texts: string[]) => {
  await fs.mkdir(path.dirname(guidanceFileOf(node.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(node.id), renderGuidance(node.title, texts.map((text) => ({ text, from: 'x', date: '2026-12-01' }))))
}
const more = (node: Task) => fs.readFile(waitingFileOf(node.id), 'utf-8').catch(() => '')
/** Says LONG as SHORT; the check passes it unless PUT BACK names the rule; a rule no line holds word for word is lost. */
const model = (seen: Array<{ system: string; user: string }> = [], down: { on: boolean } = { on: false }) => async (system: string, user: string) => {
  seen.push({ system, user })
  if (system === COMPACT_SYSTEM) { const n = /^(\d+)\. Check a fact/m.exec(user)![1]; return JSON.stringify({ edits: [{ lines: [Number(n)], text: SHORT }] }) }
  if (system === MERGE_SYSTEM) { const n = /^(\d+)\. Check a fact/m.exec(user)![1]; return JSON.stringify({ line: Number(n), text: SHORT }) }
  if (system === EDIT_CHECK_SYSTEM) return JSON.stringify({ limits: [], lost: user.includes('PUT BACK:') && user.split('PUT BACK:')[1]!.includes(GONE) ? [1] : [], why: { 1: 'the rule the lead put back' } })
  if (system === LOST_SYSTEM) {
    if (down.on) return 'overloaded'
    return JSON.stringify({ lost: user.split('NEW FILE')[0]!.split('\n').flatMap((l) => (l.includes(GONE) ? [Number(/^\d+/.exec(l)![0])] : [])) })
  }
  return '{}'
}
const start = async (node: Task) => {
  await write(node, [LONG, ...TOPICS.map((t) => `Check the ${t} with the ${t} keeper before the ${t} review, and again after it when the ${t} moved.`)])
  await updateReflectionState(node.id, () => {}, NOW)
  await markGuidanceSeen(node.id, NOW)
}

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe.each(NODES)('a rule the reflection\'s own rewrite drops from the guidance of $title', (node) => {
  const compact = (callModel: ReturnType<typeof model>, at = NOW) => compactGuidance(node, node.title, 1, { callModel, checkStep: passes }, at)
  const merge = (callModel: ReturnType<typeof model>, at = NOW) => mergeGuidance(node, node.title, { text: 'Say where each number comes from, the live state of the dock included.', from: 'x', date: '2026-12-24' }, { callModel, checkStep: passes, replyLanguage: async () => null }, at)

  it.each([['compaction', compact], ['merge', merge]] as const)('by a %s: kept word for word beside it, and named that night, once', async (_name, rewrite) => {
    await start(node)
    await rewrite(model())
    expect((await readGuidance(node.id)).map((l) => l.text)).toContain(SHORT)
    expect(await weighOwnLosses(node, node.title, { callModel: model(), checkStep: passes }, NOW)).toEqual([GONE])
    await writeWaitingFile(node, node.title, { checkStep: passes }, NOW)
    expect(await more(node)).toContain(`- ${GONE}`)
    const sent: string[] = []
    const send = async (_t: Task, text: string) => { sent.push(text); return true }
    // Not taken for a rewrite of the node's: no message of its own.
    await tellLostGuidance(node, { send, callModel: model() }, NOW + 60_000)
    expect(sent).toEqual([])
    await nightlyNote(node, node.title, NIGHT, send)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain(`no line says this rule any more. It is kept word for word in ${waitingFileOf(node.id)}:\n- ${GONE}`)
    await nightlyNote(node, node.title, NIGHT + DAY, send)
    expect(sent.slice(1).join('\n')).not.toContain(GONE)
  })

  it('a rule half of which the short line still says: kept whole beside it, the half that is gone named', async () => {
    const HALF = 'when he asks why it is slow'
    await start(node)
    await compact(model())
    const answers = (part: string) => async (system: string, user: string) => (system === LOST_SYSTEM
      ? JSON.stringify({ lost: user.split('NEW FILE')[0]!.split('\n').flatMap((l) => (l.includes(GONE) ? [{ n: Number(/^\d+/.exec(l)![0]), part }] : [])) }) : '{}')
    expect(await weighOwnLosses(node, node.title, { callModel: answers(HALF), checkStep: passes }, NOW)).toEqual([GONE])
    await writeWaitingFile(node, node.title, { checkStep: passes }, NOW)
    expect(await more(node)).toContain(`- ${GONE}`)
    const sent: string[] = []
    await nightlyNote(node, node.title, NIGHT, async (_t, text) => { sent.push(text); return true })
    expect(sent.join('\n')).toContain(`- ${GONE} (gone of it: "${HALF}")`)
  })

  it('a part whose words another line holds for another thing is not thrown away as said', async () => {
    const old = 'Walk the gate after a change, and walk it on a phone.'
    await write(node, [old])
    await updateReflectionState(node.id, (s) => { s.ownRewrote = [{ at: new Date(NOW).toISOString(), text: old }] }, NOW)
    await write(node, ['Walk the gate after a change.', 'Keep buttons large on a phone.'])
    await weighOwnLosses(node, node.title, { callModel: async () => JSON.stringify({ lost: [{ n: 1, part: 'on a phone' }] }), checkStep: passes }, NOW)
    await writeWaitingFile(node, node.title, { checkStep: passes }, NOW)
    expect(await more(node)).toContain('- Walk the gate after a change, and walk it on a phone')
  })

  it.each([
    ['a part it did not copy: all of it', [{ n: 1, part: 'measure it' }], undefined],
    ['two parts: the words from the first to the last', [{ n: 1, part: 'the pump' }, { n: 1, part: 'the tank' }], 'the pump and drain the tank'],
    ['a bare number: all of it', [1], undefined],
  ])('reads %s', async (_n, lost, part) => {
    const text = 'Ask him before you restart the pump and drain the tank'
    expect(await lostInMeaning([text], ['x'], async () => JSON.stringify({ lost }), node.id)).toEqual([part ? { text, part } : { text }])
  })

  it('half of a rule left out by the node itself is told to it, that half named', async () => {
    await start(node)
    await write(node, [LONG.replace(`; ${GONE}`, '; list the measured time of every step'), ...TOPICS.map((t) => `Check the ${t} with the ${t} keeper before the ${t} review, and again after it when the ${t} moved.`)])
    const sent: string[] = []
    const half = async (system: string, user: string) => (system === LOST_SYSTEM ? JSON.stringify({ lost: user.split('NEW FILE')[0]!.split('\n').flatMap((l) => (l.includes(GONE) ? [{ n: Number(/^\d+/.exec(l)![0]), part: 'when he asks why it is slow' }] : [])) }) : JSON.stringify({ lines: [{ line: 1, limits: [] }] }))
    await tellLostGuidance(node, { send: async (_t, text) => { sent.push(text); return true }, callModel: half, checkStep: passes, currentSession: async () => 's' }, NOW + 60_000)
    expect(sent.join('\n')).toContain(`- ${GONE} (gone of it: "when he asks why it is slow")`)
  })

  it('half of a rule whose other half is a limit another line keeps is weighed too', async () => {
    const LIMIT = 'never take a missing result from the last one'
    const REST = 'with none before it use the general rule'
    const line = `Test a card before he sees it; ${LIMIT}, ${REST}; put the recommended button first.`
    const now = `Test a card before he sees it; ${LIMIT}; put the recommended button first.`
    await write(node, [line])
    await markGuidanceSeen(node.id, NOW)
    await write(node, [now])
    const asked: string[] = []
    const callModel = async (system: string, user: string) => {
      if (system !== LOST_SYSTEM) return JSON.stringify({ lines: [{ line: 1, limits: [{ limit: LIMIT, keptBy: 1, words: LIMIT }] }] })
      asked.push(user.split('NEW FILE')[0]!)
      return JSON.stringify({ lost: [{ n: Number(/^(\d+)\. .*general rule/m.exec(user)![1]), part: REST }] })
    }
    const sent: string[] = []
    await tellLostGuidance(node, { send: async (_t, text) => { sent.push(text); return true }, callModel, checkStep: passes, currentSession: async () => 's' }, NOW + 60_000)
    expect(asked.join('\n')).toContain(REST)
    expect(sent.join('\n')).toContain(`- ${LIMIT}, ${REST} (gone of it: "${REST}")`)
  })

  it('a failed night note names it again the next night', async () => {
    await start(node)
    await compact(model())
    await weighOwnLosses(node, node.title, { callModel: model(), checkStep: passes }, NOW)
    const sent: string[] = []
    await nightlyNote(node, node.title, NIGHT, async () => false)
    await nightlyNote(node, node.title, NIGHT + DAY, async (_t, text) => { sent.push(text); return true })
    expect(sent.join('\n')).toContain(GONE)
  })

  it('put back by the lead, it is told to the next edit\'s check, which refuses to drop it again', async () => {
    await start(node)
    await compact(model())
    await weighOwnLosses(node, node.title, { callModel: model(), checkStep: passes }, NOW)
    await start(node)
    const later = NOW + 2 * DAY
    const seen: Array<{ system: string; user: string }> = []
    await compact(model(seen), later)
    expect(seen.filter((c) => c.system === EDIT_CHECK_SYSTEM).map((c) => c.user.split('PUT BACK:')[1]!.trim())).toEqual([`- ${GONE}`])
    expect((await readGuidance(node.id)).map((l) => l.text)).toContain(LONG)
  })

  it('waits for a later pass while the model gives no answer', async () => {
    await start(node)
    const down = { on: true }
    await compact(model())
    expect(await weighOwnLosses(node, node.title, { callModel: model([], down), checkStep: passes }, NOW)).toEqual([])
    down.on = false
    expect(await weighOwnLosses(node, node.title, { callModel: model([], down), checkStep: passes }, NOW + 300_000)).toEqual([GONE])
    expect(await weighOwnLosses(node, node.title, { callModel: model([], down), checkStep: passes }, NOW + 600_000)).toEqual([])
  })

  it('is kept whole after a few answers no one can read, never waiting for good', async () => {
    await start(node)
    await compact(model())
    const weigh = (i: number) => weighOwnLosses(node, node.title, { callModel: model([], { on: true }), checkStep: passes }, NOW + i * 300_000)
    for (let i = 1; i < LIMITS_UNREAD_MAX; i++) expect(await weigh(i)).toEqual([])
    expect(await weigh(LIMITS_UNREAD_MAX)).toContain(GONE)
  })

  it('that the step check holds, or his changed rules went against, is never named as one to put back', async () => {
    await start(node)
    await compact(model())
    const holds: StepCheck = async () => ({ steps: ['user_browser'], why: 'his browser', by: 'model' })
    await updateReflectionState(node.id, (s) => { s.stepChecked = {} }, NOW)
    expect(await weighOwnLosses(node, node.title, { callModel: model(), checkStep: holds }, NOW)).toEqual([GONE])
    const s = await readReflectionState(node.id, NOW)
    expect(s.setAside).toEqual([expect.objectContaining({ text: GONE })])
    expect(s.setAside![0]).not.toHaveProperty('untold')
    expect(s.ownDropped ?? []).toEqual([])
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await start(node)
    await compact(model())
    await updateReflectionState(node.id, (x) => { x.alignLog = [{ at: new Date(NOW).toISOString(), line: LONG, rule: 'his newer rule' }] }, NOW)
    expect(await weighOwnLosses(node, node.title, { callModel: model(), checkStep: passes }, NOW)).toEqual([])
  })

  it('in a line whose source note names the user: neither a compaction nor a merge says it in other words', async () => {
    for (const rewrite of [compact, merge]) {
      await start(node)
      const lines = await readGuidance(node.id)
      await fs.writeFile(guidanceFileOf(node.id), renderGuidance(node.title, lines.map((l) => (l.text === LONG ? { ...l, from: 'the user' } : l))))
      await rewrite(model())
      expect((await readGuidance(node.id)).map((l) => l.text)).toContain(LONG)
    }
  })

  it('of a lesson a merge took in is named too', async () => {
    await start(node)
    const lesson = `Say where each number comes from, the live state of the dock included; ${GONE}.`
    await write(node, [LONG.replace(`${GONE}; `, ''), ...TOPICS.map((t) => `Check the ${t} before the ${t} review.`)])
    await markGuidanceSeen(node.id, NOW)
    const r = await mergeGuidance(node, node.title, { text: lesson, from: 'x', date: '2026-12-24' }, { callModel: model(), checkStep: passes, replyLanguage: async () => null }, NOW)
    expect(r.kind).toBe('merged')
    expect(await weighOwnLosses(node, node.title, { callModel: model(), checkStep: passes }, NOW)).toEqual([GONE])
  })
})

it('every writer that replaces guidance lines notes the old ones, so none drops a rule unweighed', async () => {
  const dir = new URL('../../../src/core/org/reflection/', import.meta.url)
  const writers: string[] = []
  for (const f of await fs.readdir(dir)) {
    const text = await fs.readFile(new URL(f, dir), 'utf-8')
    if (/(?<!function )replaceGuidanceLines\(/.test(text)) { writers.push(f); expect(text, f).toContain('noteOwnRewrite(s, ') }
  }
  expect(writers.sort()).toEqual(['guidance-compact.ts', 'guidance-merge.ts'])
})

describe.each(NODES)('a lesson of $title older than the records read every pass', (node) => {
  const LESSON = 'Put the button on the card the first time, the recommended one first.'
  const old = (at: number, guidance = LESSON): DayEntry => ({ at: new Date(at).toISOString(), signal: 'frustration', task: { id: 'w-1', title: 'Dock' }, corrected: 'off',
    finding: { kind: 'other', session_quote: 'x', user_quote: '', rule_quote: '', what_went_wrong: 'x', correct_action: 'x', already_fixed: false, correction: '', guidance, same_as: 0, skill: null },
    rule: { kind: 'none', text: `not added (file_full): ${guidance}` } }) as unknown as DayEntry
  const texts = ['Check the pier before the pier review.']
  const pass = async (at: number) => {
    await backfillDropped(node, node.title, { callModel: async () => '{}', checkStep: passes, replyLanguage: async () => null, makeRoom: async () => 0 }, at)
    return (await waitingLessons(node.id, texts, { checkStep: passes }, at)).lessons.map((l) => l.text)
  }

  it('waits again once "said elsewhere" is taken back, and one placed, deleted or dropped does not', async () => {
    const at = NOW - 40 * DAY
    const PLACED = 'Name the dock before the keeper asks for it.'
    const DELETED = 'Paint the lantern before the evening review.'
    await write(node, texts)
    for (const l of [LESSON, PLACED, DELETED]) await appendDayEntry(node.id, node.title, localDate(at), old(at, l))
    await updateReflectionState(node.id, (s) => {
      s.covered = [LESSON].map(normalizeForQuote)
      s.coveredBy = { [normalizeForQuote(LESSON)]: normalizeForQuote('words that stand in no line any more') }
      s.mergedLessons = [{ lesson: normalizeForQuote(PLACED), line: normalizeForQuote(texts[0]!) }]
      s.removed = [normalizeForQuote(DELETED)]
    }, NOW)
    // A full file, so the backfill can only leave it waiting.
    await write(node, [...texts, ...TOPICS.map((t) => `Check the ${t} before the ${t} review.`)])
    expect(await pass(NOW)).toEqual([])
    await settleCovered(node, [], texts, { callModel: async () => '{"covered":[],"same":[]}', userRules: async () => 'He decides.', orgSkills: async () => [{ name: 'a', description: 'b' }], send: async () => true }, NOW)
    expect((await readReflectionState(node.id, NOW)).covered).toEqual([])
    expect(await pass(NOW + 300_000)).toEqual([LESSON])
    // Carried from then on, day after day.
    expect((await droppedLessons(node.id, NOW + 3 * DAY)).map((l) => l.text)).toEqual([LESSON])
    expect(await pass(NOW + 3 * DAY)).toEqual([LESSON])
    // Placed and deleted stay so once the lists that name them, kept to their newest, no longer do.
    await updateReflectionState(node.id, (s) => { s.mergedLessons = []; s.removed = []; s.backfilled = [] }, NOW + 3 * DAY)
    expect(await pass(NOW + 4 * DAY)).toEqual([LESSON])
  })
})

describe('a judge field past its length', () => {
  it('is asked for once more, told what was too long', async () => {
    const asked: string[] = []
    const answer = (correction: string) => JSON.stringify({ verdict: 'bad_decision', why: 'x', finding: { ...finding, correction } })
    const input = { signal: 'needs_ask', taskTitle: 'Dock', turnsText: '', momentAt: '2026-12-24T12:00:00Z', messages: [], askText: 'Which?', sessionText: 'Shipped it.', userText: '', rulesText: '', guidance: [] } as unknown as Parameters<typeof judge>[0]
    const v = await judge(input, async (_s, user) => { asked.push(user); return answer(asked.length === 1 ? 'a'.repeat(FIELD_MAX.correction + 7) : 'Do it again.') })
    expect(v).toMatchObject({ verdict: 'bad_decision', finding: { correction: 'Do it again.' } })
    expect(asked[1]).toContain(`REFUSED BEFORE: your last answer was not taken: correction is ${FIELD_MAX.correction + 7} characters, over the ${FIELD_MAX.correction} it may have.`)
  })
  const finding = { kind: 'other', session_quote: 'Shipped it.', user_quote: '', rule_quote: '', what_went_wrong: 'x', correct_action: 'x', already_fixed: false, correction: 'Do it again.', guidance: '', same_as: 0, skill: null }
  const read = (over: Record<string, string>) => verifyFinding(JSON.stringify({ verdict: 'bad_decision', why: 'x', finding: { ...finding, ...over } }), { signal: 'needs_ask', sessionText: 'Shipped it.', userText: '', rulesText: '', guidance: [] })
  it.each(Object.entries(FIELD_MAX))('%s: whole up to %i characters, then refused and judged again, never cut', (field, max) => {
    const whole = `${'a'.repeat(max - 1)}.`
    expect(read({ [field]: whole })).toMatchObject({ verdict: 'bad_decision', finding: { [field]: whole } })
    expect(read({ [field]: `${whole} Never send it.` })).toMatchObject({ verdict: 'unverified', refused: true })
  })
})
