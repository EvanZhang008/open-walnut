/**
 * Guard: only the node's own word joins his message's thread into another (src/core/org/thread-followup-joins.ts).
 * 2026-12-15: two of Walnut's own reads (the turn end's judge reading BRANCH, the file read of a new
 * thread) also made the join (2026-12-16: and the judge's SAME merged on its own; it proposes now); one merged his question into an unrelated open thread before the node's
 * line placed it apart, and nothing took it back. Fails when a new path calls the join outside the
 * session's two doors (joinLines: a card line's under=; branchOfJoin: thread_update branch_of), names a
 * door other than the session's, or passes a writer that is not the node's own task.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')
const OWN = 'src/core/org/thread-followup-joins.ts'
const JOIN_CALLS = /\b(joinFollowUp|followUpJoinTarget|sessionBranchJoins)\s*\(/

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
}
const rel = (p: string) => path.relative(ROOT, p).split(path.sep).join('/')

describe('only the session\'s own word joins his message\'s thread', () => {
  it('no file but the rule\'s own calls the join or its target reader', () => {
    const callers = files(SRC).filter((f) => rel(f) !== OWN && JOIN_CALLS.test(fs.readFileSync(f, 'utf8'))).map(rel)
    expect(callers).toEqual([])
  })

  it('every join the rule makes names the session\'s door and the node\'s own writer', () => {
    const own = fs.readFileSync(path.join(ROOT, OWN), 'utf8')
    expect(own).toMatch(/export type JoinDoor = 'session';/)
    const calls = [...own.matchAll(/await joinFollowUp\(\{([^\n]*)\}\)/g)].map((m) => m[1]!)
    expect(calls.length).toBe(2)
    for (const c of calls) {
      expect(c).toContain("door: 'session'")
      // `by` is the node's own task writer, checked by sessionBranchJoins in the `when` of the same call.
      expect(c).toMatch(/when: \(cur\) => sessionBranchJoins\(cur, ask\)/)
    }
  })

  // Every merge or move written as Walnut's own writer ('agent', WALNUT_WRITER), read from the source:
  // each is listed with the word it rests on. A new one fails here until it is listed with its reason
  // (2026-12-16 review: the class is "Walnut merges his thread with no word of the node's", not one function).
  // `apart`: how each keeps off what the node kept apart (review 2026-12-16: two of them merged with no look
  // at the node's `apart`). `before`: the check stands right before every such call in the file; else
  // `in` (default the file itself) holds it. Null only with the reason no thread of his is merged.
  type ApartCheck = { check: RegExp; before?: true; in?: string } | { none: string }
  const WALNUT_MERGES: Record<string, { calls: number; why: string; apart: ApartCheck }> = {
    'src/core/org/thread-audit-merge.ts': { calls: 1, why: 'losesNothing: a pure trial of the merge on a copy, nothing written', apart: { none: 'a trial on a copy: no thread of his is merged' } },
    'src/core/org/thread-one-reply.ts': { calls: 1, why: 'the node\'s own reply says one answer for several cards: they become the one card it answered', apart: { check: /walnutMayMerge\(/, before: true } },
    'src/core/org/thread-answered-check.ts': { calls: 1, why: 'the node\'s own answer covers several of his messages: one thread under that answer', apart: { check: /walnutMayMerge\(/, before: true } },
    'src/core/org/thread-join-check.ts': { calls: 1, why: 'moveRemark: a remark of his that asks nothing, joined by timing, moves to the thread the remark judge reads it as about; never a question', apart: { none: 'moves one remark a timing join put there, never a thread: no thread\'s apart is crossed' } },
  }
  it('every merge or move Walnut writes as its own writer is listed with the word it rests on', () => {
    const CALL = /\b(mergeThreads?|joinFollowUp|mergeAcrossTree|moveThread|splitMessageInto)\s*\(/g
    const found: Record<string, number> = {}
    const unchecked: string[] = []
    for (const f of files(SRC)) {
      const text = fs.readFileSync(f, 'utf8')
      for (const m of text.matchAll(CALL)) {
        // The call's own arguments, to its closing parenthesis.
        let depth = 0
        let end = m.index! + m[0].length - 1
        for (; end < text.length; end++) {
          if (text[end] === '(') depth++
          else if (text[end] === ')' && --depth === 0) break
        }
        const args = text.slice(m.index! + m[0].length, end)
        if (!/'agent'|WALNUT_WRITER/.test(args)) continue
        found[rel(f)] = (found[rel(f)] ?? 0) + 1
        // The apart check right before the call (its own loop step), when the entry says so.
        const a = WALNUT_MERGES[rel(f)]?.apart
        if (a && 'check' in a && a.before && !a.check.test(text.slice(Math.max(0, m.index! - 200), m.index!))) unchecked.push(`${rel(f)}@${m.index}`)
      }
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(WALNUT_MERGES).map(([f, v]) => [f, v.calls])))
    expect(unchecked, 'a Walnut merge with no walnutMayMerge check right before it').toEqual([])
    for (const [f, { apart }] of Object.entries(WALNUT_MERGES)) {
      if ('none' in apart) { expect(apart.none.length, f).toBeGreaterThan(20); continue }
      expect(fs.readFileSync(path.join(ROOT, apart.in ?? f), 'utf8'), `${f}: its apart check`).toMatch(apart.check)
    }
  })

  // 2026-12-16, a walk with a real session: the status side question's FOR_USER_THREAD_MERGE merged three
  // new questions of his into one open thread with no line of the chat's, under the node's writer, so the
  // list above (Walnut's writer only) never saw it. The class is every write that leaves a merged record,
  // whoever's writer it carries: found from the source (who builds a `mergedInto`, who calls those
  // builders, who calls the merge), each call listed with the word it rests on. A new one fails here.
  const MERGE_CALL = /\b(mergeThreads?|joinFollowUp|mergeAcrossTree|markMergedThere|mergedRecord|threadsAfterMerge)\s*\(/g
  const callsIn = (text: string, re: RegExp) => [...text.matchAll(re)].filter((m) => !/function\s*\*?\s*$/.test(text.slice(Math.max(0, m.index! - 20), m.index!)))
  it('only the merge itself builds a merged record, and only the merge calls the builders', () => {
    // A thread's `mergedInto` given a value (an optional field's type is written `mergedInto?:`).
    const MAKES = /\bmergedInto\s*:\s*[{a-z_$]|\b(?:const|let)\s+mergedInto\s*=|[{,]\s*mergedInto\s*[},]/g
    const makers: Record<string, number> = {}
    for (const f of files(SRC)) {
      const n = [...fs.readFileSync(f, 'utf8').matchAll(MAKES)].length
      if (n) makers[rel(f)] = n
    }
    expect(makers, 'a new place that writes a thread\'s mergedInto: make it go through mergeThreads').toEqual({
      // mergedRecord (the merge's own record) and normalizeMergedRecord (read from disk).
      'src/core/org/thread-merged-record.ts': 2,
      // The title cleaner keeps the pointer's title in step with the thread's (no new pointer).
      'src/core/org/threads-model.ts': 1,
      // markMergedThere (the pointer a merge across the tree leaves, after its mergeThread), and a split's answer naming the thread it went into.
      'src/core/org/threads-store.ts': 4,
      // A task merged into another task (TaskMergedInto): no thread.
      'src/core/task-manager.ts': 1,
    })
    const callers = (name: string) => files(SRC).flatMap((f) => callsIn(fs.readFileSync(f, 'utf8'), new RegExp(`\\b${name}\\s*\\(`, 'g')).map(() => rel(f)))
    expect(callers('mergedRecord')).toEqual(['src/core/org/thread-merged-record.ts'])
    expect(callers('threadsAfterMerge')).toEqual(['src/core/org/threads-model.ts'])
    expect(callers('markMergedThere')).toEqual(['src/core/org/thread-tree-merge.ts'])
  })

  // Every call of the merge, by file, with the word it rests on. `before`: the check that stands in the
  // 900 characters before each call of the file.
  const EVERY_MERGE: Record<string, { calls: number; word: string; before?: RegExp }> = {
    'src/web/routes/org-threads-v1.ts': { calls: 2, word: 'thread_update merge_into: the caller\'s own writer (a session\'s op, or his press)' },
    'src/core/org/reply-card-merged.ts': { calls: 2, word: 'the session\'s own card line merge="..."' },
    'src/core/org/card-line-below.ts': { calls: 2, word: 'the session\'s own card line merge="..." on a thread another node holds, and its trial on a copy at the Stop check' },
    'src/core/org/thread-elsewhere.ts': { calls: 1, word: 'thread_update merge_into on a thread another node holds: the caller\'s own writer' },
    'src/core/org/reply-card-stop.ts': { calls: 1, word: 'a trial, on a copy, of the session\'s merge line at its Stop check' },
    'src/core/org/thread-followup-joins.ts': { calls: 3, word: 'the session\'s two doors (its under= line, thread_update branch_of), checked above' },
    'src/core/org/thread-join-due.ts': { calls: 1, word: 'a join the node itself asked that waited on his decision (markJoinLater keeps a task writer\'s only; with threads_agent_files only one with its reply turn or `asked` mark, checked below)' },
    'src/core/org/thread-join-check.ts': { calls: 1, word: 'a node\'s own split with merge_into, of a message already alone where the check put it' },
    'src/core/org/thread-one-reply.ts': { calls: 1, word: 'Walnut, on the node\'s one reply for several cards (listed above with its apart check; with threads_agent_files too: its cards hold one reply the node\'s lines put there)' },
    'src/core/org/thread-answered-check.ts': { calls: 1, word: 'Walnut, on the node\'s answer covering several messages (listed above with its apart check; with threads_agent_files none of his, below)' },
    'src/core/org/thread-audit-merge.ts': { calls: 1, word: 'a pure trial (losesNothing) on a copy: nothing written' },
    'src/core/org/thread-audit-rules.ts': { calls: 1, word: 'a pure trial (mergeTakes) on a copy: nothing written' },
    'src/core/org/threads-model.ts': { calls: 5, word: 'the merge\'s own machinery: two trials, its record, a split\'s carry, and carryHisWords on the node\'s merge or close quoting his words' },
    'src/core/org/threads-store.ts': { calls: 1, word: 'the store\'s locked mergeThread, every caller\'s writer passed through' },
    'src/core/org/thread-tree-merge.ts': { calls: 3, word: 'a merge across the tree: a trial, the store\'s merge and its pointer, the caller\'s writer passed through' },
    'src/core/org/thread-merged-record.ts': { calls: 1, word: 'threadsAfterMerge builds the record' },
    // Organize (threads_organize): Walnut only proposes a pair; nothing merges until he presses Apply on it.
    'src/core/org/organize/merge.action.ts': { calls: 2, word: 'his press on Apply of a pair the Organize key proposed, under his writer: a trial inside the store\'s merge write for Organize\'s three rules, and that store merge' },
    // threads_chat_first: the one thread the node's own lines write takes his chat-only messages of that turn (placeTurn, checked below).
    'src/core/org/thread-chat-first.ts': { calls: 1, word: 'the turn end, on the node\'s one thread line of that turn (placeTurn)', before: /async function joinTurn\(input: ForNowTurn, t: OrgThread, into: string\)/ },
    // The status side question is no line of the chat's: it merges only a thread holding no message of his, never a pair kept apart.
    'src/core/sessions/status-thread-title.ts': { calls: 1, word: 'the status answer: a node-only thread; one of his is proposed (thread-for-now.ts proposeRead)', before: /if \(hasHisMessage\(t\)\) \{[\s\S]*walnutMayMerge\(t, into\)/ },
  }
  it('every merge call in the source is listed with the word it rests on, whoever\'s writer it passes', () => {
    const found: Record<string, number> = {}
    const unchecked: string[] = []
    for (const f of files(SRC)) {
      const text = fs.readFileSync(f, 'utf8')
      for (const m of callsIn(text, MERGE_CALL)) {
        found[rel(f)] = (found[rel(f)] ?? 0) + 1
        const before = EVERY_MERGE[rel(f)]?.before
        if (before && !before.test(text.slice(Math.max(0, m.index! - 900), m.index!))) unchecked.push(`${rel(f)}@${m.index}`)
      }
    }
    expect(found, 'a new merge call: list it here with the word it rests on (the chat\'s own line, his press, or a Walnut read that only proposes)').toEqual(Object.fromEntries(Object.entries(EVERY_MERGE).map(([f, v]) => [f, v.calls])))
    expect(unchecked).toEqual([])
    for (const [f, v] of Object.entries(EVERY_MERGE)) expect(v.word.length, f).toBeGreaterThan(20)
  })

  it('the status answer\'s merge of a thread of his is a proposal, the judge\'s own way', () => {
    const status = fs.readFileSync(path.join(ROOT, 'src/core/sessions/status-threads.ts'), 'utf8')
    expect(status).toMatch(/did\.proposed\.length && sid\) await \(await import\('\.\.\/org\/thread-for-now\.js'\)\)\.proposeRead\(/)
    const forNow = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-for-now.ts'), 'utf8')
    expect(forNow).toMatch(/export async function proposeRead[\s\S]{0,900}proposable\(file, t, p\.into\)[\s\S]{0,200}proposeJoin\(/)
  })

  // 2026-12-16: the turn-end judge's clear SAME merged his new question into another open thread on
  // Walnut's read alone; it is a proposal to the node now (thread-for-now-propose.ts). No merge of any
  // writer comes back to the judge's file, nor a split that undoes one.
  it('the turn-end judge merges nothing: its SAME is a proposal the node answers', () => {
    const forNow = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-for-now.ts'), 'utf8')
    expect(forNow).not.toMatch(/\b(mergeThreads?|mergeAcrossTree|moveThread|splitMessageInto|joinFollowUp)\s*\(/)
    expect(forNow).not.toMatch(/splitBackWords/)
    expect(forNow).toMatch(/v\.kind === 'same'[\s\S]{0,1500}proposeJoin\(/)
  })

  it('the judge and Walnut\'s file read make no join (they import nothing of the rule that joins)', () => {
    for (const f of ['src/core/org/thread-for-now.ts', 'src/core/org/thread-layers-auto.ts']) {
      expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).not.toMatch(/thread-followup-joins\.js/)
    }
  })
})

// threads_agent_files (src/core/org/thread-agent-files.ts; 2026-12-16, the user saw the agent file his
// message right and a Walnut step of its own put it on another thread): only the chat agent files his
// messages, Walnut only proposes. Read from the source, every place where Walnut itself puts a message of
// his into an existing thread, places a thread of his under a parent, or makes a remembered join, each
// listed with its gate (`agentFilesNow`, through the module's readers) or the reason it never moves his
// words on Walnut's own read. A new one fails here until it is listed.
describe('only the agent files his messages (threads_agent_files)', () => {
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
  /** The text of `export function <name>` in `text`, to the next top-level declaration. */
  const fnBody = (text: string, name: string) => {
    const start = text.indexOf(`export function ${name}(`)
    expect(start, name).toBeGreaterThanOrEqual(0)
    const next = text.slice(start + 1).search(/\n(?:export |function |const |\/\*\*)/)
    return text.slice(start, next < 0 ? undefined : start + 1 + next)
  }
  const MODEL = 'src/core/org/threads-model.ts'
  const AGENT = 'src/core/org/thread-agent-files.ts'

  it('the module\'s readers are the switch', () => {
    const own = read(AGENT)
    expect(read('src/core/org/thread-agent-files-switch.ts')).toMatch(/experimentCache\('threads_agent_files'(, \{ kept: true \})?\)/)
    expect(own).toMatch(/export const holdsHisWords = [^\n]*agentFilesNow\(\) && hasHisMessage\(t\)/)
    expect(own).toMatch(/export const timingJoinsNow = \(\): boolean => !agentFilesNow\(\)/)
    expect(fnBody(own, 'reactionHomeClear')).toMatch(/if \(!agentFilesNow\(\)\) return true;/)
  })

  // fileMessage: the thread his message goes into, every source of it with its gate.
  const TARGET_SOURCES: Record<string, { word: string; gate: RegExp }> = {
    named: { word: 'his own word: the thread he named (a Follow up, a Reply on its card)', gate: /const named = input\.threadId \?/ },
    recent: { word: 'the timing join: only with the switch off', gate: /const talk = [^\n]*timingJoinsNow\(\) \? recentConversation\([\s\S]*const recent = reaction \? undefined : talk;/ },
    reaction: { word: 'a bare reaction: the newest answer only while it is the one he has not reacted to', gate: /const newest = [^\n]*reactionHomeClear\(file, input\.at, answeredNewest, REACTION_JOINS_MS\)[\s\S]*const reaction = newest &&/ },
    quoted: { word: 'his own quote of the node\'s words on one thread (threads_matter_home)', gate: /const quoted = homeOn && hasQuote\(text\) \? quotedHome\(/ },
  }
  // The threads fileMessage appends his message to: the target, or a copy made of it in the same step.
  const APPENDS_ON: Record<string, string> = {
    target: 'the target above',
    named: 'the thread he named (a target source above)',
    read: 'the target with his reaction read into it',
    back: 'the target his quote placed, unsnoozed',
  }
  it('every thread fileMessage puts his message into comes from a listed source with its gate', () => {
    const body = fnBody(read(MODEL), 'fileMessage')
    const target = body.match(/const target = ([^;]+);/)
    expect(target, 'fileMessage names its target in one line').toBeTruthy()
    const sources = target![1]!.split('??').map((s) => s.trim())
    expect(sources.sort(), 'a new source of the thread his message joins: list it with its gate').toEqual(Object.keys(TARGET_SOURCES).sort())
    for (const [name, { word, gate }] of Object.entries(TARGET_SOURCES)) {
      expect(word.length, name).toBeGreaterThan(20)
      expect(body, `${name}: its gate`).toMatch(gate)
    }
    const APPEND = /messages: \[\.\.\.(\w+)\.messages/g
    const appends = [...body.matchAll(APPEND)].map((m) => m[1]!)
    expect(appends.length).toBeGreaterThan(0)
    for (const a of appends) expect(Object.keys(APPENDS_ON), `fileMessage appends his message on \`${a}\`: list it`).toContain(a)
    // The model's one other append is boxActOn's, on the card he named (fileMessage calls it); every other
    // move of his words is a merge or a split, in the tables above.
    expect([...read(MODEL).matchAll(APPEND)].length - appends.length, 'a new append of his message in the model: list it').toBe(1)
    expect(read(MODEL)).toMatch(/function boxActOn\([^\n]*\n  const withAct: OrgThread = \{ \.\.\.t, messages: \[\.\.\.t\.messages, acted\]/)
  })

  // Every placement under a parent written as Walnut's own writer (withBranch, nameParent), by file.
  const WALNUT_PLACINGS: Record<string, { calls: number; word: string }> = {
    'src/core/org/thread-layers-auto-rules.ts': { calls: 2, word: 'applyAutoPlans: every thread through placeable, so mayAutoPlace, which leaves a thread of his to the agent (holdsHisWords)' },
  }
  it('every placement Walnut writes as its own writer passes the one gate', () => {
    const CALL = /\b(withBranch|nameParent)\s*\(/g
    const found: Record<string, number> = {}
    for (const f of files(SRC)) {
      const text = fs.readFileSync(f, 'utf8')
      for (const m of text.matchAll(CALL)) {
        if (/function\s*$/.test(text.slice(Math.max(0, m.index! - 20), m.index!))) continue
        let depth = 0
        let end = m.index! + m[0].length - 1
        for (; end < text.length; end++) {
          if (text[end] === '(') depth++
          else if (text[end] === ')' && --depth === 0) break
        }
        if (/'agent'|WALNUT_WRITER|WALNUT_PLACES/.test(text.slice(m.index!, end))) found[rel(f)] = (found[rel(f)] ?? 0) + 1
      }
    }
    expect(found, 'a new placement by Walnut\'s own writer: list it with its gate').toEqual(Object.fromEntries(Object.entries(WALNUT_PLACINGS).map(([f, v]) => [f, v.calls])))
    const rules = read('src/core/org/thread-layers-auto-rules.ts')
    expect(fnBody(rules, 'mayAutoPlace')).toMatch(/&& !holdsHisWords\(t\);/)
    const apply = fnBody(rules, 'applyAutoPlans')
    expect([...apply.matchAll(/const threads = placeable\(next, p\.threads, (?:p\.under|null)\);/g)].length).toBe(2)
    expect(rules).toMatch(/function placeable\([\s\S]{0,400}!mayAutoPlace\(file, byId\.get\(id\)\)/)
  })

  // Every merge or split Walnut writes as its own writer ('agent', WALNUT_WRITER: the merges listed in
  // WALNUT_MERGES above, and the timing join check's splits), by the function that makes it: the switch's
  // gate in that function before the call, or the reason it never moves his words (review 2026-12-16, F1:
  // three of Walnut's merges still moved his words with the switch on). A new one fails here until listed.
  const GATE = /\b(holdsHisWords|timingJoinsNow|agentFilesNow)\(/
  const WALNUT_MOVES: Record<string, { gate: true } | { exempt: string }> = {
    'src/core/org/thread-audit-merge.ts#losesNothing': { exempt: 'a pure trial on a copy (would the merge lose anything of his): nothing is written' },
    'src/core/org/thread-one-reply.ts#mergeOneReply': { exempt: 'the node\'s own lines put one reply on every card it merges (the answered check attaches a model-read reply to one card only with the switch on); two cards holding one reply hide it on both' },
    'src/core/org/thread-answered-check.ts#markAnsweredGroup': { gate: true },
    'src/core/org/thread-join-check.ts#moveRemark': { gate: true },
    'src/core/org/thread-join-check.ts#splitJoined': { exempt: 'splits his message out of the thread a timing join put it in, to a card of its own: it moves his words into no other thread' },
  }
  it('every merge or split Walnut writes as its own writer has the switch\'s gate or a reason', () => {
    const CALL = /\b(mergeThreads?|joinFollowUp|mergeAcrossTree|moveThread|splitMessageInto|splitOutRun)\s*\(/g
    const FN = /(?:^|\n)(?:export )?(?:async )?function\s+(\w+)\s*\(/g
    const found = new Set<string>()
    const ungated: string[] = []
    for (const f of files(SRC)) {
      const text = fs.readFileSync(f, 'utf8')
      const fns = [...text.matchAll(FN)].map((m) => ({ name: m[1]!, at: m.index! }))
      for (const m of text.matchAll(CALL)) {
        if (/function\s*$/.test(text.slice(Math.max(0, m.index! - 20), m.index!))) continue
        let depth = 0
        let end = m.index! + m[0].length - 1
        for (; end < text.length; end++) {
          if (text[end] === '(') depth++
          else if (text[end] === ')' && --depth === 0) break
        }
        if (!/'agent'|WALNUT_WRITER/.test(text.slice(m.index! + m[0].length, end))) continue
        const fn = fns.filter((x) => x.at < m.index!).pop()
        const key = `${rel(f)}#${fn?.name ?? '(top level)'}`
        found.add(key)
        const entry = WALNUT_MOVES[key]
        if (entry && 'gate' in entry && !GATE.test(text.slice(fn!.at, m.index!))) ungated.push(`${key}@${m.index}`)
      }
    }
    expect([...found].sort(), 'a new merge or split by Walnut\'s own writer: list it with its gate or the reason it never moves his words').toEqual(Object.keys(WALNUT_MOVES).sort())
    expect(ungated, 'a Walnut merge with no threads_agent_files gate before it in its function').toEqual([])
    for (const [k, v] of Object.entries(WALNUT_MOVES)) if ('exempt' in v) expect(v.exempt.length, k).toBeGreaterThan(20)
  })

  it('a remembered join is made only after a mark the node did not ask is given up', () => {
    const body = fnBody(read('src/core/org/thread-join-due.ts'), 'joinsDue')
    const gate = body.search(/if \(!mark\.turn && !mark\.asked && agentFilesNow\(\)\) \{ drop\('no_turn'\); continue; \}/)
    const merge = body.search(/\bmergeThreads\(/)
    expect(gate, 'the no_turn drop').toBeGreaterThan(0)
    expect(merge).toBeGreaterThan(gate)
    expect(body.match(/\bmergeThreads\(/g)!.length).toBe(1)
  })
})

// threads_chat_first (src/core/org/thread-chat-first.ts, part 2): his chat message is chat until a line of
// the node's takes it. The mark that lets a turn end remove a thread is set in one place, the removal is in
// one place, the join it makes rests on the turn's own lines, and no filing path puts a chat message of his
// into an existing thread.
describe('his chat message is chat until the node tracks it (threads_chat_first)', () => {
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
  const CHAT = 'src/core/org/thread-chat-first.ts'

  it('chatOnly is given a value only in forNowMark', () => {
    // A value written to the field: `chatOnly: <expr>` that is no destructuring (`chatOnly: _x`) and no type (`chatOnly?:`).
    const SETS = /\bchatOnly\s*:\s*(?!_)[A-Za-z0-9'"`]/g
    const found: Record<string, number> = {}
    for (const f of files(SRC)) {
      const text = fs.readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n')
      const n = [...text.matchAll(SETS)].length
      if (n) found[rel(f)] = n
    }
    expect(found, 'a new place that marks a thread chat only: only forNowMark does').toEqual({ 'src/core/org/thread-one-matter.ts': 1 })
    expect(read('src/core/org/thread-one-matter.ts')).toMatch(/export function forNowMark\([\s\S]{0,500}return chatFirstInForce\(\) && input\.asksLines \? \{ forNow: at, chatOnly: at \} : \{ forNow: at \};/)
  })

  it('only thread-chat-first.ts removes a thread, and only one still chat only as read', () => {
    const chat = read(CHAT)
    // The one removal: a flatMap step that drops a thread, behind stillChat and the two marks.
    expect(chat.match(/return \[\];/g), 'one removal step').toHaveLength(1)
    expect(chat).toMatch(/if \(!ids \|\| !t\.forNow \|\| !t\.chatOnly\) return \[t\];\n\s*if \(stillChat\(cur\.threads, t, ids\)\) \{ out\.gone\.push\(t\); return \[\]; \}/)
    expect(chat).toMatch(/export function stillChat\([^)]*\): boolean \{\n\s*if \(!t\.forNow \|\| !t\.chatOnly \|\|/)
    // The turn end reaches it only for a chat-only thread, with the switch on.
    const forNow = read('src/core/org/thread-for-now.ts')
    expect(forNow).toMatch(/else if \(chatFirst && t\.chatOnly\) chatTurn\.push\(t\);/)
    expect(forNow).toMatch(/const chatFirst = chatFirstNow\(\);\n\s*const chatTurn: OrgThread\[\] = \[\];/)
    // Its merge is made only on placeTurn's join, the turn's own lines.
    expect(chat.match(/\bjoinTurn\(/g)).toHaveLength(2)
    expect(chat).toMatch(/const places = placeTurn\(threads, placementLines\(\{ threads: \[\.\.\.threads\] \}, reads\), marked\);/)
    // A turn end with no reply words places and removes nothing (thread-chat-first.ts hadWords).
    expect(chat).toMatch(/if \(!hadWords\(input\)\) \{ for \(const t of marked\) row\(t\.id, \{ by: 'none', how: 'next_end', kept: t\.id \}\); return; \}/)
    expect(chat).toMatch(/else if \(place\.how === 'join'\) \{\n\s*if \(await joinTurn\(input, t, place\.into\)\) \{/)
    // A join the store refuses is a card, never chat (2026-12-17 QA: his question refused as his own was removed).
    expect(chat).toMatch(/\} else \{ opened\.push\(t\.id\); row\(t\.id, \{ by: 'none', how: 'join_refused', kept: t\.id \}\); \}\n\s*\} else chat\.push\(t\);/)
    // The pure rule reads only the turn's lines: no clock, no reading of his words.
    const place = chat.slice(chat.indexOf('export function placeTurn('), chat.indexOf('\n}\n', chat.indexOf('export function placeTurn(')))
    expect(place).not.toMatch(/Date\.|\.at\b|\.text\b|messages/)
    // One order it reads through joinable, never a clock nor his words: whether the decision a thread waits on
    // was asked after his words (threads_explicit_open, thread-one-matter.ts waitsOnHisDecisionFor), so this
    // turn's own needs line does not leave his message as chat (QA 2026-12-18).
    const one = read('src/core/org/thread-one-matter.ts')
    const decidedFor = one.slice(one.indexOf('export function waitsOnHisDecisionFor('), one.indexOf('\n}\n', one.indexOf('export function waitsOnHisDecisionFor(')))
    expect(decidedFor).toMatch(/m\.at < into\.needsAt/)
    expect(decidedFor).not.toMatch(/Date\.|\.text\b/)
  })

  it('behaviour: no chat message of his goes into an existing thread at filing', async () => {
    const { emptyThreads, fileMessage, SAME_CONVERSATION_MS } = await import('../../../src/core/org/threads-model.js')
    const { setAgentFiles, setChatFirst } = await import('../../../src/core/org/thread-agent-files.js')
    const { setOneMatter } = await import('../../../src/core/org/thread-one-matter.js')
    const { setReplyTag } = await import('../../../src/core/org/reply-card-switch.js')
    const { setEachQuestion } = await import('../../../src/core/org/thread-question.js')
    const { setMatterHome } = await import('../../../src/core/org/thread-matter-home-switch.js')
    const T = Date.parse('2026-12-16T09:00:00.000Z')
    const iso = (s: number) => new Date(T + s * 1000).toISOString()
    // A node with an open thread, an answered one (his last message seconds ago) and one waiting on his decision.
    const fixture = () => {
      let f = emptyThreads('garden-sweep')
      const mk = (text: string, sec: number, more: Record<string, unknown>) => {
        const r = fileMessage(f, { text, via: 'chat', sid: 's1', at: iso(sec), asksLines: true })
        f = { ...f, threads: r.file.threads.map((t) => (t.id === r.thread.id ? (({ forNow: _f, chatOnly: _c, ...rest }) => ({ ...rest, ...more }))(t) : t)) }
        return r.thread.id
      }
      mk('Which compost suits the tomato beds?', 0, { state: 'working', title: 'Compost' })
      mk('Order the acme seeds?', 10, { state: 'needs', title: 'Acme seeds', options: ['Order', 'Wait'] })
      mk('When does the tomato label arrive?', 50, { state: 'answered', title: 'Tomato label', reply: 'Tuesday.', replyAt: iso(55) })
      return f
    }
    const subjects = ['compost', 'tomato label', 'acme order', 'the weather', 'tomate \u00e0 la ferme', 'compost bin lid']
    const forms = [(x: string) => `also ${x}`, (x: string) => `and the ${x}?`, (x: string) => `what about ${x}`, (x: string) => `${x}, please check it again tomorrow morning before the rain`, (x: string) => `#2 ${x}`, (x: string) => `${x}`.toUpperCase()]
    const setAll = (on: boolean) => { setOneMatter(on); setReplyTag(on); setAgentFiles(on); setChatFirst(on); setEachQuestion(on); setMatterHome(on) }
    setAll(true)
    try {
      const misfiled: string[] = []
      for (const s of subjects) for (const form of forms) for (const sec of [1, 5, 60, 600]) {
        const text = form(s)
        const r = fileMessage(fixture(), { text, via: 'chat', sid: 's1', at: iso(60 + sec), joinRecent: SAME_CONVERSATION_MS, asksLines: true })
        if (!r.created || !r.thread.chatOnly) misfiled.push(`${JSON.stringify(text)} +${sec}s -> ${r.created ? 'no chatOnly mark' : r.joined ?? 'an existing thread'}`)
      }
      expect(misfiled, 'a filing path put a chat message of his into an existing thread: it is the node\'s to place').toEqual([])
    } finally { setAll(false) }
  })
})
