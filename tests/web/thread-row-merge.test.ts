/**
 * A thread's row with the server's record laid over it (web/src/components/org/thread-row-merge.ts):
 * a field the server deleted goes from the card at once, never at the next read (review round 1b,
 * S3: the server clears `latest` on a state move that gives none; a spread of its record over the
 * listed row kept the old grey line). The class is every field the server deletes as it writes, so
 * the list is read from the server's one writer of a summary (threads-model.ts setReply): a new
 * field it deletes fails here until the merge owns it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { RECORD_OWNS, inServedOrder, takeRows, withRecord } from '../../web/src/components/org/thread-row-merge'
import { SAID } from '../../web/src/components/org/news-later'
import { SUMMARY_FIELDS } from '../../src/core/org/thread-kept-fields'
import { heardOn } from '../../web/src/components/org/useOrgThreads'
import { latestLine, openCardLatest } from '../../web/src/components/org/thread-reply-card-model'
import type { OrgThread } from '../../web/src/api/org-threads'

const ROOT = path.resolve(__dirname, '../..')
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const at = '2026-12-03T01:00:00.000Z'
const base = { id: 'th-1', title: 'Gate hinges', messages: [], createdAt: at, updatedAt: at } as unknown as OrgThread
const card = {
  ...base, state: 'answered', reply: 'Ten hinges ordered.', replyAt: at, replyIs: 'reply', replyWhole: 'Ten hinges ordered, the long words.',
  replyEarlier: 'The old result.', replyKey: 'abcd1234', latest: 'Result: ten hinges ordered', latest_at: at,
  owner: { task_id: 'tk-1', title: 'Owner' }, can_answer_now: true, parent: { id: 'th-0', title: 'Farm' },
} as unknown as OrgThread

describe('the server record over a listed row', () => {
  it('takes each field the server deleted away, and keeps what only the list adds', () => {
    // A state move with no latest line: the server's record has none.
    const { latest: _l, latest_at: _a, owner: _o, can_answer_now: _c, parent: _p, ...stored } = card as OrgThread & Record<string, unknown>
    const saved = { ...stored, state: 'working' } as unknown as OrgThread
    const out = withRecord(card, saved) as OrgThread & Record<string, unknown>
    expect(out.state).toBe('working')
    expect('latest' in out || 'latest_at' in out).toBe(false)
    expect(out.reply).toBe(card.reply)
    expect(out.owner).toEqual({ task_id: 'tk-1', title: 'Owner' })
    expect(out.can_answer_now).toBe(true)
    expect(out.parent).toEqual({ id: 'th-0', title: 'Farm' })
    // And the card draws no grey line from the old one.
    expect(latestLine(out, { text: out.reply!, at })?.from).toBe('description')
    expect(openCardLatest(out, { text: out.reply!, at })).toBeNull()
  })

  it('takes each owned field away when the record lacks it, one at a time', () => {
    for (const k of RECORD_OWNS) {
      const saved = { ...card } as Record<string, unknown>
      delete saved[k]
      expect(k in withRecord(card, saved as unknown as OrgThread), k).toBe(false)
    }
  })

  it('his reply drawn from the record the server answered with drops the latest line it cleared', () => {
    const { latest: _l, latest_at: _a, ...stored } = card
    const out = heardOn(card, { ...stored, state: 'working' } as OrgThread)
    expect(out.latest).toBeUndefined()
    expect(out.latest_at).toBeUndefined()
    // Drawn before the server answers: the page predicts no drop of its own; the record or the read brings it.
    expect(heardOn(card, undefined, 'And the latch').latest).toBe(card.latest)
  })

  it('owns every field the server deletes with a summary (threads-model.ts setReply), and only fields of the web type', () => {
    const model = read('src/core/org/threads-model.ts')
    const start = model.indexOf('export function setReply(')
    expect(start, 'setReply moved: point this guard at the one writer of a summary').toBeGreaterThan(0)
    const body = model.slice(start, model.indexOf('\n}\n', start))
    const deleted = [...body.matchAll(/delete next\.(\w+)/g)].map((m) => m[1]!)
    expect(deleted.length, 'the scan found no delete: the matcher broke').toBeGreaterThanOrEqual(5)
    const type = read('web/src/api/org-threads.ts')
    const fields = type.slice(type.indexOf('export interface OrgThread {'), type.indexOf('\n}\n', type.indexOf('export interface OrgThread {')))
    for (const f of deleted) {
      expect(fields, `the web's OrgThread lacks ${f}, which the server writes and deletes`).toMatch(new RegExp(`\\n  ${f}\\?:`))
      expect(RECORD_OWNS as readonly string[], `${f}: the server deletes it on a write, so withRecord takes it from the record only`).toContain(f)
    }
    // The summary's time goes with its words in updateThread.
    expect(model).toMatch(/else delete next\.replyAt/)
    expect(RECORD_OWNS as readonly string[]).toContain('replyAt')
  })

  it('both lists of the page hold every field that is the summary, or say why not: one left behind is of other words than those beside it', () => {
    // Each of these is told from the summary it was written for, and says nothing beside another.
    const TELLS_ITSELF = ['seenNote', 'replyJoined', 'latestCut', 'wordsOver', 'lineReplyAt', 'compact']
    for (const list of [RECORD_OWNS, SAID] as ReadonlyArray<readonly string[]>) expect([...SUMMARY_FIELDS].filter((f) => !list.includes(f))).toEqual(TELLS_ITSELF)
  })

  it('every merge of a server record over a row in the Threads store goes through withRecord', () => {
    // The store (useOrgThreads.ts) and the files it hands the merging to (the drawn-now rows, the store's state).
    const files = ['web/src/components/org/useOrgThreads.ts', 'web/src/components/org/thread-drawn-now.ts', 'web/src/components/org/org-threads-state.ts']
    const src = files.map(read).join('\n')
    expect(src, 'spread the server record through withRecord (thread-row-merge.ts)').not.toMatch(/\.\.\.saved\b|\.\.\.kept\b/)
    expect([...src.matchAll(/withRecord\(/g)].length).toBeGreaterThanOrEqual(3)
  })
})

describe('the rows in the order the server lists them', () => {
  const row = (id: string, minute: number, more: Record<string, unknown> = {}) => ({ ...base, id, updatedAt: `2026-12-03T01:${String(minute).padStart(2, '0')}:00.000Z`, ...more }) as unknown as OrgThread
  const below = { owner: { task_id: 'tk-1', title: 'Owner' } }
  it('its own first, open by change and closed by close; the ones of tasks below by change; what it carries last, as it came', () => {
    const rows = [row('a', 1), row('b', 5), row('c', 9, { closed: { how: 'acked', at, by: 'user' } }), row('d', 2, below), row('e', 7, below), row('f', 1, { ...below, carries: 'a' }), row('g', 8, { ...below, carries: 'b' })]
    expect(inServedOrder(rows).map((t) => t.id)).toEqual(['b', 'a', 'c', 'e', 'd', 'f', 'g'])
  })
  it('is the very list when nothing moves', () => {
    const rows = [row('b', 5), row('a', 1), row('d', 2, below)]
    expect(inServedOrder(rows)).toBe(rows)
  })
})

describe('the rows of a read that brought nothing new', () => {
  // His press's answer is laid over the listed row, so a field the server adds last (drawn_to) stands elsewhere in it than in the next read.
  it('are the very list drawn, wherever a field stands in a row, two questions of one message on it too', () => {
    const part = (n: number) => ({ id: 'tm-1', n, at, text: `Part ${n}?`, replies: [{ id: `rp-${n}`, text: 'Two litres.' }] })
    const listed = { ...base, messages: [part(1), part(2)], drawn_to: at } as unknown as OrgThread
    const drawn = [withRecord(listed, { ...base, messages: [part(1), part(2)], by: 'human', drawn_to: at } as unknown as OrgThread)]
    const read = [{ ...base, messages: [part(1), part(2)], by: 'human', drawn_to: at } as unknown as OrgThread]
    expect(JSON.stringify(read)).not.toBe(JSON.stringify(drawn))
    expect(takeRows(drawn, read)).toBe(drawn)
    // A question of it that did change is a change, and the other keeps its object.
    const moved = takeRows(drawn, [{ ...read[0]!, messages: [part(1), { ...part(2), text: 'Another?' }] } as unknown as OrgThread])
    expect(moved).not.toBe(drawn)
    expect(moved[0]!.messages![0]).toBe(drawn[0]!.messages![0])
  })
})
