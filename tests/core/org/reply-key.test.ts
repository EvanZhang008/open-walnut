/**
 * The reply's part whole and its earlier note are tied to the `reply` they were written beside
 * (threads_reply_is_card, review round 1 M3; thread-reply-view.ts replyKeyOf, descriptionOf,
 * earlierNoteOf; threads-model.ts updateThread and setReply; thread-supersede.ts). A `reply` written
 * since by any other way (an older version's writer, a rollback, a writer that went round the store)
 * makes them read as absent, and the next write drops them. Invented garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { emptyThreads, fileMessage, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { asideStale, descriptionOf, earlierNoteOf, replyKeyOf } from '../../../src/core/org/thread-reply-view.js'
import { closeReplaced, setAsideNamed } from '../../../src/core/org/thread-supersede.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 2, 9, min)).toISOString()
const BY = 'task:lead-1' as const
const replyIsCard = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => replyIsCard(false))

const LONG = `The fence plan:\n\n${'Posts every two metres along the north side, the wire stretched from the corner post. '.repeat(40).trim()}`

function longPart(): { f: ThreadsFile; id: string; t: OrgThread } {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'what is the fence plan?', via: 'chat', at: at(0) }).file
  const id = f.threads[0].id
  const r = updateThread(f, id, { title: 'Orchard fence', state: 'answered', reply: LONG, reply_is: 'reply' }, BY, at(1), undefined, { line: true })
  f = r.file
  return { f, id, t: r.thread }
}

describe('the digest ties the whole to its reply', () => {
  it('replyKeyOf is short and stable, and differs for other words', () => {
    expect(replyKeyOf('The posts are in.')).toMatch(/^[0-9a-f]{8}$/)
    expect(replyKeyOf('The posts are in.')).toBe(replyKeyOf('The posts are in.'))
    expect(replyKeyOf('The posts are in.')).not.toBe(replyKeyOf('The posts are in!'))
    expect(replyKeyOf('果园')).toMatch(/^[0-9a-f]{8}$/)
  })

  it('a part written whole carries the digest of its head; the whole reads only beside it', () => {
    replyIsCard(true)
    const { t } = longPart()
    expect(t.replyWhole).toBe(LONG)
    expect(t.replyKey).toBe(replyKeyOf(t.reply))
    expect(descriptionOf(t)).toBe(LONG)
    // Another `reply` written round the store (an older version, a rollback): the whole is stale.
    const older = { ...t, reply: 'Gate on Friday.' }
    expect(descriptionOf(older)).toBe('Gate on Friday.')
    expect(asideStale(older)).toBe(true)
    // A whole with no digest (written before the digest) is not trusted either.
    const { replyKey: _k, ...unkeyed } = t
    expect(descriptionOf(unkeyed)).toBe(t.reply)
  })

  it('the earlier note reads only beside its reply', () => {
    const t = { reply: 'Wire up.\n\n**Earlier on this card:** Posts in.', replyEarlier: 'Posts in.' }
    expect(earlierNoteOf({ ...t, replyKey: replyKeyOf(t.reply) })).toBe('Posts in.')
    expect(earlierNoteOf({ ...t, replyKey: replyKeyOf('Other words.') })).toBeUndefined()
    expect(earlierNoteOf(t)).toBeUndefined()
  })

  it('the next write of a thread holding a stale whole drops it, whatever it changes', () => {
    replyIsCard(true)
    const { f, id, t } = longPart()
    const stale = { ...f, threads: f.threads.map((x) => (x.id === id ? { ...t, reply: 'Gate on Friday.' } : x)) }
    const next = updateThread(stale, id, { state: 'working' }, BY, at(3)).thread
    expect(next.replyWhole).toBeUndefined()
    expect(next.replyKey).toBeUndefined()
    expect(next.reply).toBe('Gate on Friday.')
  })

  it('a write that keeps the whole beside its reply keeps it', () => {
    replyIsCard(true)
    const { f, id } = longPart()
    const next = updateThread(f, id, { state: 'working' }, BY, at(3)).thread
    expect(descriptionOf(next)).toBe(LONG)
  })
})

describe('the supersede writers go through the store\'s writer', () => {
  /** A decision that waits on him, its description a long part kept whole. */
  function waiting(): { f: ThreadsFile; id: string } {
    replyIsCard(true)
    const { f, id, t } = longPart()
    // Nothing of his on it (no message of his, no answer he has not read): the writers may take it off.
    const needs: OrgThread = { ...t, state: 'needs', ask: 'Which wire for the fence?', messages: [] }
    return { f: { ...f, threads: f.threads.map((x) => (x.id === id ? needs : x)) }, id }
  }

  it('closeReplaced: the line it writes is the description, the old whole is gone', () => {
    const { f, id } = waiting()
    const r = closeReplaced(f, id, 'Replaced by the wire question on the gate thread.', BY, at(600))
    expect(r.out).toBe('closed')
    const t = r.file.threads.find((x) => x.id === id)!
    expect(descriptionOf(t)).toBe('Replaced by the wire question on the gate thread.')
    expect(t.replyWhole).toBeUndefined()
    expect(t.replyIs).toBeUndefined()
    expect(t.reply_by).toBe(BY)
  })

  it('setAsideNamed: the same', () => {
    const { f, id } = waiting()
    const r = setAsideNamed(f, id, 'Asked again on the gate thread.', BY, at(600))
    expect(['closed', 'aside']).toContain(r.out)
    const t = r.file.threads.find((x) => x.id === id)!
    expect(descriptionOf(t)).toBe('Asked again on the gate thread.')
    expect(t.replyWhole).toBeUndefined()
    expect(t.reply_by).toBe(BY)
  })
})
