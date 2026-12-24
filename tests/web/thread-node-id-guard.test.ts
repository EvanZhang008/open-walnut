/**
 * Every caller of the thread groups passes the node whose threads they are (src/core/org/thread-groups.ts
 * `node`, from backingNode): without it, a thread with tasks that says working reads Waiting for want of a
 * backer a plain task node would give it, so the badge, the list, the chat top and the route could disagree.
 * The callers are read from the source: a call with no node argument (or `undefined` for it) fails, and a
 * file that calls the rule and is not listed here fails until it says what it does.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
// Each rule function and how many arguments a caller gives it with the node (the last one, but for
// groupThreads' `entry` order after it: threads_feed_stable).
const ARITY: Record<string, number> = { groupThreads: 4, threadStateOf: 4, threadGroupOf: 5, threadGroupWhy: 5, threadBadge: 5 }
// Files that call a rule function, and why each passes what it passes.
const CALLERS: Record<string, string> = {
  'src/core/org/thread-groups.ts': 'the rule: groupThreads and threadStateOf hand their own node on',
  'src/core/org/thread-group-fields.ts': 'the v1 reads: backingNode(task)',
  'src/core/org/one-record-look.ts': 'the look at older threads (counts only): the group of each before and after it is read as one record per message, in the node whose file it reads',
  'src/core/org/thread-entered.ts': 'the store\'s stamp of when a thread entered its group: the read\'s own inputs (thread-group-fields.ts entryInputsFor, backingNode of the node)',
  'src/core/org/thread-entry-read.ts': 'the list read\'s entries: the same inputs as the stamp (entryInputsFor)',
  'src/web/routes/org-threads-v1.ts': 'GET /thread-states: backingNode of the task whose threads are read',
  'web/src/components/org/thread-badge.ts': 'the badge hands its `node` to the rule; each component passes backingNode',
  'web/src/components/org/OrgThreads.tsx': 'the list and its cards: backingNode(owner)',
  'web/src/components/org/MergedThreadRow.tsx': 'a closed record: `backing`, the list\'s backingNode(owner)',
  'web/src/components/org/PoppedThreadCard.tsx': 'a thread of a task below: `backing`, the list\'s backingNode(owner)',
  'web/src/components/sessions/ChatThreadRef.tsx': 'a reference row under a chat reply: `backing`, backingNode of the task that owns the thread',
  'web/src/components/sessions/chat-thread-card.tsx': 'a thread\'s card inside a chat reply: the chat host\'s `backing` (backingNode of the chat\'s task, set by SessionPanel and OrgNodeDetail)',
  'web/src/components/org/useAckStay.tsx': 'settleStays: whether a card his press holds needs him now',
  'web/src/components/org/thread-needs-him.ts': 'needsHimOfRows: the count of the cards that need him, for a tab with no list drawn',
  'web/src/components/org/thread-left.ts': 'answersTakeCard: the group before and after his answers are read, compared with each other only',
  'web/src/components/org/useAckStay.tsx': 'the stays of a list: whether a greyed card waits on him again (settleStays `needs`), a yes or no on Needs you and For your information alone',
  'web/src/components/org/gone-stay.ts': 'movedGroup: the group a card another\'s write moved is named in on its greyed line, read with its list\'s working tasks and `by.node`, the list\'s backingNode(owner) (stay-label.tsx GoneLabel)',
}
// A call that rightly has no node, by its exact text, with its reason.
const NO_NODE: Record<string, string> = {
  'src/core/org/thread-groups.ts: threadGroupOf(t, listed.has(t), now, undefined, undefined, shared)': 'threadsForHim: every count of what waits on him reads the groups without the lookup, and no number may move with it',
  'web/src/components/org/thread-left.ts: threadGroupOf(t, listed, now, undefined, undefined, nodeShared(rows))': 'answersTakeCard compares the group before and after his answers are read, both read the same way: only what reading them changes (an unread answer that kept the card in To review) can differ, and the node and its tasks change neither side',
  'web/src/components/org/useAckStay.tsx: threadGroupOf(row, listed.has(row.id), minute)': 'settleStays asks only whether a greyed card is among the groups that wait on him (FOR_HIM_GROUPS); the node and its tasks move a card between Working and Waiting only, so the answer cannot move with them',
  'web/src/components/org/thread-needs-him.ts: groupThreads(rows.filter((t) => !triageIds.has(t.id)), now)': 'the count (thread-sweep.ts sweepCount) asks only whether a card is in Needs you or For your information; the node and its tasks move a card between Working and Waiting only, so no number can move with them',
  'web/src/components/org/useAckStay.tsx: threadGroupOf(row, listed.has(row.id), minute)': 'asks only whether a held card is in one of his groups (FOR_HIM_GROUPS); the node and its tasks move a card between Working and Waiting only',
}
// A same-named function of another module, not the rule.
const NOT_THE_RULE = new Set(['src/lib/internal-lines.ts'])

function walk(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(rel)
    return /\.(ts|tsx)$/.test(e.name) ? [rel] : []
  })
}

/** The calls of `name(` in `src` and their top-level arguments, definitions and comment lines left out. */
function calls(src: string, name: string): string[][] {
  const out: string[][] = []
  const re = new RegExp(`(?<![\\w.])${name}\\(`, 'g')
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const lineStart = src.lastIndexOf('\n', m.index) + 1
    const line = src.slice(lineStart, src.indexOf('\n', m.index))
    if (/^\s*(\/\/|\*|\/\*)/.test(line) || /\b(?:export\s+)?(?:async\s+)?function\s+\w*$/.test(src.slice(lineStart, m.index))) continue
    let depth = 1
    let i = m.index + m[0].length
    const args: string[] = []
    let cur = ''
    for (; i < src.length && depth > 0; i++) {
      const c = src[i]
      if ('([{'.includes(c)) depth++
      else if (')]}'.includes(c)) { depth--; if (depth === 0) break }
      if (c === ',' && depth === 1) { args.push(cur.trim()); cur = '' } else cur += c
    }
    if (cur.trim()) args.push(cur.trim())
    out.push(args)
  }
  return out
}

const files = [...walk('src'), ...walk('web/src')].filter((f) => !NOT_THE_RULE.has(f))
const found = new Map<string, Array<{ name: string; args: string[] }>>()
for (const f of files) {
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
  for (const name of Object.keys(ARITY)) for (const args of calls(src, name)) found.set(f, [...(found.get(f) ?? []), { name, args }])
}

describe('every caller of the thread groups passes the node', () => {
  it('each file that calls a rule function is listed with what it passes', () => {
    expect([...found.keys()].sort()).toEqual(Object.keys(CALLERS).sort())
  })

  it('each call gives its node argument, and not `undefined`', () => {
    for (const [file, list] of found) {
      for (const { name, args } of list) {
        if (NO_NODE[`${file}: ${name}(${args.join(', ')})`]) continue
        expect(args.length, `${file}: ${name}(${args.join(', ')}) passes no node`).toBeGreaterThanOrEqual(ARITY[name])
        expect(args[ARITY[name] - 1], `${file}: ${name} passes undefined for its node`).not.toBe('undefined')
      }
    }
  })

  it('a call that rightly has no node says why, and still exists', () => {
    const all = new Set([...found].flatMap(([file, list]) => list.map(({ name, args }) => `${file}: ${name}(${args.join(', ')})`)))
    for (const [call, why] of Object.entries(NO_NODE)) {
      expect(all.has(call), `${call} is listed but not in the source any more`).toBe(true)
      expect(why.length).toBeGreaterThan(20)
    }
  })

  it('finds the callers it is meant to (the scan reads real calls)', () => {
    const total = [...found.values()].reduce((n, l) => n + l.length, 0)
    expect(total).toBeGreaterThanOrEqual(9)
  })
})
