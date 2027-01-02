/**
 * Every stored thread brought to today's shape, once, by hand (core/org/thread-one-shape-run.ts). Ids and numbers only.
 *
 *   POST /api/v1/org/threads-one-shape
 *     { dry_run: true }                          the numbers, nothing written
 *     { dry_run_at: "<its at>", nodes?: [id] }   the write: 409 dry_run_first without the `at` of a dry run of the last
 *                                                30 minutes, 409 counts_moved when an unchanged node counts otherwise
 *                                                only the nodes that dry run counted are written, the others are named (skipped)
 *     { restore: "all" | [id], dry_run: true }   the way back in numbers, then
 *     { restore: "all" | [id], dry_run_at }      what the last step did taken back; what was written since stays.
 *                                                409 name_the_write where more than one write would go back, or another step's: name one, below.
 *                                                `step` names one: it and those after it; needed (409 name_the_step)
 *                                                once a step was taken back and nothing written since
 *     { restore: "all" | [id], step, written: "<the at a write answered>", dry_run: true }, then with dry_run_at
 *                                                only what that one write of the step did taken back: the writes before and
 *                                                after it stay (404 unknown_write, with those that stand, when none has it)
 *     each may name a `step`: a dry run and its write then make the steps up to it alone
 *     { step: "merged_replies", dry_run: true, history?: path }   what merges took from him, looked for and counted
 *                                                (minutes), then with dry_run_at put back; made only when named, that step
 *                                                alone. `history`: a git repository of the data folder's paths to read in
 *                                                place of the folder's own, inside the data folder or a task directory
 *     { step: "settled", dry_run: true, settle: [{ thread, reply, in?, same? }] }   replies he has nothing left to read in,
 *                                                by id (`in`: the newer reply that says it again; `same`: one of the same
 *                                                words to be made one with), then with dry_run_at marked handled. An item
 *                                                { thread, reply, unread: true } is his to read again: one an old rule
 *                                                marked read, never one he pressed on; { thread, reply, asks: true } is the
 *                                                question its card waits on, stored as plain words, a question again
 *     { step: "questions", dry_run: true, history?: path }   what is gone of the decisions he settled: the question his pick
 *                                                was on, the detail of its choices; looked for and counted (minutes), then
 *                                                with dry_run_at added. `history` as above
 *     { step: "earlier_notes", dry_run: true }   replies that hold a copy of an older one at their end ("Earlier on this
 *                                                card"), by id; then with dry_run_at the copy is cut, only where that very
 *                                                text stands on the thread as a message of its own
 *     { step: "summary_reply", dry_run: true }   cards whose summary no message says, by the message each gets; then with
 *                                                dry_run_at each gets it, as old as the summary and read or not as it is
 *     { step: "asked_time", dry_run: true }   the questions that wait on him and carry the time of an older one's asking,
 *                                                by id; then with dry_run_at given the time they were put
 *                                                `reply: "opener"` is the thread's own first post; { ..., closed: true } one on a closed
 *                                                thread, which stays closed (refused `closed` without it)
 *     { step: "answered_by", dry_run: true, answers?: [{ thread, message, reply }], no_answer?: [{ thread, message }],
 *       did_ask?: [{ thread, message, reply? }], not_by?: [{ thread, message, reply }] }
 *                                                his messages that read as answered by nobody and are not, by id: a reply
 *                                                under another request of the thread answers it too, or it asked for
 *                                                nothing; then with dry_run_at written, no word, act, read mark or time
 *                                                `did_ask`: marked as asking for nothing and it does ask, so the mark goes,
 *                                                and `reply` answers it; `waits` says which then wait for an answer.
 *                                                `not_by`: that reply was said before it, so it is its answer no more.
 *                                                With no list it writes nothing, and `answered_by.early` names those.
 *     { step: "old_texts", dry_run: true }       first posts and answers no message says, by the message each gets; then with
 *                                                dry_run_at each gets it, to the letter, as old as it is, where nothing he
 *                                                sees changes. `texts.left` names those left as they are, with why, and
 *                                                `texts.copies_apart` the messages whose two copies are not alike, by id, kind and length
 *     { step: "copies_joined", dry_run: true }   messages kept in two copies that differ; then with dry_run_at each copy says the
 *                                                one text its readers are given today: the served card is the same to the
 *                                                letter, and `copies.lost`, the lines that stand nowhere after it, is 0
 *     { step: "asks_filed", dry_run: true }      decisions only their card shows, by the message each gets; then with dry_run_at
 *                                                each gets the message that asks it. By name alone, again when there are more
 *     { step: "merges_said", dry_run: true }     merges made before each wrote a message on the thread that stays, by the message
 *                                                each gets, at its own time and handled; then with dry_run_at; made only when
 *                                                named, that step alone, again whenever there are more
 *     { step: "decision_pairs", dry_run: true }  a decision and the answer beside it that were one block of one turn, found by what
 *                                                was stored of the two; then with dry_run_at each is one message, the decision, with
 *                                                all the words. By name alone, again when there are more
 *     { step: "message_ids", dry_run: true }     first posts' copies stored with no id; then with dry_run_at each has the
 *                                                post's own. `ids.unnamed`: other messages without one. By name alone, again when there are more
 *     { step: "ask_ids", dry_run: true }         decisions that wait stored with no id, and cards whose id is not their waiting question's;
 *                                                then with dry_run_at each card and the message that asks it have one id. A card with
 *                                                several waiting stays (`left`, several). By name alone
 *     { step: "last_word_id", dry_run: true }    the message each card's last word is; then with dry_run_at each card stores its id.
 *                                                Counts too the cards whose id and words no longer agree. By name alone
 *     { step: "in_request", dry_run: true }      the Requests of each card as its page draws them; then with dry_run_at each is a record on the card
 *                                                (after a way back, of any step, it runs again before anything reads the records)
 *                                                and each message holds the id of the one it is in. By name alone, again when there are more
 *     { counts_only: true, tasks: [ids], dry_run: true }   for tasks nobody but the server may open: old_texts, copies_joined,
 *                                                asks_filed, merges_said, message_ids and last_word_id in one run, answered in counts alone, never an id;
 *                                                then with dry_run_at in place of dry_run. When a card's words, what is unread,
 *                                                waits for his choice, is closed or put aside is not the same after it, or the
 *                                                counts are not the dry run's, all of it is taken back: { ok: false, failed,
 *                                                taken_back }. `tasks`: by id or its first 8 characters or more. Its copies stay
 *                                                on this machine (cache/threads-before-wip-here). { counts_only: true, restore:
 *                                                "all" } takes back all it wrote
 *     { step: "read_unseen", dry_run: true }     only counted, by id: what his words or his press marked read that he had put aside until
 *                                                later, or that came at most a minute before; `settled` with unread gives it back.
 *                                                Its `typed_missed` (settled marks each) and `lost_decisions` (asks: true where it
 *                                                `waits`): core/org/thread-missed.ts
 *     { step: "follows_joined", dry_run: true }   only counted, on open cards: the Requests there are, how many are left when each
 *                                                question an agent linked to another is in that one's, and `pairs` for one_request
 *     { step: "requests_untitled", dry_run: true }   only counted, by id: Requests on open cards with no title, first posts apart, and
 *                                                the AI's messages of the last 24 hours that are in no Request, by door
 *     { dry_run: true, step?, skip: [ids] }      what the run leaves out, by id or its first 8 characters or more: a task's threads
 *                                                are not read, a thread is passed by. The write keeps to the list of its dry
 *                                                run; `left_out` says how many of each it was. 404 unknown_skip: a
 *                                                name of no task and of no card that is read; nothing was written
 *     { step: "posts_titled", dry_run: true, titles: [{ thread, title, about? }] }   the first posts of older threads that have
 *                                                no title, each with the one an agent wrote for it; then with dry_run_at written.
 *                                                Nothing else of the thread changes, and nobody is told
 *     { step: "question_given", dry_run: true, asks: [{ thread, reply, ask }] }   decisions that wait on him and keep no question,
 *                                                each with its question letter for letter as it stands in its words; then with
 *                                                dry_run_at stored as that decision's question, and nothing else
 *     { step: "reword", dry_run: true, reword: [{ thread, reply, from, to }] }   at most 50 messages of the node, by id,
 *                                                each with words that stand in it once and what they become; then with
 *                                                dry_run_at put so there and wherever the thread keeps that same message,
 *                                                no time, act or status with it
 *     { step: "one_of_two", dry_run: true, pairs: [{ thread, reply, other }] }   one answer stored twice, under two requests
 *                                                of his, by the ids of the two; then with dry_run_at one message, under
 *                                                the newest of them, naming the others, read as the two were
 *     { step: "chat_answers", dry_run: true, chat: [{ thread, message, at }] }   his messages whose answer is in the chat
 *                                                alone, by id, each with the time of the agent's chat message that answered it,
 *                                                read there by the server; then with dry_run_at filed under it, read, told to nobody
 *     { step: "placed", dry_run: true, place: [{ thread, reply, message }] }   replies under the wrong Request of his, by id,
 *                                                each with the message it answers; then with dry_run_at put under that one,
 *                                                the same id, words, times and act. `waits_again` names his messages that read
 *                                                as unanswered by it
 *     { step: "one_request", dry_run: true, join: [{ thread, keep, join, title? }] }   two Requests of his that are one question,
 *                                                by a message of his in each; then with dry_run_at one Request, with the number
 *                                                and title of `keep` (or `title`), every message as it was. `waits_no_more`
 *                                                names his messages that read as answered by it
 *     { step: "merged_words_back", dry_run: true, history?: path }   what merges dropped of the node's own words, put back as read at its own time
 *     { step: "swept_back", dry_run: true, nodes?, history? }   closed cards an older release deleted a week after their close, found in the
 *                                                data folder's git history: how many, what stays out and why, by id; then
 *                                                { step, dry_run_at, threads? } puts them back, closed, all or those named, and
 *                                                { step, restore: "all", written } takes them out again (thread-swept-back.ts)
 *     200 the report, or 202 { running: true } when it is not done within the wait; 409 running beside another
 *   GET  /api/v1/org/threads-one-shape           { running, report } of the last one; `swept_back`: the writes of that step that stand, one cut
 *                                                short too, each by the `at` that takes it back
 *
 * 503 primary_only on a replica (threads live on the leader).
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Router, type Request, type Response } from 'express'
import { WALNUT_HOME } from '../../constants.js'
import { isFollower } from '../../core/server-role.js'
import { taskDirRoot } from '../../lib/task-dir.js'
import { SHAPE_STEPS, type ShapeStep } from '../../core/org/thread-one-shape-steps.js'
import { countsOnly } from '../../core/org/thread-one-shape-counts.js'
import { oneShapeState, runOneShape, ShapeRefused, SKIP_MIN, takeOneShapeBack, type BackReport, type ShapeReport } from '../../core/org/thread-one-shape-run.js'
import { sweptBack, sweptWrites, takeSweptBack } from '../../core/org/thread-swept-back.js'
import type { AnsweredItem } from '../../core/org/thread-answered-list.js'
import type { PostTitle } from '../../core/org/thread-posts-titled.js'
import type { GivenItem } from '../../core/org/thread-question-given.js'
import { REWORD_MAX, type RewordItem } from '../../core/org/thread-reworded-list.js'
import type { PairItem } from '../../core/org/thread-one-of-two.js'
import type { PlaceItem } from '../../core/org/thread-placed-list.js'
import type { JoinItem } from '../../core/org/thread-one-request.js'
import type { ChatAnswerItem } from '../../core/org/thread-chat-answers.js'
import type { SettleItem } from '../../core/org/thread-settled-list.js'
import { callerOf } from './org-threads-v1.js'
import { fail, primaryOnly, runHoldMs, TIMED_OUT, within } from './threads-read-hold.js'
import { sendV1Error } from './v1-control-relay.js'

export const threadOneShapeV1Router = Router()

/** A folder a caller names for its git history, resolved: only one inside the data folder or a task directory; null when it is not. */
async function keptHistory(named: string): Promise<string | null> {
  const real = (p: string): Promise<string | null> => fs.realpath(p).catch(() => null)
  const at = path.isAbsolute(named) ? await real(named) : null
  const roots = await Promise.all([WALNUT_HOME, taskDirRoot(process.env, os.homedir())].map(real))
  return at && roots.some((r) => !!r && (at === r || at.startsWith(r + path.sep))) ? at : null
}

const ids = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= 5_000 && v.every((x) => typeof x === 'string' && !!x)
/** A list of at most 500 things named by id: each with every key of `must`, and none but those and `may`. */
const named = (v: unknown, must: readonly string[], may: readonly string[] = []): boolean => Array.isArray(v) && v.length > 0 && v.length <= 500 && v.every((x) => !!x && typeof x === 'object'
  && Object.entries(x).every(([k, id]) => (must.includes(k) || may.includes(k)) && typeof id === 'string' && !!id) && must.every((k) => k in x))
/** What a step's dry run is given beside its name: for that dry run alone, and there it must be. */
function badList(b: Record<string, unknown>): string | null {
  const dryOf = (step: string): boolean => b.step === step && b.dry_run === true && b.restore === undefined
  // One that is to be unread again names nothing beside the reply: on a closed thread it would open it.
  const plain = Array.isArray(b.settle) ? b.settle.map((x: unknown) => {
    const { unread, asks, closed, ...rest } = (x ?? {}) as Record<string, unknown>
    if (![unread, asks, closed].every((v) => v === undefined || v === true)) return null
    if (asks) return unread === undefined && closed === undefined && !('in' in rest) && !('same' in rest) ? rest : null
    return unread === undefined || (closed === undefined && rest.reply !== 'opener' && !('in' in rest) && !('same' in rest)) ? rest : null
  }) : b.settle
  if ((b.settle !== undefined || dryOf('settled')) && !(dryOf('settled') && named(plain, ['thread', 'reply'], ['in', 'same']))) return 'settle'
  if ((b.reword !== undefined || dryOf('reword')) && !(dryOf('reword') && named(b.reword, ['thread', 'reply', 'from', 'to']) && (b.reword as unknown[]).length <= REWORD_MAX)) return 'reword'
  if ((b.asks !== undefined || dryOf('question_given')) && !(dryOf('question_given') && named(b.asks, ['thread', 'reply', 'ask']))) return 'asks'
  if ((b.titles !== undefined || dryOf('posts_titled')) && !(dryOf('posts_titled') && named(b.titles, ['thread', 'title'], ['about']))) return 'titles'
  if ((b.pairs !== undefined || dryOf('one_of_two')) && !(dryOf('one_of_two') && named(b.pairs, ['thread', 'reply', 'other']))) return 'pairs'
  if ((b.chat !== undefined || dryOf('chat_answers')) && !(dryOf('chat_answers') && named(b.chat, ['thread', 'message', 'at']))) return 'chat'
  if ((b.place !== undefined || dryOf('placed')) && !(dryOf('placed') && named(b.place, ['thread', 'reply', 'message']))) return 'place'
  if ((b.join !== undefined || dryOf('one_request')) && !(dryOf('one_request') && named(b.join, ['thread', 'keep', 'join'], ['title']))) return 'join'
  if (b.not_by !== undefined && !(dryOf('answered_by') && named(b.not_by, ['thread', 'message', 'reply']))) return 'not_by'
  if (b.did_ask !== undefined && !(dryOf('answered_by') && named(b.did_ask, ['thread', 'message'], ['reply']))) return 'did_ask'
  if (b.answers !== undefined && !(dryOf('answered_by') && named(b.answers, ['thread', 'message', 'reply']))) return 'answers'
  return b.no_answer !== undefined && !(dryOf('answered_by') && named(b.no_answer, ['thread', 'message'])) ? 'no_answer' : null
}

/** The run whose answer, and every error, is counts alone (thread-one-shape-counts.ts). */
async function inCounts(b: Record<string, unknown>, req: Request, res: Response): Promise<void> {
  const { counts_only, tasks, dry_run, dry_run_at, restore, ...more } = b, back = restore === 'all'
  if (counts_only !== true || Object.keys(more).length || (back ? [tasks, dry_run, dry_run_at].some((x) => x !== undefined)
    : restore !== undefined || !ids(tasks) || (dry_run_at === undefined ? dry_run !== true : dry_run !== undefined || typeof dry_run_at !== 'string'))) {
    sendV1Error(res, 400, 'bad_input', 'Send { counts_only: true, tasks: [ids], dry_run: true }, then the same with dry_run_at in its place, or { counts_only: true, restore: "all" }.')
    return
  }
  const run = countsOnly(back ? { restore: true } : { tasks: tasks as string[], dryRunAt: dry_run_at as string | undefined }), report = await within(run, runHoldMs(req))
  if (report === TIMED_OUT) { run.catch(() => undefined); res.status(202).json({ running: true }); return }
  res.json(report)
}

/** The cards an older release deleted, put back from the data folder's git history (thread-swept-back.ts): a step with its own numbers. */
async function swept(b: Record<string, unknown>, req: Request, res: Response): Promise<void> {
  const text = (v: unknown): boolean => v === undefined || (typeof v === 'string' && !!v), list = (v: unknown): boolean => v === undefined || ids(v), back = b.restore !== undefined, dry = b.dry_run === true
  const may = back ? ['written', 'dry_run'] : dry ? ['dry_run', 'nodes', 'history'] : ['dry_run_at', 'threads']
  if (Object.keys(b).some((k) => !['step', 'restore', ...may].includes(k)) || ![b.written, b.dry_run_at, b.history].every(text) || ![b.nodes, b.threads].every(list)
    || (b.dry_run !== undefined && !dry) || (back && (b.restore !== 'all' || b.written === undefined))) {
    sendV1Error(res, 400, 'bad_input', 'swept_back: send { step, dry_run: true, nodes?, history? }, then { step, dry_run_at, threads? }, or { step, restore: "all", written: the at of its write, dry_run? }.')
    return
  }
  const by = String((await callerOf(req)).by), history = b.history === undefined ? undefined : await keptHistory(b.history as string)
  if (history === null) { sendV1Error(res, 400, 'bad_input', 'history: name a folder inside the data folder or a Walnut task directory.'); return }
  const run: Promise<object> = back ? takeSweptBack(b.written as string, { dryRun: dry, by }) : sweptBack({ dryRun: dry, by, ...(b.dry_run_at === undefined ? {} : { dryRunAt: b.dry_run_at as string }), ...(b.nodes ? { nodes: b.nodes as string[] } : {}), ...(b.threads ? { threads: b.threads as string[] } : {}), ...(history ? { history } : {}) })
  const report = await within(run, runHoldMs(req))
  if (report === TIMED_OUT) { run.catch(() => undefined); res.status(202).json({ running: true }); return }
  res.json(report)
}

threadOneShapeV1Router.get('/org/threads-one-shape', async (_req: Request, res: Response) => {
  if (isFollower()) { primaryOnly(res); return }
  const swept = await sweptWrites()
  res.json({ ...oneShapeState(), ...(swept.length ? { swept_back: swept } : {}) })
})

threadOneShapeV1Router.post('/org/threads-one-shape', async (req: Request, res: Response) => {
  try {
    if (isFollower()) { primaryOnly(res); return }
    const b = (req.body ?? {}) as Record<string, unknown>
    if (b.counts_only !== undefined) { await inCounts(b, req, res); return }
    if (b.step === 'swept_back') { await swept(b, req, res); return }
    const bad = Object.keys(b).find((k) => !['dry_run', 'dry_run_at', 'nodes', 'restore', 'written', 'step', 'history', 'settle', 'answers', 'no_answer', 'did_ask', 'not_by', 'reword', 'asks', 'titles', 'pairs', 'chat', 'place', 'join', 'skip'].includes(k))
      ?? (b.dry_run !== undefined && typeof b.dry_run !== 'boolean' ? 'dry_run' : b.dry_run_at !== undefined && typeof b.dry_run_at !== 'string' ? 'dry_run_at'
        : b.nodes !== undefined && !ids(b.nodes) ? 'nodes' : b.skip !== undefined && (!ids(b.skip) || b.skip.some((x) => x.trim().length < SKIP_MIN) || b.restore !== undefined) ? 'skip' : b.restore !== undefined && b.restore !== 'all' && !ids(b.restore) ? 'restore'
          : b.written !== undefined && (typeof b.written !== 'string' || !b.written || b.restore === undefined || b.step === undefined) ? 'written'
          : b.step !== undefined && !(SHAPE_STEPS as readonly unknown[]).includes(b.step) ? 'step'
            : b.history !== undefined && (typeof b.history !== 'string' || !['merged_replies', 'merged_words_back', 'questions'].includes(String(b.step)) || b.dry_run !== true || b.restore !== undefined) ? 'history'
              : badList(b))
    if (bad) { sendV1Error(res, 400, 'bad_input', `${bad}: send { dry_run: true }, then { dry_run_at, nodes? }, or { restore: "all" or ids } with the same dry_run or dry_run_at (written: the at of one write, with its step); each may name a step: ${SHAPE_STEPS.join(', ')}.`); return }
    const o = { dryRun: b.dry_run === true, dryRunAt: b.dry_run_at as string | undefined, by: String((await callerOf(req)).by) }
    const history = b.history === undefined ? undefined : await keptHistory(b.history as string)
    if (history === null) { sendV1Error(res, 400, 'bad_input', 'history: name a folder inside the data folder or a Walnut task directory.'); return }
    const run: Promise<ShapeReport | BackReport> = b.restore !== undefined ? takeOneShapeBack(b.restore as 'all' | string[], { ...o, step: b.step as ShapeStep | undefined, written: b.written as string | undefined }) : runOneShape({ ...o, skip: b.skip as string[] | undefined, nodes: b.nodes as string[] | undefined, step: b.step as ShapeStep | undefined, ...(history ? { history } : {}), ...(b.settle ? { settle: b.settle as SettleItem[] } : {}), ...(b.pairs ? { pairs: b.pairs as PairItem[] } : {}), ...(b.reword ? { reword: b.reword as RewordItem[] } : {}), ...(b.asks ? { asks: b.asks as GivenItem[] } : {}), ...(b.titles ? { titles: b.titles as PostTitle[] } : {}), ...(b.chat ? { chat: b.chat as ChatAnswerItem[] } : {}), ...(b.place ? { place: b.place as PlaceItem[] } : {}), ...(b.join ? { join: b.join as JoinItem[] } : {}), ...(b.answers || b.no_answer || b.did_ask || b.not_by ? { answered: [...(b.answers ?? []) as AnsweredItem[], ...(b.no_answer ?? []) as AnsweredItem[], ...((b.did_ask ?? []) as AnsweredItem[]).map((x) => ({ ...x, did_ask: true as const })), ...((b.not_by ?? []) as AnsweredItem[]).map((x) => ({ ...x, not_by: true as const }))] } : {}) })
    const report = await within(run, runHoldMs(req))
    if (report === TIMED_OUT) { run.catch(() => undefined); res.status(202).json({ running: true }); return }
    res.json(report)
  } catch (err) {
    if (err instanceof ShapeRefused) { sendV1Error(res, err.status, err.code, err.message); return }
    fail(req, res, err)
  }
})
