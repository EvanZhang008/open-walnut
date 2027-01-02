/**
 * Words a person typed are dropped by nothing but that person's removal of the message. Two members of
 * that class, each enumerated from the source.
 *
 * 1. A queued row leaves its queue unsent, or has its words rewritten, only for a reason that keeps a
 *    person's words: someone discarded that row, its words went (or go) by another line, it carries
 *    no person's words, or the rewrite keeps them. Reading never consumes it.
 *
 *    A reply on a thread can be held in the queue while its owner's turn runs. If a list read
 *    (org-threads-v1.ts GET /tasks/:id/threads) took that row back, the session would never see the
 *    reply, yet the thread could look answered. So a read only marks the reply seen
 *    (thread-reply.ts repliesSeenByOwner) and its row still goes as the person's own message.
 *    DELETE /sessions/:id/queue/:mid must not remove a person's row for any other caller, so every
 *    door a caller drives asks the one check (person-row-guard.ts keptFor).
 *
 *    Each call site in src/ of a primitive that takes a queued row out unsent, or rewrites its words,
 *    is enumerated by its file and enclosing function, and must be listed here with one of:
 *     - `door`: a caller's Delete or Edit (the console, the phone, an agent's api call, the companion's
 *       relay): it goes through a door primitive (discardQueued, editQueued) that asks keptFor, so a
 *       person's row is removed or changed only by that person, and any other caller hears why it stays;
 *     - `discard`: a Stop or Discard the person pressed on that very row, carried out by Walnut;
 *     - `went-another-way`: its words went, or go, by another line (a newer row of the same reply, the
 *       first line of a new conversation, the leader delivering a hand-over itself, a resend, the node
 *       a thread moved to);
 *     - `walnut-own`: the row carries no person's words (a notice, a handover, a resume, a compaction);
 *     - `keeps-words`: a rewrite that keeps every word of the person (a note added in front, a stale notice of
 *       Walnut's taken off);
 *     - `primitive`: a take-back helper itself; its callers are listed.
 *    A new caller fails here until it is listed; a read (a GET route) is never a reason.
 *
 * 2. A person's reply on a thread, not yet in its owner's session, is never dropped by what happens to
 *    the thread: a close, a sweep, the closed cap, a merge, a move. Each way a reply's delivery is set
 *    `dropped`, and each way a thread leaves a node's storage, is named below with the check it asks.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf-8')

const PRIMITIVES = ['deleteMessage', 'discardOnHost', 'takeBackRow', 'withdrawOnHost', 'takeBackAllRows', 'takeBackSpent', 'discardQueued', 'withdrawRelayedMessage', 'withdrawQueuedLines', 'editMessage', 'editQueued', 'rewriteFrozenRows']
/** The primitives a caller's Delete or Edit goes through: each asks the one check. */
const DOORS: Record<string, string> = { discardQueued: 'src/core/sessions/host-queue-rows.ts', editQueued: 'src/core/sessions/queued-change.ts' }

type Why = 'door' | 'discard' | 'went-another-way' | 'walnut-own' | 'keeps-words' | 'primitive'
/** `calls`: how many calls of a primitive the function holds (default 1): a second one added to a listed function fails too. */
const SITES: Record<string, { why: Why; how: string; calls?: number }> = {
  'src/core/offline-merge/apply-session-act.ts removeRow': { why: 'discard', how: 'his own Delete of that row, pressed through the companion while this server was away' },
  'src/core/offline-merge/apply-session-act.ts editRow': { why: 'discard', how: 'his own Edit of that row, made through the companion: it goes in his new words' },
  'src/core/org/handover-close.ts cancelHandovers': { why: 'walnut-own', how: 'an unread handover notice of a project that changed again' },
  'src/core/org/handover-close.ts keepOpen': { why: 'walnut-own', how: 'the unread handover notice of a lead kept open' },
  'src/core/org/thread-reply-rows.ts withdrawOnHost': { why: 'primitive', how: 'asks the host that runs the session' },
  'src/core/org/thread-reply-rows.ts takeBackRow': { why: 'primitive', how: 'here, else on the host', calls: 2 },
  'src/core/org/thread-reply-rows.ts takeBackAllRows': { why: 'primitive', how: 'every row of a reply, before it is sent again' },
  'src/core/org/thread-reply-rows.ts placeUnplaced': { why: 'went-another-way', how: 'a reply whose row left unsent goes again under a new row' },
  'src/core/task-wait-until.ts wakeClaimed': { why: 'walnut-own', how: 'the clock\'s own wake, still queued, given its newest words in place of a second copy' },
  'src/core/org/thread-reply.ts settleByRow': { why: 'went-another-way', how: 'a reply that went under one row: only its newer rows are taken back' },
  'src/core/org/thread-reply.ts takeBackSpent': { why: 'primitive', how: 'the newer rows settleByRow names' },
  'src/core/org/thread-reply.ts outOfQueue': { why: 'discard', how: 'he took back the words he wrote in the box of a held thing (takeBackReply), or the option he picked on a decision (thread-pick-back.ts): they stay on the card marked taken back, any other reply in that row is sent again' },
  'src/core/org/thread-reply.ts withdrawHostRows': { why: 'went-another-way', how: 'the sweep asks again for a newer row a host could not be asked about' },
  'src/core/org/thread-reply.ts noteSeenOnRows': { why: 'keeps-words', how: 'a note in front of his words that the task read them whole already' },
  'src/core/org/thread-reply-follow.ts takenBack': { why: 'went-another-way', how: 'his reply goes again to the node its thread moved to, only when its row was taken out before anything read it', calls: 2 },
  'src/core/sessions/auto-recover-env.ts dropMessage': { why: 'walnut-own', how: 'a restart\'s resume line that waited past its cap (a start death\'s line, the user\'s, is never dropped)' },
  'src/core/sessions/context-full-recovery.ts deleteQueued': { why: 'discard', how: 'its own resend note, on a Stop the person pressed' },
  'src/core/sessions/safeguard-switch.ts deleteQueued': { why: 'discard', how: 'its own resend note, on a Stop the person pressed' },
  'src/core/sessions/engine-switch-io.ts takeBackHeldRows': { why: 'went-another-way', how: 'he called the switch off: what he had said for the next session goes back to the message box he pressed it over, or to the session that stays when that page is gone' },
  'src/core/sessions/folder-gone.ts startFresh': { why: 'went-another-way', how: 'the rows rode the first line of the new conversation' },
  'src/core/sessions/handed-holds.ts queueLinesOnHost': { why: 'went-another-way', how: 'a hand-over that failed part-way: the leader delivers those lines itself' },
  'src/core/sessions/host-lifecycle.ts discardQueuedRow': { why: 'discard', how: 'a Discard of a row this host keeps' },
  'src/core/sessions/host-queue-rows.ts discardQueued': { why: 'door', how: 'a Discard of a queued row, here or on its host', calls: 2 },
  'src/core/sessions/queued-change.ts editQueued': { why: 'door', how: 'an Edit of a queued row' },
  'src/core/sessions/stale-notice.ts dropStaleNotices': { why: 'keeps-words', how: 'Walnut\'s own notice in front taken off when it no longer holds' },
  'src/core/sessions/subtask-notices.ts deliverNotices': { why: 'walnut-own', how: 'a subtask notice replacing its own unsent one' },
  'src/core/sessions/idle-compaction.ts dropRow': { why: 'walnut-own', how: 'an idle compaction\'s own row that never went' },
  'src/core/sessions/mobile-relay-ledger.ts withdrawMobileMessage': { why: 'discard', how: 'the companion withdraws a message its sender took back' },
  'src/core/sessions/session-extras.ts deleteSessionQueuedMessage': { why: 'door', how: 'DELETE /sessions/:id/queue/:mid (and the companion\'s relay)' },
  'src/core/sessions/session-extras.ts editSessionQueuedMessage': { why: 'door', how: 'PATCH /sessions/:id/queue/:mid (and the companion\'s relay)' },
  'src/core/sessions/subtask-notices.ts quietCompletedParent': { why: 'walnut-own', how: 'notices about subtasks of a completed parent' },
  'src/core/sessions/team-stop.ts stopTeam': { why: 'walnut-own', how: 'Walnut\'s notices about the subtasks of a stopped team' },
  'src/web/routes/session-chat.ts sendRpc': { why: 'door', how: 'session:delete-queued, session:edit-queued', calls: 2 },
}

/** The function, method or route that encloses line `i` of `lines`. */
function enclosing(lines: string[], i: number): string {
  for (let j = i; j >= 0; j--) {
    const l = lines[j]!
    const route = /\w+\.(get|post|put|patch|delete)\(\s*'([^']+)'/.exec(l)
    if (route) return `${route[1]!.toUpperCase()} ${route[2]}`
    const fn = /(?:^|\s)function\s+(\w+)\s*[(<]/.exec(l) ?? /^\s*(?:async\s+)?(\w+):\s*async\s*\(/.exec(l) ?? /^\s*(?:private\s+|public\s+)?async\s+(\w+)\s*\(/.exec(l)
    if (fn) return fn[1]!
  }
  return '(top level)'
}

const CALL = new RegExp(`\\b(${PRIMITIVES.join('|')})\\(`)
const DEFINES = new RegExp(`function\\s+(${PRIMITIVES.join('|')})\\s*[(<]`)

function callSites(): Array<{ key: string; file: string; line: number }> {
  const out: Array<{ key: string; file: string; line: number }> = []
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!e.name.endsWith('.ts')) continue
      const lines = fs.readFileSync(p, 'utf-8').split('\n')
      lines.forEach((l, i) => {
        if (!CALL.test(l) || /^\s*(\/\/|\*|\/\*)/.test(l) || DEFINES.test(l)) return
        const file = path.relative(ROOT, p).split(path.sep).join('/')
        out.push({ key: `${file} ${enclosing(lines, i)}`, file, line: i + 1 })
      })
    }
  }
  walk(path.join(ROOT, 'src'))
  return out
}

/** `file enclosing` of each call in src/ matching `call` (comments and definitions left out). */
function callSitesOf(call: RegExp): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!e.name.endsWith('.ts')) continue
      const lines = fs.readFileSync(p, 'utf-8').split('\n')
      lines.forEach((l, i) => {
        if (!call.test(l) || /^\s*(\/\/|\*|\/\*)/.test(l) || /function\s+\w+\s*[(<]/.test(l)) return
        out.push(`${path.relative(ROOT, p).split(path.sep).join('/')} ${enclosing(lines, i)}`)
      })
    }
  }
  walk(path.join(ROOT, 'src'))
  return [...new Set(out)]
}

/** The body of `export async function name(` in `src`, to its closing line. */
function bodyOf(src: string, head: string): string {
  const start = src.indexOf(head)
  expect(start, head).toBeGreaterThanOrEqual(0)
  return src.slice(start, src.indexOf('\n}\n', start))
}

describe('a queued line leaves its queue unsent only for a reason that keeps a person\'s words', () => {
  const sites = callSites()

  it('each call site is listed with its reason, and each listed one still exists', () => {
    expect(sites.length).toBeGreaterThan(0)
    expect([...new Set(sites.map((s) => s.key))].sort(), 'a new place takes a queued row back: list it in SITES with why its words are not lost').toEqual(Object.keys(SITES).sort())
    const counts = Object.fromEntries(Object.keys(SITES).map((k) => [k, sites.filter((s) => s.key === k).length]))
    expect(counts, 'a listed function gained or lost a call: check the new one keeps his words, then set `calls`').toEqual(Object.fromEntries(Object.entries(SITES).map(([k, v]) => [k, v.calls ?? 1])))
  })

  it('every caller\'s Delete or Edit goes through a door that asks the one check', () => {
    // A door site calls nothing but a door primitive; a primitive called raw is never a door.
    for (const s of sites.filter((x) => SITES[x.key]?.why === 'door' && !Object.keys(DOORS).some((d) => x.key === `${DOORS[d]} ${d}`))) {
      const line = read(s.file).split('\n')[s.line - 1]!
      expect(line, `${s.file}:${s.line}`).toMatch(new RegExp(`\\b(${Object.keys(DOORS).join('|')})\\(`))
      expect(line, `${s.file}:${s.line} passes its caller`).toMatch(/,\s*caller\)/)
    }
    for (const [name, file] of Object.entries(DOORS)) {
      const body = bodyOf(read(file), `export async function ${name}(`)
      expect(body, name).toMatch(/caller: RowCaller/)
      expect(body, name).toContain('keptFor(')
    }
    // The routes and the socket never call a raw primitive: only a door.
    for (const s of sites.filter((x) => x.file.startsWith('src/web/'))) expect(SITES[s.key]?.why, `${s.file}:${s.line}`).toBe('door')
    // The one check: the person's own row is his alone; the removal is recorded with who and where.
    const guard = read('src/core/sessions/person-row-guard.ts')
    expect(guard).toMatch(/if \(callerIsPerson\(caller\) \|\| !personsRow\(row\)\) return null;/)
    expect(bodyOf(read('src/core/sessions/host-queue-rows.ts'), 'export async function discardQueued(')).toMatch(/exit: removalExit\(caller\)/)
  })

  it('no read takes a row back: no GET route encloses a call', () => {
    for (const s of sites) expect(s.key, `${s.file}:${s.line}`).not.toMatch(/ GET /)
  })

  it('the owner reading its Threads only marks his replies seen: their rows still go', () => {
    const reply = read('src/core/org/thread-reply.ts')
    const seen = bodyOf(reply, 'export async function repliesSeenByOwner(')
    for (const p of PRIMITIVES) expect(seen).not.toContain(`${p}(`)
    expect(seen).not.toMatch(/state: 'delivered'|recordDelivery/)
    // Only the rows NEWER than the one that went are taken back: his words went under that one.
    expect(bodyOf(reply, 'async function settleByRow(')).toContain('rows.slice(rows.indexOf(qm) + 1)')
    // One door marks: thread_get saying which it showed whole (tests/mcp/thread-read-is-shown.test.ts). No read marks by itself.
    const route = read('src/web/routes/org-threads-v1.ts')
    const marking = route.split(/(?=orgThreadsV1Router\.(?:get|post|patch|put|delete)\()/).filter((r) => /repliesSeenByOwner\(/.test(r))
    expect(marking).toHaveLength(1)
    expect(marking[0]).toMatch(/^orgThreadsV1Router\.post\('\/tasks\/:id\/threads\/:thread\/shown',/)
  })
})

describe('a reply of his on a thread is never dropped by what happens to the thread', () => {
  const model = read('src/core/org/threads-model.ts')
  const reply = read('src/core/org/thread-reply.ts')

  it('the only ways a reply\'s delivery is set dropped: an agent\'s on a closed thread, his own take-back, and a deleted card put back', () => {
    const dropped: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { walk(p); continue }
        if (!e.name.endsWith('.ts')) continue
        const lines = fs.readFileSync(p, 'utf-8').split('\n')
        lines.forEach((l, i) => { if (/state: 'dropped'/.test(l) && !/^\s*(\/\/|\*)/.test(l)) dropped.push(`${path.relative(ROOT, p).split(path.sep).join('/')} ${enclosing(lines, i)}`) })
      }
    }
    walk(path.join(ROOT, 'src/core/org'))
    expect(dropped.sort()).toEqual(['src/core/org/thread-put-back.ts nothingOnItsWay', 'src/core/org/thread-reply.ts deliverPending', 'src/core/org/thread-reply.ts markWithdrawn', 'src/core/org/thread-reply.ts takeBackReply', 'src/core/org/thread-take-back.ts messagesTakenBack', 'src/core/org/thread-take-back.ts pickTakenBack'])
    // A card an older release deleted, put back closed (thread-put-back.ts): words that had never left are not sent weeks later. They stand on it whole, it says so,
    // and the step's answer names it. Only the step that puts whole cards back comes here.
    const backs = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && /(?<!function )\bputBackOver\(/.test(fs.readFileSync(path.join(ROOT, 'src', f), 'utf-8'))).map((f) => f.split(path.sep).join('/')).sort()
    expect(backs).toEqual(['core/org/thread-swept-back.ts'])
    // deliverPending drops only an agent's reply whose thread closed; his goes.
    expect(bodyOf(reply, 'async function deliverPending(')).toMatch(/if \(t\.closed && !personsReply\(m\)\) return \{ \.\.\.m\.delivery!, state: 'dropped'/)
    // takeBackReply runs only on his own take-back of words he wrote to a held thing, in its box or on the card of its task that asks it
    // (sessions/hold-box.ts; decision-twins.ts, by the same take-back read on the card): they stand on the asking card too.
    const callers = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && /(?<!function )\btakeBackReply\(/.test(fs.readFileSync(path.join(ROOT, 'src', f), 'utf-8'))).map((f) => f.split(path.sep).join('/'))
    expect(callers).toEqual(['core/sessions/hold-box.ts'])
    const holdBox = read('src/core/sessions/hold-box.ts')
    expect(bodyOf(holdBox, 'export async function heldTakenBack(')).toMatch(/takeBackReply\(/)
    expect(bodyOf(holdBox, 'export async function holdBoxTakenBack(')).toMatch(/heldTakenBack\(taskId, \(e\) => !!e\.row && rows\.includes\(e\.row\), byHim\)/)
    expect(bodyOf(read('src/core/sessions/decision-twins.ts'), 'async function heldMoved(')).toMatch(/e\.by === 'human' && gone\.has\(e\.at\)/)
    // pickTakenBack runs only on his Undo of a pick, by the one store write, which only that Undo makes.
    const users = (name: RegExp): string[] => fs.readdirSync(path.join(ROOT, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && name.test(fs.readFileSync(path.join(ROOT, 'src', f), 'utf-8'))).map((f) => f.split(path.sep).join('/'))
    expect(users(/(?<!function )\bnotePickTakenBack\(/)).toEqual(['core/org/thread-pick-back.ts'])
    expect(users(/(?<!function )\btakePickBack\(/)).toEqual(['web/routes/org-threads-v1.ts'])
    // wordsTakenBack marks only words with no delivery of their own, and runs only where those two do and from the chat twin in the listener.
    // Both take-backs mark the words through one function, which also tells his chat box what they were to (sessions/given-back.ts).
    expect(reply.match(/noteWordsTakenBack\(/g)).toHaveLength(2)
    expect(reply.match(/saidWhatItAsked\(/g)).toHaveLength(3)
    expect(reply.match(/markChatWithdrawn\(/g)).toHaveLength(2)
    // markWithdrawn runs only on his own take-back: a Stop, or his own Delete of that row.
    const listener = reply.slice(reply.indexOf('bus.subscribe(\'org-thread-replies\''))
    expect(listener).toMatch(/his = rowsHeTookBack\(event\);/)
    // The one reading of that, by every reader of a row he took back (his threads, his letters, a turn's marks).
    expect(bodyOf(read('src/core/sessions/person-row-guard.ts'), 'export function rowsHeTookBack(')).toMatch(/event\.name === EventNames\.SESSION_QUEUED_CANCELLED \|\| discardedByPerson\(d\.exits\?\.\[id\]\?\.why\)/)
    expect(listener).toMatch(/if \(!his\.includes\(id\)\) \{[^}]*\{[^}]*\}[^}]*continue;\n\s+\}\n\s+writtenRows\.delete\(id\);[\s\S]{0,200}void markWithdrawn/)
    expect(reply.match(/markWithdrawn\(/g)).toHaveLength(3) // its definition, the listener, the sweep's taken-back
  })

  it('a closed thread holding his reply on its way is in sight past its week', () => {
    // closedKept: his reply on its way, and a node's finished close he has not read (threads_node_closes_finished).
    expect(model.slice(model.indexOf('export function closedKept('))).toMatch(/^[^\n]*\n\s+return holdsHisWords\(t\) \|\| /)
    const db = read('src/core/org/threads-db.ts')
    // One judge of a closed thread's week (closedSinceMs): the stored close time and the database cache's expiry.
    expect(model.slice(model.indexOf('export function closedSinceMs('))).toMatch(/^[^\n]*\n\s+if \(!t\.closed \|\| closedKept\(t\)\) return null/)
    expect(db).toMatch(/const closedAt = closedSinceMs\b/)
    const sync = read('src/core/org/threads-sync.ts')
    expect(sync.slice(sync.indexOf('function keepCache('), sync.indexOf('function liveEntry('))).toMatch(/closedSinceMs\(t\)/)
    expect(sync).not.toMatch(/closed\??\.at\b/)
    expect(db).toMatch(/closedKept\(prev\.thread\) !== closedKept\(t\)/)
    // The database's reads and its sweep judge a closed thread only by that stored time.
    expect(db).toMatch(/closed = 0 OR closed_at IS NULL OR closed_at >= \?/)
    expect(db).toMatch(/closed = 1 AND closed_at < \?/)
  })

  it('a merge and a move carry his reply with the thread, and the copy behind sends nothing', () => {
    // A merge on one node: the messages, their deliveries with them, go into the thread that keeps them.
    const merge = bodyOf(model, 'export function mergeThreads(')
    expect(merge).toMatch(/const messages = \[\.\.\.waitingHere\(into, from, at, opts\.replyTurn\), \.\.\.moved\]/)
    expect(bodyOf(model, 'function waitingHere(')).toMatch(/return into\.messages\.map\(/)
    expect(read('src/core/org/thread-merged-record.ts')).toMatch(/state: from\.state, messages: \[\]/)
    // A move: the copy behind drops its open deliveries (or keeps no message at all), and the store
    // hands every reply on its way to the node it moved to.
    expect(bodyOf(model, 'export function moveThreadOut(')).toMatch(/messages: rest\.messages\.map\(leftBehind\)/)
    const store = read('src/core/org/threads-store.ts')
    expect(store.slice(store.indexOf('async function moveThreadNow('), store.indexOf('export async function updateReplyDeliveries('))).toMatch(/repliesFollowMove\(from\.task, to\.task, threadId, left\)/)
    // Every write that moves a thread between nodes runs through that one function: the model's move
    // steps are called elsewhere only on a trial copy that is never written (a merge tried first).
    const movers = callSitesOf(/\b(moveThreadIn|moveThreadOut|relocateThreadOut)\(/).filter((k) => !k.startsWith('src/core/org/threads-model.ts '))
    expect(movers.sort()).toEqual([
      'src/core/org/thread-tree-merge.ts mergeAcrossNodes', // a trial before the move (moveThreadTo moves it)
      'src/core/org/threads-store.ts moveThreadNow',
    ])
  })
})
