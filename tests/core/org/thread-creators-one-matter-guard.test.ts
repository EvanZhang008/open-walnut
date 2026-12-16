/**
 * Guard: every way a thread is made for him either asks the one-matter check first (experiment
 * threads_one_matter, src/core/org/thread-one-matter-check.ts) or is named here with why it is not a
 * node opening a card (2026-11-30: 19 of 33 second cards on one matter were opened by the node while
 * a card on it was open; a creator that skips the check brings them back).
 *
 * Read from the source: every call under src/ of a function that makes a thread (the model's
 * openThread, fileMessage, splitThreadMessage, splitMessageInto, moveThreadIn; the store's
 * openNodeThread, fileThreadMessage, writeOwnThreads), by file and the function it is in. A new
 * call fails here until it is listed: checked (and the check is seen on its path), or with a reason.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const SRC = path.join(ROOT, 'src')
const CREATORS = ['openThread', 'openNodeThread', 'fileMessage', 'fileThreadMessage', 'writeOwnThreads', 'splitThreadMessage', 'splitMessageInto', 'moveThreadIn']

/** `checked`: the call's path asks the check (proved below); any other entry says why it is no node opening a card. */
const KNOWN: Record<string, 'checked' | string> = {
  'src/web/routes/org-threads-v1.ts <route> openNodeThread': 'checked',
  'src/core/org/reply-card-decision.ts openNewDecision openNodeThread': 'checked',
  'src/core/org/threads-store.ts openNodeThread openThread': 'checked',
  'src/core/org/threads-store.ts openNodeThreadChecks openThread': 'a dry run of the refusals on a copy: nothing is made',
  'src/core/org/threads-store.ts writeOwn openThread': 'checked',
  'src/core/sessions/status-threads.ts applyThreadLines writeOwnThreads': 'checked',
  'src/core/human-inbox/letter-to-thread.ts fileLetterAsThreadUpdate openNodeThread': 'Walnut\'s own thread for a decision letter (letters_as_threads): it holds the letter\'s buttons and is never merged (notItsWords)',
  'src/core/topics/topic-host.ts openHostThread openNodeThread': 'Walnut\'s own quiet host thread of a topic, out of his sight (quiet_summary)',
  'src/web/routes/org-threads-v1.ts <route> fileThreadMessage': 'his own message (a follow-up he typed): his words, not a node\'s card',
  'src/core/org/thread-reply.ts replyOnThread fileThreadMessage': 'his reply from a card above: his words on a thread named',
  'src/core/org/thread-follow.ts deliverMovedFollowUp fileThreadMessage': 'his words carried to the thread they follow: a thread named',
  'src/core/org/thread-capture.ts prepareThreadCapture fileMessage': 'his chat message, planned on a copy (the store files it)',
  'src/core/org/thread-capture.ts prepareThreadCapture fileThreadMessage': 'his chat message filed',
  'src/core/org/thread-capture.ts askThreadCapture fileThreadMessage': 'his answer filed on the thread opened for the task\'s question (ask_threads): a thread named',
  'src/core/org/threads-store.ts openAskThreadIn openThread': 'Walnut\'s own quiet thread for a task\'s question (ask_threads): pending, holding an ask its report door already checked',
  'src/core/org/threads-store.ts fileThreadMessage fileMessage': 'his own message (the store\'s filing)',
  'src/core/org/threads-store.ts fileThreadMessage fileThreadMessage': 'his own message, filed where its thread moved',
  'src/core/org/threads-store.ts splitThread splitMessageInto': 'a split: he, the node or a check took a message out as its own matter',
  'src/core/org/threads-store.ts splitThread splitThreadMessage': 'a split: he, the node or a check took a message out as its own matter',
  'src/core/org/thread-branch-out.ts branchOutRequest splitThreadMessage': 'a branch out: he or the node moves one request of a thread into a sub-thread under it, a question of the same matter kept under its parent',
  'src/core/org/threads-store.ts moveThreadNow moveThreadIn': 'a move: the same card goes to the node that does its work',
  'src/core/org/thread-tree-merge.ts mergeAcrossTree moveThreadIn': 'a trial move on a copy before a merge: nothing is made',
  'src/core/org/thread-audit-rules.ts mergeTakes moveThreadIn': 'the thread check\'s dry run of that trial move, on a copy of two cards: nothing is made',
  'src/core/org/threads-model.ts carryHisWords splitMessageInto': 'his words carried into the thread they close: no new card',
  'src/core/org/threads-model.ts splitMessageInto splitThreadMessage': 'a split straight into another thread: the one made only carries the message on',
  'src/core/org/organize/merge.action.ts splitBackFile splitThreadMessage': 'a merge of the Organize key taken back: the messages that merge brought in are a thread of their own again, as they were before it; no new matter is made',
  'src/core/org/organize/merge.action.ts splitBackFile splitMessageInto': 'the same split back, for the second message on: into the thread the first one made',
  'src/core/org/thread-join-check.ts moveRemark splitMessageInto': 'a split of a message joined only by its timing',
  'src/core/org/thread-join-check.ts splitOutRun splitThreadMessage': 'a split of messages joined only by their timing',
  'src/core/org/thread-join-check.ts splitOutRun splitMessageInto': 'a split of messages joined only by their timing',
  'src/core/org/thread-join-check.ts splitWhereItIs splitMessageInto': 'a split of a message joined only by its timing, done where it is now',
}

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return files(p)
    return /\.(ts|tsx)$/.test(e.name) ? [p] : []
  })
}
const code = (file: string): string => fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

/** The function a position is in: the nearest `function name(` before it, or `<route>` for a callback at the top level. */
function enclosing(text: string, at: number): string {
  const all = [...text.slice(0, at).matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*[(<]|^\S[^\n]*(\(async \(|=> \{|async \(\) => \{|route\(async)/gm)]
  const m = all.at(-1)
  return m?.[1] ?? '<route>'
}

function calls(): string[] {
  const out = new Set<string>()
  const re = new RegExp(`(?<![\\w.]function\\s)\\b(?:store\\.|threads\\.)?(${CREATORS.join('|')})\\(`, 'g')
  for (const file of files(SRC)) {
    const text = code(file)
    for (const m of text.matchAll(re)) {
      const before = text.slice(Math.max(0, m.index! - 9), m.index!)
      if (/function\s$/.test(before)) continue
      out.add(`${path.relative(ROOT, file)} ${enclosing(text, m.index!)} ${m[1]}`)
    }
  }
  return [...out].sort()
}

const bodyOf = (file: string, fn: string): string => {
  const text = code(path.join(ROOT, file))
  const at = text.search(new RegExp(`function ${fn}[(<]`))
  expect(at, `${file} ${fn}`).toBeGreaterThan(-1)
  const next = text.slice(at + 1).search(/\n(?:export |async function |function )/)
  return next < 0 ? text.slice(at) : text.slice(at, at + 1 + next)
}

describe('every thread made for him asks the one-matter check or says why not', () => {
  it('every creator call under src/ is listed', () => {
    const found = calls()
    const unknown = found.filter((k) => !(k in KNOWN))
    expect(unknown, 'a new way to make a thread: ask refuseSameMatter / sortByMatter on its path, or list it here with why').toEqual([])
    expect(Object.keys(KNOWN).filter((k) => !found.includes(k)), 'stale entries').toEqual([])
    for (const [k, why] of Object.entries(KNOWN)) if (why !== 'checked') expect(why.length, k).toBeGreaterThan(20)
  })

  it('the checked paths hold the check', () => {
    // thread_create's door and a card line's new decision: the open's checks end with the model's verdict.
    expect(bodyOf('src/core/org/threads-store.ts', 'openNodeThreadChecks')).toMatch(/refuseSameMatter\(/)
    expect(bodyOf('src/core/org/threads-store.ts', 'openNodeThread')).toMatch(/openNodeThreadChecks\(/)
    expect(bodyOf('src/core/org/threads-store.ts', 'openNodeThread')).toMatch(/recordMadeCard\(/)
    // Both node doors pass sameSubject, which turns the check on.
    expect(code(path.join(ROOT, 'src/web/routes/org-threads-v1.ts'))).toMatch(/openNodeThread\(task\.id, (?:\{[\s\S]*?\}|input), by, source, \{ sameSubject: true[,}]/)
    expect(bodyOf('src/core/org/reply-card-decision.ts', 'openNewDecision')).toMatch(/openNodeThread\([^)]*\{ sameSubject: true[,}]/)
    // ...and its open reuses the matter read its checks made first: the model is asked once per card.
    expect(bodyOf('src/core/org/reply-card-decision.ts', 'openNewDecision')).toMatch(/const first = await store\.openNodeThreadChecks\([\s\S]*openNodeThread\([^)]*matter: first\.matter/)
    // A status answer's new subjects: checked before the write that opens them...
    expect(bodyOf('src/core/sessions/status-threads.ts', 'applyThreadLines')).toMatch(/sortByMatter\(/)
    // ...opened as given, and the node told which card the check read (a wrong "same" costs him nothing).
    expect(bodyOf('src/core/sessions/status-threads.ts', 'applyThreadLines')).toMatch(/tellSameOpened\(/)
    expect(bodyOf('src/core/org/thread-one-matter-check.ts', 'sortByMatter')).not.toMatch(/\.own\.push|\.elsewhere\.push|fresh: \[\.\.\.checked\.filter/)
    // writeOwnThreads opens only what its one caller planned from those sorted subjects.
    expect(calls().filter((k) => k.endsWith(' writeOwnThreads'))).toEqual(['src/core/sessions/status-threads.ts applyThreadLines writeOwnThreads'])
  })

  // 2026-12-01: a new decision's open ran the checks again, and its whole-card read was not passed on:
  // the model read one hand-in twice (16 s), and the second answer could refuse what the first let through.
  it('every function that runs the open\'s checks and then opens hands the open both reads: matter and whole', () => {
    const pairs: string[] = []
    for (const file of files(SRC)) {
      const text = code(file)
      for (const m of text.matchAll(/(?<![\w.]function\s)\b(?:store\.)?openNodeThreadChecks\(/g)) {
        if (/function\s$/.test(text.slice(Math.max(0, m.index! - 9), m.index!))) continue
        const fn = enclosing(text, m.index!)
        const rel = path.relative(ROOT, file)
        const body = bodyOf(rel, fn)
        const from = body.search(/\b(?:store\.)?openNodeThreadChecks\(/)
        const open = body.slice(from).search(/\b(?:store\.)?openNodeThread\(/)
        if (open < 0) continue
        pairs.push(`${rel} ${fn}`)
        const first = /const (\w+) = await (?:store\.)?openNodeThreadChecks\(/.exec(body)?.[1]
        expect(first, `${rel} ${fn}: keep what the checks answered`).toBeTruthy()
        const call = body.slice(from + open, from + open + 400)
        expect(call, `${rel} ${fn}`).toMatch(new RegExp(`matter: ${first}\\.matter\\b`))
        expect(call, `${rel} ${fn}`).toMatch(new RegExp(`whole: ${first}\\.judged\\b`))
      }
    }
    expect(pairs).toContain('src/core/org/reply-card-decision.ts openNewDecision')
  })
})
