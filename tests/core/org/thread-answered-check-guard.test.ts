/**
 * The class of the 2026-11-25 report ("the answer arrived in the chat, the thread still read as
 * working"; experiment threads_each_question): every path that stores a node's status answer at a
 * turn's end. Each goes through status-question.ts applyStatusAnswer, whose save hands the turn's
 * reply to the answered check (org/thread-answered-check.ts checkTurnAnswers) after the node's own
 * thread lines. Enumerated from the source, so a new way to store a turn's status answer fails here
 * until it is listed, and the check cannot drop out of the save or sit behind the ask's own condition.
 * And its unit of work stays the reply: one model call per reply, whatever the number of threads.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** Every file that stores a turn's status answer, and how many calls it makes. */
const STORERS: Record<string, { calls: number; why: string }> = {
  'src/core/sessions/status-question.ts': { calls: 1, why: 'the status question asked at the turn end (askStatus)' },
  'src/core/session-hooks/builtins.ts': { calls: 1, why: 'the summary self-report, for an engine the question does not ask' },
}

function srcFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name)
    return e.isDirectory() ? srcFiles(rel) : e.name.endsWith('.ts') ? [rel] : []
  })
}

const calls = (src: string, fn: string) => src.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l) && !l.includes(`function ${fn}(`) && new RegExp(`\\b${fn}\\(`).test(l)).length

describe('every stored turn-end status answer reaches the answered check', () => {
  it('every call of applyStatusAnswer( is listed', () => {
    const found: Record<string, number> = {}
    for (const f of srcFiles('src')) {
      const n = calls(read(f), 'applyStatusAnswer')
      if (n) found[f] = n
    }
    expect(found, 'a new place stores a turn\'s status answer: route it through applyStatusAnswer, or call checkTurnAnswers there, and list it here').toEqual(
      Object.fromEntries(Object.entries(STORERS).map(([f, v]) => [f, v.calls])),
    )
  })

  it('the save hands every turn end to the check, after the thread lines, for Main, the leads and tasks alike', () => {
    const src = read('src/core/sessions/status-question.ts')
    const save = src.slice(src.indexOf('async function saveStatusAnswer('), src.indexOf('export function statusQuestionPending('))
    const lines = save.indexOf('await applyThreadLines(')
    const check = save.indexOf('checkTurnVerdict(taskId, sessionId, turnEndedMs, storedAt, opts.turn)')
    // `since` is when the answer was stored, taken right before the check is sent (never when a queued check starts).
    expect(save.lastIndexOf('const storedAt = Date.now()', check)).toBeGreaterThan(lines)
    expect(lines).toBeGreaterThan(0)
    expect(check).toBeGreaterThan(lines)
    const line = save.slice(save.lastIndexOf('\n', check), check)
    // Only a mid-turn answer (no turn ended) skips it; never the org-node condition of the ask's place.
    expect(line).toMatch(/if \(!opts\.midTurn\)/)
    expect(line).not.toMatch(/taskLike/)
  })

  it('one model call per reply, never one per thread (2026-11-25 review: a busy node used a per-thread cap up on other replies)', () => {
    const src = read('src/core/org/thread-answered-check.ts')
    const body = src.slice(src.indexOf('async function checkOnce('), src.indexOf('export function checkTurnAnswers('))
    // The one call, on the whole list, after the reply's dedupe, then one locked write for all it named.
    expect(body.match(/\bjudge\(/g)).toHaveLength(1)
    expect(body).toMatch(/judgedBefore\(taskId, replyKey\(row\)\)[\s\S]*await judge\(listed, prose, taskId\)[\s\S]*markAnsweredGroup\(cur, ids,/)
    expect(body.match(/writeThreadsFor\(/g)).toHaveLength(1)
    expect(body.slice(0, body.indexOf('await judge('))).not.toMatch(/\bfor \(/)
    expect(src).not.toMatch(/PER_THREAD_MAX|PER_TURN_MAX/)
  })

  it('what the list call names is written only after the second read confirmed it', () => {
    const src = read('src/core/org/thread-answered-check.ts')
    const body = src.slice(src.indexOf('async function checkOnce('), src.indexOf('export function checkTurnAnswers('))
    expect(body).toMatch(/await judge\(listed, prose, taskId\)[\s\S]*confirmNamed\(asked, prose, taskId\), left, null\)[\s\S]*const ids = \(sure\?\.yes \?\? \[\]\)\.map\(\(c\) => c\.thread\.id\)[\s\S]*markAnsweredGroup\(cur, ids,/)
    expect(body.match(/\bconst ids\b/g)).toHaveLength(1)
    const confirm = src.slice(src.indexOf('async function confirmNamed('), src.indexOf('function within<T>('))
    // Only a YES that quotes the reply confirms; a NO is a verdict of no answer, no verdict is neither.
    expect(confirm).toMatch(/return readConfirm\(text, prose\);/)
    expect(confirm).toMatch(/yes: read\.filter\(\(_, i\) => verdicts\[i\] === true\), no: read\.filter\(\(_, i\) => verdicts\[i\] === false\)/)
  })
})

/**
 * The class of the 2026-11-29 report: a node's own line for a thread (a card line's waiting) and
 * Walnut's answered check both moved that thread's state on one reply, and the check won. Every
 * writer of a node's own lines notes what it spoke for (org/lines-spoken.ts), and the check reads
 * that record at its list and at its write, so the node's line always wins for that reply.
 */
describe('the node\'s own line wins over the answered check for its reply', () => {
  /** Every writer of a node's own thread lines, and the function that must note them. */
  const LINE_WRITERS: Record<string, string> = {
    'src/core/sessions/status-threads.ts': 'export async function applyThreadLines(',
    'src/core/org/reply-card.ts': 'async function writeCards(',
  }

  it('each writer of a node\'s lines notes the threads they spoke for', () => {
    for (const [f, head] of Object.entries(LINE_WRITERS)) {
      const src = read(f)
      const start = src.indexOf(head)
      expect(start, f).toBeGreaterThan(0)
      const body = src.slice(start, src.indexOf('\n}\n', start))
      expect(body, f).toMatch(/noteLinesSpoken\(/)
    }
  })

  it('every function that writes a line of the status answer\'s kind goes through applyThreadLines or applyReplyCards', () => {
    // writeOwnThreads is the store's write for a node's own lines: only these two call it for lines.
    const found = srcFiles('src').filter((f) => /\bwriteOwnThreads\(/.test(read(f)) && f !== 'src/core/org/threads-store.ts').sort()
    expect(found, 'a new writer of a node\'s own lines: note them with noteLinesSpoken and list it in LINE_WRITERS').toEqual(['src/core/sessions/status-threads.ts'])
  })

  it('the check reads the record at its list and at its write', () => {
    const src = read('src/core/org/thread-answered-check.ts')
    const body = src.slice(src.indexOf('async function checkOnce('), src.indexOf('export function checkTurnAnswers('))
    expect(body).toMatch(/readByNode\(turnCandidates\([^;]*linesSpokenSince\(taskId, replyMs\), turn, by\)/)
    expect(body).toMatch(/markAnsweredGroup\(cur, ids, [^;]*linesSpokenSince\(taskId, replyMs\), turn, by, pick\)/)
    const group = src.slice(src.indexOf('export function markAnsweredGroup('), src.indexOf('export function markAnswered('))
    expect(group).toMatch(/turnCandidates\(file, answer\.at, Date\.parse\(at\), spoken, turn, by\)/)
  })

  // 2026-11-30, production: a reply was attached to a vague question of seven days before, in another thread.
  it('every list of candidates the check reads is bounded to the reply\'s own turn, known before any read', () => {
    const src = read('src/core/org/thread-answered-check.ts')
    const body = src.slice(src.indexOf('async function checkOnce('), src.indexOf('export function checkTurnAnswers('))
    const gate = body.indexOf('if (tagged && !turn) return 0;')
    expect(gate, 'no turn known: nothing read').toBeGreaterThan(0)
    // The turn is the one handed in by value, never looked up by time (review 2026-11-30).
    expect(body).toMatch(/const turn = tagged \? await ended : undefined;/)
    expect(src).not.toMatch(/turnThatEnded/)
    // Each call's arguments, by its parentheses.
    // Each call's arguments, by its parentheses: his questions bound to the turn, his quoted words to
    // the marks this session made by the turn's end (review 2026-12-04, M1).
    const calls: Array<{ at: number; args: string }> = []
    for (const fn of ['answerCandidates(', 'turnCandidates(']) for (let i = body.indexOf(fn); i >= 0; i = body.indexOf(fn, i + 1)) {
      let depth = 0
      let j = i + fn.length - 1
      for (; j < body.length; j++) { if (body[j] === '(') depth++; if (body[j] === ')' && --depth === 0) break }
      calls.push({ at: i, args: body.slice(i + fn.length, j) })
    }
    expect(calls.length).toBeGreaterThanOrEqual(2)
    for (const c of calls) {
      expect(c.at, c.args).toBeGreaterThan(gate)
      expect(c.args, c.args).toMatch(/, turn(, by)?$/)
    }
    // Only with the switch on (review 2026-12-04 round 2): a mark left from when it was on is never read with it off.
    expect(body).toMatch(/const by: QuotedBy \| undefined = \(await handQuotedOn\(\)\) \? \{ sid: sessionId, upTo: new Date\(turnEndedMs\)\.toISOString\(\) \} : undefined;/)
    const tc = src.slice(src.indexOf('export function turnCandidates('), src.indexOf('function shownIds('))
    expect(tc).toMatch(/const asked = answerCandidates\(file, replyAt, nowMs, spoken, turn\);/)
    expect(body.indexOf('rowsSince(')).toBeGreaterThan(gate)
  })
})

/**
 * The class of the 2026-11-26 wrong mark: a small model's word alone changing what a card of his
 * shows. Every module that calls the fast model is listed with what its word can do. One whose YES
 * writes a card's state reads the model's quote against the text it judged (judge-line.ts
 * quotedEvidence); the others only refuse a claim or an ask, tell the node, or file his own words.
 * Enumerated from the source, the whole of src: a new judge fails here until it is listed with its bound.
 */
const JUDGES: Record<string, { does: 'writes a card' | 'refuses a claim' | 'tells the node' | 'files his words' | 'merges two cards' | 'translates what he reads'; why: string }> = {
  'src/core/org/thread-answered-check.ts': { does: 'writes a card', why: 'marks his question answered with the reply: two reads, the second quoting the reply' },
  'src/core/org/thread-seen-check.ts': { does: 'refuses a claim', why: 'a node says he saw an answer; the judge can only refuse it, on the words of his it quotes' },
  'src/core/org/thread-audit-call.ts': { does: 'merges two cards', why: 'the thread check\'s reads: pairs proposed and judged one subject are told to the node; with threads_auto_merge a pair merges only after a second, independent read (MERGE), or with threads_merge_lossless when the merge loses nothing of his by rule; thread_split undoes it. Its matter read only refuses a node\'s new card' },
  'src/core/org/thread-join-check.ts': { does: 'files his words', why: 'which thread his own new message goes under; no answer and no state is written on its word' },
  'src/core/same-ask-meaning.ts': { does: 'refuses a claim', why: 'a node asks him what another card already asks; the judge can only refuse the new ask' },
  'src/core/org/done-has-result.ts': { does: 'tells the node', why: 'a Done card that holds nothing for him goes back to the session once; its next line is written as given' },
  'src/core/org/thread-readable-write.ts': { does: 'translates what he reads', why: 'a readable title and summary of his request beside his words; stored only when a second read says FAITHFUL and the numbers match, no card, state or answer is written on its word' },
  'src/core/sessions/step-translate.ts': { does: 'translates what he reads', why: 'a progress line in another language is shown in his; a translation that still misses his script is dropped, no card or state is written on its word' },
  'src/core/sessions/unclear-ask.ts': { does: 'tells the node', why: 'an ask that does not read alone goes back to the session to rewrite; nothing is written on its word' },
}

describe('a small model\'s word alone never changes what his card shows', () => {
  it('every module that calls the fast model is listed with its bound', () => {
    const found = srcFiles('src').filter((f) => f !== 'src/core/fast-model-call.ts' && /\bcallFastModel\(/.test(read(f))).sort()
    expect(found, 'a new judge: list it here with what its word can do; one that writes a card must check the model\'s quote').toEqual(Object.keys(JUDGES).sort())
  })

  it('a judge whose word merges two cards merges only on two reads, behind its own switch', () => {
    const merge = read('src/core/org/thread-audit-merge.ts')
    // The pair judge said the same (the caller passes only those), then the second read said MERGE.
    // ...and only a pair whose finding names a call the merge takes (repeatFinding) is passed on.
    expect(read('src/core/org/thread-audit.ts')).toMatch(/const f = j\.verdict === 'same' \? repeatFinding\(c, [^;]*\) : null;\s*if \(f\) same\.push[\s\S]*mergeSamePairs\(\{ task, all, same,/)
    expect(merge).toMatch(/if \(!input\.same\.length \|\| !\(await autoMergeOn\(\)\)\) return step;/)
    expect(merge).toMatch(/if \(!byRule && second!\.verdict === 'keep'\)[\s\S]*await mergePair\(/)
    // threads_one_matter: the one exception, a merge that loses nothing of his by rule, checked again on the cards as they are at the write.
    // ...never over a second read's KEEP stored for cards that read the same since.
    expect(merge).toMatch(/const lossless = new Set\(carry \? mergeable\.filter\(\(p\) => !keptBySecond\(p\) && losesNothing\(\.\.\.sides\(p\), input\.now, p\.c\.a\.taskId !== p\.c\.b\.taskId\)/)
    // ...and never across two nodes: there the second read always decides (2026-12-03).
    expect(merge).toMatch(/if \(how\.byRule && !losesNothing\(a, b, now, from\.taskId !== into\.taskId\)\) return \{ refused: 'second_unread' \};/)
    expect(merge).toContain("experimentalEnabled((await getConfig()).experimental, 'threads_auto_merge')")
  })

  it('a merge across the tree is called only where someone decided it: a new caller must be listed with why', () => {
    // Each caller of mergeAcrossTree (thread-tree-merge.ts) and who decides the merge it writes.
    const CALLERS: Record<string, string> = {
      'src/core/org/thread-audit-merge.ts': 'Walnut\'s own merge, only after the refusals and the second read (mergePair, guarded below)',
      'src/core/org/reply-card-merged.ts': 'a node\'s own merge line at its turn end (writeMerges, called by reply-card.ts writeCards)',
      'src/web/routes/org-threads-v1.ts': 'a node\'s or a person\'s own merge_into on PATCH .../threads/:id',
    }
    const calls = (f: string) => read(f).split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).some((l) => /\bmergeAcrossTree\(/.test(l))
    const found = srcFiles('src').filter((f) => f !== 'src/core/org/thread-tree-merge.ts' && calls(f)).sort()
    expect(found, 'a new caller of mergeAcrossTree: list it here with who decides its merge').toEqual(Object.keys(CALLERS).sort())
  })

  it('every merge Walnut writes itself goes through the refusals, the cards read again as they are now', () => {
    const merge = read('src/core/org/thread-audit-merge.ts').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
    const writes = /\b(?:store\.mergeThread|mergeAcrossTree)\(/g
    const at = merge.indexOf('async function mergePair(')
    expect(at).toBeGreaterThan(-1)
    const end = merge.indexOf('\n}\n', at)
    const body = merge.slice(at, end)
    // A merge written anywhere else in the file is a path past the refusals.
    expect((merge.match(writes) ?? []).length, 'a merge write outside mergePair').toBe((body.match(writes) ?? []).length)
    const first = body.search(writes)
    expect(first).toBeGreaterThan(-1)
    for (const check of ['pairRefusal(a, b, now) ?? sightRefusal(a, b, now)', 'oneLayer(', 'losesNothing(a, b, now, from.taskId !== into.taskId)']) {
      const i = body.indexOf(check)
      expect(i, check).toBeGreaterThan(-1)
      expect(i, `${check} before the write`).toBeLessThan(first)
    }
    // mergePair runs only in the one loop that held every second_unread and second_keep first.
    expect([...merge.matchAll(/\bmergePair\(/g)].length).toBe(2)
  })

  it('a judge whose word writes a card reads the model\'s quote against the text', () => {
    for (const [f, j] of Object.entries(JUDGES)) {
      if (j.does !== 'writes a card') continue
      const src = read(f)
      expect(src, f).toMatch(/import \{[^}]*\bquotedEvidence\b[^}]*\} from '\.\/judge-line\.js'/)
      expect(src, f).toMatch(/quotedEvidence\(answer, true\)\.some\(/)
    }
  })
})
