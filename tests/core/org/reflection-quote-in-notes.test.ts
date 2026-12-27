/**
 * Walnut told a lead to keep a long quote of the user's in its own notes and say the rule in its own words; it did, and
 * five minutes later another notice said it had lost his line and put it back, so the rule stood twice (2026-12-27). Two other
 * leads' files held a rule twice too: a lesson that waited went in where there was room before anyone asked whether a line said it.
 * Invented data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('reflection-quote-in-notes'))

import type { Task } from '../../../src/core/types.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { changeNodeMemory } from '../../../src/core/artifacts/node-memory.js'
import { markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { COVERED_SYSTEM } from '../../../src/core/org/reflection/guidance-tidy.js'
import { reflectForNode, type ReflectDeps } from '../../../src/core/org/reflection/pipeline.js'
import { guidanceFileOf, readGuidance, reflectionDayFileOf, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { localDate, readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import { memoryFolderOf, writeOwnNote } from '../../../src/core/sessions/memory-folder.js'

const NOW = Date.parse('2026-12-20T20:00:00Z')
const HIS = 'I want you to really read the tide table, all right?'
const OLD = `When he asks whether the pier is safe, read the official table first (on Monday he said: "${HIS}").`
const NEW = 'When he asks whether the pier is safe, read the official table first.'
const ONLY_IN_QUOTE = 'never restart the pump while a boat is at the pier'
const NODES = [
  { id: 'node-main', title: 'Main', org_role: 'main', phase: 'IN_PROGRESS', session_id: 'sess-n' },
  { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-n' },
] as Task[]

const write = async (node: Task, texts: string[]) => {
  await fs.mkdir(path.dirname(guidanceFileOf(node.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(node.id), renderGuidance(node.title, texts.map((text) => ({ text }))))
}
/** The node rewrites its guidance from OLD to `now`; `gone`: the rule the model finds lost (0: none). */
const rewrite = async (node: Task, now: string, gone = 0, old = OLD) => {
  await updateReflectionState(node.id, () => {}, NOW)
  await write(node, [old])
  await markGuidanceSeen(node.id, NOW)
  await write(node, [now])
  const sent: string[] = []
  const asked: string[] = []
  await tellLostGuidance(node, {
    send: async (_t: Task, text: string) => { sent.push(text); return true }, userRules: async () => `He said: "${HIS}"`,
    callModel: async (system: string, user: string) => { asked.push(user); return (system.includes('"lost"') ? JSON.stringify({ lost: gone ? [gone] : [] }) : '{"limits":[]}') },
    checkStep: async () => ({ steps: [], why: '', by: 'model' as const }),
  }, NOW + 60_000)
  const day = await fs.readFile(reflectionDayFileOf(node.id, localDate(NOW + 60_000)), 'utf-8').catch(() => '')
  return { lines: (await readGuidance(node.id)).map((l) => l.text), sent, asked, day }
}

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe.each(NODES)('a quote of his that left the guidance of $title', (node) => {
  it('kept in its own note, the rule said in its own words: nothing is put back or sent, and the day\'s record has the whole line', async () => {
    await writeOwnNote(node.id, 'quotes.md', `About the pier: "${HIS}"`)
    const { lines, sent, day } = await rewrite(node, NEW)
    expect(lines).toEqual([NEW])
    expect(sent).toEqual([])
    expect(day).toContain(OLD)
  })

  it('kept in its MEMORY.md counts the same', async () => {
    await changeNodeMemory(node.id, (cur) => ({ ...cur, text: `- He said: "${HIS}"`, updated_at: new Date(NOW).toISOString() }) as never)
    expect((await rewrite(node, NEW)).lines).toEqual([NEW])
  })

  it('in no note goes back word for word', async () => {
    const { lines, sent } = await rewrite(node, NEW)
    expect(lines).toContain(OLD)
    expect(sent[0]).toContain('keep the quote word for word in your MEMORY.md')
  })

  it('found only in a file Walnut recovered into the folder goes back', async () => {
    const dir = memoryFolderOf(node.id)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'recovered-2026-12-11b.md'), `- "${HIS}"`)
    expect((await rewrite(node, NEW)).lines).toContain(OLD)
  })

  it('found only in a file Walnut writes there, or cut in the note, goes back too', async () => {
    const dir = memoryFolderOf(node.id)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'left-out.md'), `- "${HIS}"`)
    await writeOwnNote(node.id, 'quotes.md', `"${HIS.slice(0, 30)}"`)
    expect((await rewrite(node, NEW)).lines).toContain(OLD)
  })

  it('kept in a note while no line says the rule: the rule is named and kept beside, the old line stays out', async () => {
    await writeOwnNote(node.id, 'quotes.md', `"${HIS}"`)
    const { lines, sent } = await rewrite(node, 'Name every page in plain words.', 1)
    expect(lines).toEqual(['Name every page in plain words.'])
    expect(sent[0]).toContain('read the official table first')
    const aside = (await readReflectionState(node.id, NOW + 60_000)).setAside ?? []
    expect(aside.find((x) => x.text.includes('read the official table first'))).toMatchObject({ his: true })
  })

  it('the quote itself is weighed: a rule that stood only inside it is asked about, never lost in silence', async () => {
    await writeOwnNote(node.id, 'quotes.md', `"${ONLY_IN_QUOTE}"`)
    const { sent, asked } = await rewrite(node, 'Name every page in plain words.', 2, `He said: "${ONLY_IN_QUOTE}"`)
    expect(asked.join('\n')).toContain(ONLY_IN_QUOTE)
    expect(sent.join('\n')).toContain('never restart the pump')
  })

  it('a day record that cannot be written leaves the mark, so the next pass looks again', async () => {
    await writeOwnNote(node.id, 'quotes.md', `"${HIS}"`)
    await fs.mkdir(reflectionDayFileOf(node.id, localDate(NOW + 60_000)), { recursive: true })
    await rewrite(node, NEW).catch(() => {})
    expect((await readReflectionState(node.id, NOW + 60_000)).guidanceSeen?.lines).toEqual([OLD])
  })
})

describe.each(NODES)('a lesson that waits for a place in the guidance of $title', (node) => {
  const LESSON = 'Never answer a safety question from a summary; go to the source data.'
  const pass = async (covered: boolean) => {
    await updateReflectionState(node.id, (s) => { s.since = new Date(NOW - 86_400_000).toISOString(); s.backfillCarried = [{ text: LESSON, date: '2026-12-10', own: false }] }, NOW)
    await write(node, [NEW])
    await markGuidanceSeen(node.id, NOW)
    await reflectForNode(node, node.title, [node], {
      readThreads: async () => [], readMessages: async () => [], readTranscript: async () => [], send: async () => true, confirmSend: async () => true, rulesText: async () => '', userRules: async () => '',
      orgSkills: async () => [], replyLanguage: async () => null, nowMs: () => NOW, checkStep: async () => ({ steps: [], why: '', by: 'model' as const }),
      callModel: async (system: string) => (system === COVERED_SYSTEM ? JSON.stringify({ covered: covered ? [{ lesson: 1, words: 'read the official table first' }] : [], same: [] }) : '{}'),
    } as unknown as ReflectDeps)
    return (await readGuidance(node.id)).map((l) => l.text)
  }

  it('stays out when a line says it already', async () => { expect(await pass(true)).toEqual([NEW]) })

  it('goes in when none does', async () => { expect(await pass(false)).toEqual([NEW, LESSON]) })
})
