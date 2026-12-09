/**
 * One matter, one thread, by the object it is about (experiment threads_one_matter_open,
 * src/core/org/thread-one-object.ts): what words name (links folded, letter ids, ticket keys, a
 * ref), what a thread is ABOUT (its ref, its title, its first post's only object), and which open
 * thread an open would join: one that names what the open is about, never a closed, moved or
 * pointer thread, never one the caller skips; a first post that only mentions several links joins
 * nothing. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { aboutObjects, objectsIn, openThreadOnObject, refObject, sharedObject } from '../../../src/core/org/thread-one-object.js'
import { branchFor } from '../../../src/core/org/thread-layers.js'
import { fileAnswer, setAnswers } from '../../../src/core/org/thread-answer-write.js'
import { setOneMatterOpen } from '../../../src/core/org/thread-one-object-switch.js'
import type { OrgThread, ThreadMessage } from '../../../src/core/org/threads-model.js'

const thread = (id: string, over: Partial<OrgThread> & { ref?: string; text?: string } = {}): OrgThread => {
  const { ref, text, ...rest } = over
  return {
    id, title: `Thread ${id}`, state: 'working', messages: [], createdAt: '2026-12-08T10:00:00.000Z', updatedAt: '2026-12-08T10:00:00.000Z', by: 'task:aaaaaaaa-1111-4222-8333-555555555555',
    ...(ref || text ? { opener: { text: text ?? '', at: '2026-12-08T10:00:00.000Z', from: 'trigger', by: 'task:aaaaaaaa-1111-4222-8333-555555555555', ...(ref ? { ref } : {}) } } : {}),
    ...rest,
  } as OrgThread
}

describe('what words name', () => {
  it('a link however pasted, a letter id, a ticket key; never a standard, a cipher, a dated id or a bare home page', () => {
    expect([...objectsIn('see https://code.example.org/Garden/pull/42/#top, thanks')]).toEqual(['url:code.example.org/Garden/pull/42'])
    // A query names the object: two pages of one viewer are two objects.
    expect([...objectsIn('https://beds.example.org/view?id=1 https://beds.example.org/view?id=2')]).toEqual(['url:beds.example.org/view?id=1', 'url:beds.example.org/view?id=2'])
    expect([...objectsIn('the letter lt-a1b2c3d4 about the hedge')]).toEqual(['letter:lt-a1b2c3d4'])
    expect([...objectsIn('ticket BED-1234 and ISO-8601 dates, AES-256, CVE-2024-1234, Q4-2026')]).toEqual(['key:BED-1234'])
    expect([...objectsIn('https://garden.example.org/')]).toEqual([])
    expect(objectsIn(undefined).size).toBe(0)
  })

  it('a ref names a link, a letter or a key; a task id or a mail subject is no object', () => {
    expect(refObject('https://code.example.org/garden/pull/42')).toBe('url:code.example.org/garden/pull/42')
    expect(refObject('aaaaaaaa-1111-4222-8333-555555555555')).toBeNull()
    expect(refObject('  Weekly  compost check ')).toBeNull()
    expect(refObject('')).toBeNull()
  })

  it('a thread is about its ref, its title, and its first post only when that post names one object', () => {
    expect([...aboutObjects({ title: 'Review BED-1234', text: 'links: https://a.example.org/x https://b.example.org/y' })]).toEqual(['key:BED-1234'])
    expect([...aboutObjects({ title: 'The drip line', text: 'it is https://a.example.org/pull/7' })]).toEqual(['url:a.example.org/pull/7'])
  })
})

describe('the open thread an open joins', () => {
  const review = thread('th-aaaaaaaa0001', { title: 'Review of the trellis change', text: 'Opened for https://code.example.org/garden/pull/42', updatedAt: '2026-12-08T11:00:00.000Z' })

  it('a trigger whose ref is the review an open thread names joins that thread', () => {
    expect(openThreadOnObject([review], { title: 'Review comments arrived', text: 'two new comments', ref: 'https://code.example.org/garden/pull/42' })).toMatchObject({ thread: { id: review.id }, object: 'url:code.example.org/garden/pull/42' })
  })

  it('an agent naming the review only in its title joins too; the latest written of two wins', () => {
    const later = thread('th-aaaaaaaa0002', { title: 'Trellis pull 42 builds', text: 'https://code.example.org/garden/pull/42', updatedAt: '2026-12-08T12:00:00.000Z' })
    expect(openThreadOnObject([review, later], { title: 'Merge https://code.example.org/garden/pull/42 now?', text: 'it passed' })?.thread.id).toBe(later.id)
  })

  it('closed, moved, skipped, or only a mention among several links: nothing joins', () => {
    const input = { title: 'Review comments arrived', text: 'x', ref: 'https://code.example.org/garden/pull/42' }
    expect(openThreadOnObject([{ ...review, closed: { how: 'done', at: '2026-12-08T11:30:00.000Z', by: 'human' } } as OrgThread], input)).toBeNull()
    expect(openThreadOnObject([{ ...review, movedTo: { task: 'b', at: 'x' } } as unknown as OrgThread], input)).toBeNull()
    expect(openThreadOnObject([review], input, (t) => t.id === review.id)).toBeNull()
    expect(openThreadOnObject([review], { title: 'Seed order', text: 'see https://code.example.org/garden/pull/42 and https://shop.example.org/seeds/9' })).toBeNull()
    expect(openThreadOnObject([review], { title: 'Seed order', text: 'nothing named' })).toBeNull()
  })

  it('a digest naming many tickets takes none of them', () => {
    const digest = thread('th-aaaaaaaa0007', { title: 'Weekly digest', text: 'BED-1001 BED-1002 BED-1003 BED-1004 BED-1005' })
    expect(openThreadOnObject([digest], { title: 'BED-1003 is blocked', text: 'x' })).toBeNull()
    const pair = thread('th-aaaaaaaa0008', { title: 'Beds', text: 'BED-1001 and BED-1003' })
    expect(openThreadOnObject([pair], { title: 'BED-1003 is blocked', text: 'x' })?.thread.id).toBe(pair.id)
  })

  it('two threads share an object when one is about what the other names', () => {
    const branch = thread('th-aaaaaaaa0003', { title: 'Comments on https://code.example.org/garden/pull/42' })
    expect(sharedObject(branch, review)).toBe('url:code.example.org/garden/pull/42')
    expect(sharedObject(thread('th-aaaaaaaa0004', { title: 'Seed order' }), review)).toBeNull()
  })
})

describe('an agent\'s sub-thread and an answer older than his question', () => {
  afterEach(() => setOneMatterOpen(false))
  const AGENT = 'task:aaaaaaaa-1111-4222-8333-555555555555' as const
  const review = thread('th-aaaaaaaa0001', { title: 'Review of the trellis change', text: 'Opened for https://code.example.org/garden/pull/42' })
  const comments = thread('th-aaaaaaaa0005', { title: 'Comments on https://code.example.org/garden/pull/42' })
  const seeds = thread('th-aaaaaaaa0006', { title: 'Seed order' })
  const file = { threads: [review, comments, seeds] }
  const at = '2026-12-08T12:00:00.000Z'

  it('on: an agent may not hang a thread under another about the same object; his own move, another matter, or off: as before', () => {
    setOneMatterOpen(true)
    expect(() => branchFor(file, comments.id, { id: review.id, via: 'said' }, AGENT, at)).toThrow(/same code.example.org\/garden\/pull\/42/)
    expect(branchFor(file, comments.id, { id: review.id, via: 'moved' }, 'human', at)?.id).toBe(review.id)
    expect(branchFor(file, seeds.id, { id: review.id, via: 'said' }, AGENT, at)?.id).toBe(review.id)
    setOneMatterOpen(false)
    expect(branchFor(file, comments.id, { id: review.id, via: 'said' }, AGENT, at)?.id).toBe(review.id)
  })

  it('on: a reply written days before his message is never filed as its answer; one after it, a letter\'s, or off: filed', () => {
    const msg = { id: 'tm-aaaaaaaa0001', at: '2026-12-07T18:00:00.000Z', text: 'And the trellis paint?', via: 'follow-up' } as ThreadMessage
    const old = { text: 'The trellis is built.', at: '2026-12-03T04:00:00.000Z' }
    const later = { text: 'Green paint, on Friday.', at: '2026-12-07T18:05:00.000Z' }
    setOneMatterOpen(true)
    expect(fileAnswer(msg, old)).toBe(msg)
    expect(fileAnswer(msg, { ...old, at: '2026-12-07T17:59:30.000Z' }).answer?.text).toBe(old.text)
    expect(fileAnswer(msg, later).answer?.text).toBe(later.text)
    expect(fileAnswer({ ...msg, via: 'letter' } as ThreadMessage, { ...old, from: 'letter' }).answer?.text).toBe(old.text)
    setOneMatterOpen(false)
    expect(fileAnswer(msg, old).answer?.text).toBe(old.text)
  })

  it('on: the chat\'s read of a turn (setAnswers) and the answered check\'s replace keep an old reply off too', () => {
    setOneMatterOpen(true)
    const msg = { id: 'tm-aaaaaaaa0002', at: '2026-12-07T18:00:00.000Z', text: 'And the trellis paint?', via: 'follow-up' } as ThreadMessage
    const t = { ...thread('th-aaaaaaaa0009'), messages: [msg] } as OrgThread
    const old = { text: 'The trellis is built.', at: '2026-12-03T04:00:00.000Z' }
    expect(setAnswers({ threads: [t] } as never, new Map([[msg.id, old]])).changed).toEqual([])
    expect(setAnswers({ threads: [t] } as never, new Map([[msg.id, old]]), { replace: true }).changed).toEqual([])
    expect(setAnswers({ threads: [t] } as never, new Map([[msg.id, { ...old, at: '2026-12-07T18:02:00.000Z' }]])).changed).toEqual([t.id])
  })
})
