/**
 * Every way a person's message reaches a session carries the thread a Follow up names, or says why
 * it has none (2026-11-10: a reply made in a thread reached the session without the thread's context; the phone's
 * Follow up went through the companion, whose relay carried the words alone, so the Mac filed it as
 * a new thread). Since 2026-12-04 the thread is a field of the send itself on every hop
 * (core/org/thread-follow-up-intent.ts), and a send the companion hands to the session without the
 * leader is journaled for the leader to file (core/sessions/sent-without-leader.ts).
 *
 * Each set of carriers below is read from src/ and counted per file: a new one nobody classified
 * fails, a new call in a file already listed fails until its count is raised (and so accounted for),
 * and a classified one that stops carrying the thread the way its entry says fails too. Every
 * mention of a carrier's name is counted as well, so a destructured alias (`{ sendViaHost: s }`) or a
 * call through a value fails until it is listed; a replica's `port.send` is counted and classified.
 *
 * Since 2026-12-04 (fuanswer) every arrival of a Follow up at the leader also asks whether his words
 * answer the decision their thread holds, through one function (core/org/follow-up-answer.ts): the
 * arrivals are enumerated below (section 4), each must call it, and nothing else calls the answers.
 *
 * Since 2026-12-29 the session is told the card too: the leader tells it with the threads hint, and
 * every delivery that skips the leader hands the send's card to its carrier (`tells` below), which adds
 * the note (core/org/card-note.ts). Three cards had one button, and the session got its bare label.
 *
 * One shape no text check can see: a command named by a computed string (`'follower' + '.send'`).
 * It cannot file his words: the daemon keeps words only when the follower's entry hands it
 * `person: true` (its one deliverHuman call, pinned below), so a carrier this guard misses delivers
 * the words and files nothing, as before this change.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { callSites } from '../../helpers/send-call-sites.js'
import { PERSON_SEND_SOURCES } from '../../../src/core/sessions/send-sent-by.js'

const ROOT = path.resolve(__dirname, '../../..')

function sources(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.tsx?$/.test(e.name)) out.push({ file: path.relative(ROOT, p), text: fs.readFileSync(p, 'utf8') })
    }
  }
  walk(path.join(ROOT, 'src'))
  return out.sort((a, b) => a.file.localeCompare(b.file))
}
const SRC = sources()
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')
/** A file's code: its comment lines (starting `*`, `//` or `/*`) dropped. */
const code = (text: string) => text.split('\n').filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line)).join('\n')
const CODE = SRC.map((s) => ({ file: s.file, code: code(s.text) }))
/** Per file, how many matches of `re` its code has (files with none left out). */
function callCounts(re: RegExp): Record<string, number> {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)
  const out: Record<string, number> = {}
  for (const { file, code: c } of CODE) {
    const n = [...c.matchAll(g)].length
    if (n) out[file] = n
  }
  return out
}
/** Files whose code has a match of `re`. */
function filesCalling(re: RegExp): string[] {
  return Object.keys(callCounts(re))
}
/** The object literal that starts at `i` (a `{`), braces balanced; null when `i` is no `{`. */
function literalAt(text: string, i: number): string | null {
  if (text[i] !== '{') return null
  let depth = 0
  for (let k = i; k < text.length; k++) {
    if (text[k] === '{') depth++
    else if (text[k] === '}' && --depth === 0) return text.slice(i + 1, k)
  }
  return null
}
/** `table`'s counts as `{ file: n }`. */
const countsOf = (table: Record<string, { n: number }>) => Object.fromEntries(Object.entries(table).map(([f, v]) => [f, v.n]))

// ── 1. The leader's filing door: every call of prepareHintedSend ──

/** Every entry names how many calls its file makes (`n`): a new one fails until it is classified. */
type How = { n: number } & (
  /** The request body's `threadId` (the primary box's send route). */
  | { carries: 'body'; mustContain: RegExp }
  /** The console's WS `session:send` `threadId`. */
  | { carries: 'ws'; mustContain: RegExp }
  /** The companion's relay: the frame's thread, else the one the phone announced for the message id. */
  | { carries: 'frame'; mustContain: RegExp }
  /** A Follow up on a thread that moved to another node, sent on to where it lives now. */
  | { carries: 'moved'; mustContain: RegExp }
  /** His reply on a task's thread that popped up above it, sent to the task that owns it (threads_pop_up). */
  | { carries: 'owner'; mustContain: RegExp }
  /** No Follow up can come this way. */
  | { carries: 'none'; why: string })

const CALLS: Record<string, How> = {
  'src/web/routes/session-send-v1.ts': { n: 1, carries: 'body', mustContain: /followUpThreadOf\(req\.body\?\.threadId\)/ },
  'src/web/routes/session-chat.ts': { n: 1, carries: 'ws', mustContain: /followUpThreadOf\(data\.threadId\)/ },
  'src/providers/daemon-connection.ts': { n: 1, carries: 'frame', mustContain: /followUpThreadOf\(framed\.threadId\) \?\? followUpIntentFor\(record\.taskId, messageId\)[\s\S]{0,2200}threadKey: messageId/ },
  'src/core/org/thread-follow.ts': { n: 1, carries: 'moved', mustContain: /prepareHintedSend\([^)]*threadId: input\.threadId/ },
  'src/core/org/thread-reply.ts': { n: 1, carries: 'owner', mustContain: /prepareHintedSend\([^)]*threadId: first\.thread\.id/ },
  'src/core/hints/hint-send.ts': { n: 2, carries: 'none', why: 'the queue path for automated sources (routines, the wait clock, peers): no person typed a Follow up; and the What it reads preview, which sends nothing' },
  'src/core/sessions/side-thread-manager.ts': { n: 2, carries: 'none', why: 'a side question files nothing (threads: false)' },
  'src/web/routes/quick-input-v1.ts': { n: 1, carries: 'none', why: 'a launcher on the Mac sends into a task with no thread card' },
}

/** Calls of prepareHintedSend per file (its definition is no call). */
const hintedSendCounts = () => callCounts(/(?<!function )\bprepareHintedSend\(/)

// ── 2. The hops of a person's send that reach the leader (the thread rides each) ──

/**
 * Every `session.message` frame a send goes out in (a `bridgeRequest` naming the command): its
 * payload is an object literal there (never a value built elsewhere) that names `threadId`.
 */
function messageFrames(): Array<{ file: string; literal: string | null }> {
  const out: Array<{ file: string; literal: string | null }> = []
  for (const { file, code: c } of CODE) {
    for (const m of c.matchAll(/bridgeRequest\(\s*[^,()]+,\s*'session\.message'\s*,\s*/g)) out.push({ file, literal: literalAt(c, m.index! + m[0].length) })
  }
  return out
}
/** Every file whose code names the command at all, and how often (the daemon's own handler and its capability list included). */
const MESSAGE_COMMAND: Record<string, number> = {
  'src/web/routes/cloud-session-send.ts': 1,
  'src/core/send-queue-sweep.ts': 1,
  'src/providers/daemon-standalone.ts': 2,
  'src/providers/daemon-capabilities.ts': 1,
}

/** Every writer of a companion bank row (send-queue.ts enqueueSessionSend), its calls, and how it passes the thread. */
const BANK_WRITERS: Record<string, { n: number; re: RegExp }> = {
  // bankSend hands its `opts` (the route's `hints`, which hold the thread) to the row.
  'src/web/routes/cloud-session-send.ts': { n: 1, re: /const hints = \{[^}]*threadId/ },
  // What he typed with Start on a task, sent into the session it has by now: a start is on no thread.
  'src/core/leader/start-settle.ts': { n: 1, re: /enqueueSessionSend\(session\.sid, session\.host, w\.message, startWordsId\(/ },
}

// ── 3. Deliveries that skip the leader: each journals the send for the leader, or says why not ──

/**
 * `input`: where the leader makes the delivery its task's input when it drains it, as the online send
 * is (sessions/person-delivery.ts), so a plugin's program run he wrote to becomes his: a carrier with
 * none leaves his message counted as the program's (2026-12-24: four ways did).
 */
type Skip = { n: number; input: Record<string, RegExp>; /** How each call hands on the card the session is told of, or why there is none. */ tells: RegExp | { none: string } } & (
  /**
   * A `noteSentWithoutLeader` call in the same file records each delivery that went (`journals`),
   * with the route's judgment of whether the words are the person's (`person`, send-sent-by.ts routeIsPerson).
   */
  | { journals: true; person: RegExp }
  /** Not a person's chat send, or none can name a thread: `why`. */
  | { none: string }
  /**
   * The host's daemon records the words (and the thread `passes` hands it) on its journal record,
   * which the leader files when it drains (offline-host-core.ts deliverHuman, offline-handover.ts),
   * only when `person` says the sender is the person.
   */
  | { daemon: true; passes: RegExp | null; person: RegExp }
  /** Not carried yet: `why` (a follow-up owes it). */
  | { owed: string })

const SEND_DIRECT_INPUT = { 'src/core/offline-merge/apply-session-send-direct.ts': /personMessageDelivered\(\{ sessionId, at,/ }
/** A host's record: of a live session (`delivery`) and of a stopped one it started again (`resume`). */
const HOST_RECORD_INPUT = { 'src/core/offline-handover.ts': /const byPerson = [^\n]*personRecord\(record\);[\s\S]*if \(byPerson\) \{\s*await personMessageDelivered\([\s\S]*case 'resume': \{[\s\S]*if \(personRecord\(record\)\) await personMessageDelivered\(/ }

const DIRECT_CALLS: Record<string, Skip> = {
  // deliverDirectToHost: the host's daemon takes the words with no leader behind it.
  'src/web/routes/cloud-send-direct.ts': { n: 1, tells: /text: ctx\.text, card: ctx,/, input: SEND_DIRECT_INPUT, journals: true, person: /noteSentWithoutLeader\(\{[^}]*person: ctx\.person === true/ },
  'src/core/send-queue-sweep.ts': { n: 1, tells: /deliverDirectToHost\(\{[^}]*text: op\.message, card: op,/, input: SEND_DIRECT_INPUT, journals: true, person: /noteSentWithoutLeader\(\{[^}]*person: op\.person === true/ },
  'src/web/routes/human-inbox-takeover.ts': { n: 1, tells: { none: 'the turn\'s own text names its letter and the button (letter-ops.ts buildLetterDeliveryText)' }, input: { 'src/core/offline-merge/apply-inbox-reply.ts': /personMessageDelivered\(\{ sessionId: delivered\.sessionId, source: 'human-inbox'/ }, none: 'a letter\'s turn, journaled as inbox-reply-direct and recorded on its letter by the leader' },
}
const HOST_CALLS: Record<string, Skip> = {
  // sendViaHost: a session its host judges, the leader away, queued on that host.
  'src/web/routes/cloud-session-send.ts': { n: 1, tells: /const card = \{ person: o\.person, threadId: o\.threadId, \.\.\.boxWire\(o\.threadBox\), \.\.\.pressWire\(o\.threadPress\) \}\n\s*const a = await sendViaHost\(t, \{ text, card, \.\.\.\(o\.standIn \? \{ standIn: o\.standIn \} : \{\}\),/, input: SEND_DIRECT_INPUT, journals: true, person: /noteSentWithoutLeader\(\{[^}]*person: o\.person === true/ },
  // A held row's, by the same rule: the sweep journals it as it does its direct one.
  'src/core/send-queue-sweep.ts': { n: 1, tells: /sendViaHost\(t, \{ text: op\.message, card: op,/, input: SEND_DIRECT_INPUT, journals: true, person: /noteSentWithoutLeader\(\{[^}]*person: op\.person === true/ },
}
const FOLLOWER_SEND_CALLS: Record<string, Skip> = {
  // follower.send: a host replica's own away write, and a host server alone.
  // The daemon adds the note from the fields it is handed (deliverHuman, checked below), so its record keeps the words alone.
  'src/replica/write-port.ts': { n: 1, tells: /call\('follower\.send', \{[^\n]*threadId: opts\.threadId, \.\.\.boxWire\(opts\.threadBox\), \.\.\.pressWire\(opts\.threadPress\)/, input: HOST_RECORD_INPUT, daemon: true, passes: /call\('follower\.send', \{[^}]*threadId: opts\.threadId/, person: /call\('follower\.send', \{[^\n]*opts\?\.person \? \{ person: true \}/ },
  // The host server's own page has no thread cards: its words are filed from the record, by Walnut's pick.
  // Reached only with a paired device's token (requireDevice): the person's, unless the request says it is not.
  'src/host-server/alone-api.ts': { n: 1, tells: { none: 'that page has no thread cards' }, input: HOST_RECORD_INPUT, daemon: true, passes: null, person: /const r = await call\('follower\.send', \{[^\n]*\.\.\.\(person \? \{ person \} : \{\}\)[\s\S]*await message\(sid, await readBody\(req\), device, isPerson\(req\)\)/ },
}

/**
 * A host replica's sends (write-port.ts WritePort.send, into follower.send): each call, and whether
 * it carries the person's judgment, or why its words are never his.
 */
const PORT_SENDS: Record<string, { n: number; person: RegExp } | { n: number; none: string; framed?: RegExp }> = {
  'src/replica/away-writes.ts': { n: 1, person: /port\.send\([^\n]*\.\.\.\(person \? \{ person \} : \{\}\)/ },
  'src/replica/ws-writes.ts': { n: 1, person: /port\.send\([^\n]*\.\.\.\(person \? \{ person \} : \{\}\)/ },
  // A start's message may carry the starting session's hand-off beside the frame (never a person's mark).
  'src/replica/away-starts.ts': { n: 1, none: 'a start\'s first message, framed by Walnut for the session it starts (framed: true)', framed: /port\.send\([^\n]*\{ framed: true, \.\.\.\(handOff \? \{ handOff \} : \{\}\) \}\)/ },
  'src/replica/away-sends.ts': { n: 1, none: 'a task\'s or a job\'s message to another task, framed as theirs (framed: true)', framed: /port\.send\([^\n]*\{ framed: true, \.\.\.\(reopens \? \{\} : \{ ownOpId: true \}\) \}\)/ },
}

/** Every mention of each carrier's name in code, per file: its calls, its import or definition, nothing else. */
const MENTIONS: Record<string, Record<string, number>> = {
  sendViaHost: { 'src/web/routes/cloud-session-send.ts': 2, 'src/core/send-queue-sweep.ts': 2, 'src/core/session-channel/companion-host-ops.ts': 1 },
  deliverDirectToHost: { 'src/web/routes/human-inbox-takeover.ts': 2, 'src/web/routes/cloud-send-direct.ts': 2, 'src/core/sessions/direct-host-send.ts': 1, 'src/core/send-queue-sweep.ts': 2 },
  deliverHuman: { 'src/providers/offline-host-core.ts': 2, 'src/providers/follower-entry-core.ts': 2 },
  enqueueSessionSend: { 'src/web/routes/cloud-session-send.ts': 2, 'src/core/leader/start-settle.ts': 2, 'src/core/send-queue.ts': 1 },
  noteSentWithoutLeader: { 'src/web/routes/cloud-session-send.ts': 2, 'src/web/routes/cloud-send-direct.ts': 2, 'src/core/sessions/sent-without-leader.ts': 1, 'src/core/send-queue-sweep.ts': 2 },
  prepareHintedSend: {
    'src/providers/daemon-connection.ts': 2, 'src/web/routes/session-send-v1.ts': 2, 'src/web/routes/quick-input-v1.ts': 2, 'src/web/routes/session-chat.ts': 2,
    'src/core/sessions/side-thread-manager.ts': 4, 'src/core/org/thread-reply.ts': 2, 'src/core/org/thread-follow.ts': 2, 'src/core/hints/hint-send.ts': 3,
  },
}

function checkSkips(table: Record<string, Skip>, found: Record<string, number>, what: string): void {
  expect(Object.keys(found).filter((f) => !(f in table)), `classify these ${what} callers (does each delivery reach the leader's Threads?)`).toEqual([])
  expect(Object.keys(table).filter((f) => !(f in found)), `listed but no longer calling ${what}: drop them`).toEqual([])
  expect(found, `${what} calls per file: a new one is classified (does it journal, with the person's judgment?) before its count goes up`).toEqual(countsOf(table))
  for (const [file, how] of Object.entries(table)) {
    // One journal call per delivery the file makes.
    if ('journals' in how) expect((callCounts(/\bnoteSentWithoutLeader\(/)[file] ?? 0), `${file} (${what}) journals each delivery`).toBeGreaterThanOrEqual(how.n)
    if ('daemon' in how && how.passes) expect(read(file), `${file} (${what}) hands the daemon the thread`).toMatch(how.passes)
    if ('person' in how) expect(read(file), `${file} (${what}) says whether the person sent it`).toMatch(how.person)
    if (how.tells instanceof RegExp) expect(code(read(file)), `${file} (${what}) hands on the card, so the session is told which one he answered`).toMatch(how.tells)
    expect(Object.keys(how.input), `${file} (${what}): where does the leader make it the task's input?`).not.toEqual([])
    for (const [at, re] of Object.entries(how.input)) expect(code(read(at)), `${file} (${what}): ${at} makes it the task's input when it drains`).toMatch(re)
  }
}

// ── 4. Every arrival judges the decision its thread holds, through one function ──

/**
 * Every call of answerFollowUp (core/org/follow-up-answer.ts), counted per file: each is one arrival of
 * a person's Follow up at the leader, and `must` pins how it calls it (the person's fact, and on the
 * settling paths the message the words already are, with no second delivery and no follow-up filed).
 */
const ARRIVALS: Record<string, { n: number; must: RegExp }> = {
  // The leader's route: the answer is the delivery (through the letter or the Board).
  'src/web/routes/session-send-v1.ts': { n: 1, must: /answerFollowUp\(\{[^}]*person: asker\.person/ },
  'src/web/routes/session-chat.ts': { n: 1, must: /answerFollowUp\(\{[^}]*\bperson,/ },
  // No arrival: that route asks here whether a late send already answered (confirmOnly settles nothing), before it takes it for one to another question.
  'src/core/org/held-send.ts': { n: 1, must: /answerFollowUp\(\{[^}]*\bperson,[^}]*confirmOnly: true/ },
  // The companion's relay: judged before anything is queued, only with the frame's person mark; the
  // answer is delivered as the relay's own row (its id, its fate and stop fence: sessions/relayed-row.ts).
  'src/providers/daemon-connection.ts': { n: 1, must: /framed\.person === true && record\.taskId\s*\?\s*await this\.answerRelayedFollowUp\([^\n]*\{ messageId, sessionId, stopFence, [^\n]*sentAt[\s\S]*answerFollowUp\(\{[^\n]*\n[^\n]*\brelayed,/ },
  // Both drains (the companion's and a host's journal): after the fact, then not filed; the session is told in a quiet note.
  'src/core/org/delivered-send-filing.ts': { n: 1, must: /answerFollowUp\(\{[\s\S]{0,260}inSession: \{ sessionId: input\.sessionId, messageId: input\.messageId, sentAt: input\.at, file: async \(decides\) => \{ await \(await capture\(decides\)\)\?\.commit\(\{ told: false \}\); onCard = true; \} \}[\s\S]{0,40}\}\);\n\s*if \(answer\) \{[\s\S]{0,200}tellSettledInSession\(input\.sessionId, input\.messageId, words, answer\);\n\s*if \(onCard\) readAnswer\(\);\n\s*return 'answered';/ },
}
/** The prepareHintedSend paths (section 1) that are arrivals: the rest are reached after one judged it, or carry no Follow up. */
const ARRIVING_CARRIES = new Set(['body', 'ws', 'frame'])
/** Every caller of the drain's door (org/delivered-send-filing.ts fileDeliveredSend): each reaches answerFollowUp through it. */
const DRAIN_DOORS = { 'src/core/offline-merge/apply-session-send-direct.ts': 1, 'src/core/offline-handover.ts': 1 }
/** Every prepareThreadCapture call: a person's words filed in Threads, each after its arrival's judgment. */
const CAPTURES: Record<string, string> = {
  'src/core/hints/hint-send.ts': 'reached through prepareHintedSend, whose arrivals are listed above',
  'src/core/org/delivered-send-filing.ts': 'the drain\'s door, which judges first',
  'src/core/sessions/engine-switch-words.ts': 'an engine switch\'s request (fileWords from web/routes/session-chat.ts, judged earlier in the same send), filed once the switch names its session',
}

/**
 * Every enqueue of a person's chat send, read from the source: each call that puts a line into a session
 * (tests/helpers/send-call-sites.ts, the list the sender guard counts) whose `source:` names a person's
 * send source in its own words (send-sent-by.ts PERSON_SEND_SOURCES), and every such call in a file that
 * judges its sender a person (routeIsPerson and the like). Each file is an arrival (listed in ARRIVALS: it
 * judges his words first) or says why no Follow up of his comes that way. A new arrival that queues his
 * words without prepareHintedSend fails here until it is one of them. A source handed in a variable from
 * a file that judges nothing is not seen here; tests/core/sessions/send-sender-guard.test.ts counts every
 * such call per file, so it cannot appear unread. (session-lifecycle.ts "Continue" and
 * session-extras.ts "Execute plan" are two: Walnut's words, on no thread, named by who pressed it.)
 */
const PERSON_ENQUEUES: Record<string, { n: number; arrival: true } | { n: number; why: string }> = {
  'src/providers/daemon-connection.ts': { n: 1, arrival: true },
  'src/web/routes/session-send-v1.ts': { n: 1, arrival: true },
  'src/web/routes/session-chat.ts': { n: 2, arrival: true },
  'src/core/org/thread-follow.ts': { n: 1, why: 'his Follow up on a moved thread, sent on to the node that holds it after the arrival judged it' },
  'src/providers/claude-code-session.ts': { n: 3, why: 'the runner starting a session and taking rows already queued: it only stamps when he typed' },
  'src/core/offline-merge/asked-starts.ts': { n: 1, why: 'what he typed with Start while the Mac was away, into the session the task has by now: a start is on no thread' },
  'src/web/routes/task-v1.ts': { n: 1, why: 'a task start: its first message, before any thread' },
  'src/web/routes/sessions.ts': { n: 2, why: 'a quick start, and one whose pod is opened first: its first message, before any thread' },
  'src/core/session-message-queue.ts': { n: 2, why: 'the queue itself, under every send' },
  'src/web/routes/session-launch-v1.ts': { n: 2, why: 'the same as mobile-launch.ts, on the leader\'s own route' },
  'src/core/sessions/mobile-launch.ts': { n: 2, why: 'a session opened from the phone: its first message, before any thread' },
}
const JUDGES_PERSON = /\b(routeIsPerson|relayAskerOf|relayedByPerson|socketIsPerson|rpcCallerIsPerson|isPersonSendSource|noSessionIsPerson)\(/
function personEnqueues(): Record<string, number> {
  const judging = new Set(CODE.filter((c) => JUDGES_PERSON.test(c.code)).map((c) => c.file))
  const out: Record<string, number> = {}
  for (const s of callSites()) {
    if (judging.has(s.file) || s.sources.some((x) => PERSON_SEND_SOURCES.has(x))) out[s.file] = (out[s.file] ?? 0) + 1
  }
  return out
}

describe('a thread Follow up keeps its thread on every way to the session', () => {
  it('every call of prepareHintedSend is classified, counted per file', () => {
    const found = hintedSendCounts()
    const missing = Object.keys(found).filter((f) => !(f in CALLS))
    expect(missing, `classify these send paths in CALLS (does a Follow up's thread reach them?): ${missing.join(', ')}`).toEqual([])
    const gone = Object.keys(CALLS).filter((f) => !(f in found))
    expect(gone, 'listed but no longer calling prepareHintedSend: drop them').toEqual([])
    expect(found, 'a new call in a listed file: classify it, then raise its count').toEqual(countsOf(CALLS))
  })

  it('each path that carries the thread still reads it', () => {
    for (const [file, how] of Object.entries(CALLS)) {
      if (how.carries === 'none') continue
      expect(read(file), `${file} (${how.carries})`).toMatch(how.mustContain)
    }
  })

  it('one check of a thread id\'s shape, used by every hop', () => {
    // The three copies (the send route, the console's send twice) are one helper now.
    const copies = filesCalling(/\/\^th-\[a-f0-9\]\{6,32\}\$\/\.test\(/).filter((f) => f.startsWith('src/web/routes/') || f.startsWith('src/web/ws/'))
    expect(copies).toEqual([])
  })

  it('every session.message frame carries the thread', () => {
    expect(callCounts(/'session\.message'/), 'a file names the relay command: is it a new frame?').toEqual(MESSAGE_COMMAND)
    const frames = messageFrames()
    // The route's relay and the sweep's (a new sender is held to the same rule by this loop).
    expect(frames.map((f) => f.file).sort()).toEqual(['src/core/send-queue-sweep.ts', 'src/web/routes/cloud-session-send.ts'])
    for (const f of frames) {
      expect(f.literal, `${f.file}: the session.message frame's payload is an object literal there`).not.toBeNull()
      expect(f.literal, `${f.file}: the session.message frame names threadId`).toMatch(/\bthreadId\b/)
    }
  })

  it('the daemon relays the frame\'s thread up to the server', () => {
    const relays = read('src/providers/daemon-bridge-relays.ts')
    const fn = relays.slice(relays.indexOf('function cmdMessageRelay('), relays.indexOf('function cmdMessageResult('))
    // It copies named fields: a field not named here never reaches the server.
    expect(fn).toMatch(/const request = \{[\s\S]*?threadId[\s\S]*?\}/)
  })

  it('every bank row writer keeps the thread on the row', () => {
    const { ['src/core/send-queue.ts']: _def, ...found } = callCounts(/\benqueueSessionSend\(/)
    expect(found, 'bank writers and their calls per file').toEqual(countsOf(BANK_WRITERS))
    for (const [file, w] of Object.entries(BANK_WRITERS)) expect(read(file), file).toMatch(w.re)
    const queue = read('src/core/send-queue.ts')
    expect(queue).toMatch(/export interface QueuedSessionSend \{[\s\S]*?\n  threadId\?: string;[\s\S]*?\n\}/)
    // With the box it was typed in, if any (core/org/box-ref.ts; thread-box-lost-guard.test.ts).
    expect(queue).toMatch(/opts\.threadId \? \{ threadId: opts\.threadId, \.\.\.followUpWire\(opts\) \}/)
  })

  // The box of a thing a close left him names no thread (core/sessions/hold-box.ts): a hop that hands on what he answers only
  // beside a thread drops its id, and that thing waits for him still, answered or not (2026-12-30: every hop of the companion did).
  it('a hop that hands on what he answers beside a thread hands it on with none too', () => {
    const HANDS_ON = /\b(?:followUpWire|pressWire|threadBoxOf)\([^()\n]*\) \} :(?= (\S+))/g
    const hops: Record<string, number> = {}, drops: string[] = []
    for (const { file, code: c } of CODE) {
      for (const m of c.matchAll(HANDS_ON)) { hops[file] = (hops[file] ?? 0) + 1; if (m[1]!.startsWith('{}')) drops.push(file) }
    }
    expect(drops, 'with no thread it drops the box he typed in: hand on holdWire (core/org/box-ref.ts)').toEqual([])
    // Wrapped in the daemon's core, whose factory reads one name of box-ref.ts (tests/providers/offline-host-core.test.ts).
    expect(read('src/providers/offline-host-core.ts')).toMatch(/\.\.\.followUpWire\(sender\) \}\n\s*: typeof sender\.threadAsk === 'string' \? followUpWire\(\{ threadAsk: sender\.threadAsk, threadPick: sender\.threadPick \}\) : \{\}/)
    expect(hops, 'every hop the pattern reads: one written another way is one it cannot judge').toEqual({
      'src/web/routes/cloud-session-send.ts': 2, 'src/web/routes/cloud-send-direct.ts': 1, 'src/core/send-queue.ts': 1, 'src/core/send-queue-sweep.ts': 2,
      'src/core/sessions/sent-without-leader.ts': 1, 'src/providers/daemon-bridge-relays.ts': 1,
      'src/replica/write-port.ts': 1, 'src/replica/away-writes.ts': 1, 'src/replica/ws-writes.ts': 1,
    })
    // Every place his words arrive at the leader ends the thing they name.
    expect(callCounts(/(?<!function )\bsaidInHoldBox\(/), 'an arrival of his words: what they name is over').toEqual({
      'src/web/routes/session-send-v1.ts': 1, 'src/web/routes/session-chat.ts': 1, 'src/providers/daemon-connection.ts': 1, 'src/core/org/delivered-send-filing.ts': 1,
    })
  })

  it('every delivery that skips the leader is journaled for it, or says why not', () => {
    const callers = (re: RegExp, def: string) => { const { [def]: _d, ...rest } = callCounts(re); return rest }
    checkSkips(DIRECT_CALLS, callers(/\bdeliverDirectToHost\(/, 'src/core/sessions/direct-host-send.ts'), 'deliverDirectToHost')
    checkSkips(HOST_CALLS, callers(/\bsendViaHost\(/, 'src/core/session-channel/companion-host-ops.ts'), 'sendViaHost')
    checkSkips(FOLLOWER_SEND_CALLS, callCounts(/\bcall\(\s*'follower\.send'/), 'follower.send')
    // The command named any other way (another link's request, a value) is a carrier too: every file naming it, counted.
    expect(callCounts(/'follower\.send'/), 'a file names follower.send: is it a new carrier?').toEqual({
      'src/replica/write-port.ts': 1, 'src/host-server/alone-api.ts': 1,
      // The daemon's handlers and the link that routes the command to them.
      'src/providers/daemon-standalone.ts': 2, 'src/providers/follower-entry-core.ts': 1, 'src/core/link/follower-link-direct.ts': 1,
    })
    // deliverHuman's callers, found from the source: the follower's entry, once.
    expect(callCounts(/(?<!function )\bdeliverHuman\(/), 'a new caller of deliverHuman keeps words on a record: classify it').toEqual({ 'src/providers/follower-entry-core.ts': 1 })
    // The journal kind is written in one place (sent-without-leader.ts); every other file naming it reads it.
    expect(callCounts(/'session-send-direct'|\bSESSION_SEND_DIRECT\b/), 'a file names the journal kind: a new writer?').toEqual({
      'src/core/sessions/sent-without-leader.ts': 5, 'src/core/companion-journal.ts': 1, 'src/core/offline-merge/apply-v2.ts': 2,
      'src/core/offline-merge/words-at-rest.ts': 1, 'src/core/session-channel/revoked-reach.ts': 1, 'src/web/v1-forward/policy.ts': 1,
    })
    // The daemon keeps his words and the thread on both records a person's message writes, and the
    // follower's entry hands it the thread; the leader files both kinds when it drains.
    const core = read('src/providers/offline-host-core.ts')
    const from = core.indexOf('async function deliverHuman(')
    const human = core.slice(from, core.indexOf('\n  }\n', from))
    expect(human).toMatch(/kind: 'resume'[^\n]*\.\.\.heard/)
    expect(human).toMatch(/kind: 'delivery'[^\n]*\.\.\.heard/)
    // The sender's facts, each named: a start's hand-off (handOff, handOffFrom) rides beside them and is never his words.
    expect(read('src/providers/follower-entry-core.ts')).toMatch(/deliverHuman\(home, t\.sid, cmd\.text, cmd\.messageId, \{ threadId: cmd\.threadId, person: cmd\.person, threadRe: cmd\.threadRe, threadReAt: cmd\.threadReAt, threadReplies: cmd\.threadReplies, threadReply: cmd\.threadReply, threadDrewTo: cmd\.threadDrewTo, threadAsk: cmd\.threadAsk, threadPick: cmd\.threadPick, handOff: cmd\.handOff, handOffFrom: cmd\.handOffFrom, \.\.\.\(cmd\.ownOpId === true \? \{ opId: cmd\.opId \} : \{\}\) \}\)/)
    // Only a person's send keeps its words there, and each record that keeps them runs the bound (the newest kept).
    expect(human.slice(0, 3000)).toMatch(/const keep = sender\.person === true\n/)
    expect(human.slice(0, 3000)).toMatch(/const heard = keep \? \{ person: true as const, words: body/)
    // After his words only the start's hand-off, which holds no words (send-rules.ts PeerHandOff).
    expect(human).toMatch(/kind: 'resume'[^\n]*\.\.\.heard, \.\.\.\(handOff \? \{ handOff \} : \{\}\) \}, false, under\)\n\s*if \(keep\) keptWordsBound\(home\)/)
    expect(human).toMatch(/kind: 'delivery'[^\n]*\.\.\.heard, \.\.\.\(handOff \? \{ handOff \} : \{\}\) \}, false, under\)\n\s*if \(keep\) keptWordsBound\(home\)/)
    expect(read('src/core/sessions/send-rules.ts')).toContain('export interface PeerHandOff { thread?: string; handsOn?: true; asks?: true; by?: string }')
    const handover = read('src/core/offline-handover.ts')
    expect(handover).toMatch(/case 'delivery': \{\s*await applyDelivery\(record, offset\)/)
    expect(handover).toMatch(/async function applyDelivery\([^\n]*\n[\s\S]{0,300}fileHostDelivery\(/)
    expect(handover).toMatch(/case 'resume': \{[\s\S]{0,300}fileHostDelivery\(/)
  })

  it('every carrier that skips the leader tells the session the card, and the words kept for the leader stay as he sent them', () => {
    // One writer of the note, called once by each carrier on the text it delivers.
    expect(callCounts(/(?<!function )\bwithCardNote\(/), 'a new carrier of his words: it adds the note once, on the delivered text').toEqual({
      'src/core/session-channel/companion-host-ops.ts': 1, 'src/core/sessions/direct-host-send.ts': 1,
    })
    // His own text is made inert first, so words he typed or pasted never pass for a note Walnut wrote.
    expect(callCounts(/(?<!function )\bsentWordsOut\(/), 'a carrier of his words escapes them as the leader\'s queue does').toEqual({
      'src/core/session-channel/companion-host-ops.ts': 1, 'src/core/sessions/direct-host-send.ts': 1, 'src/replica/write-port.ts': 1,
    })
    for (const f of ['src/core/session-channel/companion-host-ops.ts', 'src/core/sessions/direct-host-send.ts']) {
      expect(read(f), f).toMatch(/withCardNote\(sentWordsOut\((\w+)\.text\), \1\.card\)/)
    }
    // The doors under the carriers, every mention of them (an alias, a template string): a new one is a new carrier, and adds the note.
    expect(callCounts(/\/host-api\/sessions\/send\b/), 'a new post of words to a host\'s queue: go through sendViaHost').toEqual({
      'src/core/session-channel/companion-host-ops.ts': 1,
      // The gate's name for the host's route, no send.
      'src/core/sessions/session-command-gate.ts': 1,
    })
    const door = (re: RegExp) => callCounts(re)['src/providers/offline-host-core.ts']
    expect(door(/\bdeliverWithTaskRouting\b/), 'a new write into a session of this host: a person\'s goes through deliverHuman').toBe(5)
    expect(door(/\bresumeWithTaskRouting\b/), 'a new start of a session with words: a person\'s goes through deliverHuman').toBe(4)
    expect(door(/\bdeps\.deliver\b/), 'only deliverWithTaskRouting writes into a session').toBe(2)
    // The process manager's own is handed to its factory, which reads nothing its module imports.
    expect(callCounts(/\bdeps\.cardNote\?\.\(/)).toEqual({ 'src/providers/offline-host-core.ts': 1 })
    expect(callCounts(/\bcardNote: (?:deps\.cardNote \?\? )?withCardNote\b/), 'both builders of the offline host hand it the note').toEqual({ 'src/providers/daemon-standalone.ts': 1, 'src/providers/offline-host-core.ts': 1 })
    // Words written into a host's session over its bridge go through the one direct carrier: a new raw write is a new carrier.
    expect(callCounts(/bridgeRequest(?:Prepared)?\(\s*[^,()]+,\s*['"`](?:send|bridgeResume)['"`]/), 'a raw write into a session: send it through deliverDirectToHost, or add the card\'s note').toEqual({
      'src/core/sessions/direct-host-send.ts': 2,
      // The leader's own transport to a host it reaches only through the companion: its text went through the leader's send path.
      'src/web/routes/bridge-send.ts': 1,
    })
    // The card is a required argument: a new caller that leaves it out does not compile.
    expect(read('src/core/session-channel/companion-host-ops.ts')).toMatch(/export async function sendViaHost\([^\n]*; card: CardSent \| undefined; standIn\?: RelayedStandIn \}/)
    expect(read('src/core/sessions/direct-host-send.ts')).toMatch(/export interface DirectSendInput \{[\s\S]*?\n  card: CardSent \| undefined;/)
    const core = read('src/providers/offline-host-core.ts')
    const human = core.slice(core.indexOf('async function deliverHuman('))
    expect(human).toMatch(/words: body,[^\n]*\n[^\n]*\n\s*const told = deps\.cardNote\?\.\(body, sender\) \?\? body/)
    expect(human).toMatch(/resumeWithTaskRouting\(home, sid, told, mid,/)
    expect(human).toMatch(/deliverWithTaskRouting\(home, sid, told, mid,/)
  })

  it('only the person\'s words are kept as his: the route judges the sender, every carrier keeps the judgment, the writer and the drain check it', () => {
    // The leader's route and the companion's branch of it judge with one helper (send-sent-by.ts).
    const route = read('src/web/routes/session-send-v1.ts')
    expect(route).not.toMatch(/routeSource\('mobile', req\) === 'mobile'/)
    expect(route).toMatch(/cloudSend\([^\n]*person: asker\.person, \.\.\.asker\.wire/)
    expect(read('src/replica/away-writes.ts')).toMatch(/const person = actor\.kind === 'device' && routeIsPerson\(req\)/)
    expect(read('src/replica/ws-writes.ts')).toMatch(/const person = socketIsPerson\(\)/)
    // The bank row keeps it (the route's hints are every held row's options).
    expect(read('src/web/routes/cloud-session-send.ts')).toMatch(/const hints = \{[^\n]*person: person === true/)
    expect(read('src/core/send-queue.ts')).toMatch(/export interface QueuedSessionSend \{[\s\S]*?\n  person\?: boolean;[\s\S]*?\n\}/)
    // The writer saves nothing else, and the drain files only a record with the mark.
    expect(read('src/core/sessions/sent-without-leader.ts')).toMatch(/if \(s\.person !== true\) \{/)
    expect(read('src/core/offline-merge/apply-session-send-direct.ts')).toMatch(/\.person !== true\) \{[\s\S]{0,300}skipped\+\+/)
  })

  it('the daemon\'s inline thread id shape is the helper\'s (offline-host-core.ts keeps no imports)', async () => {
    const { followUpThreadOf } = await import('../../../src/core/org/thread-follow-up-intent.js')
    const shape = (text: string) => [...text.matchAll(/\/\^th-[^/]*\$\//g)].map((m) => m[0])
    const helper = shape(read('src/core/org/thread-follow-up-intent.ts'))
    const daemon = shape(read('src/providers/offline-host-core.ts'))
    expect(helper).toHaveLength(1)
    expect(daemon).toEqual(helper)
    const inline = new RegExp(daemon[0].slice(1, -1))
    for (const v of ['th-0a1b2c3d4e5f', 'th-abcdef', 'th-' + 'a'.repeat(32), 'th-' + 'a'.repeat(33), 'th-abcde', 'th-ABCDEF', 'th-0a1b2c3d4e5g', ' th-0a1b2c3d4e5f', 'tm-0a1b2c3d4e5f', '']) {
      expect(inline.test(v), v).toBe(followUpThreadOf(v) !== undefined)
    }
  })

  it('a replica\'s port.send is counted and classified; no carrier is reached by another name', () => {
    expect(callCounts(/\bport\.send\(/), 'a new port.send: does it carry the person\'s judgment?').toEqual(Object.fromEntries(Object.entries(PORT_SENDS).map(([f, v]) => [f, v.n])))
    for (const [file, how] of Object.entries(PORT_SENDS)) {
      const c = code(read(file))
      if ('person' in how) expect(c, `${file}: port.send carries the person's judgment`).toMatch(how.person)
      else expect(c, `${file}: ${how.none}`).toMatch(how.framed ?? /port\.send\([^\n]*\{ framed: true \}\)/)
    }
    // The port's send taken apart from it, or reached by a computed name.
    expect(callCounts(/\{\s*send\b[^}]*\}\s*=\s*[\w.]*\bport\b|\bport\s*\[/), 'port.send by another name').toEqual({})
    for (const [name, files] of Object.entries(MENTIONS)) {
      expect(callCounts(new RegExp(`\\b${name}\\b`)), `every mention of ${name} (a destructured alias is one): classify it, then list it`).toEqual(files)
    }
  })

  it('every arrival of a Follow up at the leader asks whether his words answer the decision their thread holds, through one function', () => {
    const { ['src/core/org/follow-up-answer.ts']: _def, ...found } = callCounts(/(?<!function )\banswerFollowUp\(/)
    expect(found, 'a new caller of answerFollowUp is an arrival: list it with how it calls it').toEqual(countsOf(ARRIVALS))
    for (const [file, a] of Object.entries(ARRIVALS)) expect(code(read(file)), file).toMatch(a.must)
    // Every prepareHintedSend path a Follow up arrives by is one of them.
    const arriving = Object.entries(CALLS).filter(([, how]) => ARRIVING_CARRIES.has(how.carries)).map(([f]) => f)
    expect(arriving.filter((f) => !(f in ARRIVALS)), 'a path that carries a Follow up\'s thread must call answerFollowUp').toEqual([])
    // The drains reach it through their one door, and every person's words filed in Threads come after a judgment.
    const { ['src/core/org/delivered-send-filing.ts']: _door, ...doors } = callCounts(/(?<!function )\bfileDeliveredSend\(/)
    expect(doors, 'a new caller of fileDeliveredSend: is it a drain (it answers through the door)?').toEqual(DRAIN_DOORS)
    expect(Object.keys(callCounts(/(?<!function )\bprepareThreadCapture\(/)).sort(), 'a new filing of his words: does an arrival judge it first?').toEqual(Object.keys(CAPTURES).sort())
    // The relay judges before it plans the hints or queues his words: an answered send queues only the
    // decision's own delivery, and its words carry no "filed under" hint.
    const conn = code(read('src/providers/daemon-connection.ts'))
    const relay = conn.slice(conn.indexOf('private async enqueueRelayedMessage('), conn.indexOf('private async answerRelayedFollowUp('))
    expect(relay.indexOf('this.answerRelayedFollowUp(')).toBeGreaterThan(0)
    expect(relay.indexOf('if (answered) return answered')).toBeGreaterThan(relay.indexOf('this.answerRelayedFollowUp('))
    expect(relay.indexOf('prepareHintedSend(')).toBeGreaterThan(relay.indexOf('if (answered) return answered'))
    expect(relay.indexOf('await sendMessageToSession(sessionId, message,')).toBeGreaterThan(relay.indexOf('prepareHintedSend('))
    // Every row an answer delivers for a relay takes the relay's fate: both enqueue paths of the letter's
    // delivery and of a session send (the Board's prompt) spread relayedRowOpts (sessions/relayed-row.ts).
    const { ['src/core/sessions/relayed-row.ts']: _rowDef, ...rowOpts } = callCounts(/(?<!function )\brelayedRowOpts\(/)
    expect(rowOpts, 'a new row for a relayed answer: does it take the relay\'s fate?').toEqual({ 'src/core/human-inbox/letter-ops.ts': 2, 'src/core/sessions/session-send-core.ts': 2 })
    // Pictures: the relay and the drains read a send's text with withImagePaths' own inverse, defined beside
    // it (cloud-images.ts sentWords: no second parser), and the one journal whose text names none (the host
    // route: the host saved them) counts them on its record, which the drain hands on.
    expect(callCounts(/(?<!function )\bsentWords\(/), 'one reader of a send\'s pictures: the judgment').toEqual({ 'src/core/org/follow-up-answer.ts': 2 })
    expect(code(read('src/core/sessions/cloud-images.ts'))).toMatch(/export function withImagePaths\([\s\S]{0,1100}export function sentWords\(/)
    expect(code(read('src/web/routes/cloud-session-send.ts'))).toMatch(/noteSentWithoutLeader\(\{[^\n]*how: 'host'[^\n]*pictures: images\.length/)
    expect(code(read('src/core/offline-merge/apply-session-send-direct.ts'))).toMatch(/fileDeliveredSend\(\{[\s\S]{0,200}\{ pictures \}/)
    expect(code(read('src/core/org/delivered-send-filing.ts'))).toMatch(/answerFollowUp\(\{[\s\S]{0,220}pictures: input\.pictures/)
    // The answers themselves are called from that function only (no route keeps a copy of the judgment).
    for (const name of ['answerLetterOnThread', 'answerChoiceOnThread', 'cardAnswerLetter']) {
      expect(callCounts(new RegExp(`(?<!function )\\b${name}\\(`)), `${name} is called only by answerFollowUp`).toEqual({ 'src/core/org/follow-up-answer.ts': 1 })
    }
    // The relay's person: every frame carries the mark, and the daemon relays it.
    for (const f of messageFrames()) expect(f.literal, `${f.file}: the session.message frame names person`).toMatch(/\bperson\b/)
    const relays = read('src/providers/daemon-bridge-relays.ts')
    expect(relays.slice(relays.indexOf('function cmdMessageRelay('), relays.indexOf('function cmdMessageResult('))).toMatch(/const request = \{[\s\S]*?typeof cmd\.person === 'boolean' \? \{ person: cmd\.person \}[\s\S]*?\}/)
  })

  it('every enqueue of a person\'s chat send is an arrival that judges his words first, or says why no Follow up comes that way', () => {
    expect(personEnqueues(), 'a new enqueue of his words: is it an arrival (it must call answerFollowUp before it queues them)?').toEqual(countsOf(PERSON_ENQUEUES))
    for (const [file, e] of Object.entries(PERSON_ENQUEUES)) {
      if ('arrival' in e) expect(ARRIVALS[file], `${file} queues his words: it judges them first`).toBeDefined()
    }
  })

  it('the phone announces the thread before it sends, under the same message id (older daemons drop the frame\'s field)', () => {
    const store = read('ios-native/Walnut/Views/Org/OrgThreadsStore.swift')
    const body = store.slice(store.indexOf('func followUp('))
    const announce = body.indexOf('announceThreadFollowUp(taskId: taskId, threadId: threadId, messageId: messageId)')
    const send = body.indexOf('sendThreadFollowUp(')
    expect(announce).toBeGreaterThan(0)
    expect(send).toBeGreaterThan(announce)
    // The same id, whatever follows it (a box's ref, threads_box_input).
    expect(body.slice(send, send + 300)).toMatch(/messageId: messageId[,)]/)
    // The announce route stays on the leader for them.
    expect(read('src/web/routes/org-threads-v1.ts')).toMatch(/\.put\('\/tasks\/:id\/threads\/:thread\/follow-ups\/:messageId'/)
  })
})
