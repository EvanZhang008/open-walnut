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
 *     door appends the marked message; a new such door fails until it is listed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, normalizeThreads, type OrgThread } from '../../../src/core/org/threads-model.js'
import { setSettleSeenOwn } from '../../../src/core/org/thread-settle.js'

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
  'src/core/org/reply-part-answers.ts actsOn': 'the words under his act hold nothing for him (forAct, no holding words)',
  'src/core/org/thread-requests-write.ts reactionOf': 'his act is a reaction, never a numbered request',
}
/** Readings of his words that are no reading of the act. */
const TEXT_READS = /\b(readsAsPlainReaction|readsAsThanks|isPlainReaction|readsAsReaction)\(/
/** The readers that keep an older text rule for messages with no mark (read after the mark). */
const MARK_FIRST: Record<string, RegExp> = {
  'src/core/org/thread-requests-write.ts reactionOf': /\{\s*if \(actMarked\(m\)\) return 'reaction';/,
}

/** Each door that files his message as a reaction keeping the card's state, by the message it appends. */
const DOORS: Record<string, string> = {
  'messages: [...target.messages, message]': 'the chat\'s bare reaction joined to the card (joined: reaction): no act, filed before the switch',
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
    expect(mark).toEqual(['src/core/org/threads-model.ts'])
    expect(code(read('src/core/org/threads-model.ts'))).toMatch(/if \(target === named && actOnAnswered\(named, message, inBox \|\| reopened\)\) \{\n\s*const acted: ThreadMessage = \{ \.\.\.message, act: true \};/)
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
})
