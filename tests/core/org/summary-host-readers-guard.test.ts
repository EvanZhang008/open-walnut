/**
 * One reply is one thing (2026-12-05): which answer a thread's summary is, is decided by ONE rule,
 * thread-reply-view.ts summaryHost, over every exchange and on the whole texts. A reader that compares
 * the summary with an answer on its own (the newest exchange only, or a cut copy) drew the summary
 * beside the answer it is and kept a card he read in For your information. Found from the source:
 *   1. every call of answerIsDescription is listed here with why it is not that decision, and so is
 *      every compare of a summary with an answer's words a reader writes on its own (review round 1
 *      of 2026-12-06, F7: a reader comparing them by its own `flat` passed the first list);
 *   2. the readers that draw, count or send the summary beside the answers ask summaryHost;
 *   3. every reason a thread is listed for him (thread-view.ts shownToHim) is one the invariant test
 *      covers (tests/core/org/one-reply-one-thing.test.ts) or names why it lists with nothing to
 *      acknowledge; a new reason fails here until it is placed.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
function files(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...files(p))
    else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/** Each file's calls of answerIsDescription, how many, and why none of them decides which answer the summary is. */
const COMPARES: Record<string, [number, string]> = {
  'src/core/org/thread-reply-view.ts': [4, 'summaryHost itself; replyDescription: whether the newest answer holds the stored part; summaryIsMessage (twice): whether the summary is any message\'s words, for the head line only, at any time'],
  'src/core/org/thread-view.ts': [1, 'cardView: an unread answer in the description\'s words is the description, drawn once'],
  'src/core/org/thread-card-entries.ts': [1, 'the earlier note, which is no summary (the host is always handed in: cardView\'s summaryHost)'],
  'web/src/components/org/thread-exchange.tsx': [1, 'the conversation marks the answer the description is, on the card without the reply option'],
}

/**
 * Each file's own compares of a summary (reply, description, summary, stored, desc) with an answer's
 * words (answer.text) on one line, outside answerIsDescription, and why none decides which answer the
 * summary is. A new one: ask summaryHost (or answerIsDescription), or list it with why.
 */
const OWN_COMPARES: Record<string, [number, string]> = {
  'src/core/org/thread-card-entries.ts': [1, 'the host it is handed: whether its answer holds more than the description (the part of a whole reply)'],
  'src/core/org/thread-one-record.ts': [1, 'readByReply: whether a stored reply\'s words stand in the answer he replied from, so his Reply there read them ("summary" on that line is the door a reply was filed by); it asks nothing about which answer the summary is'],
  'src/core/org/thread-reply-view.ts': [1, 'replyDescription: whether the newest answer is the stored words, its note left out (splitEarlier)'],
  'src/core/org/thread-requests-write.ts': [1, 'actOnKnown: the messages that share the one answer a seen="yes" read (an answer against an answer; "reply" on that line is the way it was read); no summary is compared'],
  'web/src/components/org/OrgThreads.tsx': [1, 'summaryShown: Walnut\'s stand-in reads the words of the exchange cardView took it from, to take its title block out before it is made one line; it compares no summary with an answer'],
}
const SUMMARY_WORDS = /\b(reply|descriptionOf\(|description|summary|stored|desc)\b/
const COMPARE = /===|!==|\.includes\(|startsWith\(|endsWith\(/

/** The readers that draw, count or send the summary beside the answers: each asks summaryHost. */
const HOST_READERS: Record<string, RegExp | RegExp[]> = {
  'src/core/org/thread-reply-view.ts': /const host = summaryHost\(t, exchanges, shared\)/,
  // summaryUnread (read once), cardView's entries (drawn once), and cardHost (the list route's reply_of, over the card's messages).
  'src/core/org/thread-view.ts': [/summaryHost\(t, his, NONE, true\)/, /const host = summaryHost\(t, exchanges, shared, true\) \?\? null;/, /summaryHost\(card, exchanges, NONE, true\)/],
  'src/web/routes/org-threads-v1.ts': [/const host = cardHost\(t\)/, /return cardHost\(t\)\?\.messages\[0\]\?\.id/],
  'src/core/org/thread-card-boxes.ts': /const host = stored \? summaryHost\(t, exchanges, new Set\(\), true\) : undefined/,
}

/** Every way shownToHim lists a thread, and what the card then holds for him. */
const REASONS: Record<string, string> = {
  "if (t.state === 'needs') return true;": 'his decision: the card asks it (its choices), nothing to acknowledge',
  'if (hasUnreadReply(t, {}, now)) return true;': 'words for him he has not read: an entry, or holding words he can acknowledge (invariant)',
  'if (choiceLeftUnread(t, shared)) return true;': 'a box his card drew at his choice, still unread: an entry with its own Acknowledge (invariant, threads_choice_reads_box)',
  "if (t.state === 'answered') return hasThreadNews(t, shared);": 'news: an unread answer or summary, each an entry (invariant)',
  'return overdueShown(t, shared, now);': 'the reminder of a late node: its overdue line names what waits, nothing to acknowledge',
}

describe('which answer the summary is: one rule, every reader', () => {
  it('every compare of a summary with an answer is listed with why', () => {
    const found: Record<string, number> = {}
    for (const f of [...files('src'), ...files('web/src')]) {
      const n = (code(f).match(/\banswerIsDescription\(/g) ?? []).length - (/export function answerIsDescription\(/.test(code(f)) ? 1 : 0)
      if (n > 0) found[f] = n
    }
    expect(found, 'a new compare of the summary with an answer: ask summaryHost, or list it here with why').toEqual(Object.fromEntries(Object.entries(COMPARES).map(([f, [n]]) => [f, n])))
  })

  it('every compare of a summary with an answer\'s words a reader writes on its own is listed with why', () => {
    const found: Record<string, number> = {}
    for (const f of [...files('src'), ...files('web/src')]) {
      const n = code(f).split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l) && /answer[?!]?\.text/.test(l) && SUMMARY_WORDS.test(l) && COMPARE.test(l) && !/answerIsDescription\(/.test(l)).length
      if (n > 0) found[f] = n
    }
    expect(found, 'a new compare of a summary with an answer: ask summaryHost, or list it here with why').toEqual(Object.fromEntries(Object.entries(OWN_COMPARES).map(([f, [n]]) => [f, n])))
  })

  it('the readers that draw, count or send it ask summaryHost', () => {
    for (const [f, res] of Object.entries(HOST_READERS)) for (const re of [res].flat()) expect(code(f), f).toMatch(re)
    // The cut read never cuts the answer the summary is, and says which it is.
    const route = code('src/web/routes/org-threads-v1.ts')
    expect(route).toMatch(/\.\.\.\(host \? \[host\] : \[\]\)\]\.flatMap/)
    expect(route).toMatch(/reply_of: replyOf/)
  })

  it('the web reads every thread whole: it never asks a cut read (answer_max, body_max), so it never compares cut copies', () => {
    const cut = files('web/src').filter((f) => /\b(answer_max|body_max)\b/.test(code(f)))
    expect(cut, 'the web asks a cut read: use reply_of for which answer the summary is, never a compare of cut texts').toEqual([])
  })

  it('every reason a thread is listed for him is placed', () => {
    const src = code('src/core/org/thread-view.ts')
    const body = src.slice(src.indexOf('export function shownToHim'), src.indexOf('\n}\n', src.indexOf('export function shownToHim')))
    const lists = body.split('\n').map((l) => l.trim()).filter((l) => /return (true|hasThreadNews|overdueShown)/.test(l))
    expect(lists, 'a new reason shownToHim lists a thread: place it in REASONS (and in the invariant test when it lists something to read)').toEqual(Object.keys(REASONS))
  })
})
