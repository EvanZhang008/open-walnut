/**
 * The cases, the walk and the slices of the guard tests/e2e/reply-answer-once-guard*.test.ts: a reply with
 * words files its answer exactly once, whatever lines it carries (open, every state, merge, under, apart,
 * alone or together, over one message or two), on the request of the thread his message is on after the
 * turn's merges. On a real server with only the CLI faked, through the real turn end
 * (src/core/org/reply-card.ts applyReplyCards, reply-card-merged.ts carriers) and the chat's read after it
 * (thread-answers.ts).
 *
 * The line kinds are read from src/lib/card-tag.ts (its states, the said state and its attributes):
 * a new kind, or a new attribute nobody sorted into a kind or a detail, fails the first test until it
 * has a case here.
 *
 * Each run of the cases (threads_reply_said on, threads_followup_joins on, threads_reply_said off) is cut
 * into slices, one test file each with its own server (SLICES), so no file runs long and the files fall on
 * different CI shards (2026-12-13: as one file it ran 32 minutes and its shard hit the job's limit). The
 * first file checks the slices hold every case of every run exactly once.
 *
 * 2026-12-11, QA: a reply whose only line was a merge of the thread his message was filed under
 * filed its answer nowhere (the merge line kept its words, and no reader files a merge line's).
 * Invented garden data.
 *
 * A test file mocks constants.js and the daemon file reader itself, before it imports this.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WALNUT_HOME } from '../../src/constants.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { CARD_ATTRIBUTES, CARD_STATES, SAID_STATE } from '../../src/lib/card-tag.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import { turnEndRead } from '../../src/core/org/thread-answers.js'
import { replySaidNow } from '../../src/core/org/reply-said-switch.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cardOf, cliTakes, flow, mergesThread, questionAfter, resultEnds, say, setTag, startFlow, stopFlow, stopHook, streamMessage, turnEnds } from '../helpers/reply-card-flow.js'

const FLAGS = { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_layers: true, threads_card_stream: true }

/** The kinds of line a reply may carry: each state, the said state, the opening line, and each attribute that makes a line another kind. */
export const KIND_ATTRIBUTES = ['merge', 'under', 'apart'] as const
/** The attributes that only add to a line of a kind above (its words, its subject, its decision's parts, its said place). */
export const DETAIL_ATTRIBUTES = ['needs', 'until', 'thread', 'state', 'title', 'summary', 'seen', 'ask', 'options', 'kind', 'why', 'since', 'decision', 'words', 'latest', 'continues', 'replaces', 'same', 'follows', 'asks']
export const KINDS = [...CARD_STATES, SAID_STATE, 'open', ...KIND_ATTRIBUTES, 'none'] as const
type Kind = (typeof KINDS)[number]

/**
 * One case: the turn's messages for his thread `x` and the thread every merge goes into `h`, the words `w`
 * above, and `w2`, more words of the same answer where `both` (each must be filed, once, in the one reply).
 * `oneLine`: one message holds two lines naming his thread, so one line per thread (reply-card-decision.ts
 * cardsNowRead, told at the Stop check): the merge may not happen, his words are still filed once.
 */
export interface Case {
  name: string; kinds: Kind[]; msgs: (x: string, h: string, w: string, w2: string) => string[]; merges?: true; both?: true; oneLine?: true
  /** Run before the turn ends, after he asked (the session's own thread_update merging his thread mid-turn). */
  pre?: (x: string, h: string) => Promise<void>
  /** Nothing merges his thread: his message is on it after the turn, and the line's target is as it was. */
  stays?: true
  /** The merge target is a fresh thread of its own (a case that closes or holds it), not the home thread. */
  ownHome?: true
  /** The words may reach no card (a refused merge, two lines of one thread in one message): filed at most once, and when on none, the session's next message says so with this text, once. */
  told?: string
  /** Interim words of the turn (before the tool calls) that the target's later answer replaces: never in his reply, nor on the target's card. */
  interim?: string
  /** The card's description holds the words in the order the turn wrote them: `w` (the earlier message) above `w2`. */
  inOrder?: true
  /** Text the session's next message must not hold (a notice about words the turn rightly drops). */
  notTold?: string
  /** The thread his message is on after the turn waits on his decision, its buttons the line's options (QA r23 item 2). */
  decides?: true
}

export const tag = (attrs: string) => `<walnut-card ${attrs}/>`
export const NEEDS = 'ask="Open bin or closed bin for the leaves?" options="Closed bin (recommended); Open bin" user_kind="user_own" user_kind_why="He picks the bin himself"'
/** A line of kind `k` for thread `x` (`h`: a thread it may hang under). */
function line(k: Kind, x: string, h: string): string {
  switch (k) {
    case 'working': case 'waiting': case 'answered': case 'done': case 'update': return tag(`thread="${x}" state="${k}" latest="Garden ${k}"`)
    case 'needs': return tag(`thread="${x}" state="needs" ${NEEDS}`)
    case 'under': return tag(`thread="${x}" state="answered" under="${h}"`)
    case 'apart': return tag(`thread="${x}" state="answered" apart="Another bed than the compost heap"`)
    case 'merge': return tag(`thread="${x}" merge="${h}"`)
    default: throw new Error(`no line for ${k}`)
  }
}
const STATE_KINDS = [...CARD_STATES, SAID_STATE] as Kind[]

/** His thread's state line carrying merge= as sessions write it (QA r23): the reply's state and the card's details ride the merge. */
const stateMerge = (x: string, h: string) => tag(`thread="${x}" merge="${h}" state="answered" latest="Sown after the frost" title="Sowing time"`)
const latestMerge = (x: string, h: string) => tag(`thread="${x}" merge="${h}" latest="Sown after the frost"`)
/** One message each: `open` when the reply opens his thread first. */
const MERGE_STATE_SHAPES: Array<{ name: string; open?: true; msg: (x: string, h: string, w: string) => string }> = [true, false].flatMap((open) => {
  const head = (x: string, w: string) => (open ? `${tag(`open="${x}"`)}\n${w}\n` : `${w}\n\n`)
  const how = open ? 'his thread opened, words' : 'words'
  return [
    { name: `${how}, a state line with merge, then a merge line`, msg: (x: string, h: string, w: string) => `${head(x, w)}${stateMerge(x, h)}\n${line('merge', x, h)}` },
    { name: `${how}, a merge line, then a state line with merge`, msg: (x: string, h: string, w: string) => `${head(x, w)}${line('merge', x, h)}\n${stateMerge(x, h)}` },
    { name: `${how}, a state line with merge alone`, msg: (x: string, h: string, w: string) => `${head(x, w)}${stateMerge(x, h)}` },
    { name: `${how}, a merge line with latest, then a merge line`, msg: (x: string, h: string, w: string) => `${head(x, w)}${latestMerge(x, h)}\n${line('merge', x, h)}` },
  ].map((s) => ({ ...s, ...(open ? { open: true as const } : {}) }))
})

/**
 * Two lines, `a` then `b`, with words above the first, the second or both (`w`, then `w2`), in one message
 * or split into two at the second line: every order of a state line and a merge line, and the words before
 * or after the state line (2026-12-11 r1: an answered line, then more words with the merge, gave two replies).
 */
function pairCases(label: string, kinds: Kind[], a: (x: string, h: string) => string, b: (x: string, h: string) => string, opts: { split: boolean[]; sameThread?: true }): Case[] {
  const placements = [[true, false], [false, true], [true, true]] as const
  return opts.split.flatMap((split) => placements.map(([wa, wb]): Case => ({
    name: `${split ? 'two messages' : 'one message'}: ${label}, words above ${wa && wb ? 'both' : wa ? 'the first' : 'the second'}`,
    kinds, merges: true, ...(wa && wb ? { both: true as const } : {}), ...(opts.sameThread && !split ? { oneLine: true as const } : {}),
    msgs: (x, h, w, w2) => {
      const first = `${wa ? `${w}\n\n` : ''}${a(x, h)}`
      const second = `${wb ? `${wa ? w2 : w}\n\n` : ''}${b(x, h)}`
      return split ? [first, second] : [`${first}\n\n${second}`]
    },
  })))
}

export const CASES: Case[] = [
  // One message: words, then one line of each kind.
  ...STATE_KINDS.map((k): Case => ({ name: `one message: ${k}`, kinds: [k], msgs: (x, h, w) => [`${w}\n\n${line(k, x, h)}`] })),
  { name: 'one message: no line', kinds: ['none'], msgs: (_x, _h, w) => [w] },
  { name: 'one message: open pair', kinds: ['open', 'answered'], msgs: (x, _h, w) => [`${tag(`open="${x}"`)}\n${w}\n${tag(`thread="${x}" state="answered"`)}`] },
  { name: 'one message: under', kinds: ['under'], msgs: (x, h, w) => [`${w}\n\n${line('under', x, h)}`] },
  { name: 'one message: apart', kinds: ['apart'], msgs: (x, h, w) => [`${w}\n\n${line('apart', x, h)}`] },
  // One message with a merge: alone (QA 2026-12-11), and beside each state line of the target.
  { name: 'one message: merge alone', kinds: ['merge'], merges: true, msgs: (x, h, w) => [`${w}\n\n${line('merge', x, h)}`] },
  ...(['working', 'update', 'answered'] as Kind[]).map((k): Case => ({ name: `one message: ${k} on the target, then merge`, kinds: [k, 'merge'], merges: true, msgs: (x, h, w) => [`${w}\n\n${line(k, h, h)}\n${line('merge', x, h)}`] })),
  // Two messages: words with each line (or none), then a merge alone; then words above the merge too.
  ...([...STATE_KINDS, 'none'] as Kind[]).map((k): Case => ({ name: `two messages: ${k}, then merge alone`, kinds: [k, 'merge'], merges: true, ...(k === 'needs' || k === 'done' ? { ownHome: true as const } : {}), msgs: (x, h, w) => [k === 'none' ? w : `${w}\n\n${line(k, x, h)}`, line('merge', x, h)] })),
  { name: 'two messages: working, then words and merge', kinds: ['working', 'merge'], merges: true, msgs: (x, h, w) => [`Looking into it now.\n\n${line('working', x, h)}`, `${w}\n\n${line('merge', x, h)}`] },
  { name: 'two messages: open pair, then merge alone', kinds: ['open', 'answered', 'merge'], merges: true, msgs: (x, h, w) => [`${tag(`open="${x}"`)}\n${w}\n${tag(`thread="${x}" state="answered"`)}`, line('merge', x, h)] },
  // QA r13: an opening line on the target (or his thread) whose pair a merge line closes, as sessions join a follow-up.
  { name: 'one message: open pair on his thread, closed by the merge', kinds: ['open', 'merge'], merges: true, msgs: (x, h, w) => [`${tag(`open="${x}"`)}\n${w}\n${line('merge', x, h)}`] },
  // QA r13 item 1, its exact shape: the target opened, his thread's merge line its only end (card-pairs.ts: the merge line closes the pair).
  { name: 'one message: open pair on the target, closed by the merge', kinds: ['open', 'merge'], merges: true, msgs: (x, h, w) => [`${tag(`open="${h}"`)}\n${w}\n${line('merge', x, h)}`] },
  { name: 'two messages: target opened, then his thread\'s merge line', kinds: ['open', 'merge'], merges: true, msgs: (x, h, w) => [`${tag(`open="${h}"`)}\n${w}`, line('merge', x, h)] },
  // His thread's own answered line and the merge, each order, the words above either or both, one message or two.
  ...pairCases('answered, then merge', ['answered', 'merge'], (x, h) => line('answered', x, h), (x, h) => line('merge', x, h), { split: [false, true], sameThread: true }),
  ...pairCases('merge, then answered', ['merge', 'answered'], (x, h) => line('merge', x, h), (x, h) => line('answered', x, h), { split: [false, true], sameThread: true }),
  // One message, the target's own line with words beside the merge's: both are his answer, joined into one.
  ...pairCases('answered on the target, then merge', ['answered', 'merge'], (_x, h) => line('answered', h, h), (x, h) => line('merge', x, h), { split: [false] }),
  ...pairCases('merge, then answered on the target', ['merge', 'answered'], (x, h) => line('merge', x, h), (_x, h) => line('answered', h, h), { split: [false] }),
  // Review answer-once r1, A B1 and B M1: the target opened, words, the merge line, then the target's own line (in that message
  // or the next): that line keeps its words, whatever its state (card-pairs.ts: the merge closes the pair only when no line of it does).
  ...(['answered', 'needs', 'done'] as Kind[]).flatMap((k) => [false, true].map((split): Case => ({
    name: `${split ? 'two messages' : 'one message'}: target opened, words, merge, then the target's own ${k} line`, kinds: ['open', 'merge', k], merges: true,
    ...(k === 'answered' ? {} : { ownHome: true as const }),
    msgs: (x, h, w) => { const head = `${tag(`open="${h}"`)}\n${w}\n${line('merge', x, h)}`; return split ? [head, line(k, h, h)] : [`${head}\n${line(k, h, h)}`] },
  }))),
  // Reviewer B m4 P2: a merge line alone, then a message of words with no line (reply-card-earlier.ts: the merge line takes them).
  { name: 'two messages: merge alone, then words with no line', kinds: ['merge', 'none'], merges: true, msgs: (x, h, w) => [line('merge', x, h), w] },
  // Reviewer B M1, the merge done before the turn's end (the session's own thread_update): the line is done already, its words still land.
  { name: 'merged mid-turn, then target opened, words, merge, the target\'s own answered line', kinds: ['open', 'merge', 'answered'], merges: true, pre: mergeNow, msgs: (x, h, w) => [`${tag(`open="${h}"`)}\n${w}\n${line('merge', x, h)}\n${tag(`thread="${h}" state="answered"`)}`] },
  { name: 'merged mid-turn, then words and the merge line alone', kinds: ['merge'], merges: true, pre: mergeNow, msgs: (x, h, w) => [`${w}\n\n${line('merge', x, h)}`] },
  { name: 'merged mid-turn, then target opened, words, the merge line alone', kinds: ['open', 'merge'], merges: true, pre: mergeNow, msgs: (x, h, w) => [`${tag(`open="${h}"`)}\n${w}\n${line('merge', x, h)}`] },
  // Reviewer B m3, QA round 4: the target opened, words, the merge line and a waiting line of his thread in one message: one line
  // per thread, both refused, and the session told the words went on no card.
  { name: 'one message: target opened, words, merge, then a waiting line of his thread (QA round 4)', kinds: ['open', 'merge', 'waiting'], told: 'went on no card', msgs: (x, h, w) => [`${tag(`open="${h}"`)}\n${w}\n${line('merge', x, h)}\n${line('waiting', x, h)}`] },
  // Review answer-once r2, M1: QA round 4 with the turn going on in a later message, and a merge line the reader refuses:
  // the merge line claims nothing, so the target's open words are told by its pair's fault (card-pairs.ts noClaim).
  { name: 'two messages: target opened, words, merge, a waiting line of his thread, then more words (QA round 4, split)', kinds: ['open', 'merge', 'waiting', 'none'], told: 'went on no card', msgs: (x, h, w) => [`${tag(`open="${h}"`)}\n${w}\n${line('merge', x, h)}\n${line('waiting', x, h)}`, 'More soon.'] },
  { name: 'one message: target opened, words, a merge line with an unknown attribute', kinds: ['open', 'merge'], told: 'went on no card', msgs: (x, h, w) => [`${tag(`open="${h}"`)}\n${w}\n${tag(`thread="${x}" merge="${h}" colour="red"`)}`] },
  // Review answer-once r2, M2: interim words with the merge line before the tool calls, then the target opened again with its
  // answer: each message's words stay, once: an update and the result of one turn are both read (thread-requests-replies.ts).
  { name: 'two messages: target opened, interim words, merge; then target opened again, words, its answered line', kinds: ['open', 'merge', 'answered'], merges: true, interim: 'Looking into it now.', msgs: (x, h, w) => [`${tag(`open="${h}"`)}\nLooking into it now.\n${line('merge', x, h)}`, `${tag(`open="${h}"`)}\n${w}\n${tag(`thread="${h}" state="answered"`)}`] },
  // Review answer-once r3, minor: the same, the reopened target ending with its decision or close line: the interim words
  // stay too, and no notice says any were lost.
  ...(['needs', 'done'] as Kind[]).map((k): Case => ({ name: `two messages: target opened, interim words, merge; then target opened again, words, its ${k} line`, kinds: ['open', 'merge', k], merges: true, ownHome: true, interim: 'Looking into it now.', notTold: 'one line per thread', msgs: (x, h, w) => [`${tag(`open="${h}"`)}\nLooking into it now.\n${line('merge', x, h)}`, `${tag(`open="${h}"`)}\n${w}\n${line(k, h, h)}`] })),
  // Review answer-once r3, M1: a merge line's words in an earlier message and the target's own words in a later one: one answer,
  // on the card in the order written (reply-card-merged.ts withCarriers, by place in the turn), merged now or before the turn's end.
  ...[false, true].map((pre): Case => ({ name: `two messages: words and merge${pre ? ' (merged mid-turn)' : ''}; then more words and the target's answered line`, kinds: ['merge', 'answered'], merges: true, both: true, inOrder: true, ...(pre ? { pre: mergeNow } : {}), msgs: (x, h, w, w2) => [`${w}\n\n${line('merge', x, h)}`, `${w2}\n\n${line('answered', h, h)}`] })),
  // A refused merge (no such thread) with words and no line of the target: filed nowhere, and its refusal says so (reply-card-merged.ts mergeWordsLand).
  { name: 'one message: words and a refused merge line', kinds: ['merge'], told: 'filed on no card', msgs: (x, _h, w) => [`${w}\n\n${tag(`thread="${x}" merge="th-dead00000001"`)}`] },
  // The same with a decision riding the merge (lib/card-merge-line.ts): nothing merged, so his message stays on its own
  // thread and he is asked there, with the buttons (reply-card-merged.ts mergesAsked), never on a thread he did not write in.
  { name: 'one message: words and a refused merge line carrying a decision', kinds: ['merge', 'needs'], decides: true, msgs: (x, _h, w) => [`${w}\n\n${tag(`thread="${x}" merge="th-dead00000002" state="needs" ${NEEDS}`)}`] },
  { name: 'one message: words and a merge line carrying a decision, the merge never called', kinds: ['merge', 'needs'], decides: true, stays: true, msgs: (x, h, w) => [`${w}\n\n${tag(`thread="${x}" merge="${h}" state="needs" ${NEEDS}`)}`] },
  // QA r23 class 1, the shape real sessions join a follow-up with: his thread opened, words, a state line of his thread
  // carrying merge= (with the card's details: latest, title), then a plain merge line; and its neighbours: either order,
  // the state line alone, with or without the opening, the state line with latest and no state (lib/card-tag.ts MERGE_DETAILS).
  ...MERGE_STATE_SHAPES.map((s): Case => ({ name: `QA r23: ${s.name}`, kinds: ['merge', ...(s.open ? ['open' as const] : [])], merges: true, msgs: (x, h, w) => [s.msg(x, h, w)] })),
  // QA r23 item 2: the same shape with a decision on the state line: the decision of the thread the merge ends on, one card
  // with its buttons there (lib/card-tag.ts MERGE_DETAILS), never dropped; alone, with the merge line after it, or before it.
  ...[true, false].flatMap((open) => (['alone', 'then a merge line', 'after a merge line'] as const).map((how): Case => ({
    name: `QA r23: ${open ? 'his thread opened, ' : ''}words, a decision line with merge, ${how}`, kinds: ['merge', 'needs', ...(open ? ['open' as const] : [])], merges: true, ownHome: true, decides: true,
    msgs: (x, h, w) => {
      const d = tag(`thread="${x}" merge="${h}" state="needs" ${NEEDS} latest="Waits on his pick" title="Leaf bin"`)
      const tail = how === 'alone' ? d : how === 'then a merge line' ? `${d}\n${line('merge', x, h)}` : `${line('merge', x, h)}\n${d}`
      return [`${open ? `${tag(`open="${x}"`)}\n${w}\n` : `${w}\n\n`}${tail}`]
    },
  }))),
]

/** The session merges his thread into the target itself, before the turn's end (thread_update merge_into). */
async function mergeNow(x: string, h: string): Promise<void> {
  const store = await import('../../src/core/org/threads-store.js')
  await store.mergeThread(flow.taskId, x, h, `task:${flow.taskId}` as const)
}

const BEDS = ['carrot', 'onion', 'leek', 'bean', 'pea', 'chard', 'kale', 'radish', 'beet', 'squash', 'pumpkin', 'melon', 'fennel', 'celery', 'garlic', 'potato', 'turnip', 'parsnip', 'lettuce', 'spinach', 'rocket', 'mint', 'thyme', 'sage', 'dill', 'basil', 'chive', 'sorrel', 'marrow', 'okra']
let round = 0

/** His message's thread now, the message, and its request, wherever a merge put it. */
async function holder(text: string) {
  const file = await readThreads(flow.taskId)
  const held = file.threads.flatMap((t) => t.messages.filter((m) => m.text === text).map((m) => ({ t, m })))
  return held
}

/** He asks a fresh question; the turn answers it with the case's messages; its answer is on exactly one request. */
async function runCase(c: Case, home: string): Promise<void> {
  const bed = BEDS[round++ % BEDS.length]
  const question = `Separately, a new subject: when should the ${bed} bed be sown, round ${round}?`
  const words = `Sow the ${bed} bed in round ${round} after the last frost, about two weeks in.`
  const more = `Mulch the ${bed} rows in round ${round} once the first shoots are up.`
  const marks = [`${bed} bed in round ${round}`, ...(c.both ? [`${bed} rows in round ${round}`] : [])]
  if (c.ownHome) home = await freshHome(bed)
  await say(question)
  const rows = await cliTakes()
  const x = await cardOf(rows[0])
  if (c.merges) expect(x, c.name).not.toBe(home)
  // A merge is the session's own call (thread_update merge_into); a card line's merge= alone merges nothing (thread-agent-files-switch.ts mergeLineRefused).
  if (c.pre) await c.pre(x, home)
  else if (c.merges) await mergeNow(x, home)
  const msgs = c.msgs(x, home, words, more)
  let ended: number
  if (msgs.length === 1) await questionAfter(ended = await turnEnds(rows, msgs[0]))
  else {
    await streamMessage(msgs[0], rows)
    await stopHook(msgs[0].slice(-400))
    await streamMessage(msgs[1])
    await questionAfter(ended = await resultEnds(rows, msgs[1]))
  }
  // The answer is in, and the chat's read after the turn has run: never a second copy.
  if (!c.told) await vi.waitFor(async () => {
    const [h] = await holder(question)
    const req = h && requestsOf(h.t).find((r) => r.no === (h.m as { req?: number }).req)
    expect(req?.replies.length ?? 0, c.name).toBeGreaterThan(0)
  }, { timeout: 15_000, interval: 250 })
  await chatReadAfter(ended, c.name)
  if (c.told) return toldOnce(c, marks)
  const held = await holder(question)
  expect(held.length, `${c.name}: his message is on one thread`).toBe(1)
  const { t, m } = held[0]
  expect(t.mergedInto, `${c.name}: never on a thread merged away`).toBeUndefined()
  if (c.merges && !c.oneLine) expect(t.id, `${c.name}: on the merge's target`).toBe(home)
  if (c.stays) {
    expect(t.id, `${c.name}: on its own thread`).toBe(x)
    expect((await readThreads(flow.taskId)).threads.find((y) => y.id === home)?.ask, `${c.name}: the target asks him nothing`).toBeUndefined()
  }
  // With a merge, the turn's end files it (its part), whatever the chat's read after it does.
  if (c.merges && !c.oneLine) expect(m.answer?.part, `${c.name}: filed by the turn's end`).toBe(true)
  // No line at all: today's rule, the chat's read files the whole reply (thread-answers.ts), no part.
  if (c.kinds.length === 1 && c.kinds[0] === 'none') expect(m.answer?.part, `${c.name}: the whole reply, filed by the chat's read`).toBeFalsy()
  const req = requestsOf(t).find((r) => r.no === (m as { req?: number }).req)
  const shape = JSON.stringify(req?.replies.map((r) => ({ name: r.name, kind: r.kind, from: r.from })))
  // Words from before the tool calls are a reply of their own or stand at the start of the answer's, on his request either way.
  if (c.interim) expect(req?.replies.filter((r) => r.text.includes(c.interim!)).length, `${c.name}: the first message's words stay, once, got ${shape}`).toBe(1)
  if (!c.interim) expect(req?.replies.length, `${c.name}: one reply on his request, got ${shape}`).toBe(1)
  else expect(req?.replies.length, `${c.name}: a reply for each message at most, got ${shape}`).toBeLessThanOrEqual(c.msgs('', '', '', '').length)
  // A decision's reply is its ask; every other reply holds the words, all of them.
  const needs = c.kinds.includes('needs')
  if (!needs) for (const mark of marks) expect(req!.replies.map((r) => r.text), `${c.name}: a reply holds the words`).toContainEqual(expect.stringContaining(mark))
  // The card he reads (its description, the thread's reply): the answer, the words in turn order.
  if (c.interim && !needs) expect(t.reply ?? '', `${c.name}: the card's description holds the answer`).toContain(marks[0])
  if (c.inOrder) expect((t.reply ?? '').indexOf(marks[0]), `${c.name}: the card's description in turn order, got ${JSON.stringify(t.reply)}`).toBeLessThan((t.reply ?? '').indexOf(marks[1]!))
  if (c.inOrder) expect((t.reply ?? '').indexOf(marks[0]), `${c.name}: the card's description holds the first words`).toBeGreaterThanOrEqual(0)
  // Anywhere on the node (every thread, every request, merged away or not): each of the turn's words in exactly one reply, never zero,
  // never two; a decision's words at most once (its reply is its ask: reviewer B m2).
  for (const mark of marks) {
    const where = await filedOn(mark)
    if (needs) expect(where.length, `${c.name}: "${mark}" filed at most once on the node`).toBeLessThanOrEqual(1)
    else expect(where, `${c.name}: "${mark}" filed once on the node`).toHaveLength(1)
  }
  if (c.decides) {
    expect(t.state, `${c.name}: waits on his decision`).toBe('needs')
    expect(t.options?.map((o) => o.label), `${c.name}: the decision's buttons`).toEqual(['Closed bin', 'Open bin'])
  }
  if (c.notTold) await notToldNext(c)
}

/** The session's next message holds no `notTold` notice. */
async function notToldNext(c: Case): Promise<void> {
  await say(`And the ${c.name.length % 2 ? 'hedges' : 'paths'} next, round ${round}?`)
  const next = await cliTakes()
  expect(next.map((r) => r.message).join('\n'), `${c.name}: no notice about words rightly dropped`).not.toContain(c.notTold!)
  await questionAfter(await turnEnds(next, `Round ${round}: later.`))
}

/** Every reply on the node holding `mark`, every thread, every request, merged away or not. */
async function filedOn(mark: string): Promise<string[]> {
  const file = await readThreads(flow.taskId)
  return file.threads.flatMap((y) => requestsOf(y).flatMap((r) => r.replies.filter((p) => p.text.includes(mark)).map((p) => `${y.id}#${r.no}/${p.name}`)))
}

/** A case whose words may reach no card: at most once on the node, and on none only when the session's next message says so, once. */
async function toldOnce(c: Case, marks: readonly string[]): Promise<void> {
  const counts = await Promise.all(marks.map(filedOn))
  for (const [i, where] of counts.entries()) expect(where.length, `${c.name}: "${marks[i]}" filed at most once on the node`).toBeLessThanOrEqual(1)
  await say(`And the ${c.name.length % 2 ? 'hedges' : 'paths'} next, round ${round}?`)
  const next = await cliTakes()
  const told = next.map((r) => r.message).join('\n').split(c.told!).length - 1
  if (counts.some((w) => w.length === 0)) expect(told, `${c.name}: told once that the words went on no card`).toBe(1)
  await questionAfter(await turnEnds(next, `Round ${round}: later.`))
}

/** A fresh thread to merge into, answered once: a case that closes or holds its target leaves the home thread alone. */
async function freshHome(bed: string): Promise<string> {
  await say(`How deep should the ${bed} bed be dug, round ${round}?`)
  const rows = await cliTakes()
  const h = await cardOf(rows[0])
  await questionAfter(await turnEnds(rows, `Dig it a spade deep.\n\n<walnut-card thread="${h}" state="answered"/>`))
  await vi.waitFor(async () => { expect((await holder(`How deep should the ${bed} bed be dug, round ${round}?`))[0]?.m.answer).toBeTruthy() }, { timeout: 10_000, interval: 200 })
  return h
}

/**
 * The chat's read after the turn that ended at `ended` has run and none runs or waits (thread-answers.ts
 * turnEndRead): what it files is filed, so a second copy would be there now. (The turn's end itself, its
 * card lines, is written before the status question is asked: questionAfter.)
 */
export async function chatReadAfter(ended: number, name: string): Promise<void> {
  await vi.waitFor(() => { expect(turnEndRead(flow.taskId, ended), `${name}: the chat's read after the turn`).toBe(true) }, { timeout: 15_000, interval: 100 })
}

/**
 * The runs of the cases, each with the switches it runs under. The config write merges the experiments
 * (configWrites: 'merge'), so as one file the off run kept threads_followup_joins on from the run before
 * it: each run here names its switches whole, as they were then.
 */
export const RUNS = {
  on: { flags: { ...FLAGS, threads_reply_said: true }, said: true, cases: (): readonly Case[] => CASES },
  // QA r13: sessions join his follow-up by a merge line, with threads_followup_joins on.
  joins: { flags: { ...FLAGS, threads_reply_said: true, threads_followup_joins: true }, said: true, cases: (): readonly Case[] => CASES.filter((y) => y.merges) },
  // The said state is read only with threads_reply_said on.
  off: { flags: { ...FLAGS, threads_reply_said: false, threads_followup_joins: true }, said: false, cases: (): readonly Case[] => CASES.filter((y) => (y.merges || y.kinds.join() === 'none') && !y.kinds.includes(SAID_STATE)) },
} as const
type Run = keyof typeof RUNS
const TITLES: Record<Run, string> = {
  on: 'threads_reply_said on: every case',
  joins: 'threads_followup_joins on: every case with a merge',
  off: 'threads_reply_said off: every case with a merge, and the reply with no line',
}

/** Each test file of the guard, by its name: the run it walks, and its part of that run's cases (`part` of `parts`, cut in order). */
export const SLICES = {
  'reply-answer-once-guard': { run: 'on', part: 1, parts: 3 },
  'reply-answer-once-guard-on-2': { run: 'on', part: 2, parts: 3 },
  'reply-answer-once-guard-on-last': { run: 'on', part: 3, parts: 3 },
  'reply-answer-once-guard-joins-1': { run: 'joins', part: 1, parts: 2 },
  'reply-answer-once-guard-joins-2': { run: 'joins', part: 2, parts: 2 },
  'reply-answer-once-guard-off-1': { run: 'off', part: 1, parts: 2 },
  'reply-answer-once-guard-off-2': { run: 'off', part: 2, parts: 2 },
} as const satisfies Record<string, { run: Run; part: number; parts: number }>
export type SliceName = keyof typeof SLICES

/** The cases of a slice: its part of its run's cases, in order. */
export function casesOf(name: SliceName): readonly Case[] {
  const { run, part, parts } = SLICES[name]
  const all = RUNS[run].cases()
  const size = Math.ceil(all.length / parts)
  return all.slice((part - 1) * size, part * size)
}

/** The guard's whole suite in the file `name`: its server, its run's switches, and its slice of the cases. */
export function sliceSuite(name: SliceName, extra?: () => void): void {
  const slice = SLICES[name]
  const run = RUNS[slice.run]
  describe(`a worded reply files its answer exactly once, whatever lines it carries (${slice.run} ${slice.part}/${slice.parts})`, () => {
    let home = ''

    beforeAll(async () => {
      const at = Object.keys(SLICES).indexOf(name)
      await startFlow({ sid: `5e55104a-0000-4000-8000-00000${at}0f0e11`, title: 'Kitchen garden helper', project: 'Garden' })
      await setTag(true, run.flags)
      await vi.waitFor(() => { expect(replySaidNow() === run.said && replyIsCardNow()).toBe(true) }, { timeout: 5000 })
      await say('How often should the compost heap be turned?')
      const rows = await cliTakes()
      home = await cardOf(rows[0])
      await questionAfter(await turnEnds(rows, `Turn it every two weeks in summer.\n\n<walnut-card thread="${home}" state="answered"/>`))
      await vi.waitFor(async () => { expect((await holder('How often should the compost heap be turned?'))[0]?.m.answer).toBeTruthy() }, { timeout: 10_000, interval: 200 })
    }, 60_000)
    afterAll(stopFlow)

    if (name === 'reply-answer-once-guard') coverageTests()

    // One test per case, so one run names every combination that breaks, and a retry runs that case again, never its
    // whole slice (2026-12-24: three cases that broke ran 37 cases three times, and two CI legs hit the job's limit).
    describe(`${TITLES[slice.run]}, part ${slice.part} of ${slice.parts}`, () => {
      for (const c of casesOf(name)) it(c.name, () => runCase(c, home), 180_000)
    })

    extra?.()
  })
}

/** The first file's own tests: every kind has a case, and the slices hold every case of every run exactly once. */
function coverageTests(): void {
  it('every kind of line in card-tag.ts has a case', () => {
    expect([...CARD_ATTRIBUTES].sort(), 'a new attribute: sort it into KIND_ATTRIBUTES (and give it a case) or DETAIL_ATTRIBUTES').toEqual([...KIND_ATTRIBUTES, ...DETAIL_ATTRIBUTES].sort())
    const covered = new Set(CASES.flatMap((c) => c.kinds))
    expect(KINDS.filter((k) => !covered.has(k)), 'a kind with no case').toEqual([])
    // A merge is tried alone and beside another kind, over one message and two.
    expect(CASES.some((c) => c.merges && c.kinds.length === 1 && c.msgs('th-a', 'th-b', 'w').length === 1)).toBe(true)
    expect(CASES.some((c) => c.merges && c.msgs('th-a', 'th-b', 'w').length === 2)).toBe(true)
  })

  it('the slices hold every case of every run exactly once, each in a file of its own', async () => {
    const names = Object.keys(SLICES) as SliceName[]
    for (const run of Object.keys(RUNS) as Run[]) {
      const mine = names.filter((n) => SLICES[n].run === run)
      expect(mine.map((n) => SLICES[n].parts), `${run}: every slice cuts the run in as many parts`).toEqual(mine.map(() => mine.length))
      expect(mine.map((n) => SLICES[n].part).sort(), `${run}: each part once`).toEqual(mine.map((_, i) => i + 1))
      const walked = mine.flatMap((n) => casesOf(n))
      expect(walked, `${run}: every case once, in order`).toEqual([...RUNS[run].cases()])
      expect(new Set(walked).size, `${run}: no case twice`).toBe(walked.length)
    }
    // Every test file of the guard is a slice, and each walks its own (a file left out, or two files on one slice, fail here).
    const dir = path.dirname(fileURLToPath(import.meta.url))
    const files = (await fs.readdir(dir)).filter((f) => f.startsWith('reply-answer-once-guard') && f.endsWith('.test.ts')).map((f) => f.replace(/\.test\.ts$/, '')).sort()
    expect(files, 'the guard\'s test files are its slices').toEqual([...names].sort())
    for (const n of names) {
      const text = await fs.readFile(path.join(dir, `${n}.test.ts`), 'utf8')
      expect(text.match(/sliceSuite\('([^']+)'/g), `${n}.test.ts walks its own slice`).toEqual([`sliceSuite('${n}'`])
    }
  })
}

/** He asks on this node; the turn's only line merges his thread into `target`, a thread of `sub`, another task of the tree. Answers his question's thread and the turn's end. */
async function mergeAcrossNodes(o: { title: string; target: string; targetTitle: string; asked: string; question: string; line: (x: string) => string }): Promise<{ sub: string; ended: number }> {
  const sub = (await addTask({ title: o.title, project: 'Garden', parent_task_id: flow.taskId })).task.id
  await updateTaskRaw(sub, { threads_on: true } as never, { source: 'test' })
  const at = new Date(Date.now() - 3_600_000).toISOString()
  await fs.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${sub}.json`), JSON.stringify({ version: 1, taskId: sub, threads: [
    { id: o.target, title: o.targetTitle, titled: true, state: 'working', messages: [{ id: `tm-${o.target.slice(3)}01`, at, text: o.asked, via: 'chat' }], createdAt: at, updatedAt: at },
  ] }))
  await say(o.question)
  const rows = await cliTakes()
  const x = await cardOf(rows[0])
  await mergesThread(x, o.target)
  const ended = await turnEnds(rows, o.line(x))
  await questionAfter(ended)
  return { sub, ended }
}

/** The merges into another task's thread (thread-tree-merge.ts mergeAcrossNodes), run after the cases of a joins slice, with its switches: each lands there. */
export function acrossTreeTests(): void {
  // Round 1 item 3, QA r13 item 4, 2026-12-21: a worded merge line into a thread on another task of the tree (thread-tree-merge.ts
  // mergeAcrossNodes). His message goes with the thread there, and the words are filed there, on the thread it went into, as
  // on this node (reply-part-answers.ts filePartAnswers); nothing is told (wherever the thread lives, the write lands there).
  it('a worded merge into another task\'s thread: filed there, on the thread it went into, nothing told', async () => {
    const target = 'th-be0000000001'
    const question = 'Separately: are cedar boards fine for the raised beds?'
    const words = 'Cedar boards in the raised beds last about ten seasons untreated.'
    const { sub, ended } = await mergeAcrossNodes({ title: 'Raised beds', target, targetTitle: 'Raised bed boards', asked: 'Which boards for the raised beds?', question, line: (x) => `${words}\n\n<walnut-card thread="${x}" merge="${target}"/>` })
    await chatReadAfter(ended, 'a worded merge into another task\'s thread')
    // Every thread he sees on either node (the record left here once it moved is history he does not see).
    const filed = async (task: string) => (await readThreads(task)).threads.filter((y) => !y.movedTo && !y.mergedInto).flatMap((y) => requestsOf(y).flatMap((r) => r.replies.filter((p) => p.text.includes('ten seasons')).map(() => y.id)))
    expect(await filed(flow.taskId), 'never filed on this node').toEqual([])
    expect([...new Set(await filed(sub))], 'filed on the thread it went into, on the other task').toEqual([target])
    // His message went with the thread to the other task, and it is answered there.
    const there = (await readThreads(sub)).threads.find((y) => y.id === target)!
    expect(there.messages.find((m) => m.text === question)?.answer?.text).toContain('ten seasons')
    // Nothing to tell on the session's next message.
    await say('And the paths between them?')
    const next = await cliTakes()
    expect(next.map((r) => r.message).join('\n'), 'nothing told').not.toContain('another task\'s Threads')
    await questionAfter(await turnEnds(next, 'Bark chips for the paths.'))
  }, 120_000)

  // Review r23a r2, N1, 2026-12-21: the same merge across the tree with a decision on the line. The merge
  // goes through (his message goes with the thread), and the decision is put to him there, on the thread it went into, as on
  // this node (reply-card-merged.ts writeMerges, card-line-below.ts linesForBelow); nothing is told.
  it('a decision merge line into another task\'s thread: the decision is put there', async () => {
    const target = 'th-be0000000002'
    const question = 'Separately: should the leaf bin have a lid?'
    // An ask of its own: the cases before put NEEDS's ask on threads of this node.
    const ask = 'Lid or no lid on the leaf bin?'
    const { sub, ended } = await mergeAcrossNodes({ title: 'Compost bins', target, targetTitle: 'Compost bin build', asked: 'Which compost bin should we build?', question, line: (x) => `A lid keeps the rain off the leaves; without one they get more air and rot down faster.\n\n${tag(`thread="${x}" merge="${target}" state="needs" ${NEEDS.replace(/ask="[^"]*"/, `ask="${ask}"`)}`)}` })
    await chatReadAfter(ended, 'a decision merge line into another task\'s thread')
    // His message went with the thread to the other task, and its thread there waits on the decision (the words above
    // the line are what it says beside the question: the store's own check holds there as here).
    const there = (await readThreads(sub)).threads.find((y) => y.id === target)!
    expect(there.messages.some((m) => m.text === question)).toBe(true)
    expect(there).toMatchObject({ state: 'needs', ask })
    expect((await readThreads(flow.taskId)).threads.filter((y) => !y.movedTo && !y.mergedInto && y.ask === ask).map((y) => y.id), 'nothing of it on this node').toEqual([])
    // Nothing to tell on the session's next message.
    await say('And how big should it be?')
    const next = await cliTakes()
    expect(next.map((r) => r.message).join('\n'), 'nothing told').not.toContain(`the decision on ${target} its line carried was not put to him`)
    await questionAfter(await turnEnds(next, 'About a cubic metre.'))
  }, 120_000)
}
