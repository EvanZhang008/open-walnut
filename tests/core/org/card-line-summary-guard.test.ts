/**
 * Guard, the class: a card line's write sets a thread's summary over the fuller word the session's
 * own op wrote (2026-12-02, production, two cards: a later turn's answered line, and a line in the
 * op's own turn right after a restart; src/core/org/reply-card-op.ts,
 * src/core/sessions/status-thread-line.ts lineSummary).
 *
 * Read from the source, not listed by hand:
 *  (a) every store write the card-line modules make (patchThread, updateThread, openThread,
 *      openNodeThread, openNodeThreadChecks, writeOwnThreads, writeThreadsFor) in
 *      src/core/org/reply-card*.ts, src/core/sessions/status-thread*.ts and status-threads.ts, by
 *      the function that makes it: a new one fails here until it is named below; so does any other
 *      use of those names there than a call, an import or destructure under the same name, or a
 *      type (an alias, `const write = store.patchThread`, would call a store write unseen);
 *  (b) every place in the two modules that build a line's patch (status-thread-line.ts,
 *      reply-card-decision.ts) that sets `reply` (the summary), by function and expression: each
 *      goes through the rule (RULE, and the function is checked to reach it) or is an exception
 *      with its reason (EXEMPT). A new one with neither fails; so does an entry nothing matches, and
 *      so does any assignment of a summary there (`patch.reply = x`).
 *  (c) the status-question path (2026-12-02: a status answer's line replaced the op's summary of
 *      the turn it was about): every call in src of a line planner (planThreadWrites, lineOutcome,
 *      patchForLine) outside its own module is named, and every applyThreadLines call either writes a
 *      reply's card lines (held to the rule by cardLines) or hands the status answer's turn bound on;
 *      planThreadWrites asks opWroteThisTurn before it plans a line. A call is read by its brackets
 *      (callArgs), never by its line, so one written over several lines is checked the same. The
 *      planners' calls inside status-thread-line.ts itself are skipped by design: they are the
 *      planner's own steps, after planThreadWrites asked opWroteThisTurn (checked below).
 * What it cannot see: a summary built in one of those modules as a whole object and spread into a
 * patch (`...own.patch`: lineSummary's, checked by the functions RULE trusts),
 * and a module outside these that is handed a line's words to write.
 * The rule itself: a state line is held by cardLines' opWroteThisTurn before it is planned; a
 * decision line by applyNeedsCard's, before needsPatch; a later line's words by lineSummary.
 * Its behaviour is tests/core/org/reply-card-op.test.ts, tests/core/sessions/status-thread-line-own.test.ts
 * and tests/e2e/reply-card-op-stands.test.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const read = (f: string) => fs.readFileSync(path.join(process.cwd(), f), 'utf8')
const ORG = 'src/core/org'
const SESSIONS = 'src/core/sessions'
const lineModules = (): string[] => [
  ...fs.readdirSync(ORG).filter((f) => /^reply-card.*\.ts$/.test(f)).map((f) => `${ORG}/${f}`),
  ...fs.readdirSync(SESSIONS).filter((f) => /^status-thread(s|-.*)?\.ts$/.test(f)).map((f) => `${SESSIONS}/${f}`),
]

/** The function each offset of `src` sits in (the nearest declaration above it). */
function fnAt(src: string, at: number): string {
  const before = src.slice(0, at)
  const all = [...before.matchAll(/\n(?:export )?(?:async )?function (\w+)\(/g)]
  return all.length ? all[all.length - 1][1] : '<top>'
}
/** The text of one function, from its declaration to the next top-level one. */
function body(src: string, name: string): string {
  const at = src.search(new RegExp(`\\n(?:export )?(?:async )?function ${name}\\(`))
  expect(at, name).toBeGreaterThanOrEqual(0)
  const next = src.slice(at + 1).search(/\n(?:export |function |async function |const |\/\*\*)/)
  return src.slice(at, next < 0 ? undefined : at + 1 + next)
}

const WRITES = /\b(patchThread|updateThread|openThread|openNodeThread|openNodeThreadChecks|writeOwnThreads|writeThreadsFor)\(/g

/** (a) Each store write of a card-line module, `file fn write`, with what holds it to the rule. */
const STORE_WRITES: Record<string, string> = {
  'src/core/org/reply-card-decision.ts applyCloseCard patchThread': 'a close on his own words: EXEMPT below (applyCloseCard)',
  'src/core/org/reply-card-decision.ts applyNeedsCard patchThread': 'after its opWroteThisTurn check (checked below)',
  'src/core/org/reply-card-decision.ts giveLineQuestion writeThreadsFor': 'a line that yielded to the op: only the question of a card the op gave none, never its summary, state or choices',
  'src/core/org/reply-card-decision.ts openNewDecision openNodeThreadChecks': 'reached only from applyNeedsCard, after its check',
  'src/core/org/reply-card-decision.ts openNewDecision patchThread': 'reached only from applyNeedsCard, after its check',
  'src/core/org/reply-card-decision.ts openNewDecision openNodeThread': 'reached only from applyNeedsCard, after its check',
  'src/core/org/reply-card.ts writeCards patchThread': 'a line\'s under="..." (threads_layers): the patch is branch_of alone, it sets no summary',
  'src/core/org/reply-card-op.ts writeStaysUp patchThread': 'a state line under the decision its turn\'s op asked: the patch is the latest line alone, it sets no summary',
  'src/core/org/reply-card-until.ts writeUntil patchThread': 'a line\'s until="...": the patch is the snooze alone, it sets no summary',
  'src/core/sessions/status-threads.ts applyThreadLines writeOwnThreads': 'plans with planThreadWrites, whose summaries are (b); a reply\'s lines reach it only through cardLines\' check',
}

/** (b) Each `reply` a line's patch sets, `file fn: expression`: through the rule, or why not. */
const RULE: Record<string, string> = {
  'src/core/sessions/status-thread-line.ts lineSummary: reply: words': 'the rule itself: no own result holds, so the words are the summary as before',
  'src/core/sessions/status-thread-line.ts lineSummary: reply: now': 'the card\'s own words, said again: the summary stays as it is',
  'src/core/sessions/status-thread-line.ts overResult: reply: words': 'the rule itself: the words over a result he has not read, which stands as a reply of its own',
  'src/core/org/reply-card-decision.ts needsPatch: reply: c.summary': 'built only by applyNeedsCard, after its opWroteThisTurn check',
  'src/core/org/reply-card-decision.ts needsPatch: reply: \'\'': 'built only by applyNeedsCard, after its opWroteThisTurn check',
  'src/core/org/reply-card-decision.ts needsPatch: reply: part': 'threads_reply_is_card: the reply\'s words above a decision line with no summary; built only by applyNeedsCard, after its opWroteThisTurn check',
  'src/core/org/reply-card-decision.ts askedAgainWhole: reply: words': 'a decision he wrote on, asked again by a line that names it: the line\'s words are the decision\'s now, whole, and the older ones stay in the message that asked before',
  'src/core/org/reply-card-decision.ts askedAgainWhole: reply#1': 'a decision he wrote on, asked again by the first line after his words: what the line says, then that decision\'s own words whole',
  'src/core/org/reply-card-decision.ts standingNews: reply#1': 'a line that asks the decision standing there again: that decision\'s own words whole, with what the line adds after them in the same turn; in a later turn the line\'s words, whole',
  'src/core/sessions/status-thread-line.ts linePatch: reply#1': 'threads_reply_is_card: a done line\'s words are the chat reply itself (line.part), planned only past cardLines\' opWroteThisTurn check',
  'src/core/sessions/status-thread-line.ts linePatch: reply#2': 'threads_reply_is_card: a state line\'s words are the chat reply itself (line.part), planned only past cardLines\' opWroteThisTurn check',
  'src/core/org/reply-card-decision.ts openNewDecision: reply: patch.reply': 'reached only from applyNeedsCard, after its check; a new thread holds no op\'s summary',
  'src/core/org/reply-card-decision.ts openNewDecision: reply: card.since ?? \'\'': 'reached only from applyNeedsCard, after its check',
}
const EXEMPT: Record<string, string> = {
  'src/core/sessions/status-thread-line.ts readablePlan: reply: verdict.fill': 'a card with nothing to read (thread-answered-readable.ts): no fuller word of the op stands on it, so an answered or done line\'s own words (through lineWords) become its description',
  'src/core/sessions/status-thread-line.ts closes: reply#1': 'the one close of a done line: he acknowledged or reacted to its result, or the node opened the subject itself; its words are nothing for him by the line\'s own word',
  'src/core/sessions/status-thread-line.ts planThreadWrites: reply: words': 'the words of the chat reply itself (its part), or of a subject that opens with them: no fuller word stands under them',
  'src/core/org/reply-card-decision.ts closeReply: reply: c.summary': 'he asked to close it in his own words (user_words): the card closes on his word',
  'src/core/org/reply-card-decision.ts closeReply: reply: words': 'the same close, on a line that also held an answer of the reply (CardTag close files): that answer is filed as the card closes on his word',
}

/** Every summary set in a line's patch: `file fn: expression`, a repeated expression in one function numbered. */
function summariesSet(): string[] {
  const out: string[] = []
  for (const file of [`${SESSIONS}/status-thread-line.ts`, `${ORG}/reply-card-decision.ts`]) {
    const src = read(file)
    const seen = new Map<string, number>()
    // `reply: <value>` or a shorthand `{ reply }`, never a type (`reply: string`) or a read (`t.reply`).
    for (const m of src.matchAll(/(?<![.\w'])reply\s*:(?!\s*string\b)\s*([^,}\n]+?)\s*(?=[,}])|(?<=\{\s*)reply(?=\s*[,}])|(?<=,\s*)reply(?=\s*\})/g)) {
      const fn = fnAt(src, m.index!)
      const expr = m[1] ? `reply: ${m[1].trim()}` : 'reply'
      const key = `${file} ${fn}: ${expr}`
      const n = (seen.get(key) ?? 0) + 1
      seen.set(key, n)
      out.push(m[1] ? key : `${key}#${n}`)
    }
    // An assignment writes a summary too, whatever it is assigned on.
    for (const m of src.matchAll(/\.reply\s*=(?!=)\s*([^;\n]+)/g)) out.push(`${file} ${fnAt(src, m.index!)}: .reply = ${m[1].trim()}`)
  }
  return out
}

/** Every src file's text, by its path under src. */
const srcFiles = (): Array<[string, string]> => fs.readdirSync('src', { recursive: true }).map(String).filter((f) => f.endsWith('.ts')).map((f) => [f, read(path.join('src', f))])

/**
 * (c) The arguments of the call whose `(` ends at `open`, split at its own commas: brackets nest and
 * strings are skipped, so a call over several lines, or with a call or object in an argument, reads whole.
 */
function callArgs(src: string, open: number): string[] {
  const args: string[] = []
  let depth = 0, from = open, quote = ''
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) { if (depth === 0) { args.push(src.slice(from, i)); break } depth-- }
    else if (c === ',' && depth === 0) { args.push(src.slice(from, i)); from = i + 1 }
  }
  return args.map((a) => a.trim()).filter((a, i, all) => a || i < all.length - 1)
}
/** (c) The latest `const bound =` before `at` in its function builds it with answerBound or turnBound. */
function boundBuilt(src: string, at: number): boolean {
  const fn = src.lastIndexOf(`function ${fnAt(src, at)}(`, at)
  const decls = [...src.slice(fn, at).matchAll(/\bconst bound = ([^;]*);/g)]
  return !!decls.length && /\b(answerBound|turnBound)\(/.test(decls[decls.length - 1][1])
}
/** (c) A reply's card lines (held by cardLines), or a status answer's lines with its turn bound last. */
const passesBound = (args: string[]): boolean => args[3] === "'reply card lines'" || (args.length >= 8 && args[7] === 'bound')

/** (c) Each call of a line planner outside status-thread-line.ts, `file fn planner`, with what holds it to the rule. */
const PLANNER_CALLS: Record<string, string> = {
  'core/org/card-opened-for-line.ts openedByLines planThreadWrites': 'which closed cards the lines cardLines gave will open: cardLines held them to the op rule already, and nothing is written by this plan',
  'core/sessions/status-threads.ts applyThreadLines planThreadWrites': 'hands on `op`, the status answer\'s bound, for every line that is not a reply\'s card line',
}

describe('class guard: no card line sets a summary over the op\'s fuller word unchecked', () => {
  it('(c) reads a call by its brackets, not its line', () => {
    const src = 'await applyThreadLines(\n  taskId,\n  fields(a, b),\n  report,\n  undefined,\n  sid,\n  scope,\n  { outcomes: [] },\n  bound,\n)\nnext()'
    const args = callArgs(src, src.indexOf('(') + 1)
    expect(args).toEqual(['taskId', 'fields(a, b)', 'report', 'undefined', 'sid', 'scope', '{ outcomes: [] }', 'bound'])
    expect(passesBound(args)).toBe(true)
    expect(passesBound(callArgs('applyThreadLines(t, f, r, undefined, sid, scope, undefined)', 17))).toBe(false)
    expect(passesBound(callArgs("applyThreadLines(t, f, undefined, 'reply card lines', undefined, undefined, said)", 17))).toBe(true)
    expect(callArgs("x(')', \"(\", `a,b`)", 2)).toEqual(["')'", '"("', '`a,b`'])
    const built = (decl: string) => { const f = `\nasync function f() {\n${decl}  await applyThreadLines(a, b, c, undefined, sid, s, undefined, bound)\n}`; return boundBuilt(f, f.indexOf('applyThreadLines')) }
    expect(built('  const bound = opts.bound ?? answerBound(sid, rec, ms);\n')).toBe(true)
    expect(built('  const bound = turnBound(sid, prev);\n')).toBe(true)
    expect(built('  const bound = { sid };\n')).toBe(false)
    expect(built('')).toBe(false)
  })

  it('(c) the status answer\'s lines go through the op rule too', () => {
    const found = new Set<string>()
    const writes: string[] = []
    for (const [f, src] of srcFiles()) {
      if (f === 'core/sessions/status-thread-line.ts') continue
      for (const m of src.matchAll(/\b(planThreadWrites|lineOutcome|patchForLine)\(/g)) {
        const lineStart = src.lastIndexOf('\n', m.index!) + 1
        if (/^\s*(\*|\/\/)/.test(src.slice(lineStart, m.index!))) continue
        found.add(`${f} ${fnAt(src, m.index!)} ${m[1]}`)
      }
      for (const m of src.matchAll(/\bapplyThreadLines\(/g)) {
        const lineStart = src.lastIndexOf('\n', m.index!) + 1
        if (/^\s*(\*|\/\/)/.test(src.slice(lineStart, m.index!)) || /function applyThreadLines\($/.test(src.slice(lineStart, m.index! + 'applyThreadLines('.length))) continue
        const args = callArgs(src, m.index! + m[0].length)
        if (!passesBound(args)) writes.push(`${f}: applyThreadLines(${args.join(', ')})`)
        // The bound handed on is one the op rule builds, not any value under that name.
        else if (args[3] !== "'reply card lines'" && !boundBuilt(src, m.index!)) writes.push(`${f}: applyThreadLines(..., bound) with a bound not built by answerBound or turnBound`)
      }
    }
    expect([...found].filter((k) => !PLANNER_CALLS[k]), 'a new caller of a line planner: hand it the turn bound (reply-card-op.ts) and name it here').toEqual([])
    expect(Object.keys(PLANNER_CALLS).filter((k) => !found.has(k)), 'named, and no longer called').toEqual([])
    expect(writes, 'a status answer\'s lines written with no turn bound: pass answerBound\'s bound').toEqual([])
    const threads = read(`${SESSIONS}/status-threads.ts`)
    expect(body(threads, 'applyThreadLines')).toMatch(/planThreadWrites\(cur, a\.lines, \[\], a\.marks, !from, from \? undefined : op(?:, undefined, vouched)?\)/)
    const plan = body(read(`${SESSIONS}/status-thread-line.ts`), 'planThreadWrites')
    expect(plan.indexOf('opWroteThisTurn(t, op)')).toBeGreaterThan(0)
    expect(plan.indexOf('opWroteThisTurn(t, op)')).toBeLessThan(plan.indexOf('lineOutcome('))
  })

  it('(a) every store write of a card-line module is named, and none named is gone', () => {
    const found = new Set<string>()
    for (const file of lineModules()) {
      const src = read(file)
      for (const m of src.matchAll(WRITES)) {
        // A definition or a comment is no call.
        const lineStart = src.lastIndexOf('\n', m.index!) + 1
        const text = src.slice(lineStart, src.indexOf('\n', m.index!))
        if (/^\s*(\*|\/\/)/.test(text) || /function \w+\($/.test(src.slice(lineStart, m.index! + m[0].length))) continue
        found.add(`${file} ${fnAt(src, m.index!)} ${m[1]}`)
      }
    }
    expect([...found].filter((k) => !STORE_WRITES[k]), 'a new store write in a card-line module: hold it to the rule and name it here').toEqual([])
    // Any other use of a write's name: a call through an alias would be unseen above.
    const aliases: string[] = []
    for (const file of lineModules()) {
      const src = read(file)
      for (const m of src.matchAll(new RegExp(WRITES.source.replace('\\(', '\\b'), 'g'))) {
        const at = m.index!
        const lineStart = src.lastIndexOf('\n', at) + 1
        if (/^\s*(\*|\/\/)/.test(src.slice(lineStart, at))) continue
        const after = src.slice(at + m[0].length)
        const before = src.slice(Math.max(0, at - 80), at)
        const call = /^\(/.test(after)
        const sameName = /^\s*[,}]/.test(after) && /[{,]\s*$/.test(before)
        const type = /typeof import\([^)]*\)\.$/.test(before)
        const declared = /function $/.test(before)
        if (!call && !sameName && !type && !declared) aliases.push(`${file} ${fnAt(src, at)} ${src.slice(lineStart, src.indexOf('\n', at)).trim().slice(0, 100)}`)
      }
    }
    expect(aliases, 'a store write used under another name: call it by its own name, so this guard sees the call').toEqual([])
    expect(Object.keys(STORE_WRITES).filter((k) => !found.has(k)), 'named, and no longer made').toEqual([])
  })

  it('(b) every summary a line\'s patch sets goes through the rule or is an exception with its reason', () => {
    const set = summariesSet()
    expect(set.length).toBeGreaterThan(5)
    expect(set.filter((k) => !RULE[k] && !EXEMPT[k]), 'a new summary from a line: through the rule (RULE) or why not (EXEMPT)').toEqual([])
    expect([...Object.keys(RULE), ...Object.keys(EXEMPT)].filter((k) => !set.includes(k)), 'an entry nothing matches').toEqual([])
    for (const [k, why] of Object.entries(EXEMPT)) expect(why.length, k).toBeGreaterThan(30)
  })

  it('the functions RULE trusts reach the rule', () => {
    const line = read(`${SESSIONS}/status-thread-line.ts`)
    expect(body(line, 'linePatch')).toMatch(/lineSummary\(t, reply, settled\)/)
    expect(body(line, 'lineSummary')).toMatch(/ownResult\(t\)[\s\S]*words_over: true/)
    // The fallback of a refused close keeps the result too.
    expect(body(line, 'planThreadWrites')).toMatch(/lineSummary\(t, words\)/)
    const decision = read(`${ORG}/reply-card-decision.ts`)
    const apply = body(decision, 'applyNeedsCard')
    expect(apply.indexOf('opWroteThisTurn(')).toBeGreaterThan(0)
    expect(apply.indexOf('opWroteThisTurn(')).toBeLessThan(apply.indexOf('needsPatch('))
    // needsPatch and openNewDecision are built nowhere else in src, but a decision line for a thread another node holds (card-line-below.ts).
    const callers = (name: string) => fs.readdirSync('src', { recursive: true }).map(String).filter((f) => f.endsWith('.ts'))
      .flatMap((f) => [...read(path.join('src', f)).matchAll(new RegExp(`\\b${name}\\(`, 'g'))].map(() => f))
    expect(callers('needsPatch').sort()).toEqual(['core/org/card-line-below.ts', 'core/org/reply-card-decision.ts', 'core/org/reply-card-decision.ts'])
    expect(callers('openNewDecision').sort()).toEqual(['core/org/reply-card-decision.ts', 'core/org/reply-card-decision.ts'])
    // A state line is planned only past cardLines' check.
    const card = read(`${ORG}/reply-card.ts`)
    const lines = body(card, 'cardLines')
    // With the reply's part the line goes on, the op's summary kept as its latest line (review round 2, S5).
    expect(lines).toMatch(/const opWrote = opWroteThisTurn\(t, op\);[\s\S]*?if \(opWrote && !part\.part\) \{[\s\S]*?\} else \{[\s\S]*?threads\.push\(/)
    expect(lines.match(/threads\.push\(/g)).toHaveLength(1)
    // Both decision callers pass the turn's bound.
    expect(card).toMatch(/applyNeedsCard\(task\.id, sessionId, c, bound(?:, saidOut, answers, x\.saw\.queued)?\)/)
  })
})
