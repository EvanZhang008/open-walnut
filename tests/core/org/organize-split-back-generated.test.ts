/**
 * Organize's Split back on generated pairs (review round 2, B1: a fuzz of guarded merges ended in a
 * 409 for more than a third of them, every one a merged thread whose own words he had read).
 *
 * Many pairs of threads, each made from a seed: a summary or none, of one to three paragraphs, newer or
 * older than the newest answer (review round 3: an older unread summary is drawn under that answer, and
 * one of two paragraphs was refused), read by his own mark or not, with or without an earlier note, a
 * first post or none (some longer than one card holds whole, some read), one or two messages of his,
 * each answer read or not, tasks or none. Each pair goes through the guarded path: Apply (which Organize
 * may refuse: that pair is skipped), for some a message of his written on the kept thread, then Split
 * back. Then, for every merged pair:
 *   - Split back is never refused: nothing he has not seen is lost by it;
 *   - both threads are back under their own ids with the messages and the summary they had;
 *   - nothing he had not seen reads as seen (what Acknowledge named before is named after);
 *   - no words are gone from the node's threads.
 * Invented garden data; no clock or random source but the seed.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-organize-split-back-generated'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead, sharedAnswers } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { _resetAuditWritesForTesting } from '../../../src/core/org/thread-audit-store.js'
import { unseenWordsOf } from '../../../src/core/org/organize/guards.js'
import { applyMerge } from '../../../src/core/org/organize/merge.action.js'
import { splitBack } from '../../../src/core/org/thread-merge-back.js'

const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.now()
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const PAIRS = 200

/** A small generator with a seed (mulberry32): the same pairs on every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

const SUBJECTS = ['greenhouse heater', 'rain barrel', 'compost bin', 'tool shed lock', 'pond pump', 'apple press']
const MORE = ['The frost did it no harm.', 'A spare part is in the shed, on the top shelf.', 'Nobody has to come by for it before spring.']
const SAID = ['was checked on Monday', 'needs a new part', 'works again since Friday', 'is ordered and comes next week', 'was cleaned and oiled']

/** One thread of pair `n`, side `side`, from the generator: what it holds and what he has read of it. */
function made(rand: () => number, n: number, side: 'a' | 'b', subject: string): OrgThread {
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!
  const id = `th-${n.toString(16).padStart(6, '0')}${side === 'a' ? 'a' : 'b'}00000`
  const base = side === 'a' ? 200 : 400
  const count = 1 + Math.floor(rand() * 2)
  const messages = Array.from({ length: count }, (_x, i) => {
    const min = base - i * 20
    const read = rand() < 0.6
    return {
      id: `tm-${n.toString(16).padStart(6, '0')}${side === 'a' ? 'a' : 'b'}0${i}00`, at: ago(min), text: `How is the ${subject} ${i ? 'now' : 'doing'}?`, via: 'chat', readsNothing: true,
      answer: { text: `The ${subject} ${pick(SAID)} (${side}${i}).`, at: ago(min - 1), part: true }, ...(read ? { readAt: ago(min - 2) } : {}),
    }
  })
  const summary = rand() < 0.75
  // Newer than every answer, or older than them all: an older one he has not read is drawn under the newest answer.
  const summaryAt = rand() < 0.4 ? base + 30 : base - count * 20
  const more = MORE.slice(0, Math.floor(rand() * 3)).map((w) => `\n\n${w} (${side})`).join('')
  const first = rand() < 0.6
  // Some first posts are longer than one card holds whole (2,000 characters), in several paragraphs.
  const long = first && rand() < 0.5
  const firstText = `The ${subject} ${pick(SAID)}, the ${side === 'a' ? 'second' : 'first'} gardener wrote.${long ? Array.from({ length: 14 }, (_x, i) => `\n\nRow ${i + 1} (${side}): ${`the ${subject} stood dry and the beds beside it were weeded and watered. `.repeat(2)}`).join('') : ''}`
  const firstRead = first && rand() < 0.6
  const note = summary && rand() < 0.3 ? `\n\n**Earlier on this card:** The ${subject} was looked at in the autumn (${side}).` : ''
  // His own mark on the summary box: read on this card, before any merge.
  const summaryRead = summary && rand() < 0.5
  return {
    id, title: `${subject[0]!.toUpperCase()}${subject.slice(1)} ${side === 'a' ? 'again' : 'at night'}`, titled: true, state: 'answered',
    createdAt: ago(base + 600), updatedAt: ago(summaryAt), by: 'task:node', messages,
    ...(summary ? { reply: `The ${subject} ${pick(SAID)}, as the ${side === 'a' ? 'second' : 'first'} card says.${more}${note}`, replyAt: ago(summaryAt) } : {}),
    // The mark of a box he read is the time of the words he read (thread-answer-ack.ts NodeEntriesRead).
    ...(first ? { opener: { text: firstText, at: ago(base + 100), from: 'node', by: 'task:node' } } : {}),
    ...(summaryRead || firstRead ? { entriesRead: { ...(summaryRead ? { description: ago(summaryAt) } : {}), ...(firstRead ? { opener: ago(base + 100) } : {}) } } : {}),
    ...(rand() < 0.3 ? { tasks: [`task-${side}${n}`] } : {}),
  } as unknown as OrgThread
}

/** Every piece of words the node's threads hold: his messages, the answers, the summaries (without the note's head). */
const wordsOf = (f: ThreadsFile): string[] => f.threads.flatMap((t) => [
  ...t.messages.flatMap((m) => [m.text, m.answer?.text ?? '']),
  ...(t.reply ?? '').replace(/\*\*Earlier on this card:\*\* /g, '').split(/\n\s*\n/),
  ...(t.replyEarlier ?? '').split(/\n\s*\n/),
  ...(t.opener?.text ?? '').split(/\n\s*\n/),
]).map((w) => w.replace(/\s+/g, ' ').trim()).filter(Boolean)
const unseenOf = (f: ThreadsFile, id: string): string[] => unseenWordsOf(f.threads.find((t) => t.id === id)!, NOW, sharedAnswers(f.threads)).map((u) => u.id).sort()

beforeEach(async () => {
  closeThreadsDb()
  _resetAuditWritesForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_organize: true } })
  setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT)
})
afterEach(() => {
  setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined)
})
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  _resetAuditWritesForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('generated pairs through Apply and Split back', () => {
  for (const seed of [20261223, 7]) {
    it(`seed ${seed}: every pair Organize merges is split back, both threads as they were, nothing lost and nothing made seen`, async () => {
      const rand = seeded(seed)
      const dir = path.join(WALNUT_HOME, 'org', 'threads')
      await fsp.mkdir(dir, { recursive: true })
      let merged = 0
      let readMoving = 0
      let [olderUnread, longFirst, written] = [0, 0, 0]
      const refusedBack: string[] = []
      for (let n = 1; n <= PAIRS; n++) {
        const node = `node-generated-${seed}-${n}`
        const subject = SUBJECTS[n % SUBJECTS.length]!
        const [a, b] = [made(rand, n, 'a', subject), made(rand, n, 'b', subject)]
        await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: [a, b] }))
        const before = await store.readThreads(node)
        // Organize may refuse the merge itself (its own rules): that pair has nothing to split back.
        try { await applyMerge(node, a.id, b.id, 'human') } catch { continue }
        merged++
        if (!unseenOf(before, a.id).includes('description') && a.reply) readMoving++
        if ([a, b].some((t) => t.reply && t.reply.replace(/\n\n\*\*Earlier[^]*/, '').includes('\n\n') && t.replyAt! < t.messages[0]!.answer!.at && unseenOf(before, t.id).includes('description'))) olderUnread++
        if ([a, b].some((t) => (t.opener?.text.length ?? 0) > 2000)) longFirst++
        const mid = await store.readThreads(node)
        // For some, he writes on the kept thread between the two steps: what happened since stays where it is.
        const since = rand() < 0.35 ? `tm-${n.toString(16).padStart(6, '0')}c0000` : ''
        if (since) {
          await store.writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === b.id ? { ...t, messages: [...t.messages, { id: since, at: new Date().toISOString(), text: `Did the ${subject} hold this week?`, via: 'chat', readsNothing: true }] } as OrgThread : t)) }, out: null }))
          written++
        }
        try { await splitBack(node, b.id, a.id, 'human') } catch (err) { refusedBack.push(`pair ${n}: ${(err as Error).message}`); continue }
        const after = await store.readThreads(node)
        const label = `seed ${seed} pair ${n}`
        expect(after.threads.map((t) => [t.id, !!t.closed, !!t.mergedInto]).sort(), label).toEqual([[a.id, false, false], [b.id, false, false]].sort())
        for (const t of before.threads) {
          const now = after.threads.find((x) => x.id === t.id)!
          expect([now.messages.filter((m) => m.id !== since).map((m) => [m.id, m.text, m.answer?.text]), now.reply, now.replyAt, now.tasks, now.opener?.text], `${label} ${t.id}`).toEqual([t.messages.map((m) => [m.id, m.text, m.answer?.text]), t.reply, t.replyAt, t.tasks, t.opener?.text])
          // What he had not seen is still unseen (the merge moved no mark either: Apply holds it to the same rule).
          for (const u of unseenOf(before, t.id)) expect(unseenOf(after, t.id), `${label} ${t.id} ${u}`).toContain(u)
        }
        // No words gone, from before the merge or from the merged file.
        const have = new Set(wordsOf(after))
        for (const w of wordsOf(before)) expect(have.has(w), `${label}: ${w}`).toBe(true)
        // What the merged box held is there too: whole, or (a first post the box cut at its limit) as the beginning of the whole words.
        for (const w of wordsOf(mid)) expect(have.has(w) || [...have].some((h) => (h.length > w.length || w.endsWith('\u2026')) && h.startsWith(w.replace(/\u2026$/, '').trimEnd())), `${label}: ${w}`).toBe(true)
      }
      expect(refusedBack).toEqual([])
      // The run did merge, and did meet the case the review found: a moving thread whose own summary he had read.
      expect(merged).toBeGreaterThan(PAIRS / 4)
      expect(readMoving).toBeGreaterThan(3)
      // And the cases of round three: an unread summary of several paragraphs older than an answer, a first post longer than a card holds, a write in between.
      expect([olderUnread > 2, longFirst > 2, written > 3], `${olderUnread} ${longFirst} ${written}`).toEqual([true, true, true])
    }, 240_000)
  }
})
