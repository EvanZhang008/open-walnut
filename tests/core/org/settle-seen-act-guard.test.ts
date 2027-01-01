/**
 * Guard: his act on an answered card (a thanks or a receipt), as releases before 2026-12-30 stored it: the message's `act` mark. None is
 * written any more: what he writes is the agent's to read, whatever it says. For the cards that hold one:
 *   - every function in src/ that reads the act (calls actMarked, or actsOnly over it) is listed in READERS: a new reader fails;
 *   - no listed reader reads his words by a list instead; those that keep an older text rule for other old messages read the mark first;
 *   - no code reads the stored mark (`.act`) but actMarked and the stored file's normalizer; the files whose `.act` is another object's are listed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, normalizeThreads, type OrgThread } from '../../../src/core/org/threads-model.js'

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
  'src/core/org/thread-requests-write.ts reactionOf': 'his act is a reaction, never a numbered request; his Acknowledge of a decision, known by its one fixed text, settles that decision',
  'src/core/org/request-replied.ts repliedTo': 'his act reads the one box it is in, never its whole Request',
  'src/core/org/thread-ended.ts hisOpenWords': 'his act is no word of his left open (the sweeps and the settled rule hold no card for it)',
  'src/core/org/thread-missed.ts missedOn': 'his act answers no decision in words, so it is no typed answer to count',
  'src/core/org/thread-pick-unseen.ts isPick': 'his Acknowledge of a question picks no option, so it is no pick to count',
  'src/core/org/thread-answer-facts.ts asksAnswer': 'his act asks no answer: the card face never draws it as a question with no answer yet',
}
/** Readings of his words that are no reading of the act. */
const TEXT_READS = /\b(readsAsPlainReaction|readsAsThanks|isPlainReaction|readsAsReaction)\(/
/** The readers that keep an older text rule for messages with no mark (read after the mark). */
const MARK_FIRST: Record<string, RegExp> = {
  'src/core/org/thread-requests-write.ts reactionOf': /\{\s*if \(isDecisionAck\(m\.text\)\) return 'choice';\s*if \(actMarked\(m\)\) return 'reaction';/,
}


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

  it('no act is written any more: a thanks is what he writes, and the card is at work until the agent says done', () => {
    const mark = sources('src').filter((rel) => code(read(rel)).split('\n').some((line) => /\bact: true\b/.test(line)))
    expect(mark).toEqual([])
    const one = fileMessage(emptyThreads('orchard-lead'), { text: 'When should the plums be thinned?', via: 'chat', sid: 's1', at: '2026-12-13T08:00:00.000Z', newThreadId: 'th-0101a0b1' })
    const t: OrgThread = { ...one.thread, state: 'answered', replyAt: '2026-12-13T08:01:00.000Z', messages: [{ ...one.thread.messages[0]!, answer: { text: 'In early June.', at: '2026-12-13T08:01:00.000Z', sid: 's1' } }] }
    for (const extra of [{}, { re: t.messages[0]!.id, reAt: '2026-12-13T08:01:00.000Z', inBox: true }]) {
      const r = fileMessage({ ...one.file, threads: [t] }, { text: 'ok, thanks', via: 'follow-up', sid: 's1', at: '2026-12-13T08:10:00.000Z', threadId: 'th-0101a0b1', ...extra } as Parameters<typeof fileMessage>[1])
      expect([r.message.act, r.thread.state]).toEqual([undefined, 'working'])
    }
  })

  it('an act a release before stored survives a read of the file', () => {
    const one = fileMessage(emptyThreads('orchard-lead'), { text: 'thanks', via: 'chat', sid: 's1', at: '2026-12-13T08:00:00.000Z', newThreadId: 'th-0101a0b1' })
    const back = normalizeThreads(JSON.parse(JSON.stringify({ ...one.file, threads: [{ ...one.thread, messages: [{ ...one.thread.messages[0]!, act: true }] }] })), 'orchard-lead')
    expect(back.threads[0]!.messages[0]!.act).toBe(true)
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
      'web/src/components/settings/sections/PodClusterRows.tsx': 'what the key of a pod\'s row does (sleep or wake)',
      'web/src/popout/ExtHome.tsx': 'a home choice or preset (may act on the page)',
      'web/src/popout/ext-home-model.ts': 'a started ask (may act on the page)',
      'web/src/popout/ext-panel-model.ts': 'an inbound ask (may act on the page)',
      'src/providers/session-act-core.ts': 'what a person did to a session while the primary was away (a Stop, a queued message changed)',
      'src/providers/offline-host-core.ts': 'the same act, read from its journal record',
    }
    const MAY = ['src/core/org/thread-answer-facts.ts actMarked', /* writes it on his Acknowledge of a decision */ 'src/core/org/threads-model.ts fileMessage', 'src/core/org/threads-model.ts normalizeMessage']
    const reads: string[] = []
    for (const rel of [...sources('src'), ...sources('web/src')]) {
      if (OTHER[rel]) continue
      for (const f of functions(code(read(rel)))) if (/(?:\?\.|\.)act\b(?!\s*\()/.test(f.body)) reads.push(`${rel} ${f.name}`)
    }
    expect(reads.sort()).toEqual(MAY)
  })
})
