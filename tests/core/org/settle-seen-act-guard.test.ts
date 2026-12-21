/**
 * Guard (review r31 r1, B1 and m4; threads_settle_seen_own): his act on an answered card (a thanks or a
 * receipt) is decided ONCE, when his message is filed (threads-model.ts fileMessage, actOnAnswered), and
 * kept as the message's `act` mark. Every reader of the act reads that mark (actMarked), never his words:
 *   - every function in src/ that reads the act (calls actMarked, or actsOnly over it) is listed in
 *     READERS: a new reader fails until it is listed;
 *   - no listed reader reads his words (a plain-reaction or thanks reading of the text); the one
 *     reader that also keeps an older text rule for other messages (the requests layer's reactionOf)
 *     reads the mark first;
 *   - the thanks reading of his words (readsAsThanks) is called only where the act is decided;
 *   - every door that files his message as a reaction keeping the card's state (a thread built from
 *     recordReaction with his message appended), found by what it writes, is listed in DOORS: the act's
 *     door appends the marked message; a new such door fails until it is listed;
 *   - no code reads the stored mark (`.act`) but actMarked and the stored file's normalizer (review r31
 *     r2, m5: a direct read also skips the switch); the files whose `.act` is another object's are listed;
 *   - by behaviour: a thanks filed on an answered card through every via and every way of filing it
 *     that leaves it his newest word on the card still answered carries the act mark (switch on), and
 *     with the switch off every door files it as before (no mark, the act's door makes the card working).
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, normalizeThreads, SAME_CONVERSATION_MS, type OrgThread } from '../../../src/core/org/threads-model.js'
import { OPEN_WORD_MS, setSettleSeenOwn, settleVerdict } from '../../../src/core/org/thread-settle.js'
import { heldWhy } from '../../../src/core/org/thread-ended.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')

function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...sources(rel)) } else if (/\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(rel)
  }
  return out
}
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** Code only: comment lines out. */
const code = (text: string): string => text.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
/** Top-level functions (a declaration, or a const bound to an arrow), each to the next. */
const START = /^(?:export )?(?:(?:async )?function\*? (\w+)|(?:const|let) (\w+)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|\w+\s*=>))/
const functions = (text: string): Array<{ name: string; body: string }> =>
  text.split(/\n(?=(?:export )?(?:async )?function|(?:export )?(?:const|let) \w+)/).map((body) => {
    const m = START.exec(body)
    return { name: m?.[1] ?? m?.[2] ?? '?', body }
  })

/** Every function that reads his act, and what it decides by it. */
const READERS: Record<string, string> = {
  'src/core/org/thread-settle.ts actsOnly': 'an exchange of his act alone (rule 3, a working line, the summary of the act turn)',
  'src/core/org/thread-settle.ts actAwaitsReply': 'his act with no reply yet holds the card out of every settle pass',
  'src/core/org/thread-settle.ts actAnswered': 'the reply under his act holds nothing new for him (rule 3)',
  'src/core/org/thread-settle.ts standsAfterAct': 'a working or waiting line for his act moves nothing',
  'src/core/org/thread-settle.ts reactedOnItsCard': 'a done line for his act closes the card',
  'src/core/org/thread-settle.ts settleVerdict': 'the summary written in the act turn by a line that adds nothing new',
  'src/core/org/thread-settle.ts waitsOnHim': 'holding words under his act owe him nothing',
  'src/core/org/thread-settle-run.ts touchedSince': 'a card whose act was replied to settles at that turn end',
  'src/core/org/thread-settle-run.ts actsWaitedOut': 'a card holding only his act with no reply, an hour on, settles on the recheck pass',
  'src/core/org/reply-part-answers.ts actsOn': 'the words under his act hold nothing for him (forAct, no holding words)',
  'src/core/org/thread-requests-write.ts reactionOf': 'his act is a reaction, never a numbered request',
  'src/core/org/act-reply-read.ts actWholeReply': 'a whole reply under his act is read by the Done check, and settles as no result',
  'src/core/org/thread-ended.ts hisWordOpen': 'his act is no word of his left open (the sweeps and the settled rule hold no card for it)',
  'src/core/org/thread-answer-facts.ts asksAnswer': 'his act asks no answer: the card face never draws it as a question with no answer yet',
}
/** Readings of his words that are no reading of the act. */
const TEXT_READS = /\b(readsAsPlainReaction|readsAsThanks|isPlainReaction|readsAsReaction)\(/
/** The readers that keep an older text rule for messages with no mark (read after the mark). */
const MARK_FIRST: Record<string, RegExp> = {
  'src/core/org/thread-requests-write.ts reactionOf': /\{\s*if \(actMarked\(m\)\) return 'reaction';/,
  'src/core/org/thread-ended.ts hisWordOpen': /!actMarked\(m\) && !isPlainReaction\(m\.text\)/,
  'src/core/org/thread-answer-facts.ts asksAnswer': /m\.via !== 'letter' && !actMarked\(m\) && !\(m\.text !== undefined && readsAsPlainReaction\(m\.text\)\)/,
}

/** Each door that files his message as a reaction keeping the card's state, by the message it appends. */
const DOORS: Record<string, string> = {
  'messages: [...target.messages, filed]': 'the chat\'s bare reaction joined to the newest answer (joined: reaction): his act when a thanks (QA r33)',
  'messages: [...named.messages, acted]': 'his act on an answered card: the message with its act mark',
}

afterEach(() => setSettleSeenOwn(false))

describe('his act is read by its mark, decided once when filed', () => {
  it('every reader of the act is listed and reads the mark, never his words', () => {
    const found: string[] = []
    for (const rel of sources('src')) {
      const text = code(read(rel))
      if (!/\b(actMarked|actsOnly)\b/.test(text)) continue
      for (const f of functions(text)) {
        if (f.name === 'actMarked' || f.name === '?') continue
        if (!/\b(actMarked|actsOnly)\(|\.every\(actMarked\)/.test(f.body)) continue
        found.push(READERS[`${rel} ${f.name}`] ? `${rel} ${f.name}` : `${rel} ${f.name} (not listed)`)
      }
    }
    expect(found.sort()).toEqual(Object.keys(READERS).sort())
    for (const key of Object.keys(READERS)) {
      const [rel, name] = key.split(' ')
      const body = functions(code(read(rel!))).find((f) => f.name === name)!.body
      if (MARK_FIRST[key]) expect(body, key).toMatch(MARK_FIRST[key]!)
      else expect(body, key).not.toMatch(TEXT_READS)
    }
  })

  it('the thanks reading of his words is called only where the act is decided', () => {
    const calls: string[] = []
    for (const rel of sources('src')) {
      const text = code(read(rel))
      for (const f of functions(text)) if (/\breadsAsThanks\(/.test(f.body) && !/^export function readsAsThanks/.test(f.body.trimStart())) calls.push(`${rel} ${f.name}`)
    }
    expect(calls).toEqual(['src/core/org/threads-model.ts actOnAnswered'])
    // The act's own ask check is the settled rule's one (thread-settle.ts cardAsksHim), never a copy.
    const decide = functions(code(read('src/core/org/threads-model.ts'))).find((f) => f.name === 'actOnAnswered')!.body
    expect(decide).toMatch(/return !cardAsksHim\(t\);/)
    expect(code(read('src/core/org/thread-settle.ts'))).toMatch(/if \(cardAsksHim\(t\)\) return stay\('asks'\);/)
  })

  it('every door that files his message as a reaction is listed, found by what it writes', () => {
    const found: string[] = []
    const mark: string[] = []
    for (const rel of sources('src')) {
      const text = code(read(rel))
      for (const line of text.split('\n')) {
        const m = /\.\.\.recordReaction\([^)]*\),\s*(messages: \[[^\]]*\])/.exec(line)
        if (m) found.push(m[1]!)
        if (/\bact: true\b/.test(line)) mark.push(rel)
      }
    }
    expect(found.sort()).toEqual(Object.keys(DOORS).sort())
    // The mark is written in one place: the act's door (fileMessage).
    expect([...new Set(mark)]).toEqual(['src/core/org/threads-model.ts'])
    expect(code(read('src/core/org/threads-model.ts'))).toMatch(/if \(target === named && actOnAnswered\(named, message, reopened \|\| \(inBox && !boxReads\)\)\) \{\n\s*const acted: ThreadMessage = \{ \.\.\.message, act: true \};/)
  })

  it('the act door writes the mark, it survives a read of the stored file, and the switch off writes none', () => {
    const answered = () => {
      const one = fileMessage(emptyThreads('orchard-lead'), { text: 'When should the plums be thinned?', via: 'chat', sid: 's1', at: '2026-12-13T08:00:00.000Z', newThreadId: 'th-0101a0b1' })
      const t: OrgThread = { ...one.thread, state: 'answered', messages: [{ ...one.thread.messages[0]!, answer: { text: 'In early June.', at: '2026-12-13T08:01:00.000Z', sid: 's1' } }] }
      return { ...one.file, threads: [t] }
    }
    const thanks = (f: ReturnType<typeof answered>) => fileMessage(f, { text: 'thanks', via: 'follow-up', sid: 's1', at: '2026-12-13T08:10:00.000Z', threadId: 'th-0101a0b1' })
    setSettleSeenOwn(true)
    const r = thanks(answered())
    expect(r.message.act).toBe(true)
    const back = normalizeThreads(JSON.parse(JSON.stringify(r.file)), 'orchard-lead')
    expect(back.threads[0]!.messages[1]!.act).toBe(true)
    setSettleSeenOwn(false)
    expect(thanks(answered()).message.act).toBeUndefined()
  })

  it('no code reads the stored act mark but actMarked and the normalizer', () => {
    // Files whose `.act` is another object's field, never a message of his.
    const OTHER: Record<string, string> = {
      'src/core/sessions/held-notices-sweep.ts': 'a held notice verdict',
      'src/core/leader/switch/standby-page.ts': 'a key of the standby page',
      'web/src/components/sessions/SessionChatHistory.tsx': 'a hold step',
      'web/src/components/org/hold-order.ts': 'a hold step',
      'web/src/components/org/ThreadOrganizeRun.tsx': 'what the continue key of an Organize run does (resume or refresh)',
      'web/src/popout/PopoutExtPanel.tsx': 'a home preset',
      'web/src/popout/ExtHome.tsx': 'a home choice or preset (may act on the page)',
      'web/src/popout/ext-home-model.ts': 'a started ask (may act on the page)',
      'web/src/popout/ext-panel-model.ts': 'an inbound ask (may act on the page)',
    }
    const MAY = ['src/core/org/thread-answer-facts.ts actMarked', 'src/core/org/threads-model.ts normalizeMessage']
    const reads: string[] = []
    for (const rel of [...sources('src'), ...sources('web/src')]) {
      if (OTHER[rel]) continue
      for (const f of functions(code(read(rel)))) if (/(?:\?\.|\.)act\b(?!\s*\()/.test(f.body)) reads.push(`${rel} ${f.name}`)
    }
    expect(reads.sort()).toEqual(MAY)
  })

  // QA r33: on the Threads screen every answered card's field is a box (threads_card_boxes, threads_box_input),
  // so a thanks there is filed with the box it names: a kept box that reads its entries makes it his act.
  it('by behaviour: a thanks in the kept box of the answer is his act; a box that reads nothing is not', () => {
    const T0 = Date.parse('2026-12-13T08:00:00.000Z')
    const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
    const one = fileMessage(emptyThreads('orchard-lead'), { text: 'When should the plums be thinned?', via: 'chat', sid: 's1', at: at(0), newThreadId: 'th-0101a0b1' })
    const q = one.thread.messages[0]!
    const t: OrgThread = { ...one.thread, state: 'answered', replyAt: at(1), messages: [{ ...q, answer: { text: 'In early June.', at: at(1), sid: 's1' } }] }
    const file = { ...one.file, threads: [t] }
    const thanks = (extra: Record<string, unknown>, text = '\u597d\u7684\uff0c\u77e5\u9053\u4e86\uff0c\u8c22\u8c22\u3002') =>
      fileMessage(file, { text, via: 'follow-up', sid: 's1', at: at(10), threadId: 'th-0101a0b1', ...extra } as Parameters<typeof fileMessage>[1])
    setSettleSeenOwn(true)
    const kept = thanks({ re: q.id, reAt: at(1) })
    expect(kept.message.act).toBe(true)
    expect(kept.message.re).toBe(q.id)
    expect(kept.thread.state).toBe('answered')
    expect(kept.thread.known?.through).toBe(q.id)
    // Not live from the card (no Acknowledge time): the box reads nothing, so his words are no act, as before.
    expect(thanks({ re: q.id }).message.act).toBeUndefined()
    // A consent word in the box stays a request.
    const consent = thanks({ re: q.id, reAt: at(1) }, 'yes, thanks')
    expect(consent.message.act).toBeUndefined()
    expect(consent.thread.state).toBe('working')
    setSettleSeenOwn(false)
    const off = thanks({ re: q.id, reAt: at(1) })
    expect(off.message.act).toBeUndefined()
    expect(off.thread.state).toBe('working')
  })

  // QA r33, the chat's own composer: the older join rule (thread-question.ts isPlainReaction) takes two words at most, so
  // QA's three phrases opened a card of their own, a new request, no act (no message joins by timing any more).
  it('by behaviour: QA\'s words in the composer join the newest answer as his act, within the join window and past it', () => {
    const T0 = Date.parse('2026-12-13T08:00:00.000Z')
    const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
    const one = fileMessage(emptyThreads('orchard-lead'), { text: 'How far apart should the beans go?', via: 'chat', sid: 's1', at: at(0), newThreadId: 'th-0101a0b1' })
    const t: OrgThread = { ...one.thread, state: 'answered', replyAt: at(1), messages: [{ ...one.thread.messages[0]!, answer: { text: 'Fifteen centimetres in the row.', at: at(1), sid: 's1' } }] }
    const file = { ...one.file, threads: [t] }
    const ack = (min: number) => fileMessage(file, { text: '\u597d\u7684\uff0c\u77e5\u9053\u4e86\uff0c\u8c22\u8c22\u3002', via: 'chat', sid: 's1', at: at(min), joinRecent: SAME_CONVERSATION_MS, newThreadId: 'th-0202a0b2' })
    setSettleSeenOwn(true)
    for (const min of [2, 10]) {
      const r = ack(min)
      expect(r.thread.id, `${min} min`).toBe('th-0101a0b1')
      expect(r.joined, `${min} min`).toBe('reaction')
      expect(r.message.act, `${min} min`).toBe(true)
      expect(r.thread.state, `${min} min`).toBe('answered')
    }
    setSettleSeenOwn(false)
    for (const min of [2, 10]) {
      const r = ack(min)
      expect(r.joined, `${min} min`).toBeUndefined()
      expect(r.message.act, `${min} min`).toBeUndefined()
      expect(r.thread.id, `${min} min`).not.toBe('th-0101a0b1')
    }
  })

  it('by behaviour: a thanks his newest word on an answered card carries the act mark through every via and door', () => {
    const T0 = Date.parse('2026-12-13T08:00:00.000Z')
    const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
    const answered = () => {
      const one = fileMessage(emptyThreads('orchard-lead'), { text: 'When should the plums be thinned?', via: 'chat', sid: 's1', at: at(0), newThreadId: 'th-0101a0b1' })
      const t: OrgThread = { ...one.thread, state: 'answered', replyAt: at(1), messages: [{ ...one.thread.messages[0]!, answer: { text: 'In early June.', at: at(1), sid: 's1' } }] }
      return { ...one.file, threads: [t] }
    }
    const VIAS = ['chat', 'follow-up', 'letter', 'import', 'split'] as const
    const WAYS: Record<string, Record<string, unknown>> = {
      live: { threadId: 'th-0101a0b1' },
      notLive: { threadId: 'th-0101a0b1', notLive: true },
      late: { threadId: 'th-0101a0b1', filedLate: { nodeTurnEnd: at(12) } },
      box: { threadId: 'th-0101a0b1', re: 'th-0101a0b1' },
      joined: { joinRecent: 60 * 60_000 },
    }
    // Doors that leave his thanks his newest word on the card, still answered, with no act, and why.
    const NO_ACT: Record<string, string> = {
      'follow-up box': 'typed in a box that names nothing of the card (a stale id): it reads nothing, so it is no act (QA r33: a kept box is)',
      'letter live': 'a letter is never his act (actOnAnswered)', 'letter notLive': 'a letter is never his act',
      'letter late': 'a letter is never his act', 'letter box': 'a letter is never his act',
    }
    const acted: string[] = []
    const off = new Map<string, { state: string; act: unknown }>()
    for (const on of [false, true]) {
      setSettleSeenOwn(on)
      for (const via of VIAS) for (const [way, extra] of Object.entries(WAYS)) {
        const key = `${via} ${way}`
        const r = fileMessage(answered(), { text: 'thanks', via, sid: 's1', at: at(10), ...extra } as Parameters<typeof fileMessage>[1])
        if (!on) { expect(r.message.act, key).toBeUndefined(); off.set(key, { state: r.thread.state, act: r.message.act }); continue }
        const newest = r.thread.id === 'th-0101a0b1' && r.thread.state === 'answered' && r.thread.messages.at(-1)?.id === r.message.id
        if (r.message.act) { acted.push(key); expect(r.thread.state, key).toBe('answered') } else if (newest) expect(NO_ACT[key], `${key}: his thanks kept the card answered with no act mark`).toBeDefined()
        else expect(r.thread.state, key).toBe(off.get(key)!.state)
      }
    }
    // The act's own door, his thanks typed on the card, is among them; with the switch off it made the card working, as before.
    expect(acted).toContain('follow-up live')
    // The chat's own composer: his thanks joined to the newest answer is his act too (QA r33).
    expect(acted).toContain('chat joined')
    expect(off.get('follow-up live')!.state).toBe('working')
  })
  // Review r33 r1, M1: the sweeps' and the settled rule's "word of his left open" (thread-ended.ts hisWordOpen)
  // used the older two-word rule, so his act in three phrases held the card as `word` for ever.
  it('by behaviour: his act in every form is no word left open, through the box, the card and the chat', () => {
    const T0 = Date.parse('2026-12-13T08:00:00.000Z')
    const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
    const one = fileMessage(emptyThreads('orchard-lead'), { text: 'When should the plums be thinned?', via: 'chat', sid: 's1', at: at(0), newThreadId: 'th-0101a0b1' })
    const q = one.thread.messages[0]!
    const t: OrgThread = { ...one.thread, state: 'answered', replyAt: at(1), messages: [{ ...q, answer: { text: 'In early June.', at: at(1), sid: 's1' } }] }
    const file = { ...one.file, threads: [t] }
    const DOORS_BY: Record<string, Record<string, unknown>> = {
      box: { threadId: 'th-0101a0b1', re: q.id, reAt: at(1), via: 'follow-up' },
      card: { threadId: 'th-0101a0b1', via: 'follow-up' },
      chat: { via: 'chat', joinRecent: SAME_CONVERSATION_MS, newThreadId: 'th-0202a0b2' },
    }
    const after = T0 + 10 * 60_000 + OPEN_WORD_MS + 60_000
    setSettleSeenOwn(true)
    for (const text of ['\u597d\u7684\uff0c\u77e5\u9053\u4e86\uff0c\u8c22\u8c22\u3002', 'ok, understood, thanks.', '\u8c22\u8c22\u3002', 'thanks']) {
      for (const [door, extra] of Object.entries(DOORS_BY)) {
        const r = fileMessage(file, { text, sid: 's1', at: at(10), ...extra } as Parameters<typeof fileMessage>[1])
        const key = `${door} ${text}`
        expect(r.message.act, key).toBe(true)
        expect(heldWhy(r.thread, after), key).toBeNull()
        expect(settleVerdict(r.thread, r.file, { now: after, replyIsCard: true }), key).toMatchObject({ closes: true })
      }
    }
  })

  // Review r33 r1, M2: the chat's join right after his last word took a card waiting on his decision (needs,
  // options) as his reaction: the decision stayed on Needs you. Only an answered card takes his act so.
  it('by behaviour: a word in the composer on a card waiting on his decision is no act, the switch on or off', () => {
    const T0 = Date.parse('2026-12-13T08:00:00.000Z')
    const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
    const one = fileMessage(emptyThreads('orchard-lead'), { text: 'When should the plums be thinned?', via: 'chat', sid: 's1', at: at(0), newThreadId: 'th-0101a0b1' })
    const q = one.thread.messages[0]!
    const forState = (state: 'needs' | 'working') => {
      const d: OrgThread = { ...one.thread, state, replyAt: at(1), ...(state === 'needs' ? { options: ['thin', 'leave'] } : {}),
        messages: [{ ...q, answer: { text: 'Shall I thin them to one per 10 cm, or leave them?', at: at(1), sid: 's1' } }] } as OrgThread
      return { ...one.file, threads: [d] }
    }
    for (const state of ['needs', 'working'] as const) {
      for (const text of ['\u597d\u7684', 'thanks', '\u597d\u7684\uff0c\u77e5\u9053\u4e86\uff0c\u8c22\u8c22\u3002']) {
        const run = (on: boolean) => {
          setSettleSeenOwn(on)
          return fileMessage(forState(state), { text, via: 'chat', sid: 's1', at: at(2), joinRecent: SAME_CONVERSATION_MS, newThreadId: 'th-0202a0b2' })
        }
        const off = run(false)
        const on = run(true)
        const key = `${state} ${text}`
        expect(on.message.act, key).toBeUndefined()
        expect({ joined: on.joined, state: on.thread.state, options: on.thread.options, created: on.created }, key)
          .toEqual({ joined: off.joined, state: off.thread.state, options: off.thread.options, created: off.created })
      }
    }
    // His bare "ok" in the composer never hangs on a card waiting on his decision as his reaction (review
    // 2026-12-20 B8: it hung there while the card stayed on Needs you): it goes the older way, his own
    // message for the agent to file, and the card still waits on him, untouched.
    setSettleSeenOwn(true)
    const r = fileMessage(forState('needs'), { text: '\u597d\u7684', via: 'chat', sid: 's1', at: at(2), joinRecent: SAME_CONVERSATION_MS, newThreadId: 'th-0202a0b2' })
    expect(r.joined).toBeUndefined()
    expect(r.created).toBe(true)
    expect(r.thread.id).toBe('th-0202a0b2')
    const card = r.file.threads.find((t) => t.id === 'th-0101a0b1')!
    expect(card.state).toBe('needs')
    expect(card.messages).toHaveLength(1)
    expect(r.message.act).toBeUndefined()
  })

  // Review r33 r1, M3: a thanks in the last unread box of a card that still owes him a question kept it answered,
  // where his Acknowledge of that box moves it on (thread-answer-ack.ts ackOwedState).
  it('by behaviour: his act in the last unread box of a card still owing him a question takes his Acknowledge\'s state', () => {
    const T0 = Date.parse('2026-12-13T08:00:00.000Z')
    const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
    setSettleSeenOwn(true)
    let r = fileMessage(emptyThreads('orchard-lead'), { text: 'When should the plums be thinned?', via: 'chat', sid: 's1', at: at(0), newThreadId: 'th-0101a0b1' })
    const q1 = r.thread.messages[0]!
    let t: OrgThread = { ...r.thread, state: 'answered', replyAt: at(1), messages: [{ ...q1, answer: { text: 'In early June.', at: at(1), sid: 's1' } }] }
    r = fileMessage({ ...r.file, threads: [t] }, { text: 'And the pears?', via: 'follow-up', sid: 's1', at: at(2), threadId: t.id })
    const q2 = r.thread.messages.at(-1)!
    t = { ...r.thread, state: 'answered', messages: [...r.thread.messages.slice(0, -1), { ...q2, answer: { text: 'Pears in late June.', at: at(3), sid: 's1' } }] }
    // His new question typed in box 1: box 2 is still unread, so the card stays answered.
    const asked = fileMessage({ ...r.file, threads: [t] }, { text: 'How many per branch?', via: 'follow-up', sid: 's1', at: at(4), threadId: t.id, re: q1.id, reAt: at(1) })
    expect(asked.thread.state).toBe('answered')
    const thanks = (on: boolean) => {
      setSettleSeenOwn(on)
      return fileMessage(asked.file, { text: 'thanks', via: 'follow-up', sid: 's1', at: at(5), threadId: t.id, re: q2.id, reAt: at(3) })
    }
    const on = thanks(true)
    expect(on.message.act).toBe(true)
    expect(on.thread.state).toBe('working')
    expect(thanks(false).thread.state).toBe('working')
    // No question owed him and box 1 still unread: his act in box 2 keeps the card answered.
    setSettleSeenOwn(true)
    const none = fileMessage({ ...r.file, threads: [t] }, { text: 'thanks', via: 'follow-up', sid: 's1', at: at(5), threadId: t.id, re: q2.id, reAt: at(3) })
    expect(none.message.act).toBe(true)
    expect(none.thread.state).toBe('answered')
  })
  // Review r33 r1 follow-up: the card face (thread-view.ts cardView, its asks: the boxes drawn "No answer yet") read
  // his words by the plain-reaction list, which lacks "understood" and "makes sense": his act was drawn as a question.
  it('by behaviour: his act is never drawn on the card face as a question with no answer yet, whatever its words', () => {
    const T0 = Date.parse('2026-12-13T08:00:00.000Z')
    const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
    const one = fileMessage(emptyThreads('orchard-lead'), { text: 'When should the plums be thinned?', via: 'chat', sid: 's1', at: at(0), newThreadId: 'th-0101a0b1' })
    const q = one.thread.messages[0]!
    const t: OrgThread = { ...one.thread, state: 'answered', replyAt: at(1), messages: [{ ...q, answer: { text: 'In early June.', at: at(1), sid: 's1' } }] }
    const file = { ...one.file, threads: [t] }
    setReplyIsCard(true)
    try {
      for (const text of ['ok, understood, thanks.', 'makes sense', 'Roger, thanks.', '\u597d\u7684\uff0c\u77e5\u9053\u4e86\uff0c\u8c22\u8c22\u3002', 'thanks']) {
        for (const [door, extra] of Object.entries({ box: { re: q.id, reAt: at(1) }, card: {} })) {
          setSettleSeenOwn(true)
          const r = fileMessage(file, { text, via: 'follow-up', sid: 's1', at: at(10), threadId: t.id, ...extra } as Parameters<typeof fileMessage>[1])
          const key = `${door} ${text}`
          expect(r.message.act, key).toBe(true)
          expect(cardView(r.thread, new Set(), { reply: true }).asks ?? [], key).toEqual([])
          // The switch off: the mark is read by no one, the card face as before it.
          setSettleSeenOwn(false)
          const before = cardView({ ...r.thread, messages: r.thread.messages.map(({ act: _a, ...m }) => m) }, new Set(), { reply: true }).asks ?? []
          expect((cardView(r.thread, new Set(), { reply: true }).asks ?? []).length, key).toBe(before.length)
        }
      }
    } finally { setReplyIsCard(false) }
  })

  it('the web hands in the same switch for the mark the card face reads', () => {
    expect(code(read('web/src/components/org/reads-nothing-switch.ts'))).toMatch(/setActMarkRead\(\(\) => experimentalOn\('threads_settle_seen_own'\)\);/)
    expect(code(read('src/core/org/settle-seen-switch.ts'))).toMatch(/setActMarkRead\(seenOwnFlag\.now\);/)
  })
})
