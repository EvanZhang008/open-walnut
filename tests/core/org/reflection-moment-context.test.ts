/**
 * The judge reads what his words are about (2026-12-25 audit: 196 of his 216 messages of two days were on a task's
 * thread and were judged with the session's turns alone, and in a busy session those began after his words). Invented data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('reflection-moment-context'))

import type { Task } from '../../../src/core/types.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { turnsAfter, turnsAround, turnsSince } from '../../../src/core/org/reflection/context.js'
import { messagesFromAsks, threadsFromRecords } from '../../../src/core/org/reflection/inputs.js'
import { reflectForNode } from '../../../src/core/org/reflection/pipeline.js'
import { updateReflectionState } from '../../../src/core/org/reflection/state.js'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const iso = (min: number) => new Date(NOW - min * 60_000).toISOString()
type Row = { role: string; text: string; timestamp: string; sentBy?: string; kind?: string; opensTurn?: true }
/** A session's rows read as the real reader reads them: the newest `visible` before a time. */
const paged = (rows: Row[]) => { const f = vi.fn(async (_s: string, o: { before?: string; visible?: number }) => rows.filter((r) => !o.before || r.timestamp < o.before).slice(-(o.visible ?? 100)) as never); return f }

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await updateReflectionState('vp-marina', (s) => { s.since = iso(23 * 60) }, NOW)
})

describe('the turns around a moment', () => {
  it('reach back to his words however much the session wrote after them', async () => {
    const rows: Row[] = [
      { role: 'assistant', text: 'All 14 sailings are on the page.', timestamp: iso(121) },
      { role: 'user', text: 'The 9:40 is missing.', timestamp: iso(120), sentBy: 'person' },
      ...Array.from({ length: 200 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `Other matter ${i}.`, timestamp: new Date(NOW - 119 * 60_000 + i * 8000).toISOString(), ...(i % 2 ? {} : { sentBy: 'agent' }) })),
    ]
    const read = paged(rows)
    const turns = await turnsAround('s', iso(120), iso(120), read, { turnsBefore: 4 })
    expect(turns.slice(0, 2).map((t) => t.text)).toEqual(['All 14 sailings are on the page.', 'The 9:40 is missing.'])
    expect(read.mock.calls.length).toBeLessThan(8)
  })

  it('count replies, not the lines a session writes while it works; a reply with no word for him is none', async () => {
    const rows: Row[] = [
      { role: 'assistant', text: 'The boat leaves at 9:40.', timestamp: iso(60) },
      { role: 'user', text: 'A note.', timestamp: iso(55), sentBy: 'agent' },
      { role: 'assistant', text: '<walnut-turn status="agent-ack"/>', timestamp: iso(54) },
      { role: 'user', text: 'And the last one?', timestamp: iso(50), sentBy: 'person' },
      { role: 'assistant', text: 'I look at the timetable first.', timestamp: iso(49) },
      { role: 'assistant', text: 'Now the winter page.', timestamp: iso(48) },
      { role: 'assistant', text: 'It leaves at 21:15.', timestamp: iso(47) },
      { role: 'user', text: 'Why did you not say so?', timestamp: iso(40), sentBy: 'person' },
    ]
    expect((await turnsAround('s', iso(40), iso(40), paged(rows), { turnsBefore: 3 })).filter((t) => t.role !== 'agent').map((t) => t.text))
      .toEqual(['The boat leaves at 9:40.', 'And the last one?', 'It leaves at 21:15.', 'Why did you not say so?'])
    expect((await turnsAround('s', iso(40), iso(40), paged(rows), { turnsBefore: 3, whole: true })).map((t) => t.text)).toContain('Now the winter page.')
    expect((await turnsSince('s', iso(50), paged(rows), 2)).map((t) => t.text)).toEqual(['It leaves at 21:15.'])
  })
})

describe('a turn a background job woke', () => {
  it('is another reply: the one before it is kept', async () => {
    const rows: Row[] = [
      { role: 'assistant', text: 'I took the old times off and put it live.', timestamp: iso(60) },
      { role: 'assistant', text: 'The tests are green.', timestamp: iso(50), opensTurn: true },
      { role: 'user', text: 'Why is it empty?', timestamp: iso(40), sentBy: 'person' },
    ]
    expect((await turnsAround('s', iso(40), iso(40), paged(rows))).map((t) => t.text)).toEqual(['I took the old times off and put it live.', 'The tests are green.', 'Why is it empty?'])
  })
  it('after a correction the first replies are kept beside the newest, however many came', async () => {
    const rows: Row[] = Array.from({ length: 120 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: i === 1 ? 'The times are off the page.' : `Other matter ${i}.`, timestamp: new Date(NOW - 100 * 60_000 + i * 30_000).toISOString(), ...(i % 2 ? {} : { sentBy: 'person' }) }))
    const later = (await turnsAfter('s', iso(101), NOW, paged(rows))).map((t) => t.text)
    expect(later[0]).toBe('The times are off the page.')
    expect(later).toContain('Other matter 119.')
    expect(later).toHaveLength(9)
  })
})

describe('his words on a thread of an ordinary task', () => {
  const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS' } as Task
  const worker = { id: 'w-1', title: 'Timetable', project: 'Marina', phase: 'IN_PROGRESS', session_id: 'sess-1', parent_task_id: vp.id } as Task
  const said = 'why is this still open, you told me it was done'
  const judged = async (answered: boolean) => {
    const prompts: string[] = []
    // Read as they are stored: the send's own id is what joins the two records.
    const messages = messagesFromAsks([{ id: 'ua-1', at: iso(20), text: said, key: 'qm-2', sid: 'sess-1' }])
    const threads = threadsFromRecords([
      { id: 'th-aa0001', title: 'Winter page', messages: [
        { id: 'tm-1', at: iso(300), text: 'Is the winter page done?', key: 'qm-1', ...(answered ? { answer: { text: 'The winter page is done and live.', at: iso(290) } } : {}) },
        { id: 'tm-2', at: iso(20), text: said, key: 'qm-2' },
      ] },
      { id: 'th-aa0002', title: 'Prices', messages: [{ id: 'tm-3', at: iso(30), text: 'And the prices?', key: 'qm-3', answer: { text: 'The prices are a draft.', at: iso(25) } }] },
    ])
    await reflectForNode(vp, 'Marina VP', [vp, worker], {
      readTranscript: paged([{ role: 'assistant', text: 'The prices are a draft.', timestamp: iso(25) }, { role: 'user', text: said, timestamp: iso(20), sentBy: 'person' }]),
      readMessages: async (id) => (id === worker.id ? messages : []), readThreads: async (id) => (id === worker.id ? threads : []),
      callModel: async (_s, user) => { prompts.push(user); return JSON.stringify({ verdict: 'no_issue', why: 'x' }) },
      checkStep: async () => ({ steps: [], why: '', by: 'model' }),
      send: async () => true, confirmSend: async () => true, rulesText: async () => '', replyLanguage: async () => null, nowMs: () => NOW,
    })
    return prompts.join('\n')
  }
  it('are judged with that thread beside the session\'s turns, in the order they came', async () => {
    const prompt = await judged(true)
    expect(prompt.indexOf('The winter page is done and live.')).toBeGreaterThan(-1)
    expect(prompt.indexOf('The prices are a draft.')).toBeGreaterThan(prompt.indexOf('The winter page is done and live.'))
    expect(prompt.split('The prices are a draft.')).toHaveLength(2)
  })
  it('are judged with the session\'s turns when the thread has no answer before them', async () => {
    expect(await judged(false)).toContain('The prices are a draft.')
  })
})
