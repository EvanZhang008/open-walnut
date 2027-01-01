/**
 * Every door that hands agent words to the user as an ask checks its fields (user_kind, options), and
 * nothing else: what a good card holds is said once in the prompt, and no model and no list of words
 * reads a card after it is written. Class guards, read from the source.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(__dirname, '../../../src')
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []
})
const all = files(SRC).map((f) => ({ f: path.relative(SRC, f), s: fs.readFileSync(f, 'utf8') }))
const src = (f: string) => all.find((a) => a.f === f)!.s
/** A call's own arguments, from just after its opening parenthesis to its closing one. */
const argsAt = (s: string, at: number): string => {
  let depth = 1, i = at
  while (depth && i < s.length) { if (s[i] === '(') depth++; else if (s[i] === ')') depth--; i++ }
  return s.slice(at, i - 1)
}
const callsOf = (s: string, name: string) => [...s.matchAll(new RegExp(`(?<!function )\\b${name}\\(`, 'g'))].map((m) => argsAt(s, m.index! + m[0].length))

describe('every door that hands him a card', () => {
  it('a thread handed to him is checked for its kind, with the words of its ask', () => {
    const handed = callsOf(src('core/org/threads-model.ts'), 'checkHandedToUser')
    expect(handed).toHaveLength(2)
    for (const args of handed) expect(args).toContain('.ask')
  })

  it('every file that checks a kind of his is known, and every write that can hand him a thread meets that check', () => {
    const doors = all.filter(({ f, s }) => f !== 'core/org/user-kind.ts' && callsOf(s, 'userKindVerdict').length).map((a) => a.f).sort()
    // threads-model.ts is pure: its doors run in threads-store.ts.
    expect(doors).toEqual(['core/human-inbox/user-kind-letter.ts', 'core/org/threads-model.ts', 'core/sessions/report-set.ts'])
    const store = src('core/org/threads-store.ts')
    // Under the store lock, every write that can put a thread in needs is one of these: the two doors
    // (openNodeThread, patchThread) or one that drops a needs write.
    const fnOf = (at: number) => { const head = store.lastIndexOf('\nexport ', at); return /\nexport (?:async )?function (\w+)/.exec(store.slice(head, head + 200))?.[1] ?? '?' }
    const lockedWrites = [...store.matchAll(/\b(?:openThread|updateThread)\((?!await readThreads\()/g)].map((m) => fnOf(m.index!))
    expect([...new Set(lockedWrites)].sort(), 'a new locked thread write: go through one of the doors, or drop its needs writes, and name it here').toEqual(['askThreadsPlaced', 'openNodeThread', 'patchThread', 'writeOwnThreads'])
    // askThreadsPlaced (ask_threads, ask-threads.ts): the thread Walnut opens for a task's question
    // opens pending and is never written into needs; its ask passed its own door (report-set.ts).
    expect(store.slice(store.indexOf('function openAskThreadIn('))).toMatch(/^[^\n]*\n\s*const r = openThread\(file, \{[^}]*state: 'pending'/)
    const own = store.slice(store.indexOf('export async function writeOwnThreads('), store.indexOf('export async function placeTaskAsk('))
    expect(own).toMatch(/const handsToUser = \(p: ThreadPatch\) => p\.state === 'needs'/)
    expect(own).toMatch(/if \(o\.state === 'needs'\) continue/)
  })

  it('every caller of the thread doors is named, with whose card it writes', () => {
    // Only a card's author is held to what an author owes (threads-store.ts ThreadDoor): each caller of the store's
    // thread doors is the author handing him a card (`author: true`), or Walnut's own write, which hands him no new card.
    const AUTHOR_CALLS: Record<string, { author: number; own: number; why: string }> = {
      'web/routes/org-threads-v1.ts': { author: 4, own: 0, why: 'thread_create and thread_update: a node or a task writes its own card (its parent, branch_of, set in the open\'s own write; a branch_of whose follow-up join was refused, written as asked: threads_followup_joins)' },
      'core/org/reply-card-decision.ts': { author: 3, own: 2, why: 'a decision line is its task\'s own card; a close on his words and the old thread answered beside a new decision hand him nothing' },
      'core/org/ask-on-reply.ts': { author: 1, own: 0, why: 'the question a turn\'s report asks, put on the card of the turn\'s reply: its task\'s own card, written as its thread_update would be' },
      'core/org/ask-snooze.ts': { author: 0, own: 1, why: 'his Snooze of a question from its task\'s row, or its end: the card that asks it is put aside or comes back, and nothing new is handed to him' },
      'core/org/reply-card-op.ts': { author: 0, own: 1, why: 'the latest line alone of a card whose decision stays up: no ask, no state, no card handed to him' },
      'core/human-inbox/letter-to-thread.ts': { author: 0, own: 2, why: 'Walnut files a letter as an update of a thread: a decision letter goes through its own door (user-kind-letter.ts)' },
      'core/topics/topic-host.ts': { author: 0, own: 1, why: 'a topic\'s quiet thread, out of his sight' },
      'web/routes/org-organize-v1.ts': { author: 0, own: 1, why: 'the Outdated flag alone (organize/outdated.ts): one line of why on a card he already has, never a state, a summary or a card handed to him' },
      'core/sessions/owed-waits.ts': { author: 0, own: 1, why: 'a wait set aside (pending)' },
      'core/org/thread-handoff-run.ts': { author: 0, own: 1, why: 'a task listed on a thread its sender named (a hand-off)' },
      'core/org/reply-card.ts': { author: 0, own: 1, why: 'a line\'s under="..." (threads_layers): branch_of alone, a row under a parent, no card handed to him' },
      'core/org/thread-snooze-wake.ts': { author: 0, own: 1, why: 'Walnut\'s own fixed line on a card whose snooze ended with no session to go on (answered): no ask, no agent words' },
      'core/org/thread-back-to-him.ts': { author: 0, own: 2, why: 'a reply marked unread again, or his own message the node\'s to answer, when his snooze is over: no ask, no agent words' },
      'core/org/reply-card-until.ts': { author: 0, own: 1, why: 'the time a snoozed line waits until, set alone on its thread: it hands him nothing' },
      'core/org/card-line-below.ts': { author: 1, own: 1, why: 'a card line for a thread another node holds, written as its thread_update would be; its close on his words hands him nothing' },
      'core/org/ask-beside-reply.ts': { author: 0, own: 1, why: 'covers alone: takes off the unread messages its own decision holds, on the card the line just put to him: no ask, no state, no card handed to him' },
      'core/org/ask-beside-ask.ts': { author: 1, own: 1, why: 'the question a task still asks when its report asks another one, put to him on a card of its own under its id; the close of such a card once Threads are off, its question asked over the chat, hands him nothing' },
      'core/org/ask-named-again.ts': { author: 1, own: 1, why: 'a question the report asks again by its id on a card that asks another too, put there in its newest words as its thread_update would be; the end of one of the two by his own answer elsewhere, which hands him nothing' },
      'core/org/thread-merge-left.ts': { author: 0, own: 1, why: 'what a merge leaves open, on the kept card (left_open): never a needs state; on a card in needs one more message under its question' },
    }
    const calls: Record<string, { author: number; own: number }> = {}
    for (const { f, s } of all.filter((a) => a.f !== 'core/org/threads-store.ts')) {
      for (const m of s.matchAll(/(?<!function )\b(?:patchThread|openNodeThread|openNodeThreadChecks)\(/g)) {
        if (/import\s*\{[^}]*$/.test(s.slice(Math.max(0, m.index! - 200), m.index!))) continue
        const c = (calls[f] ??= { author: 0, own: 0 })
        if (/\bauthor: true\b/.test(argsAt(s, m.index! + m[0].length))) c.author++; else c.own++
      }
    }
    expect(calls, 'a new caller of the store\'s thread doors: pass { author: true } when it hands him its own card, else name why here').toEqual(Object.fromEntries(Object.entries(AUTHOR_CALLS).map(([f, { author, own }]) => [f, { author, own }])))
  })

  it('no writer makes a card\'s summary out of its question', () => {
    // `reply: <something>.ask` or `reply: x ?? ask`: such a write shows the user the question twice.
    const hits = all.flatMap(({ f, s }) => s.split('\n').filter((l) => /\breply:\s*[^,}]*\bask\b/.test(l) && !/^\s*(?:\/\/|\*)/.test(l)).map((l) => `${f}: ${l.trim().slice(0, 80)}`))
    // The one reader: a thread holding its task's ask leads with that question (held-ask-view.ts heldOn), with the ask's detail under it.
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatch(/^core\/org\/held-ask-view\.ts: const held = \{ \.\.\.t, state: 'needs' as const, askId: decision/)
    const held = all.find((a) => a.f === 'core/org/held-ask-view.ts')!.s
    expect(held).toMatch(/reply: \[ask\.ask, more, reply\]\.filter\(Boolean\)/)
    // A decision line writes a summary only when it brings one.
    // With no summary, the reply's own words above the line (its part), never the ask.
    const decision = all.find((a) => a.f === 'core/org/reply-card-decision.ts')!.s
    expect(decision).toMatch(/c\.summary\?\.trim\(\) \? \{ reply: c\.summary \} : part \? \{ reply: part, reply_is: 'reply' as const \} : again \|\| \(!\(another && asksUnheard\(t, line, op\)\) && !answeredAnother\(t, c\) && summaryIsTheDecisions\(t\)\) \? \{\} : \{ reply: '' \}/)
    expect(decision).toMatch(/const said = !c\.summary\?\.trim\(\) \? replyPartText\(c\.part\) : '',/)
    expect(decision).toMatch(/const part = withoutAsk\(inWords \|\| saysSame\(t, c\) \? wordsBeside\(t, c\) : said, ask\) \? said : '';/)
  })

  it('an AskUserQuestion of a worker goes to its lead first, else to the user as written', () => {
    const session = src('providers/claude-code-session.ts')
    const route = session.slice(session.indexOf('private _routeQuestionOrAskUser('), session.indexOf('private _awaitUserDecision('))
    expect(route).toMatch(/if \(!routed\) \{/)
    expect(route).not.toMatch(/unclear/i)
    // The links check never refuses (the leader answers a worker's question first).
    expect(src('ops/link-check.ts')).not.toMatch(/permissionDecision/)
  })
})
