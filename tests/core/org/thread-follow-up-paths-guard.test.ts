/**
 * Every way a person's message reaches a session carries the thread a Follow up names, or says why
 * it has none (2026-11-10, the user: "我是在thread里回复的应该是 为啥没有 context"; his phone's
 * Follow up went through the companion, whose relay carried the words alone, so the Mac filed it as
 * a new thread). Since 2026-12-04 the thread is a field of the send itself on every hop
 * (core/org/thread-follow-up-intent.ts), and a send the companion hands to the session without the
 * leader is journaled for the leader to file (core/sessions/sent-without-leader.ts).
 *
 * Each set of carriers below is read from src/: a new one nobody classified fails, and so does a
 * classified one that stops carrying the thread the way its entry says.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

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
/** Files whose text has a match of `re` outside comments (a line starting `*` or `//` is a comment). */
function filesCalling(re: RegExp): string[] {
  return SRC.filter(({ text }) => text.split('\n').some((line) => !/^\s*(\*|\/\/)/.test(line) && re.test(line))).map((s) => s.file)
}

// ── 1. The leader's filing door: every call of prepareHintedSend ──

type How =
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
  | { carries: 'none'; why: string }

const CALLS: Record<string, How> = {
  'src/web/routes/session-send-v1.ts': { carries: 'body', mustContain: /followUpThreadOf\(req\.body\?\.threadId\)/ },
  'src/web/routes/session-chat.ts': { carries: 'ws', mustContain: /followUpThreadOf\(data\.threadId\)/ },
  'src/providers/daemon-connection.ts': { carries: 'frame', mustContain: /followUpThreadOf\(framedThread\) \?\? followUpIntentFor\(record\.taskId, messageId\)[\s\S]{0,400}threadKey: messageId/ },
  'src/core/org/thread-follow.ts': { carries: 'moved', mustContain: /prepareHintedSend\([^)]*threadId: input\.threadId/ },
  'src/core/org/thread-reply.ts': { carries: 'owner', mustContain: /prepareHintedSend\([^)]*threadId: first\.thread\.id/ },
  'src/core/hints/hint-send.ts': { carries: 'none', why: 'the queue path for automated sources (routines, the wait clock, peers): no person typed a Follow up' },
  'src/core/sessions/side-thread-manager.ts': { carries: 'none', why: 'a side question files nothing (threads: false)' },
  'src/web/routes/quick-input-v1.ts': { carries: 'none', why: 'a launcher on the Mac sends into a task with no thread card' },
}

function hintedSendCallers(): string[] {
  return SRC.filter(({ text }) => /(?<!function )prepareHintedSend\(/.test(text.replace(/export async function prepareHintedSend\(/, ''))).map((s) => s.file)
}

// ── 2. The hops of a person's send that reach the leader (the thread rides each) ──

/** Every `session.message` frame a send goes out in: each object literal names `threadId`. */
function messageFrames(): Array<{ file: string; literal: string }> {
  const out: Array<{ file: string; literal: string }> = []
  for (const { file, text } of SRC) {
    for (const m of text.matchAll(/bridgeRequest\([^,()]+,\s*'session\.message',\s*\{([\s\S]*?)\}\s*,/g)) out.push({ file, literal: m[1] })
  }
  return out
}

/** Every writer of a companion bank row (send-queue.ts enqueueSessionSend), and how it passes the thread. */
const BANK_WRITERS: Record<string, RegExp> = {
  // bankSend hands its `opts` (the route's `hints`, which hold the thread) to the row.
  'src/web/routes/cloud-session-send.ts': /const hints = \{[^}]*threadId/,
}

// ── 3. Deliveries that skip the leader: each journals the send for the leader, or says why not ──

type Skip =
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
  | { owed: string }

const DIRECT_CALLS: Record<string, Skip> = {
  // deliverDirectToHost: the host's daemon takes the words with no leader behind it.
  'src/web/routes/cloud-send-direct.ts': { journals: true, person: /noteSentWithoutLeader\(\{[^}]*person: ctx\.person === true/ },
  'src/core/send-queue-sweep.ts': { journals: true, person: /noteSentWithoutLeader\(\{[^}]*person: op\.person === true/ },
  'src/web/routes/human-inbox-takeover.ts': { none: 'a letter\'s turn, journaled as inbox-reply-direct and recorded on its letter by the leader' },
}
const HOST_CALLS: Record<string, Skip> = {
  // sendViaHost: a session its host judges, the leader away, queued on that host.
  'src/web/routes/cloud-session-send.ts': { journals: true, person: /noteSentWithoutLeader\(\{[^}]*person: sent\.person === true/ },
}
const FOLLOWER_SEND_CALLS: Record<string, Skip> = {
  // follower.send: a host replica's own away write, and a host server alone.
  'src/replica/write-port.ts': { daemon: true, passes: /call\('follower\.send', \{[^}]*threadId: opts\.threadId/, person: /call\('follower\.send', \{[^\n]*opts\?\.person \? \{ person: true \}/ },
  // The host server's own page has no thread cards: its words are filed from the record, by Walnut's pick.
  // Reached only with a paired device's token (requireDevice): the person's.
  'src/host-server/alone-api.ts': { daemon: true, passes: null, person: /call\('follower\.send', \{[^\n]*person: true \}/ },
}

function checkSkips(table: Record<string, Skip>, found: string[], what: string): void {
  expect(found.filter((f) => !(f in table)), `classify these ${what} callers (does each delivery reach the leader's Threads?)`).toEqual([])
  expect(Object.keys(table).filter((f) => !found.includes(f)), `listed but no longer calling ${what}: drop them`).toEqual([])
  for (const [file, how] of Object.entries(table)) {
    if ('journals' in how) expect(read(file), `${file} (${what}) journals each delivery`).toMatch(/noteSentWithoutLeader\(/)
    if ('daemon' in how && how.passes) expect(read(file), `${file} (${what}) hands the daemon the thread`).toMatch(how.passes)
    if ('person' in how) expect(read(file), `${file} (${what}) says whether the person sent it`).toMatch(how.person)
  }
}

describe('a thread Follow up keeps its thread on every way to the session', () => {
  it('every call of prepareHintedSend is classified', () => {
    const found = hintedSendCallers()
    const missing = found.filter((f) => !(f in CALLS))
    expect(missing, `classify these send paths in CALLS (does a Follow up's thread reach them?): ${missing.join(', ')}`).toEqual([])
    const gone = Object.keys(CALLS).filter((f) => !found.includes(f))
    expect(gone, 'listed but no longer calling prepareHintedSend: drop them').toEqual([])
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
    const frames = messageFrames()
    // The route's relay and the sweep's (a new sender is held to the same rule by this loop).
    expect(frames.map((f) => f.file).sort()).toEqual(['src/core/send-queue-sweep.ts', 'src/web/routes/cloud-session-send.ts'])
    for (const f of frames) expect(f.literal, `${f.file}: the session.message frame names threadId`).toMatch(/\bthreadId\b/)
  })

  it('the daemon relays the frame\'s thread up to the server', () => {
    const relays = read('src/providers/daemon-bridge-relays.ts')
    const fn = relays.slice(relays.indexOf('function cmdMessageRelay('), relays.indexOf('function cmdMessageResult('))
    // It copies named fields: a field not named here never reaches the server.
    expect(fn).toMatch(/const request = \{[\s\S]*?threadId[\s\S]*?\}/)
  })

  it('every bank row writer keeps the thread on the row', () => {
    const found = filesCalling(/\benqueueSessionSend\(/).filter((f) => f !== 'src/core/send-queue.ts')
    expect(found.sort()).toEqual(Object.keys(BANK_WRITERS).sort())
    for (const [file, re] of Object.entries(BANK_WRITERS)) expect(read(file), file).toMatch(re)
    const queue = read('src/core/send-queue.ts')
    expect(queue).toMatch(/export interface QueuedSessionSend \{[\s\S]*?\n  threadId\?: string;[\s\S]*?\n\}/)
    expect(queue).toMatch(/opts\.threadId \? \{ threadId: opts\.threadId \}/)
  })

  it('every delivery that skips the leader is journaled for it, or says why not', () => {
    checkSkips(DIRECT_CALLS, filesCalling(/\bdeliverDirectToHost\(/).filter((f) => f !== 'src/core/sessions/direct-host-send.ts'), 'deliverDirectToHost')
    checkSkips(HOST_CALLS, filesCalling(/\bsendViaHost\(/).filter((f) => f !== 'src/core/session-channel/companion-host-ops.ts'), 'sendViaHost')
    checkSkips(FOLLOWER_SEND_CALLS, filesCalling(/call\('follower\.send'/), 'follower.send')
    // The daemon keeps his words and the thread on both records a person's message writes, and the
    // follower's entry hands it the thread; the leader files both kinds when it drains.
    const core = read('src/providers/offline-host-core.ts')
    const human = core.slice(core.indexOf('async function deliverHuman('))
    expect(human.slice(0, 6000)).toMatch(/kind: 'resume'[^\n]*\.\.\.heard/)
    expect(human.slice(0, 6000)).toMatch(/kind: 'delivery'[^\n]*\.\.\.heard/)
    expect(read('src/providers/follower-entry-core.ts')).toMatch(/deliverHuman\(home, t\.sid, cmd\.text, cmd\.messageId, \{ threadId: cmd\.threadId, person: cmd\.person \}\)/)
    // Only a person's send keeps its words there.
    expect(human.slice(0, 3000)).toMatch(/const keep = sender\.person === true && kept < MAX_KEPT_WORDS/)
    expect(human.slice(0, 3000)).toMatch(/const heard = keep \? \{ words: body/)
    const handover = read('src/core/offline-handover.ts')
    expect(handover).toMatch(/case 'delivery': \{[\s\S]{0,300}fileHostDelivery\(/)
    expect(handover).toMatch(/case 'resume': \{[\s\S]{0,300}fileHostDelivery\(/)
  })

  it('only the person\'s words are kept as his: the route judges the sender, every carrier keeps the judgment, the writer and the drain check it', () => {
    // The leader's route and the companion's branch of it judge with one helper (send-sent-by.ts).
    const route = read('src/web/routes/session-send-v1.ts')
    expect(route).not.toMatch(/routeSource\('mobile', req\) === 'mobile'/)
    expect(route).toMatch(/cloudSend\([^\n]*person: routeIsPerson\(req\)/)
    expect(read('src/replica/away-writes.ts')).toMatch(/const person = actor\.kind === 'device' && routeIsPerson\(req\)/)
    expect(read('src/replica/ws-writes.ts')).toMatch(/const person = socketIsPerson\(\)/)
    // The bank row keeps it (the route's hints are every held row's options).
    expect(read('src/web/routes/cloud-session-send.ts')).toMatch(/const hints = \{[^\n]*person: true/)
    expect(read('src/core/send-queue.ts')).toMatch(/export interface QueuedSessionSend \{[\s\S]*?\n  person\?: true;[\s\S]*?\n\}/)
    // The writer saves nothing else, and the drain files only a record with the mark.
    expect(read('src/core/sessions/sent-without-leader.ts')).toMatch(/if \(s\.person !== true\) \{/)
    expect(read('src/core/offline-merge/apply-session-send-direct.ts')).toMatch(/\.person !== true\) \{[\s\S]{0,300}skipped\+\+/)
  })

  it('the phone announces the thread before it sends, under the same message id (older daemons drop the frame\'s field)', () => {
    const store = read('ios-native/Walnut/Views/Org/OrgThreadsStore.swift')
    const body = store.slice(store.indexOf('func followUp('))
    const announce = body.indexOf('announceThreadFollowUp(taskId: taskId, threadId: threadId, messageId: messageId)')
    const send = body.indexOf('sendThreadFollowUp(')
    expect(announce).toBeGreaterThan(0)
    expect(send).toBeGreaterThan(announce)
    expect(body.slice(send, send + 300)).toMatch(/messageId: messageId\)/)
    // The announce route stays on the leader for them.
    expect(read('src/web/routes/org-threads-v1.ts')).toMatch(/\.put\('\/tasks\/:id\/threads\/:thread\/follow-ups\/:messageId'/)
  })
})
