/**
 * A card line that names a thread a merge put under another never writes the title of the thread it is
 * under (src/core/org/reply-card-decision.ts cardsNowRead `named`, reply-card-named.ts): 2026-12-15, a line
 * `thread=<merged> title= apart=` rewrote the target's title and summary. Any other title write lands, at
 * every door (the guard below: no subject is kept from a later rename since 2026-12-21). Invented garden data.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-merged-line-title'))

import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { cardLines, type ReplySaw } from '../../../src/core/org/reply-card.js'
import { cardsNow, needsPatch } from '../../../src/core/org/reply-card-decision.js'
import { namedLinesNow } from '../../../src/core/org/reply-card-named.js'
import type { LineRefusal } from '../../../src/core/org/reply-card-told.js'
import { readCardTags, type CardTag } from '../../../src/lib/card-tag.js'
import { planThreadWrites } from '../../../src/core/sessions/status-threads.js'
import { emptyThreads, fileMessage, mergeThreads, openThread, setAnswers, updateThread, ThreadError, type ThreadsFile, type ThreadWriter } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 15, 9, min)).toISOString()
const ALL: ReplySaw = { queued: new Map() }
const BY = 'task:lead-1' as const
const TURN = { sid: 'lead-session', after: at(3), upTo: at(10) }
afterEach(() => { setThreadsKept(false); setReplyTag(false); setReplyIsCard(false); setOneMatter(false) })
const replyIsCard = () => { setThreadsKept(true); setReplyIsCard(true); setReplyTag(true); setOneMatter(true) }

function apply(file: ThreadsFile, plan: ReturnType<typeof planThreadWrites>, when: string): ThreadsFile {
  for (const w of plan.writes) {
    for (const p of [w.patch, w.fallback]) {
      if (!p) continue
      try { file = updateThread(file, w.id, p, BY, when, undefined, { line: true }).file; break } catch (err) { if (!(err instanceof ThreadError)) throw err }
    }
  }
  return file
}
const written = (file: ThreadsFile, out: ReturnType<typeof cardLines>) =>
  apply(file, planThreadWrites(file, out.fields.threads ?? [], [], { ...(out.fields.thread_titles ? { titles: out.fields.thread_titles } : {}) }), at(8))

/** "fence" answered and titled before the switch (no titleTaken); "shed" his later message, merged into fence by `by`. */
function merged(by: ThreadWriter): { file: ThreadsFile; fence: string; shed: string } {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'how tall should the orchard fence be?', via: 'chat', at: at(0) }).file
  const fence = f.threads[0]!.id
  f = setAnswers(f, new Map([[f.threads[0]!.messages[0]!.id, { text: 'Two metres keeps the deer out.', at: at(1) }]])).file
  f = updateThread(f, fence, { title: 'Orchard fence', state: 'answered', reply: 'Two metres keeps the deer out.' }, BY, at(1)).file
  f = fileMessage(f, { text: 'and the shed door wants paint', via: 'chat', at: at(5) }).file
  const shed = f.threads.find((t) => t.id !== fence)!.id
  return { file: mergeThreads(f, shed, fence, by, at(6)).file, fence, shed }
}

describe('a line naming a merged thread never writes the title of the thread it is under', () => {
  it('without apart: its state and words are written there as that thread\'s own line, its title is not, and the session is told', () => {
    const { file, fence, shed } = merged('agent')
    replyIsCard()
    const read = readCardTags(`Two thin coats on a dry morning.\n<walnut-card thread="${shed}" state="answered" title="Shed door paint" summary="Two thin coats on a dry morning."/>`, { reply: true })
    const told: LineRefusal[] = []
    const now = namedLinesNow(cardsNow(file, read.cards), (...rs) => told.push(...rs))
    expect(now).toEqual([expect.objectContaining({ thread: fence, named: shed })])
    expect(now[0]!.title).toBeUndefined()
    expect(told).toEqual([expect.objectContaining({ kind: 'unread', thread: fence })])
    expect(told[0]!.reason).toContain(`${shed} was merged into ${fence}`)
    const out = cardLines(file, now, ALL, undefined, undefined, TURN)
    expect(out.fields.thread_titles).toBeUndefined()
    const t = written(file, out).threads.find((x) => x.id === fence)!
    expect(t).toMatchObject({ title: 'Orchard fence', state: 'answered', reply: 'Two thin coats on a dry morning.' })
  })

  it('a decision line through a merged id loses its title only', () => {
    const { file, fence, shed } = merged('agent')
    const needs = { thread: shed, state: 'needs', ask: 'Which paint?', options: ['Blue', 'Green'], title: 'Shed door paint', summary: 'Two paints fit the door.' } as CardTag
    const { title: _title, ...rest } = needs
    expect(namedLinesNow(cardsNow(file, [needs]))).toEqual([{ ...rest, thread: fence, named: shed }])
  })

  it('a line naming the thread\'s own id still titles it as before', () => {
    const { file, fence } = merged('agent')
    replyIsCard()
    const read = readCardTags(`Posts go in Monday.\n<walnut-card thread="${fence}" state="working" title="Fence posts"/>`, { reply: true })
    const out = cardLines(file, namedLinesNow(cardsNow(file, read.cards)), ALL, undefined, undefined, TURN)
    expect(out.fields.thread_titles).toEqual([expect.objectContaining({ id: fence, title: 'Fence posts' })])
  })
})

describe('any title write lands (2026-12-21: freedom first, no subject is kept)', () => {
  const compost = () => openThread(emptyThreads('lead-1'), { title: 'Compost bin order', text: 'The garden centre has two bin sizes.', from: 'node', state: 'answered', reply: 'The 300 litre bin fits the corner.' }, BY, at(2))

  it.each([true, false])('thread_update renames as often as a session likes, the switch %s', (on) => {
    if (on) replyIsCard()
    const r = compost()
    const once = updateThread(r.file, r.thread.id, { title: 'Shed door paint' }, BY, at(3))
    expect(once.thread.title).toBe('Shed door paint')
    const twice = updateThread(once.file, r.thread.id, { title: 'Rain barrel' }, 'agent', at(4))
    expect(twice.thread.title).toBe('Rain barrel')
    expect(updateThread(twice.file, r.thread.id, { title: 'Compost bins' }, 'human', at(5)).thread.title).toBe('Compost bins')
  })

  it.each([true, false])('a card line and a status title mark rename a titled thread, the switch %s', (on) => {
    if (on) replyIsCard()
    const { file, fence } = merged('agent')
    const read = readCardTags(`Posts go in Monday.\n<walnut-card thread="${fence}" state="working" title="Fence posts"/>`, { reply: true })
    const out = cardLines(file, namedLinesNow(cardsNow(file, read.cards)), ALL, undefined, undefined, TURN)
    expect(out.refused.map((r) => r.kind)).toEqual([])
    expect(written(file, out).threads.find((x) => x.id === fence)!.title).toBe('Fence posts')
    // The status answer's title mark, on a thread the question did not ask a title of.
    const plan = planThreadWrites(file, [], [], { titles: [{ id: fence, title: 'Deer fence' }] })
    expect(apply(file, plan, at(8)).threads.find((x) => x.id === fence)!.title).toBe('Deer fence')
  })

  it('a decision line renames the titled thread it asks on', () => {
    replyIsCard()
    const { file, fence } = merged('agent')
    const t = file.threads.find((x) => x.id === fence)!
    expect(needsPatch(t, { thread: fence, state: 'needs', ask: 'Which height?', options: ['Two metres', 'One metre'], title: 'Fence height' } as CardTag).title).toBe('Fence height')
  })
})
