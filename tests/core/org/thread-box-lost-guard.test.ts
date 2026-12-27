/**
 * Guard: a message he typed in one box of a thread card (threads_box_input) NEVER reads more than
 * that box, whatever happens to the box (review of 6f9f32b109, S1: a split took the box, the
 * normalizer dropped the message's `re`, and it read the card's other, unread box). Unsure is unseen:
 * when the box is lost, refused or unknown, the message reads nothing.
 *
 * The class, every way the box can go, each proven here on a two-box card whose answers came long
 * before his message (a card-level Follow up would read both):
 *  - the send's refusals: every condition of fileMessage's `const box` (BOX_REFUSALS, read from the
 *    source: a new condition fails here until it is listed with its case), and a send not live (the
 *    box kept, nothing read);
 *  - after the filing: the normalizer (a split took the box), a split of his message itself, a merge,
 *    a move to another node, a close and a later reopen (WAYS);
 *  - on the release before, whose typedOnItsCard ignores `re`: every message a way leaves is no
 *    receipt by that release's rule either (prevRelease, the rule of trunk a77fd9572c: the stored
 *    `notLive` does it);
 *  - the code that could drop the marks: every site in src/ that takes `re`, `inBox`, `notLive` or
 *    `readsNothing` off a message (MARK_DROPS: only withLiveRe, which keeps `inBox`);
 *  - the hops to the leader: every site in src/ that carries a send's thread id on to the next hop
 *    carries its box too, or is listed with why it is no such hop (NOT_A_BOX_HOP);
 *  - a daemon in the middle that is older than the box: every send of a box through a daemon (the
 *    companion's session.message relay, a replica's follower.send) asks the daemon's thread-box-v1
 *    first and refuses the send as not sent without it (DAEMON_BOX_HOPS), and the daemon says it.
 * Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, mergeThreads, moveThreadIn, normalizeThreads, setAnswers, splitThreadMessage, updateThread, type OrgThread, type ThreadMessage, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { readsNothingOnItsThread, typedOnItsCard } from '../../../src/core/org/reads-nothing.js'
import { personsReply } from '../../../src/core/org/thread-answer-facts.js'
import { blankComments, sourceLiterals } from '../../helpers/source-literals.js'

const ROOT = path.resolve(__dirname, '../../..')
const T0 = Date.UTC(2026, 11, 7, 9, 0)
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'lead-garden'
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => inForce(false))

const one = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!
const entries = (t: OrgThread) => cardView(t, new Set(), { reply: true }).entries!.map((e) => e.ackId)
const answer = (f: ThreadsFile, id: string, text: string, min: number) => setAnswers(f, new Map([[id, { text, at: at(min) }]])).file
const roundTrip = (f: ThreadsFile, node = NODE): ThreadsFile => normalizeThreads(JSON.parse(JSON.stringify(f)), node)

/**
 * The release before's reading of a message on its own thread (trunk a77fd9572c, reads-nothing.ts
 * readsNothingOnItsThread with its typedOnItsCard, which knows no box): with threads_reply_is_card in force.
 */
function prevRelease(m: ThreadMessage): boolean {
  const typedOnItsCardBefore = m.via === 'follow-up' && personsReply(m) && !m.mergedFrom
  return m.readsNothing === true && !(typedOnItsCardBefore && m.notLive !== true)
}

/** Two questions answered at minutes 1 and 2, both unread: two boxes, A (q1) and B (q2). */
function twoBoxes(): { f: ThreadsFile; id: string; q1: string; q2: string } {
  let f = fileMessage(emptyThreads(NODE), { text: 'Where do the tomatoes go?', via: 'chat', at: at(0) }).file
  const id = f.threads[0]!.id
  const q1 = f.threads[0]!.messages[0]!.id
  const r = fileMessage(f, { text: 'And what goes beside them?', via: 'chat', at: at(0.2), threadId: id })
  f = answer(answer(r.file, q1, 'In the south bed, sixty centimetres apart.', 1), r.message.id, 'Basil, between them.', 2)
  return { f: { ...f, threads: f.threads.map((t) => ({ ...t, state: 'answered' as const })) }, id, q1, q2: r.message.id }
}

/** His box message `mid`, wherever it is now, reads nothing on this release and the one before. */
function readsNothingAnywhere(f: ThreadsFile, mid: string): ThreadMessage {
  const m = f.threads.flatMap((t) => t.messages).find((x) => x.id === mid)!
  expect(m, 'his box message is still somewhere').toBeTruthy()
  expect(m.inBox, 'typed in a box: the mark stays').toBe(true)
  expect(typedOnItsCard(m)).toBe(false)
  expect(readsNothingOnItsThread(m)).toBe(true)
  expect(prevRelease(m), 'the release before reads it as no receipt (notLive)').toBe(true)
  return m
}

/**
 * Every condition of the send's `const box` (threads-model.ts fileMessage), the case that refuses the
 * box by it, filed (it reads nothing more than the box: here, nothing).
 */
const BOX_REFUSALS: Record<string, { why: string; refuse?: (c: ReturnType<typeof twoBoxes>) => { file: ThreadsFile; message: ThreadMessage } }> = {
  inBox: { why: 'a Follow up that names a box at all: none named is a card-level Follow up, as before' },
  '!input.boxOff': { why: 'the switch is off where it is filed', refuse: ({ f, id, q1 }) => fileMessage(f, { text: 'How deep?', via: 'follow-up', at: at(30), threadId: id, re: q1, reAt: at(1), boxOff: true }) },
  named: { why: 'a thread named: a box send always names one (session-chat.ts namedBox)' },
  'isOpen(named)': {
    why: 'a thread closed since: his words open it again, as a card-level Follow up',
    refuse: ({ f, id, q1 }) => fileMessage({ ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, closed: { how: 'dropped' as const, at: at(10), by: 'node' as const } } : t)) }, { text: 'How deep?', via: 'follow-up', at: at(30), threadId: id, re: q1, reAt: at(1) }),
  },
  // A card waiting on his decision takes box input too since 2026-12-07 (thread-box-follow-up.test.ts:
  // the box is kept, the decision stays); what refuses here is a closed card, which isOpen refuses first.
  'takesBoxInput(named)': { why: 'the web\'s own rule for drawing box fields at all (an open card, one waiting on his decision included)' },
  '!reopened': {
    why: 'a closed card: his words open it again',
    refuse: ({ f, id, q1 }) => fileMessage(updateThread(f, id, { close: 'acked' }, 'human', at(29)).file, { text: 'How deep?', via: 'follow-up', at: at(30), threadId: id, re: q1, reAt: at(1) }),
  },
  '!late(named)': {
    why: 'filed after the node wrote again (a drained send)',
    refuse: ({ f, id, q1 }) => fileMessage(f, { text: 'How deep?', via: 'follow-up', at: at(30), threadId: id, re: q1, reAt: at(1), filedLate: { nodeTurnEnd: at(31) } }),
  },
  'namesBoxOf(named, input.re)': {
    why: 'a box this thread does not hold',
    refuse: ({ f, id }) => fileMessage(f, { text: 'How deep?', via: 'follow-up', at: at(30), threadId: id, re: 'tm-0123456789ab', reAt: at(1) }),
  },
}

/** What can happen to the box after the filing: the message after it. */
const WAYS: Record<string, (c: ReturnType<typeof twoBoxes> & { q3: string; file: ThreadsFile }) => ThreadsFile> = {
  'the normalizer: a split took the box (q1)': ({ file, id, q1 }) => roundTrip(splitThreadMessage(file, id, q1, 'human', at(40)).file),
  'a split of his box message itself': ({ file, id, q3 }) => roundTrip(splitThreadMessage(file, id, q3, 'human', at(40)).file),
  'a merge into another thread': ({ file, id }) => {
    const other = fileMessage(file, { text: 'When do the beans go in?', via: 'chat', at: at(35) })
    return roundTrip(mergeThreads(other.file, id, other.thread.id, 'human', at(40)).file)
  },
  'a move to another node': ({ file, id }) => {
    const moved = moveThreadIn(emptyThreads('lead-orchard'), one(file, id), { task: NODE, title: 'Garden' }, 'node', at(40))
    return roundTrip(moved.file, 'lead-orchard')
  },
  'a close, then his words open it again': ({ file, id }) => {
    const closed = updateThread(file, id, { close: 'acked' }, 'human', at(40)).file
    return roundTrip(fileMessage(closed, { text: 'One more thing.', via: 'follow-up', at: at(41), threadId: id }).file)
  },
}

describe('a message typed in one box never reads more than that box', () => {
  it('every condition that refuses the box is listed, read from the source', () => {
    const model = blankComments(fs.readFileSync(path.join(ROOT, 'src/core/org/threads-model.ts'), 'utf8'))
    const expr = /const box = ([^?]+)\?/.exec(model)
    expect(expr, 'threads-model.ts fileMessage keeps its box in `const box = ... ? input.re : undefined`').toBeTruthy()
    const terms = expr![1]!.split('&&').map((s) => s.trim())
    expect(terms, 'a new condition on the box: list it in BOX_REFUSALS with the case that refuses by it').toEqual(Object.keys(BOX_REFUSALS))
    for (const [term, { why }] of Object.entries(BOX_REFUSALS)) expect(why.length, term).toBeGreaterThan(10)
  })

  for (const [term, { refuse }] of Object.entries(BOX_REFUSALS)) {
    if (!refuse) continue
    it(`refused by ${term}: filed, no box kept, it reads nothing`, () => {
      inForce(true)
      const c = twoBoxes()
      const r = refuse(c)
      expect(r.message.re).toBeUndefined()
      const m = readsNothingAnywhere(roundTrip(r.file), r.message.id)
      expect(m.text.length).toBeGreaterThan(0)
      // On an open card both boxes stay to read (a card-level Follow up at minute 30 would read both).
      const t = r.file.threads.find((x) => x.messages.some((y) => y.id === r.message.id))!
      if (!t.closed && t.id === c.id) expect(entries(t).filter((e) => e === c.q1 || e === c.q2).length, 'both boxes still unread').toBe(2)
    })
  }

  it('a send not live (a drained or late-arriving one): the box is kept, nothing is read', () => {
    inForce(true)
    const c = twoBoxes()
    const r = fileMessage(c.f, { text: 'How deep?', via: 'follow-up', at: at(30), threadId: c.id, re: c.q1, reAt: at(1), notLive: true })
    expect(r.message.re).toBe(c.q1)
    readsNothingAnywhere(r.file, r.message.id)
    expect(entries(one(r.file, c.id))).toEqual([c.q1, c.q2])
  })

  for (const [name, way] of Object.entries(WAYS)) {
    it(`after the filing, ${name}: it still reads nothing, the other box stays unread`, () => {
      inForce(true)
      const c = twoBoxes()
      const r = fileMessage(c.f, { text: 'How deep should the holes be?', via: 'follow-up', at: at(30), threadId: c.id, re: c.q1, reAt: at(1) })
      // The box he typed in is read (as its Acknowledge would read it), B is not.
      expect(entries(one(r.file, c.id))).toEqual([c.q2])
      const after = way({ ...c, q3: r.message.id, file: r.file })
      readsNothingAnywhere(after, r.message.id)
      // B, wherever it is now, is no more read than before: his box message is no receipt for it.
      const b = after.threads.flatMap((t) => t.messages).find((m) => m.id === c.q2)
      if (b && name !== 'a close, then his words open it again') expect(b.readAt, 'B stays unread').toBeUndefined()
      // Never a dangling id: a kept box names a box of its thread.
      for (const t of after.threads) for (const m of t.messages) if (m.re) expect(t.messages.some((x) => x.id === m.re) || m.re === 'opener' || m.re === 'description').toBe(true)
    })
  }

  it('the stored marks alone do it, on this release and the one before, switch on or off', () => {
    const m = { id: 'tm-aaaaaaaaaaaa', at: at(5), text: 'How deep?', via: 'follow-up', inBox: true, notLive: true, readsNothing: true } as ThreadMessage
    inForce(false)
    expect(readsNothingOnItsThread(m)).toBe(true)
    inForce(true)
    expect(readsNothingOnItsThread(m)).toBe(true)
    expect(prevRelease(m)).toBe(true)
    // The release before reads a box message WITHOUT notLive as a receipt: why every box follow-up stores it.
    expect(prevRelease({ ...m, notLive: undefined } as ThreadMessage)).toBe(false)
  })
})

/** Every source file under `dir` (.ts, no tests). */
function sources(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p.split(path.sep).join('/'))
    }
  }
  walk(dir)
  return out
}
/** `src` with comments and the insides of strings blanked: code alone, every offset kept. */
function codeOnly(src: string): string {
  let out = blankComments(src)
  for (const l of sourceLiterals(out)) if (l.quote !== '`') out = out.slice(0, l.start + 1) + ' '.repeat(Math.max(0, l.end - l.start - 2)) + out.slice(l.end - 1)
  return out
}

/** The only code that takes a box mark off a message: withLiveRe, which takes `re` and keeps `inBox` (with notLive and readsNothing). */
const MARK_DROPS: Record<string, { n: number; why: string }> = {
  'src/core/org/thread-box-follow-up.ts': { n: 1, why: 'withLiveRe: a box id that names nothing goes, the message marked inBox, notLive and readsNothing' },
  'src/core/org/threads-model.ts': { n: 3, why: 'normalizeMessage: a value other than true (a broken write) is no mark; true is never taken off' },
}

/**
 * Sites that carry a thread id on and are no hop of a box send: a decision answered by his words (a
 * box send says inBox and never answers it, follow-up-answer.ts), words he pasted to import, the
 * store filing its input whole, evidence for a reflection.
 */
const NOT_A_BOX_HOP: Record<string, { n: number; why: string }> = {
  'src/providers/daemon-connection.ts': { n: 1, why: 'answerFollowUp: his words answer the decision a letter or a Board holds; a send from a box says inBox there and never does (thread-box-follow-up.test.ts)' },
  'src/web/routes/session-send-v1.ts': { n: 1, why: 'answerFollowUp: his words answer the decision a letter or a Board holds; a send from a box says inBox there and never does (thread-box-follow-up.test.ts)' },
  'src/web/routes/session-chat.ts': { n: 1, why: 'answerFollowUp: his words answer the decision a letter or a Board holds; a send from a box says inBox there and never does (thread-box-follow-up.test.ts)' },
  'src/web/routes/org-threads-v1.ts': { n: 1, why: 'an import of words he pasted (via import), never typed in a box' },
  'src/core/org/threads-store.ts': { n: 2, why: 'fileThreadMessage files its input whole (...input, ...rest): its box goes with it' },
  'src/core/org/card-answer-thread.ts': { n: 1, why: 'names the letter a card answer quotes; nothing is sent' },
  'src/core/org/reflection/pains.ts': { n: 1, why: 'evidence for a reflection; nothing is sent' },
  'src/core/org/reflection/pain-record.ts': { n: 1, why: 'evidence for a reflection; nothing is sent' },
  'src/integrations/mail/service-dto.ts': { n: 1, why: 'an email\'s own thread id in the mail plugin, no Walnut thread' },
  'src/core/sessions/standing-asks.ts': { n: 2, why: 'a task\'s mark of the place it left its decision to: which card asks it now, or holds the pick it was told of; no words of his are in it and nothing is sent by it' },
  'src/ops/human-inbox.ts': { n: 1, why: 'the thread a letter was filed into, read back from the filing; nothing is sent' },
}

/** Every send of a box through a daemon, and the gate it asks first: an older daemon would drop the box. */
const DAEMON_BOX_HOPS: Record<string, RegExp> = {
  'src/web/routes/cloud-session-send.ts': /box\.threadRe !== undefined && bridges\.bridgeForHost\(host\)\.connected && !bridges\.bridgeHasCapability\(host, THREAD_BOX_CAP\)/,
  'src/core/send-queue-sweep.ts': /boxOfWire\(op\) && !bridges\.bridgeHasCapability\(op\.host, THREAD_BOX_CAP\)/,
  'src/replica/write-port.ts': /opts\.threadBox && deps\.capabilities\?\.\(\)\?\.includes\(THREAD_BOX_CAP\) !== true\) return refusalAnswer\('host_updating'/,
}

describe('the code that could lose the box', () => {
  const files = [...sources('src')].map((f) => { const raw = fs.readFileSync(path.join(ROOT, f), 'utf8'); return { f, raw, code: codeOnly(raw) } })

  it('only withLiveRe takes a box mark off a message, and it keeps the message reading nothing', () => {
    const DROP = /delete [\w.!\[\]]+\.(re|inBox|notLive|readsNothing)\b|[{,]\s*(re|inBox|notLive|readsNothing)\s*:\s*_\w*\s*[,}]/g
    const found: Record<string, number> = {}
    for (const { f, code } of files) { const n = code.match(DROP)?.length ?? 0; if (n) found[f] = n }
    expect(found, 'a new place takes a box mark off a message: keep inBox, notLive and readsNothing (withLiveRe), then list it').toEqual(Object.fromEntries(Object.entries(MARK_DROPS).map(([f, { n }]) => [f, n])))
    const model = fs.readFileSync(path.join(ROOT, 'src/core/org/threads-model.ts'), 'utf8')
    for (const k of ['readsNothing', 'notLive', 'inBox']) expect(model).toContain(`if (next.${k} !== undefined && next.${k} !== true) delete next.${k};`)
    const box = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-box-follow-up.ts'), 'utf8')
    expect(box).toMatch(/const \{ re: _re, reReplies: _replies, \.\.\.rest \} = m;\s*return \{ \.\.\.rest, inBox: true, notLive: true, readsNothing: true \}/)
  })

  it('every hop that carries a send\'s thread id on carries its box too', () => {
    const SITE = /\?\s*\{\s*threadId(?::\s*[\w.]+)?\s*[,}]|typeof [\w.]+\.threadId === 'string' \? \{ threadId/g
    const BOX = /threadRe|threadBox|boxWire|followUpWire|threadBoxOf|boxFields|\bbox\b|\bre:/
    const bare: Record<string, number> = {}
    let carried = 0
    for (const { f, code, raw } of files) {
      const lines = code.split('\n')
      const rawLines = raw.split('\n')
      for (const m of code.matchAll(SITE)) {
        const line = code.slice(0, m.index!).split('\n').length - 1
        // Its statement: the line before it through the next 12, up to a blank line.
        const end = rawLines.slice(line, line + 13).findIndex((l, i) => i > 0 && !l.trim())
        const near = lines.slice(Math.max(0, line - 1), end > 0 ? line + end : line + 13).join('\n')
        if (BOX.test(near)) carried++
        else bare[f] = (bare[f] ?? 0) + 1
      }
    }
    expect(bare, 'a site carries a thread id on without its box: carry threadRe/threadReAt (core/org/box-ref.ts), or list it with why it is no hop of a box send').toEqual(Object.fromEntries(Object.entries(NOT_A_BOX_HOP).map(([f, { n }]) => [f, n])))
    for (const [f, { why }] of Object.entries(NOT_A_BOX_HOP)) expect(why.length, f).toBeGreaterThan(10)
    // The hops it found: the console, the phone's route, the companion's frame, held send and records, the replica, the daemons.
    expect(carried).toBeGreaterThanOrEqual(20)
  })

  it('a box goes through a daemon only once it says thread-box-v1; else the send is not sent', () => {
    // Every send through a daemon: the companion's relay (bridgeRequest 'session.message') and a replica's follower.send.
    const SEND = /bridgeRequest\w*\(\s*[\w.]+,\s*'session\.message'|\.call\(\s*'follower\.send'/g
    const BOX = /threadRe|threadBox|boxWire|followUpWire|threadBoxOf|\bbox\b/
    const withBox: string[] = []
    for (const { f, raw } of files) {
      for (const m of raw.matchAll(SEND)) {
        const at = raw.slice(0, m.index!).split('\n').length - 1
        if (BOX.test(raw.split('\n').slice(at, at + 4).join('\n'))) withBox.push(f)
      }
    }
    expect([...new Set(withBox)].sort(), 'a new send of a box through a daemon: gate it on THREAD_BOX_CAP (core/org/box-ref.ts), then list it').toEqual(Object.keys(DAEMON_BOX_HOPS).sort())
    for (const [f, gate] of Object.entries(DAEMON_BOX_HOPS)) expect(blankComments(files.find((x) => x.f === f)!.raw), f).toMatch(gate)
    // The daemon says it, to the companion (bridge hello) and to a replica's link (its hello).
    const daemon = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-standalone.ts'), 'utf8')
    expect(/const BRIDGE_CAPABILITIES = \[[^\]]*'thread-box-v1'/.test(daemon)).toBe(true)
    expect(fs.readFileSync(path.join(ROOT, 'src/providers/daemon-capabilities.ts'), 'utf8')).toMatch(/^  'thread-box-v1',$/m)
    expect(fs.readFileSync(path.join(ROOT, 'src/core/org/box-ref.ts'), 'utf8')).toContain("export const THREAD_BOX_CAP = 'thread-box-v1';")
  })

  it('the finder sees a hop that drops the box (self-check)', () => {
    const SITE = /\?\s*\{\s*threadId(?::\s*[\w.]+)?\s*[,}]/
    expect(SITE.test('send({ ...(threadId ? { threadId } : {}) })')).toBe(true)
    expect(SITE.test('frame({ ...(op.threadId ? { threadId: op.threadId } : {}) })')).toBe(true)
  })
})
