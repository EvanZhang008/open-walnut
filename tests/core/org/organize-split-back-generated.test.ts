/**
 * Organize's Split back on generated pairs (review round 2, B1: a fuzz of guarded merges ended in a
 * 409 for more than a third of them, every one a merged thread whose own words he had read).
 *
 * Many pairs of threads, each made from a seed: a summary or none, read by his own mark or not, with
 * or without an earlier note, one or two messages of his, each answer read or not, tasks or none. Each
 * pair goes through the guarded path: Apply (which Organize may refuse: that pair is skipped), then
 * Split back. Then, for every merged pair:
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
import { applyMerge, splitBack } from '../../../src/core/org/organize/merge.action.js'

const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.now()
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const PAIRS = 90

/** A small generator with a seed (mulberry32): the same pairs on every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

const SUBJECTS = ['greenhouse heater', 'rain barrel', 'compost bin', 'tool shed lock', 'pond pump', 'apple press']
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
  const summaryAt = base - count * 20
  const note = summary && rand() < 0.3 ? `\n\n**Earlier on this card:** The ${subject} was looked at in the autumn (${side}).` : ''
  // His own mark on the summary box: read on this card, before any merge.
  const summaryRead = summary && rand() < 0.5
  return {
    id, title: `${subject[0]!.toUpperCase()}${subject.slice(1)} ${side === 'a' ? 'again' : 'at night'}`, titled: true, state: 'answered',
    createdAt: ago(base + 600), updatedAt: ago(summaryAt), by: 'task:node', messages,
    ...(summary ? { reply: `The ${subject} ${pick(SAID)}, as the ${side === 'a' ? 'second' : 'first'} card says.${note}`, replyAt: ago(summaryAt) } : {}),
    // The mark of a box he read is the time of the words he read (thread-answer-ack.ts NodeEntriesRead).
    ...(summaryRead ? { entriesRead: { description: ago(summaryAt) } } : {}),
    ...(rand() < 0.3 ? { tasks: [`task-${side}${n}`] } : {}),
  } as unknown as OrgThread
}

/** Every piece of words the node's threads hold: his messages, the answers, the summaries (without the note's head). */
const wordsOf = (f: ThreadsFile): string[] => f.threads.flatMap((t) => [
  ...t.messages.flatMap((m) => [m.text, m.answer?.text ?? '']),
  ...(t.reply ?? '').replace(/\*\*Earlier on this card:\*\* /g, '').split(/\n\s*\n/),
  ...(t.replyEarlier ?? '').split(/\n\s*\n/),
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
        const mid = await store.readThreads(node)
        try { await splitBack(node, b.id, a.id, 'human') } catch (err) { refusedBack.push(`pair ${n}: ${(err as Error).message}`); continue }
        const after = await store.readThreads(node)
        const label = `seed ${seed} pair ${n}`
        expect(after.threads.map((t) => [t.id, !!t.closed, !!t.mergedInto]).sort(), label).toEqual([[a.id, false, false], [b.id, false, false]].sort())
        for (const t of before.threads) {
          const now = after.threads.find((x) => x.id === t.id)!
          expect([now.messages.map((m) => [m.id, m.text, m.answer?.text]), now.reply, now.replyAt, now.tasks], `${label} ${t.id}`).toEqual([t.messages.map((m) => [m.id, m.text, m.answer?.text]), t.reply, t.replyAt, t.tasks])
          // What he had not seen is still unseen (the merge moved no mark either: Apply holds it to the same rule).
          for (const u of unseenOf(before, t.id)) expect(unseenOf(after, t.id), `${label} ${t.id} ${u}`).toContain(u)
        }
        // No words gone, from before the merge or from the merged file.
        const have = new Set(wordsOf(after))
        for (const w of [...wordsOf(before), ...wordsOf(mid)]) expect(have.has(w), `${label}: ${w}`).toBe(true)
      }
      expect(refusedBack).toEqual([])
      // The run did merge, and did meet the case the review found: a moving thread whose own summary he had read.
      expect(merged).toBeGreaterThan(PAIRS / 4)
      expect(readMoving).toBeGreaterThan(3)
    }, 240_000)
  }
})
