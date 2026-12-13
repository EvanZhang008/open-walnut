/**
 * Guard: every path that hands work to another task hands one of the user's Threads on with it
 * (src/core/org/thread-follow.ts; 2026-11-08, the user, after a thread stayed with a VP that had
 * passed its work to another: "why this is ehre ... should go to walnut vp").
 *
 * Fails when
 *   - a route that sends a message to a task, starts one or creates one for a caller does not call
 *     handOffThread (or is not listed below as a person's own surface, with why);
 *   - an op that reaches one of those routes takes no `thread` argument;
 *   - a route in HANDOFF_ROUTES stops calling it;
 *   - the follow rule stops listening to task and thread changes (a task moved by any path);
 *   - a path that delivers a session's send on its host (host_call_entry, the daemon's own answers)
 *     does not journal the send's hand-off, or the Mac's drain stops handing the thread on from it
 *     (2026-12-11: ten named hand-offs between two sessions of one host tagged no thread).
 * Counted from the source, so a new send, start or create path fails here until it hands the thread on.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { HANDOFF_ROUTES, HOST_HANDOFF_PATHS } from '../../../src/core/org/thread-handoff-run.js'
import { getOp, listOps } from '../../../src/ops/index.js'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** Code lines only: comments name these calls too. */
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')

/** Route files whose sender keeps no Threads (a person's own surface, a triage run), with why. */
const NO_THREAD_SURFACES: Record<string, string> = {
  'src/web/routes/notifications.ts': 'a notification action the user taps starts the task as his own',
  'src/web/routes/quick-input-v1.ts': 'the user\'s quick input box starts his own task',
  'src/web/routes/sessions.ts': 'the session panel\'s launch, a person\'s own start',
  'src/web/routes/triage-rules-v1.ts': 'an Inbox Triage run routing a mail item to a standing rule\'s task; a triage run keeps no Threads',
}

const SEND_RE = /\b(performSessionSend|startSessionForTask|quickStartSession)\(/

function routeFiles(dir = 'src/web/routes'): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...routeFiles(rel))
    else if (e.name.endsWith('.ts')) out.push(rel)
  }
  return out
}

describe('every route that hands work to a task hands the thread on', () => {
  it('each send, start or create route calls handOffThread, or its sender keeps no Threads', () => {
    const missing: string[] = []
    for (const rel of routeFiles()) {
      const src = code(read(rel))
      if (!SEND_RE.test(src)) continue
      if (src.includes('handOffThread(')) continue
      if (NO_THREAD_SURFACES[rel]) continue
      missing.push(rel)
    }
    expect(missing, 'route files that send, start or create work without handing the thread on (core/org/thread-handoff-run.ts handOffThread)').toEqual([])
  })

  it('the routes the rule names still call it', () => {
    for (const r of HANDOFF_ROUTES) expect(code(read(r.file)), r.file).toContain('handOffThread(')
  })

  it('a surface listed here still exists and still sends (else drop it from the list)', () => {
    for (const rel of Object.keys(NO_THREAD_SURFACES)) expect(SEND_RE.test(code(read(rel))), rel).toBe(true)
  })
})

describe('every op that reaches one of those routes takes `thread`', () => {
  const HANDOFF_CALL = /call\(\s*'POST',\s*'\/messages'|startTask\(|call\(\s*'POST',\s*'\/tasks'\s*,/
  it('found from the source: an op whose handler sends, starts or creates', () => {
    const names: string[] = []
    for (const e of fs.readdirSync(path.join(ROOT, 'src/ops'))) {
      if (!e.endsWith('.ts')) continue
      const src = read(`src/ops/${e}`)
      for (const block of src.split('defineOp({').slice(1)) {
        const name = /\bname:\s*'([a-z_]+)'/.exec(block)?.[1]
        if (name && HANDOFF_CALL.test(code(block))) names.push(name)
      }
    }
    expect(names).toEqual(expect.arrayContaining(['task_start', 'task_create', 'org_send']))
    for (const name of names) expect(Object.keys(getOp(name)?.input ?? {}), name).toContain('thread')
  })

  it('found from the registry: an op bound to a hand-off route', () => {
    const paths = new Set(HANDOFF_ROUTES.map((r) => `${r.method} ${r.path}`))
    const bound = listOps().filter((op) => [op.bind, ...(op.routes ?? [])].some((b) => b && paths.has(`${b.method} ${b.path}`)))
    expect(bound.map((o) => o.name)).toEqual(expect.arrayContaining(['task_send', 'org_send']))
    for (const op of bound) expect(Object.keys(op.input ?? {}), op.name).toContain('thread')
  })
})

describe('a task moved by any path moves its thread', () => {
  it('the follow rule listens to every task change and to the threads, and runs on a clock too', () => {
    const src = code(read('src/core/org/thread-follow.ts'))
    for (const ev of ['TASK_CREATED', 'TASK_UPDATED', 'TASK_COMPLETED', 'ORG_THREADS_CHANGED']) expect(src).toContain(`EventNames.${ev}`)
    expect(src).toMatch(/setInterval\(/)
    expect(code(read('src/web/server.ts'))).toContain('startThreadFollow()')
  })
})

/** Every src file whose code calls `name(`. */
function callersOf(name: string, dir = 'src'): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...callersOf(name, rel))
    else if (e.name.endsWith('.ts') && code(read(rel)).includes(`${name}(`)) out.push(rel)
  }
  return out
}

/** Where `marker` stands in `src`; fails when it is not there (a marker that moved must not pass by accident). */
function at(src: string, marker: string | RegExp, what: string, from = 0): number {
  const i = typeof marker === 'string' ? src.indexOf(marker, from) : src.slice(from).search(marker) + from
  expect(i, `${what}: ${String(marker)} not found`).toBeGreaterThanOrEqual(from)
  return i
}

describe('every hand-off goes through the one-id decision (threads_one_id, src/core/org/thread-one-id.ts)', () => {
  it('handOffThread asks the decision for a named thread before it links it or moves it anywhere', () => {
    const src = code(read('src/core/org/thread-handoff-run.ts'))
    const start = at(src, 'export async function handOffThread(', 'handOffThread')
    const body = src.slice(start)
    const decide = at(body, 'sameIdDecision(', 'handOffThread calls sameIdDecision (thread-handoff.ts, the one caller of oneIdDecision)')
    expect(decide, 'before the link (add_tasks)').toBeLessThan(at(body, 'add_tasks', 'the link'))
    expect(decide, 'before any move').toBeLessThan(at(body, 'runMove(', 'the move'))
  })

  it('the rule lives in one place: only handOffThread decides, and every caller hands it the named thread', () => {
    expect(callersOf('oneIdDecision').filter((f) => f !== 'src/core/org/thread-one-id.ts')).toEqual(['src/core/org/thread-handoff.ts'])
    // The decision before the send (the handing message's line) and the one at the move are the same function.
    expect(code(read('src/core/org/thread-handoff.ts')).match(/sameIdDecision\(/g)?.length).toBe(2)
    const callers = callersOf('handOffThread').filter((f) => f !== 'src/core/org/thread-handoff-run.ts')
    expect(callers.sort()).toEqual(HANDOFF_ROUTES.map((r) => r.file).sort())
    for (const rel of callers) {
      const src = code(read(rel))
      const i = at(src, 'handOffThread(', rel)
      const call = src.slice(i, i + 240)
      expect(call, rel).toMatch(/threadId:/)
    }
  })

  it('a create tells the new task which thread it holds (it had no session when the thread moved)', () => {
    expect(code(read('src/ops/tasks.ts'))).toContain('sameIdLineFor(')
  })

  it('every route that sends the handing message itself puts the line in it before the send, and tells the move so', () => {
    // POST /tasks sends no message: its op puts the line in the first one (above).
    for (const r of HANDOFF_ROUTES.filter((x) => x.path !== '/tasks')) {
      const src = code(read(r.file))
      const line = at(src, 'sameIdLineBeforeSend(', `${r.file} decides before the send`)
      expect(line, `${r.file}: before the send`).toBeLessThan(at(src, /performSessionSend\(|startSessionForTask\(/, `${r.file} sends`))
      expect(src, r.file).toContain('withSameIdLine(')
      expect(src.slice(at(src, 'handOffThread(', r.file)), r.file).toMatch(/told:/)
    }
  })
})

describe('work handed on with no thread named still puts the task on his card (thread-handoff.ts awaitingThreads)', () => {
  /** Hand-off routes that guess no thread, with why. */
  const NAMED_ONLY: Record<string, string> = {
    'src/web/routes/api-v1.ts': 'a create starts no work by itself: the start that follows it goes through the start route, which links',
  }
  const callOf = (rel: string): string => {
    const src = code(read(rel))
    const i = at(src, 'handOffThread(', rel)
    return src.slice(i, i + 360).split('\n')[0]
  }

  it('each send or start route tells handOffThread whether it asks for work; a new hand-off route fails here until it does', () => {
    for (const r of HANDOFF_ROUTES) {
      if (NAMED_ONLY[r.file]) expect(callOf(r.file), `${r.file} is listed as naming only: drop it from NAMED_ONLY once it passes asks`).not.toMatch(/\basks:/)
      else expect(callOf(r.file), `${r.file}: pass asks to handOffThread (core/org/thread-handoff-run.ts linkAwaiting)`).toMatch(/\basks:/)
    }
    for (const rel of Object.keys(NAMED_ONLY)) expect(HANDOFF_ROUTES.map((r) => r.file), rel).toContain(rel)
  })

  it('each send or start route hands handOffThread the words it hands on, and decides the handing line from them (threads_hand_quoted, thread-hand-quote.ts)', () => {
    for (const r of HANDOFF_ROUTES) {
      if (NAMED_ONLY[r.file]) { expect(callOf(r.file), `${r.file} guesses no thread: it passes no text either`).not.toMatch(/\btext:/); continue }
      expect(callOf(r.file), `${r.file}: pass the handed words to handOffThread as text`).toMatch(/\btext:/)
      const src = code(read(r.file))
      const i = at(src, 'sameIdLineBeforeSend({', `${r.file} decides the handing line`)
      expect(src.slice(i, i + 240).split('\n')[0], `${r.file}: pass the handed words to sameIdLineBeforeSend as text`).toMatch(/\btext:/)
      expect(src.slice(at(src, 'handOffThread(', r.file)).split('\n')[0], `${r.file}: the threads the line told go to the move as told`).toMatch(/told: sameId\.told/)
      // The check before the send's answer is the hand-off's (one read), under the hand-off's own condition.
      expect(src.slice(at(src, 'handOffThread(', r.file)).split('\n')[0], `${r.file}: hand the check before the send's quoted threads on`).toMatch(/quoted: sameId\.quoted/)
      expect(src, `${r.file}: the quote line is looked for only when the hand-off will ask for work`).toMatch(/b\.expect_reply !== false \|\| (?:!!str\('hands_on'\)|str\(b\.hands_on\))/)
    }
  })

  it('a thread his quoted words are on is listed at the send, and only its sender\'s turn end hands it on, through the named path', () => {
    const src = code(read('src/core/org/thread-handoff-run.ts'))
    const hand = src.slice(at(src, 'export async function handOffThread(', 'handOffThread'), at(src, 'export interface HandOneContext', 'the named path after handOffThread'))
    // The named path walks only named and hands_on threads; the quoted ones are listed beside it.
    expect(hand).toMatch(/const picked = named\s*\? open\.filter\(\(t\) => t\.id === named\)\s*: input\.handsOn \? open\.filter\(\(t\) => \(t\.tasks \?\? \[\]\)\.includes\(target\.id\)\) : \[\]/)
    expect(hand).toContain('if (quoted.length) await listByQuote(')
    expect(hand, 'nothing moves at the send but through the named path').not.toMatch(/runMove\(|moveThread/)
    const list = src.slice(at(src, 'async function listByQuote(', 'listByQuote'), at(src, 'async function linkAwaiting(', 'linkAwaiting'))
    expect(list, 'a quote lists and marks, never moves').not.toMatch(/runMove\(|moveThread|handOne\(/)
    expect(list).toContain('noteHandQuoted(')
    // The settle moves only through the named path, after taking its marks and asking the one decision.
    const settle = code(read('src/core/org/thread-hand-quote-settle.ts'))
    expect(settle).not.toMatch(/runMove\(|moveThread\(/)
    const take = at(settle, 'takeHandQuoted(', 'the settle takes its marks under the lock')
    const decide = at(settle, 'quoteSettleDecision(', 'the settle asks the one decision')
    const move = at(settle, 'await handOne(', 'the settle hands on through the named path')
    expect(take).toBeLessThan(decide)
    expect(decide).toBeLessThan(move)
    expect(settle.slice(move, move + 240)).toContain('named: true')
    // At the turn end once the lines are written, and in the follow pass for a turn end that never came.
    const card = code(read('src/core/org/reply-card.ts'))
    const ended = card.slice(at(card, 'export function turnEndedWith(', 'turnEndedWith'))
    expect(at(ended, 'settleQuotedAtTurnEnd(', 'the turn end settles')).toBeGreaterThan(at(ended, 'await applyReplyCards(', 'the lines are written first'))
    expect(code(read('src/core/org/thread-follow.ts'))).toContain('.dropStaleQuoted(')
    // One reader of the switch, and it needs threads_each_question or threads_matter_home too (its answered check keeps a plain answer).
    expect(code(read('src/core/org/thread-hand-quote.ts'))).toMatch(/return \(await flag\.on\(\)\) && \(\(await eachQuestionOn\(\)\) \|\| \(await matterHomeOn\(\)\)\);/)
    expect(callersOf('experimentCache').filter((f) => read(f).includes("experimentCache('threads_hand_quoted')"))).toEqual(['src/core/org/thread-hand-quote.ts'])
    // The switch first: with it off, a turn end reads no thread file for this rule.
    const settleSrc = code(read('src/core/org/thread-hand-quote-settle.ts'))
    const body = settleSrc.slice(at(settleSrc, 'async function settle(', 'the settle'))
    expect(at(body, 'await handQuotedOn()', 'the switch')).toBeLessThan(at(body, 'takeHandQuoted(', 'the first read'))
    // A thread no line spoke for is settled once the turn's answered check ran, never before it.
    const status = code(read('src/core/sessions/status-question.ts'))
    expect(at(status, '.settleQuotedAfterAnswers(', 'the settle after the answered check')).toBeGreaterThan(at(status, '.checkTurnVerdict(', 'the answered check'))
    // It moves only what the check judged: its verdict is handed on, never read again.
    expect(status.slice(at(status, '.settleQuotedAfterAnswers(', 'the settle')).split('\n')[0]).toMatch(/turnEndedMs, v\.messages\)/)
    expect(callersOf('settleQuotedAfterAnswers').sort()).toEqual(['src/core/org/thread-hand-quote-settle.ts', 'src/core/sessions/status-question.ts'])
    // The decision is one pure function; the readers of the quote rule are the hand-off's.
    expect(callersOf('quoteSettleDecision').sort()).toEqual(['src/core/org/thread-hand-quote-settle.ts', 'src/core/org/thread-hand-quote.ts'])
    expect(callersOf('quotedMatches').sort()).toEqual(['src/core/org/thread-hand-quote.ts', 'src/core/org/thread-handoff.ts'])
    // "His own words" is one reading: the quote rule and the decisions' "when he last wrote" ask the same predicate.
    // thread-matter-home.ts: his newest message on the node, so the answer he just got came after it (threads_matter_home).
    expect(callersOf('hisOwnMessage').sort()).toEqual(['src/core/org/thread-answer-facts.ts', 'src/core/org/thread-hand-quote.ts', 'src/core/org/thread-matter-home.ts', 'src/core/org/thread-report-ask.ts'])
  })

  /**
   * The class of 2026-12-03 (thread-handed-on.ts): a reply that only hands his request on must never
   * read as his answer once the thread was handed on. Every path that moves a thread by a hand-off is
   * enumerated here from the source (each runMove of kind 'hand', and each caller of handOne, the
   * named path); each goes through holdForHandOff, the one place that holds such replies, before it
   * moves or lists anything. A new mover fails until it does and is listed.
   */
  it('every path that moves a thread by a hand-off holds the replies under his waiting messages first, in one place', () => {
    const run = code(read('src/core/org/thread-handoff-run.ts'))
    const one = run.slice(at(run, 'export async function handOne(', 'handOne'), at(run, 'async function quotedHere(', 'after handOne'))
    // Every move of kind 'hand' anywhere is in handOne (thread_move by hand writes moveThread itself: not a hand-off of work).
    const MOVES: Record<string, string> = {
      'src/core/org/thread-handoff-run.ts': 'handOne: the named path (a named thread, hands_on, a quoted hand-off settled)',
      'src/core/org/thread-follow.ts': 'the follow rule, kind work: no hand-off of a turn',
      'src/core/org/thread-one-id-view.ts': 'a finished task\'s ask going back to its node, kind work: no hand-off of a turn',
    }
    expect(callersOf('runMove').filter((f) => !f.startsWith('src/providers/')).sort()).toEqual(Object.keys(MOVES).sort())
    const kinds = (f: string) => [...code(read(f)).matchAll(/runMove\([\s\S]*?, '(\w+)'\)/g)].map((m) => m[1])
    expect([...new Set(kinds('src/core/org/thread-follow.ts'))]).toEqual(['work'])
    expect([...new Set(kinds('src/core/org/thread-one-id-view.ts'))]).toEqual(['work'])
    expect(run.slice(0, run.indexOf('export async function handOne(')).match(/runMove\(/g) ?? []).toEqual([])
    // handOne holds first, before its first move, listing or link.
    const hold = at(one, 'await holdForHandOff({ fromId: c.from.id, t, to: [c.target.id], quoted: c.quoted, ...(c.asks?.length ? { asks: c.asks } : {}), ...(c.at ? { at: c.at } : {}) });', 'handOne holds first')
    for (const later of ['runMove(', 'patchThread(', 'link()']) expect(hold, later).toBeLessThan(at(one, later, later))
    // The callers of the named path: handOffThread (a named thread, hands_on) and the quoted settle, which hands its quoted messages on.
    expect(callersOf('handOne').sort()).toEqual(['src/core/org/thread-hand-quote-settle.ts', 'src/core/org/thread-handoff-run.ts'])
    const settle = code(read('src/core/org/thread-hand-quote-settle.ts'))
    expect(settle.slice(at(settle, 'await handOne(', 'the settle hands on')).split('\n')[0]).toMatch(/\bquoted\b/)
    // The one place: it notes a reply still to be filed, and holds one filed already for the quoted messages,
    // each with the reply request the hand-off made (thread-handed-result.ts reads it back).
    const place = run.slice(at(run, 'export async function holdForHandOff(', 'holdForHandOff'), at(run, 'export async function handOne(', 'handOne'))
    // Noted at the hand-off's own time (now, or a drained host send's time) under his messages that waited by then.
    expect(place).toContain('noteHandedOn(h.t, h.to, h.at, h.asks ?? [], h.at)')
    expect(place).toContain('holdHandedAnswers(h.fromId, h.t.id, h.quoted, h.to, h.asks ?? [])')
    expect(callersOf('holdHandedAnswers').sort()).toEqual(['src/core/org/thread-handoff-run.ts', 'src/core/org/threads-store.ts'])
    // Never over a judged answer, by handOffHold's own rule.
    const handed = code(read('src/core/org/thread-handed-on.ts'))
    const held = handed.slice(at(handed, 'export function heldAfterHandOff(', 'heldAfterHandOff'))
    expect(held).toMatch(/a\.judged \|\| isInterim\(m\) \|\| !holdsHandOff\(t, m, a, to\)/)
  })

  /**
   * Review 2026-12-04, S3: a direct moveThread call moves a thread too, past runMove and handOne. Every
   * one in src, by its function, is classed: a node's own thread_move hands his thread on by hand, so a
   * reply of that turn filed under his waiting message is holding words, and it goes through the one
   * place first; the others are no hand-off of a turn. A new caller fails until it is listed.
   */
  it('every direct moveThread caller is classed, and a node\'s own move by hand holds first, through the one place', () => {
    const MOVE_THREAD: Record<string, string> = {
      'src/core/org/thread-follow.ts runMove': 'the follow rule and the named path (their callers are the MOVES above)',
      'src/core/org/thread-follow.ts moveThreadTo': 'thread_move: by a node, a hand-off by hand (holds first); by him, his own move (nothing of the node\'s is held)',
      'src/core/org/thread-one-id-view.ts healLeftover': 'a leftover copy healed to where the thread already went: the move was decided before',
      'src/core/topics/topic-host.ts rehostThread': 'a topic\'s host changed: no turn of a node handed it on',
    }
    const found = new Set<string>()
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) { walk(rel); continue }
        if (!e.name.endsWith('.ts') || rel === 'src/core/org/threads-store.ts') continue
        const src = code(read(rel))
        for (const m of src.matchAll(/\bmoveThread\(/g)) {
          const fns = [...src.slice(0, m.index).matchAll(/\n\s*(?:export )?(?:async )?function (\w+)[(<]/g)]
          found.add(`${rel} ${fns.length ? fns[fns.length - 1]![1] : '<top>'}`)
        }
      }
    }
    walk('src')
    expect([...found].sort()).toEqual(Object.keys(MOVE_THREAD).sort())
    const follow = code(read('src/core/org/thread-follow.ts'))
    const byHand = follow.slice(at(follow, 'export async function moveThreadTo(', 'moveThreadTo'), at(follow, 'const DEBOUNCE_MS', 'after moveThreadTo'))
    expect(byHand).toMatch(/if \(input\.by === `task:\$\{from\.id\}` && held\) await \(await import\('\.\/thread-handoff-run\.js'\)\)\.holdForHandOff\(\{ fromId: from\.id, t: held, to: \[to\.id\] \}\);/)
    expect(at(byHand, 'holdForHandOff(', 'the hold')).toBeLessThan(at(byHand, 'moveThread({', 'the move'))
    expect(callersOf('holdForHandOff').sort()).toEqual(['src/core/org/thread-follow.ts', 'src/core/org/thread-handoff-run.ts'])
  })

  it('the guess runs only when no thread was named, lists the task on one thread, and never moves one or lists a node', () => {
    const src = code(read('src/core/org/thread-handoff-run.ts'))
    const hand = src.slice(at(src, 'export async function handOffThread(', 'handOffThread'), at(src, 'async function linkAwaiting(', 'linkAwaiting'))
    // His quoted words named the thread (threads_hand_quoted): nothing is guessed beside them.
    expect(hand).toMatch(/if \(!input\.threadId && input\.asks && !quoted\.length\) await linkAwaiting\(/)
    const link = src.slice(at(src, 'async function linkAwaiting(', 'linkAwaiting'), src.length)
    expect(link).toContain('awaitingThreads(')
    expect(link).toContain('add_tasks')
    expect(link, 'a guess never moves his card').not.toMatch(/runMove\(|moveThread/)
    // A lead's thread goes where its listed tasks work: a task outside its own team is not listed on a guess.
    expect(link).toMatch(/const ownTeam = from\.org_role !== 'lead' \|\| orgNodesAbove\(target, p\)\.has\(from\.id\)/)
    // One thread waiting, never an Org node (it never completes: thread-ended.ts), the sender's own team: else nothing is listed.
    expect(link).toMatch(/const why = isNode\(target\) \? 'node' : awaiting\.length > 1 \? 'several' : ownTeam \? '' : 'other_team'/)
    expect(link.indexOf('if (why) {'), 'the refusal comes before the write').toBeLessThan(link.indexOf('add_tasks'))
    expect(link.match(/add_tasks/g)?.length, 'one write, for one thread').toBe(1)
    expect(callersOf('awaitingThreads').sort()).toEqual(['src/core/org/thread-handoff-run.ts', 'src/core/org/thread-handoff.ts'])
  })

  it('task_create naming a thread marks its start, so the start guesses none beside the thread it handed on', () => {
    // Only when the create did hand one on: a thread it refused leaves the start free to list the waiting one.
    expect(code(read('src/ops/tasks.ts'))).toMatch(/if \(handoff && \(handoff\.moved\.length \|\| handoff\.linked\.length\)\) launch\.thread_handed = true/)
    expect(callOf('src/web/routes/task-v1.ts')).toContain('b.thread_handed !== true')
    // A start still waiting for a host slot hands work on too, and its outcome carries the hand-off's line.
    expect(callOf('src/web/routes/task-v1.ts')).toContain('!!started.queued')
    const exec = code(read('src/ops/task-execution.ts'))
    const queuedAt = at(exec, 'const [said, next] = queuedOutcome(', 'the queued start\'s outcome')
    expect(exec.slice(queuedAt, queuedAt + 400)).toContain('handOffLine(started.thread_handoff')
  })
})

describe('every send its host delivers by itself hands the thread on too (HOST_HANDOFF_PATHS)', () => {
  /** Files that build a session's peer envelope, and so deliver a send: each is a path below, or the Mac's behind a route above. */
  const ENVELOPE_BUILDERS: Record<string, string> = {
    'src/core/peers/envelope-kit.ts': 'the envelope kit itself',
    'src/core/peers/peer-wrapper.ts': 'the envelope itself',
    'src/core/sessions/send-frame.ts': 'the Mac frames a message for a session; its sends pass the routes above',
    'src/core/sessions/session-send-core.ts': 'the Mac\'s performSessionSend, behind the routes above',
    'src/core/sessions/task-start.ts': 'the Mac\'s start, behind the routes above',
    [HOST_HANDOFF_PATHS.daemon]: 'the daemon: each delivery passes its hand-off (below)',
    [HOST_HANDOFF_PATHS.replica]: 'the host\'s own Walnut server: its follower.peer passes its hand-off (below)',
  }

  it('a file that builds a session\'s envelope is a known path; a new one fails here until it hands the thread on', () => {
    expect(callersOf('buildPeerWrapper').sort()).toEqual(Object.keys(ENVELOPE_BUILDERS).sort())
  })

  it('the daemon: every peer envelope it builds is delivered by deliverPeer, which journals the hand-off the one rule read', () => {
    const src = code(read(HOST_HANDOFF_PATHS.daemon))
    const def = at(src, 'async function deliverPeer(', 'deliverPeer')
    const body = src.slice(def, at(src, 'async function deliverReply(', 'deliverReply', def))
    // The hand-off rides the record, its words apart and bounded (handOffFields, handOffTextBound).
    expect(body, 'the delivery record carries the hand-off').toMatch(/kind: 'delivery'[^\n]*\.\.\.handOffFields\(p\.handOff\) \}[^\n]*\n\s*if \(p\.handOff\?\.text\) handOffTextBound\(home\)/)
    expect(body, 'every caller says what it hands on (undefined only with why)').toMatch(/handOff: PeerHandOff \| undefined \}/)
    // Each envelope built is written by deliverPeer before the next one is built.
    const builds = [...src.matchAll(/buildPeerWrapper\(/g)].map((m) => m.index!)
    expect(builds.length).toBeGreaterThanOrEqual(3)
    builds.forEach((i, n) => {
      const next = builds[n + 1] ?? src.length
      const d = src.indexOf('deliverPeer(home, {', i)
      expect(d > i && d < next, `the envelope at ${i} is delivered by deliverPeer`).toBe(true)
    })
    const calls = [...src.matchAll(/deliverPeer\(home, \{[^\n]*/g)].map((m) => m[0])
    // One more than the envelopes built here: follower.peer's write, whose envelope the follower built.
    expect(calls).toHaveLength(builds.length + 1)
    const none = calls.filter((c) => /handOff: undefined/.test(c))
    expect(calls.filter((c) => /handOff: rules\.handOffOf\(/.test(c)).length + none.length, 'each call reads the one rule, or passes none').toBe(calls.length)
    // The one that passes none: a leader's delivery from another host, whose send route handed the thread on already.
    expect(none).toHaveLength(1)
    const i = src.indexOf(none[0]!)
    expect(src.slice(i, i + 600)).toContain('offline host: leader delivered a peer message')
    // handleLocal, the away answer and follower.peer: the three of a session's own send on this host.
    for (const fn of ['async function localSend(', 'async function opTaskSend(', 'async function followerWrite(']) {
      const f = at(src, fn, fn)
      const callAt = src.indexOf('deliverPeer(home, {', f)
      expect(src.slice(callAt, callAt + 400).split('\n')[0], fn).toMatch(/handOff: rules\.handOffOf\(/)
    }
  })

  it('the host\'s own Walnut server: a send it hands the daemon carries its hand-off, from the same rule', () => {
    const src = code(read(HOST_HANDOFF_PATHS.replica))
    expect(src).toMatch(/const handOff = handOffOf\(b, !!ask\)/)
    const call = src.slice(at(src, /kind: 'send', online,/, 'the follower.peer send'))
    expect(call.slice(0, 400)).toMatch(/\.\.\.\(handOff \? \{ handOff \} : \{\}\)/)
    // A daemon that cannot journal it: the Mac delivers the send while it answers, so nothing is lost.
    expect(src).toMatch(/if \(online && handOff && deps\.capabilities\(\)\?\.includes\(PEER_HANDOFF_CAP\) !== true\) return serverDelivers\(/)
    // Every follower.peer send in the replica passes it (a reply hands nothing on).
    for (const rel of fs.readdirSync(path.join(ROOT, 'src/replica')).map((f) => `src/replica/${f}`).filter((f) => f.endsWith('.ts'))) {
      const s = code(read(rel))
      for (const m of s.matchAll(/kind: 'send', online/g)) expect(s.slice(m.index!, m.index! + 400), rel).toContain('handOff')
    }
  })

  it('the Mac\'s drain hands the thread on from every delivery that carries one, after its own effects', () => {
    const src = code(read(HOST_HANDOFF_PATHS.drain))
    const c = at(src, "case 'delivery': {", 'the drain\'s delivery case')
    const k = src.slice(c, src.indexOf("case 'op': {", c))
    expect(k.indexOf('await applyDelivery(record, offset)')).toBeGreaterThan(-1)
    expect(k.indexOf('applyDelivery(')).toBeLessThan(k.indexOf('handOffOfDelivery('))
    expect(k).toMatch(/if \(!record\.reply && record\.handOff\) await handOffOfDelivery\(host, record, offset\)/)
    // A session's start that resumed a stopped session here hands its thread on from the resume record too.
    const r = src.slice(at(src, "case 'resume': {", 'the drain\'s resume case'))
    expect(r.slice(0, 600)).toMatch(/if \(record\.handOff\) await handOffOfDelivery\(host, record, offset\)/)
    expect(src).toContain('await handOffOfHostDelivery({ fromSessionId:')
    // Once per message: the ledger row for `handoff:<messageId>` is read before the hand-off and written
    // after it ran (its `ran`, which the hand-off calls before any refusal notice: review r3 m2), and
    // after the call in any case.
    const once = src.slice(at(src, 'async function handOffOfDelivery(', 'handOffOfDelivery'))
    const order = ['opId: `handoff:${record.messageId}`', 'if (lookupJournaled(key))', 'const ran = () =>', 'recordApplied(key,', 'await handOffOfHostDelivery(', ', ran);', 'ran();'].map((x) => once.indexOf(x))
    expect(order.every((x, i) => x > -1 && (i === 0 || x > order[i - 1]!)), JSON.stringify(order)).toBe(true)
    // The drain's hand-off is handOffThread's, the one door; only it calls handOffThread outside the routes.
    const run = code(read('src/core/org/thread-handoff-run.ts'))
    const fn = run.slice(at(run, 'export async function handOffOfHostDelivery(', 'handOffOfHostDelivery'))
    expect(fn.slice(0, 1600)).toMatch(/await handOffThread\(\{[\s\S]*threadId,[\s\S]*asks: fresh && \(!!record\.requestId \|\| h\.asks === true\)/)
    // The drain's row before the notice: a stop between them loses the notice, never sends it twice.
    const steps = ['await handOffThread(', 'ran?.();', 'await tellRefusedAtDrain('].map((x) => fn.indexOf(x))
    expect(steps.every((x, i) => x > -1 && (i === 0 || x > steps[i - 1]!)), JSON.stringify(steps)).toBe(true)
    expect(callersOf('handOffOfHostDelivery').sort()).toEqual([HOST_HANDOFF_PATHS.drain, 'src/core/org/thread-handoff-run.ts'].sort())
  })

  it('a session\'s task start that continues a session here carries its hand-off to the daemon, which journals it', () => {
    // Every message the host's own Walnut server hands its daemon as follower.send, by who sends it.
    const PORT_SENDS: Record<string, string> = {
      'src/replica/away-starts.ts': 'a task start that continues a session here: a session\'s carries its hand-off (below)',
      'src/replica/away-sends.ts': 'a plugin job\'s note (jobSend): no session, so it keeps no Threads',
      'src/replica/away-writes.ts': 'a person\'s message: his words and Follow up thread ride the record (delivered-send-filing.ts)',
      'src/replica/ws-writes.ts': 'a person\'s message over the socket, as away-writes',
    }
    const found = fs.readdirSync(path.join(ROOT, 'src/replica')).filter((f) => f.endsWith('.ts')).map((f) => `src/replica/${f}`)
      .filter((rel) => /\bport\.send\(w,/.test(code(read(rel))))
    expect(found.sort()).toEqual(Object.keys(PORT_SENDS).sort())
    const starts = code(read('src/replica/away-starts.ts'))
    expect(starts).toMatch(/actor\.kind === 'session' \? handOffOf\(\{ thread: b\.thread, hands_on: b\.hands_on/)
    expect(starts).toMatch(/deps\.port\.send\(w, sid, [^\n]*\.\.\.\(handOff \? \{ handOff \} : \{\}\)/)
    expect(code(read('src/replica/write-port.ts'))).toMatch(/handOff: opts\.handOff, handOffFrom: opts\.handOff\.by/)
    expect(code(read('src/providers/follower-entry-core.ts'))).toMatch(/handOff: cmd\.handOff, handOffFrom: cmd\.handOffFrom/)
    const daemon = code(read(HOST_HANDOFF_PATHS.daemon))
    const human = daemon.slice(at(daemon, 'async function deliverHuman(', 'deliverHuman'))
    expect(human.slice(0, 6000)).toMatch(/kind: 'delivery', fromSessionId: '',[^\n]*\.\.\.handOffFields\(handOff\) \}\)[\s\S]{0,80}if \(handOff\?\.text\) handOffTextBound\(home\)/)
    expect(human.slice(0, 6000)).toMatch(/kind: 'resume', sid,[^\n]*\.\.\.handOffFields\(handOff\) \}\)[\s\S]{0,80}if \(handOff\?\.text\) handOffTextBound\(home\)/)
  })

  it('only the leader runs a drained hand-off: a replica never drains a host\'s journal, and the drain refuses on one', () => {
    // The drain's callers: the leader's own daemon links, and the Mac's drain of the companion's journal.
    expect(callersOf('runOfflineHandover').sort()).toEqual(['src/core/companion-journal-drain.ts', 'src/core/offline-handover.ts', 'src/providers/daemon-connection.ts'].sort())
    // The daemon refuses offline.drain on a follower socket (a host's own Walnut server).
    const standalone = code(read('src/providers/daemon-standalone.ts'))
    const allowed = standalone.slice(at(standalone, 'const FOLLOWER_ALLOWED_COMMANDS = new Set([', 'FOLLOWER_ALLOWED_COMMANDS'))
    expect(allowed.slice(0, allowed.indexOf('])'))).not.toContain("'offline.drain'")
    // And the brake: on a replica the drained hand-off writes nothing on its copy.
    const run = code(read('src/core/org/thread-handoff-run.ts'))
    const fn = run.slice(at(run, 'export async function handOffOfHostDelivery(', 'handOffOfHostDelivery'))
    expect(fn.indexOf('if (isFollower())')).toBeGreaterThan(-1)
    expect(fn.indexOf('if (isFollower())')).toBeLessThan(fn.indexOf('await handOffThread('))
  })
})
