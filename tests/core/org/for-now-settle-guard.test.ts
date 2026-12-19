/**
 * Guard: every way a turn end reaches, or skips, the settle of the threads his messages opened
 * (src/core/org/reply-card.ts turnEndedWith `settle`, src/core/org/thread-for-now.ts settleForNow),
 * read from the source, each skip with its reason.
 *
 * 2026-12-09, production: an end said while a helper of the session still ran (`withheld`) read its
 * card lines and skipped the settle; a session with background helpers ended every turn so, its apart
 * lines in answer to the Stop check's hold were never stored, the mark outlived every turn, and a
 * later turn's Stop check held the same thread again. A new condition on the settle, a new early
 * return, a new caller of the one entry or a new end that reaches no filing hook fails here until it
 * is listed with why the mark does not outlive it.
 *
 * And inside settleForNow every branch of a marked thread takes the mark off with its
 * `one matter: placed` row, hands the thread to a settle that runs in the same end (a chat-only
 * thread: thread-chat-first.ts settleChatFirst), or keeps the mark through a keep function that
 * writes its row, each such function listed with why and with what takes the mark off later. Review 2026-12-09: a skip inside the settle closure, an early
 * return inside settleForNow and a branch that wrote a row but kept the mark each slipped past; the
 * checks are functions of the source, and each is shown failing on a source that does so.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** The code without comment lines (a word in a comment changes nothing). */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n')
/** The body of `export (async )?function <name>(` up to the next top-level closing brace. */
const fnBody = (src: string, name: string) => {
  const at = src.search(new RegExp(`\\n(?:export )?(?:async )?function ${name}\\(`))
  expect(at, `no function ${name}`).toBeGreaterThan(0)
  return src.slice(at, src.indexOf('\n}\n', at))
}

const CARD = code(read('src/core/org/reply-card.ts'))
const ENTRY = fnBody(CARD, 'turnEndedWith')
const FOR_NOW = code(read('src/core/org/thread-for-now.ts'))
const BUILTINS = code(read('src/core/session-hooks/builtins.ts'))
const DERIVE = code(read('src/core/session-hooks/derive/session.ts'))

/** Each term of the settle's own condition, and why an end it is false for leaves no mark behind. */
const SETTLE_TERMS: Record<string, string> = {
  asks: 'a task the status question asks no threads of writes no card lines, so no thread of his is marked there (forNowMark needs the card lines on)',
  '!outrun': 'an end older than one already written: the newer end ran the settle, after it read the same messages',
}
/** Each early return of the one entry, and why that end leaves no mark behind. */
const RETURNS: Record<string, string> = {
  'if (!task || !sessionId) return Promise.resolve(undefined);': 'no task\'s turn: no thread of a task is marked by it',
  'if (!notes && !asks) return Promise.resolve(undefined);': 'a task that keeps no Threads: no thread is filed there, so none is marked',
}
/** The ends the derivation hands to no filing hook (derive/session.ts), and why the mark does not outlive them. */
const NO_HOOK: Record<string, string> = {
  'quiet turn': 'a turn the runner ran for Walnut itself (a side question): no message of his was read by it, the next end of his turn settles',
  'background work active': 'an intermediate result while helpers run: the runner says that end itself as a withheld end, which settles (the case of 2026-12-09)',
  'turn interrupted by user': 'he stopped the turn: no reply answered his message, and the next end, whose reply does, places it (its mark still reads as that turn\'s: no read mark moved)',
  onTurnError: 'an error result: no reply answered his message, and the next end places it, as for an interrupted turn',
}

/** Each return of settleForNow, and why the marks it leaves do not outlive the end. */
const SETTLE_RETURNS: Record<string, string> = {
  'return;': 'the switch is off: every mark left from when it was on went in the write just before',
  'if (!marked.length) return;': 'no thread of this session carries a mark: nothing to settle',
}
/** Each function an end keeps a mark by (`keep<Why>(input, t.id)`, which writes its row), why, and what takes it off later. */
const KEPT: Record<string, { why: string; offBy: string }> = {
  keepUnread: { why: 'no message of his there was read by the ending turn (still queued, or filed after the end): it never answered him', offBy: 'the end of the turn that reads it places it; a later one clears it as stale' },
}

/**
 * Each list a branch hands a marked thread to, settled after the loop in the same end, and what takes its mark off.
 * Its settle's own branches are checked by tests/core/org/thread-for-now-agent-files.test.ts.
 */
const HANDED: Record<string, string> = {
  chatTurn: 'a chat-only thread goes to thread-chat-first.ts settleChatFirst in the same end, which opens it (marks off), joins it, removes it as chat, keeps it as a card (marks off), or keeps its mark as unread or for the next end with reply words, one row each',
}

describe('every way a turn end reaches or skips the settle of the threads his messages opened', () => {
  it('the one entry settles in one place, inside the finally of its queued write, after the lines', () => {
    expect(ENTRY.match(/\bawait settle\(\)/g)).toHaveLength(1)
    expect(ENTRY).toMatch(/const settle = async \(\) => \{[^\n]*\bsettleForNow\(forNow\)/)
    const lines = ENTRY.indexOf('await applyReplyCards(')
    const fin = ENTRY.indexOf('} finally {', lines)
    expect(lines).toBeGreaterThan(0)
    expect(fin, 'the settle runs in the finally, so a write that throws still settles').toBeGreaterThan(lines)
    expect(ENTRY.indexOf('await settle()')).toBeGreaterThan(fin)
    // The settle reads every message of the turn (the hold's answer comes after the reply it held).
    expect(ENTRY).toMatch(/const forNowBase = \{[^\n]*\breplies: input\.replies\b/)
    // Where the last end read up to is read inside the queued write, before this end's lines note their own:
    // two ends of one turn decide one after the other, never on one read (review 2026-12-09).
    const queued = ENTRY.indexOf('void queueCardWrite(')
    const built = ENTRY.indexOf('const forNow: ForNowTurn = { ...forNowBase, after: readBefore(')
    expect(queued).toBeGreaterThan(0)
    expect(built).toBeGreaterThan(queued)
    expect(built).toBeLessThan(lines)
    expect(ENTRY.indexOf('const settle = async')).toBeGreaterThan(built)
  })

  it('the settle closure itself skips nothing', () => {
    expect(closureSkips(ENTRY)).toEqual([])
  })

  it('each term of the settle\'s condition is listed with its reason (a withheld end is no reason)', () => {
    const cond = /if \(([^)]*)\) await settle\(\);/.exec(ENTRY)?.[1]
    expect(cond, 'the settle is not under one plain if').toBeDefined()
    const terms = cond!.split('&&').map((t) => t.trim())
    expect(terms.sort()).toEqual(Object.keys(SETTLE_TERMS).sort())
    expect(terms.some((t) => /withheld/.test(t))).toBe(false)
  })

  it('each early return of the one entry is listed with its reason', () => {
    const returns = [...ENTRY.matchAll(/^.*\breturn\b.*$/gm)].map((m) => m[0].trim()).filter((l) => !/\breturn ended;$/.test(l) && !/=>/.test(l))
    expect(returns.sort()).toEqual(Object.keys(RETURNS).sort())
  })

  it('every call of the one entry is the filing hook\'s (late, withheld, the rest), and none drops the words a withheld end has', () => {
    const calls = [...BUILTINS.matchAll(/\bturnEndedWith\(\{[^\n]*/g)].map((m) => m[0])
    expect(calls).toHaveLength(3)
    for (const c of calls) expect(c, c.slice(0, 80)).toMatch(/\breply: p\.result\b/)
    // No other source file calls it (the filing guard ties each kind of end to these calls: tests/core/org/turn-end-filing-guard.test.ts).
    const others = walk('src').filter((f) => f !== 'src/core/session-hooks/builtins.ts' && f !== 'src/core/org/reply-card.ts' && /\bturnEndedWith\(/.test(code(read(f))))
    expect(others).toEqual([])
  })

  it('each end the derivation hands to no filing hook is listed with its reason', () => {
    const skipped = [...DERIVE.matchAll(/'SESSION_RESULT skipped — ([^']+)'/g)].map((m) => m[1]!)
    const errors = DERIVE.match(/hookPoint: 'onTurnError'/g)?.length ?? 0
    expect(errors).toBeGreaterThan(0)
    expect([...skipped, 'onTurnError'].sort()).toEqual(Object.keys(NO_HOOK).sort())
  })

  it('each return of settleForNow is listed with its reason, and its loop over the marked threads skips none', () => {
    expect(settleReturns(FOR_NOW)).toEqual([])
  })

  it('in settleForNow each branch for a marked thread takes the mark off with its row, hands it to a listed settle, or keeps it for a listed reason', () => {
    expect(branchFaults(FOR_NOW)).toEqual([])
    // Each list a branch hands to is settled in the same end, in the try after the marks are written.
    for (const list of Object.keys(HANDED)) expect(fnBody(FOR_NOW, 'settleForNow')).toMatch(new RegExp(`if \\(${list}\\.length\\) await \\(await import\\('\\./thread-chat-first\\.js'\\)\\)\\.settleChatFirst\\(input, file\\.threads, reads, ${list}, `))
    // Each keep function is the source's own, writes its row, and takes no mark off.
    for (const name of Object.keys(KEPT)) {
      const keep = fnBody(FOR_NOW, name)
      expect(keep, name).toMatch(/log\.task\.info\('one matter: placed', \{[^\n]*how: '\w+'/)
      expect(keep, name).not.toMatch(/writeMarks\(/)
    }
    // The apart branch writes its row on its own line.
    expect(FOR_NOW).toMatch(/row\(t\.id, \{ by: 'session', how: 'apart'/)
  })
})

describe('the guard\'s checks catch what they are for', () => {
  it('a skip inside the settle closure', () => {
    const bad = ENTRY.replace('const settle = async () => { ', 'const settle = async () => { if (input.withheld) return; ')
    expect(bad).not.toBe(ENTRY)
    expect(closureSkips(bad)).not.toEqual([])
  })

  it('an early return inside settleForNow, and a continue in its loop', () => {
    const ret = FOR_NOW.replace('    const at = new Date().toISOString();\n', '    const at = new Date().toISOString();\n    if (input.stopRan) return;\n')
    expect(ret).not.toBe(FOR_NOW)
    expect(settleReturns(ret)).toEqual(['if (input.stopRan) return;'])
    const skip = FOR_NOW.replace('      const placedHere = ', '      if (t.closed) continue;\n      const placedHere = ')
    expect(skip).not.toBe(FOR_NOW)
    expect(settleReturns(skip)).toEqual(['if (t.closed) continue;'])
  })

  it('a branch that writes a row but keeps the mark, and a mark kept for a reason not listed', () => {
    const rowOnly = FOR_NOW.replace('keepUnread(input, t.id);', "row(t.id, { by: 'none', how: 'unread', kept: t.id });")
    expect(rowOnly).not.toBe(FOR_NOW)
    expect(branchFaults(rowOnly)).toHaveLength(1)
    const unlisted = FOR_NOW.replace('keepUnread(input, t.id);', 'keepLater(input, t.id);')
    expect(unlisted).not.toBe(FOR_NOW)
    expect(branchFaults(unlisted)).toHaveLength(1)
  })
})

/** The settle closure's statements that could skip the settle: a return, a condition, a short circuit. */
function closureSkips(entry: string): string[] {
  const line = /const settle = async \(\) => \{(.*)\};\s*$/m.exec(entry)?.[1]
  if (line === undefined) return ['no one-line settle closure']
  return [...line.matchAll(/\breturn\b|\bif\b|&&|\|\||\?(?![.?])|\bthrow\b/g)].map((m) => m[0])
}

/** The returns of settleForNow not listed in SETTLE_RETURNS, and every continue or break in its loop over the marked threads. */
function settleReturns(src: string): string[] {
  const body = fnBody(src, 'settleForNow')
  const loop = body.slice(body.indexOf('for (const t of marked) {'), body.indexOf('    if (clear.length) await writeMarks('))
  const returns = [...body.matchAll(/^.*\breturn\b.*$/gm)].map((m) => m[0].trim()).filter((l) => !Object.keys(SETTLE_RETURNS).includes(l))
  const skips = [...loop.matchAll(/^.*\b(?:continue|break)\b.*$/gm)].map((m) => m[0].trim())
  return [...returns, ...skips]
}

/**
 * The branches of the loop that neither take the mark off with a row (`clear.push(t.id)` and
 * `row(...)`), nor hand the thread to a list settled in the same end (HANDED: `<list>.push(t);`),
 * nor keep it by a function listed in KEPT (`keep<Why>(input, t.id);`).
 */
function branchFaults(src: string): string[] {
  const body = fnBody(src, 'settleForNow')
  const loop = body.slice(body.indexOf('for (const t of marked) {'), body.indexOf('    if (clear.length) await writeMarks('))
  const branches = [...loop.matchAll(/^\s*\}?\s*(?:if|else if|else)\b.*$/gm)].map((m) => m[0].trim())
  expect(branches.length).toBeGreaterThanOrEqual(6)
  return branches.filter((b) => {
    if (/\bclear\.push\(t\.id\)/.test(b)) return !/\brow\(t\.id, \{ by: '\w+', how: '\w+'/.test(b)
    const handed = /\b(\w+)\.push\(t\);/.exec(b)?.[1]
    if (handed && handed in HANDED) return false
    const kept = /\b(keep\w+)\(input, t\.id\);/.exec(b)?.[1]
    return !kept || !(kept in KEPT)
  })
}

function walk(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const p = `${dir}/${e.name}`
    return e.isDirectory() ? walk(p) : /\.ts$/.test(e.name) ? [p] : []
  })
}
