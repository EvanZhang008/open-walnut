/**
 * A card line that names a thread a merge put under another never writes the title of the thread it is
 * under (src/core/org/reply-card-decision.ts cardsNowRead `named`, reply-card-named.ts), and the title a
 * session opens a thread with is the subject kept (threads-model.ts openThread, thread-latest-write.ts).
 * 2026-12-15: a line `thread=<merged> title= apart=` rewrote the target's title and summary, and the
 * node's fix back to the first title was refused. Invented garden data.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-merged-line-title'))

import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { cardLines, type ReplySaw } from '../../../src/core/org/reply-card.js'
import { cardsNow } from '../../../src/core/org/reply-card-decision.js'
import { namedLinesNow } from '../../../src/core/org/reply-card-named.js'
import type { LineRefusal } from '../../../src/core/org/reply-card-told.js'
import { readCardTags, type CardTag } from '../../../src/lib/card-tag.js'
import { planThreadWrites } from '../../../src/core/sessions/status-threads.js'
import { emptyThreads, fileMessage, mergeThreads, openThread, setAnswers, updateThread, ThreadError, type OrgThread, type ThreadsFile, type ThreadWriter } from '../../../src/core/org/threads-model.js'
import { titleKept } from '../../../src/core/org/thread-latest-write.js'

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

describe('the title a session opens a thread with is its first subject', () => {
  it('thread_create takes the subject: a later session title is not written, his own rename is', () => {
    replyIsCard()
    const r = openThread(emptyThreads('lead-1'), { title: 'Compost bin order', text: 'The garden centre has two bin sizes.', from: 'node', state: 'answered', reply: 'The 300 litre bin fits the corner.' }, BY, at(2))
    expect(r.thread.titleTaken).toBe(at(2))
    expect(updateThread(r.file, r.thread.id, { title: 'Shed door paint' }, BY, at(3)).thread.title).toBe('Compost bin order')
    expect(updateThread(r.file, r.thread.id, { title: 'Compost bins' }, 'human', at(3)).thread.title).toBe('Compost bins')
  })

  it('Walnut\'s quiet thread for a task\'s ask keeps its subject open, and nothing is taken with the switch off', () => {
    replyIsCard()
    const quiet = openThread(emptyThreads('lead-1'), { title: 'Which compost bin?', text: 'Which compost bin?', from: 'task', state: 'pending', quiet_summary: 'Which compost bin?' }, BY, at(2))
    expect(quiet.thread.titleTaken).toBeUndefined()
    setReplyIsCard(false)
    const off = openThread(emptyThreads('lead-1'), { title: 'Compost bin order', text: 'The garden centre has two bin sizes.', from: 'node', state: 'answered', reply: 'The 300 litre bin fits the corner.' }, BY, at(2))
    expect(off.thread.titleTaken).toBeUndefined()
  })

  it('a stand-in title no one wrote takes no subject (a new decision on a thread Walnut titled)', () => {
    replyIsCard()
    const r = openThread(emptyThreads('lead-1'), { title: 'and the shed door wants paint', titleStandIn: true, text: 'Which paint?', from: 'node', state: 'answered', reply: 'Blue fits the door.' }, BY, at(2))
    expect(r.thread.titleTaken).toBeUndefined()
  })
})

describe('a node can put a thread\'s first title back (2026-12-15: a merged line\'s title replaced it)', () => {
  const compost = () => openThread(emptyThreads('lead-1'), { title: 'Compost bin order', text: 'The garden centre has two bin sizes.', from: 'node', state: 'answered', reply: 'The 300 litre bin fits the corner.' }, BY, at(2))
  /** The wrong title as the 12-15 write left it: on the thread, the first one still stored. */
  const wronglyRetitled = (f: ThreadsFile, id: string): ThreadsFile => ({ ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, title: 'Shed door paint' } : t)) })

  it('the first title is stored when the subject is first taken: by thread_create, or by a session\'s first title', () => {
    const { file, fence } = merged('agent')
    replyIsCard()
    expect(compost().thread).toMatchObject({ titleTaken: at(2), titleFirst: 'Compost bin order' })
    const t = updateThread(file, fence, { title: 'Orchard fence posts' }, BY, at(7)).thread
    expect(t).toMatchObject({ title: 'Orchard fence posts', titleTaken: at(7), titleFirst: 'Orchard fence posts' })
  })

  it('a thread taken before titleFirst stores none and keeps refusing other titles; nothing is stored with the switch off or for his own rename', () => {
    replyIsCard()
    const r = compost()
    const { titleFirst: _f, ...old } = r.thread
    const f: ThreadsFile = { ...r.file, threads: [old as OrgThread] }
    const again = updateThread(f, old.id, { title: 'Compost bin order' }, BY, at(3)).thread
    expect(again.titleFirst).toBeUndefined()
    expect(again.titleTaken).toBe(at(2))
    expect(updateThread(f, old.id, { title: 'Rain barrel' }, BY, at(3)).thread.title).toBe('Compost bin order')
    expect(updateThread(f, old.id, { title: 'Rain barrel' }, 'human', at(3)).thread.titleFirst).toBeUndefined()
    setReplyIsCard(false)
    expect(compost().thread.titleFirst).toBeUndefined()
  })

  it('titleKept passes the title the thread holds and its first one (trimmed, case as written), refuses any other', () => {
    replyIsCard()
    const t = { title: 'Shed door paint', titleTaken: at(2), titleFirst: 'Compost bin order' }
    expect(titleKept(t, BY, 'Shed door paint')).toBe(false)
    expect(titleKept(t, BY, '  Compost bin order ')).toBe(false)
    expect(titleKept(t, BY, 'compost bin order')).toBe(true)
    expect(titleKept(t, BY, 'Rain barrel')).toBe(true)
    expect(titleKept(t, 'human', 'Rain barrel')).toBe(false)
    expect(titleKept({ title: 'Shed door paint', titleTaken: at(2) }, BY, 'Compost bin order')).toBe(true)
    expect(titleKept({ title: 'Shed door paint' }, BY, 'Rain barrel')).toBe(false)
    setReplyIsCard(false)
    expect(titleKept(t, BY, 'Rain barrel')).toBe(false)
  })

  it('updateThread puts the first title back, keeps the time it was taken, and still refuses a third one', () => {
    replyIsCard()
    const r = compost()
    const f = wronglyRetitled(r.file, r.thread.id)
    expect(updateThread(f, r.thread.id, { title: 'Rain barrel' }, BY, at(4)).thread.title).toBe('Shed door paint')
    const back = updateThread(f, r.thread.id, { title: 'Compost bin order' }, BY, at(4)).thread
    expect(back).toMatchObject({ title: 'Compost bin order', titleTaken: at(2), titleFirst: 'Compost bin order' })
  })
})
