/**
 * Guard: whether he saw or reacted to an answer is judged from when he could first see it, the later
 * of its own time and when it was filed (src/core/org/thread-view.ts seenFrom; review round 1 of
 * Part A, S4).
 *
 * 2026-12-08: a turn end the leader heard late is dated when it ended, for order (its `at`), and
 * filed minutes later (its `filedAt`). A reader that compared his read marks and reactions with the
 * answer's `at` read a message he wrote in the meantime, before the answer existed for him, as a
 * reaction to it: the answer counted as seen and its card left his To review.
 *
 * What it proves:
 *   - each reader below (READERS: every reader of a read mark, a reaction or his message's time
 *     against an answer found in src/ on 2026-12-08) asks seenFrom in its own body: taking it out
 *     of one fails here;
 *   - no line under src/ compares an answer's time with a read mark or a reaction by hand (SCAN),
 *     but the two Acknowledge rules in ALLOWED, so a new reader that does fails here.
 * What it does not prove: a reader whose names the scan does not know (an answer's time held in a
 * variable of another name, compared with a mark of another name). The readers by a value of
 * their own (thread-settle.ts presentAt, threads-model.ts recordReaction) are in READERS for that.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { reactedSince } from '../../../src/core/org/thread-reacted.js'
import { seenFrom } from '../../../src/core/org/thread-view.js'
import { numbered } from '../../helpers/numbered-threads.js'
import { emptyThreads, fileMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { settleVerdict } from '../../../src/core/org/thread-settle.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const files = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
  const rel = `${dir}/${e.name}`
  return e.isDirectory() ? files(rel) : /\.tsx?$/.test(e.name) ? [rel] : []
})
/** Code without its comments, so a mention in a comment proves nothing. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
/** A top-level function's text: from its declaration to the first line that closes it at column 0. */
function body(src: string, fn: string): string {
  const start = src.search(new RegExp(`^(?:export )?(?:async )?function ${fn}\\b`, 'm'))
  if (start < 0) return ''
  const end = src.indexOf('\n}', start)
  return src.slice(start, end < 0 ? undefined : end)
}

/** Every reader of his seeing or reacting against an answer's time. */
const READERS: Array<{ file: string; fn: string }> = [
  { file: 'src/core/org/thread-reacted.ts', fn: 'hadOn' },
  { file: 'src/core/org/thread-view.ts', fn: 'exchangesOfNow' },
  { file: 'src/core/org/thread-view.ts', fn: 'supersededBySummary' },
  { file: 'src/core/org/threads-model.ts', fn: 'recordReaction' },
  { file: 'src/core/org/threads-model.ts', fn: 'knownAsReceipts' },
  { file: 'src/core/org/threads-model.ts', fn: 'updateThread' },
  { file: 'src/core/org/thread-answer-ack.ts', fn: 'legacyReadMarks' },
  { file: 'src/core/org/thread-settle.ts', fn: 'settleVerdict' },
]

/** A read mark or a reaction of his. */
const MARK = String.raw`(?:readAt|reactedAt|lastReactionAt|known[!?]?\.at|ackedAt|hisAt|hisLastAt|reaction)\b`
/** An answer's (or a first post's) own time. */
const WORD = String.raw`(?:\banswer[!?]?\.at|\b[aox]\.at|\bword\.at)\b`
const OP = String.raw`(?:<=|>=|<(?!=)|>(?!=))`
const SPAN = String.raw`[^;&|?:,()]*?`
const SCAN = [new RegExp(MARK + SPAN + OP + SPAN + WORD), new RegExp(WORD + SPAN + OP + SPAN + MARK)]
/** Comparisons by an answer's own time on purpose, and why. */
const ALLOWED: Array<{ file: string; has: string; why: string }> = [
  { file: 'src/core/org/thread-view.ts', has: 't.ackedAt >= answer.at', why: 'his Acknowledge covers every answer given before it, one attached from the chat later too (2026-11-24, the threads inspection, item 10)' },
  { file: 'src/core/org/thread-view.ts', has: 't.ackedAt >= o.at', why: 'the same Acknowledge rule for the thread\'s first post' },
]

describe('seen and reacted are judged from when he could first see the answer', () => {
  it('a message sent after an answer ended and before its card had it is no reaction to it', () => {
    const answer = { at: '2026-12-08T01:35:00.000Z', filedAt: '2026-12-08T01:47:00.000Z', text: 'The beds take loam.' }
    expect(seenFrom(answer)).toBe(answer.filedAt)
    const wrote = (at: string) => reactedSince({ messages: [{ id: 'tm-cccc01', at, text: 'And lime?', via: 'follow-up' }] }, answer)
    expect(wrote('2026-12-08T01:40:00.000Z')).toBeUndefined()
    // His word after it was filed reads it.
    expect(wrote('2026-12-08T01:49:00.000Z')).toBe('2026-12-08T01:49:00.000Z')
    // An answer filed when it was given: its own time.
    expect(seenFrom({ at: answer.at })).toBe(answer.at)
    expect(seenFrom({ at: answer.at, filedAt: '2026-12-08T01:30:00.000Z' })).toBe(answer.at)
  })

  it('the failing case in the settled rule: a late answer is not seen by his thanks on the card written before it was filed', () => {
    const T0 = Date.parse('2026-12-08T01:30:00.000Z')
    const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
    const SID = 'sess-garden-late'
    // His question at 01:30; the turn that answered it ended at 01:35; he writes "ok thanks" on that card at 01:40.
    const one = fileMessage(emptyThreads('garden-lead'), { text: 'How long does compost take?', via: 'chat', sid: SID, at: at(0), newThreadId: 'th-cccc01' })
    const answered = (filedAt?: string): ThreadsFile => {
      const t: OrgThread = { ...one.thread, state: 'answered', reply: 'About three months.', replyAt: at(5), lineReplyAt: at(5), reply_by: 'task:garden-lead',
        messages: [{ ...one.thread.messages[0]!, answer: { text: 'About three months in warm weather.', at: at(5), sid: SID, ...(filedAt ? { filedAt } : {}) } },
        ] }
      const filed = fileMessage({ ...one.file, threads: [t] }, { threadId: t.id, messageId: 'tm-cccc03', at: at(10), text: 'ok thanks', via: 'follow-up', sid: SID }).thread
      // His thanks as an older release stored it, his act on the answer that kept the card answered: read by its mark still.
      const thanked = { ...filed, state: 'answered' as const, messages: filed.messages.map((m) => (m.id === 'tm-cccc03' ? { ...m, act: true as const } : m)) }
      // Each message marked read: when he could first see the answer is what is asked here.
      return numbered({ ...one.file, threads: [thanked] }, at(18), { [t.id]: at(18) })
    }
    const verdict = (f: ThreadsFile) => settleVerdict(f.threads[0]!, f, { now: T0 + 3 * 3_600_000 })
    // Heard live (filed when it ended): his 01:40 message comes after it, so he saw it.
    expect(verdict(answered())).toEqual({ closes: true, seenAt: at(10) })
    // Heard late, filed at 01:47: his 01:40 message came before he could see it.
    expect(verdict(answered(at(17)))).toEqual({ closes: false, why: 'not_seen_on_card' })
  })

  it.each(READERS)('$file $fn asks seenFrom', ({ file, fn }) => {
    const b = code(body(read(file), fn))
    expect(b, `${fn} not found in ${file}`).not.toBe('')
    expect(b).toMatch(/\bseenFrom\(/)
  })

  it('no line under src/ compares an answer\'s own time with a read mark or a reaction, but the Acknowledge rules', () => {
    const hits: string[] = []
    for (const f of [...files('src'), ...files('web/src')]) {
      code(read(f)).split('\n').forEach((line, i) => {
        if (!SCAN.some((r) => r.test(line))) return
        if (ALLOWED.some((a) => a.file === f && line.includes(a.has))) return
        hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 160)}`)
      })
    }
    expect(hits, 'compare through seenFrom (src/core/org/thread-view.ts), or say why not in ALLOWED').toEqual([])
  })

  it('no read mark is written from an answer\'s own time: a mark a reader compares through seenFrom is set through it too', () => {
    // 2026-12-08: an Acknowledge of holding words marked them read as of their `at`, which a late filing put before `filedAt`, so they stayed unread.
    const WRITES = /\breadAt:[^,}]*\b(?:answer[!?]?|[ax])\.at\b(?!\w)/
    const hits: string[] = []
    for (const f of [...files('src'), ...files('web/src')]) {
      code(read(f)).split('\n').forEach((line, i) => { if (WRITES.test(line)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 160)}`) })
    }
    expect(hits).toEqual([])
    for (const line of ['{ ...m, readAt: t.known!.at ?? m.answer.at }', 'const x = { readAt: x.answer.at }']) expect(WRITES.test(line), line).toBe(true)
  })

  it('the scan finds a reader that compares by hand (it would have found each one fixed on 2026-12-08)', () => {
    for (const line of ['if (t.reactedAt && t.reactedAt >= answer.at) return null;', 'return !t.messages.some((m) => !!m.readAt && m.readAt >= a.at);', 'if (hisLastAt > a.at) return false;', '(!t.known!.at || m.answer.at <= t.known!.at)']) {
      expect(SCAN.some((r) => r.test(line)), line).toBe(true)
    }
    // His messages against each other are no answer's time.
    expect(SCAN.some((r) => r.test('t.messages.some((m) => m.at > hisAt)'))).toBe(false)
  })

  it('every allowed comparison is still there', () => {
    for (const a of ALLOWED) expect(code(read(a.file))).toContain(a.has)
  })
})
