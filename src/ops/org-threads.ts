/**
 * Ops for an Org node's Threads (src/core/org/threads-model.ts, routes src/web/routes/org-threads-v1.ts):
 * the user's own requests to Main, a VP or a lead, one thread per subject.
 */
import { z } from 'zod'
import { defineOp, getOp } from './registry.js'
import { withOutcome } from './outcome.js'
import {
  THREAD_BODY_MAX, THREAD_GET_MAX, THREAD_GET_MESSAGES, THREAD_LIST_PAGE, copyWords, fitPage, nextPageCall, objOf, pageBudget, pageWords, receiptBase, repliesShownWhole,
  threadRead, threadReceipt, unreadRead, type Page, type ThreadLike,
} from './org-answer-shapes.js'
import { LIST_STATES, PAGE_IDS_MAX, PAGE_THREADS_MAX, pageQuery, rowOf, threadsPage, type PageAsk } from './threads-page.js'
import { CONTENT_MAX_CHARS, agentAnswer } from './answer.js'
import type { OpCall } from './core.js'
import { THREADS_OPTIONS_RULE, THREADS_MOVE_RULE } from '../core/org/thread-rules.js'
import { ASK_OPTIONS_MAX } from '../core/user-status.js'
import { LINE_STATES, NEEDS_WORDS } from '../lib/card-line-words.js'
import { THREAD_DESCRIPTION_MAX, THREAD_STATES, THREAD_TITLE_MAX } from '../core/org/threads-model-facts.js'
import { THREAD_ANSWER_MAX } from '../core/org/thread-answer-max.js'
import { LATEST_MAX } from '../lib/thread-latest.js'
import { ACK_PLACES, PLACE_WHY_MAX } from '../core/org/thread-view.js'
import { ACK_REPLIES_MAX } from '../core/org/thread-requests.js'
import { type StandingThread } from '../core/org/thread-reply-standing.js'
import { unansweredCount, type OwedThread } from '../core/org/thread-owed.js'
import { USER_KINDS } from '../core/org/user-kind.js'
import { OwnRefusalError, badInput } from './own-refusal.js'
import { CLOSE_WHY_FIELD, closeWhyOf } from '../core/org/thread-node-close.js'
import { DESCRIPTION_FIELD } from '../core/org/thread-label-check.js'
import { callArgs, withCorrectedCall } from './thread-corrected-call.js'
import { THREAD_WRITE_NAMES, openOfCreate, patchOfUpdate } from './thread-write-args.js'

/**
 * What a thread op says about Threads. The rules for keeping them (what a card holds, when an
 * answer counts as known, what shows to him, one place per update, the proof in place, opening
 * and moving a thread) are NOT repeated in every op: every task that keeps Threads (Main, a VP, a
 * lead, a task with Threads on: org/keeps-threads.ts) reads them in its always-loaded prompt
 * (sessions/session-context.ts threadsLine, in the `org-role` block). Until 2026-11-22 every op
 * carried a 5 K copy, so the first thread_update of a process loaded 16 K, about 4.3K tokens
 * (1,718 calls in 7 days). A rule some keeper's prompt lacks rides the op it applies to:
 * THREADS_OPTIONS_RULE (no prompt), THREADS_MOVE_RULE (a task with Threads
 * on gets another last line). Since 2026-12-11 the card rules (thread-rules.ts
 * threadsRules) leave three more to the op that meets them: when to open a thread, never as a
 * progress feed (thread_create below), and one place per update with the proof never only in a
 * letter (human_inbox_send, ops/human-inbox.ts). tests/core/org/thread-rule-places.ts holds each
 * rule to the prompt or the op, and tests/core/org/thread-op-size.test.ts caps each op's loaded definition.
 */
const THREADS_ABOUT = 'Threads are the user\'s own requests to Main, a VP, a lead or a task with Threads on, one thread per subject; '
  + 'a message on one is his own words.'
/**
 * Where a writer reads the rules. A keeper's prompt carries them in the paragraph that opens with
 * "Your Threads (" (threadsLine; thread-rules-guard.test.ts holds the prompt and this pointer to
 * it). Any other caller can write a keeper's Threads by naming `task` (the route checks only that
 * the task named keeps Threads, org-threads-v1.ts nodeTask): an Ask of the Personal AI lists these
 * ops and has no such paragraph, and `walnut tools help` shows only this description, so the
 * write ops keep the few rules a writer cannot do without.
 */
const RULES_IN_PROMPT = 'Main, a VP, a lead and a task with Threads on read the rules in their prompt\'s paragraph "Your Threads (...)". '
  + 'Writing another node\'s Threads without it: his answer counts as known only once he reacted; a reply holds only what is new; '
  + 'news about a thread goes to that thread only, never also a letter; its proof (a path or URL) goes in the summary.'

/** The node a thread op acts on: `task` as named, else the caller's own (org-thread-parents.ts shares it). */
export async function ownTask(args: { task?: unknown }, call: OpCall): Promise<string> {
  const id = typeof args.task === 'string' && args.task.trim()
    ? args.task.trim()
    : ((await call('GET', '/me')) as { task?: { id?: string } } | undefined)?.task?.id
  if (!id) throw badInput('No task of your own: pass task.')
  return id
}

/** A choice he clicks (core/ask-options.ts reads it, the report's ask_options too). */
const OPTION_ARG = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/).optional().describe('Default o1, o2...'),
  label: z.string().min(1).max(80).describe('What he clicks, a few words'),
  detail: z.string().max(200).optional().describe('One line of what it leads to'),
  recommended: z.boolean().optional().describe('Your pick (shown first)'),
})
const OPTIONS_WHY = 'For a decision: his answers as buttons, so he picks with one tap and need not type; [] takes them off'

const TASK_ARG = z.string().min(1).optional().describe('Main, a lead or a task with Threads on (id or unique prefix); default: your own task')

interface ThreadView extends Omit<Partial<StandingThread>, 'messages'> { id: string; title: string; owner?: { task_id: string }; titled?: boolean; state: string; closed?: { how: string; by?: string; at?: string; why?: string } | null; messages?: unknown[]; snoozed?: { until: string }; watched?: { by: string }; askedIn?: { task: string; title: string }; ackPlaced?: { to: string } }

/**
 * The asking arguments of thread_update and thread_create, each cut to what it means and its
 * real constraint. Which questions are his and which never are is the team charter's (the
 * always-loaded `how-we-work` block), a refusal lists every kind with its meaning
 * (org/user-kind.ts), so the ops do not repeat USER_KIND_PARAM's glossary. How a question reads is the
 * charter's too (tell-and-ask-rule.ts).
 */
const ASK_INPUT = {
  user_kind: z.enum(USER_KINDS).optional().describe('Required with needs: which of his own kinds this ask is (How we work; a refusal lists each). Anything else is yours to decide'),
  user_kind_why: z.string().max(300).optional().describe('With user_kind: one line, in his language, saying what in THIS question makes it that kind'),
  user_kind_words: z.string().max(500).optional().describe('His earlier words user_kind_why rests on, verbatim'),
  user_kind_about: z.string().max(200).optional().describe('What those words were about (a task, CR, ticket or post)'),
}
/** Every thread op that hands a thread to the user while its task asks him something else (thread-supersede.ts). */
const SUPERSEDES_ARG = z.array(z.string().regex(/^(th|lt|ask)-[\w-]{4,40}$/)).max(12).optional().describe('The asks (th-, lt-, ask-) it replaces: yours, or a card that names your task')
const SEPARATE_REASON_ARG = z.string().max(300).optional().describe('Why it stands apart from an open thread it would join')
const CREATE_SEPARATE_REASON_ARG = z.string().max(300).optional().describe('Optional: why it is apart from the other open ones, kept on it')

const THREAD_ID = z.string().regex(/^th-[a-f0-9]{6,32}$/)
/** A thread's title as thread_update, thread_create and thread_split take it (the store clips to the same). */
const THREAD_TITLE = z.string().min(1).max(THREAD_TITLE_MAX)

/** How an agent reads a thread whole after a receipt (answer.ts `whole`). */
const READ_WHOLE = 'thread_get {"id":"<id>"}'

/** A write's receipt: its notes, the thread(s) it changed in a few fields each, and what changed. */
function threadWriteReceipt(result: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const r = objOf(result)
  return {
    ...receiptBase(r),
    ...(r.thread ? { thread: threadReceipt(r.thread as ThreadLike) } : {}),
    ...(r.from ? { from: threadReceipt(r.from as ThreadLike) } : {}),
    ...extra,
  }
}

/** The keys of a thread op, for a refusal that names them (thread-corrected-call.ts withCorrectedCall). */
const keysOf = (input: Record<string, unknown>): string[] => Object.keys(input)

/** The older words stay taken, unsaid: a session of before writes them (lib/card-line-words.ts). */
const stateArg = (older: readonly string[]) => z.enum([...new Set([...LINE_STATES, ...older])] as [string, ...string[]]).optional()
const NEEDS_ARG = z.enum(NEEDS_WORDS).optional().describe('"you": he reads or chooses; "nothing": only a step of the work, or what he picked or acknowledged')

/** Thread_list's answer to an agent: as many of the page's short rows (threadRow) as fit, the next page named. */
function threadListAnswer(result: unknown, args: Record<string, unknown>, cap: number): unknown {
  const r = objOf(result)
  const at = r.page as Page
  return fitPage((r.threads as ThreadView[]).map((t) => rowOf(t, args as PageAsk)), at.offset, at.total, (rows, page) => {
    const more = nextPageCall('thread_list', args, page)
    return {
      ...receiptBase(r, ['missing', 'copy']),
      threads: rows,
      page,
      outcome: `${String(r.outcome ?? '')} Showing ${pageWords(page, 'threads')}.`.trim(),
      next: `${more ? `Next page: ${more}. ` : ''}Read one thread with ${READ_WHOLE} (its messages and their ids).`,
    }
  }, pageBudget(cap))
}

defineOp({
  name: 'thread_list',
  title: 'List Threads',
  description: `${THREADS_ABOUT} Lists the open ones of a task (default your own), newest change first, ${THREAD_LIST_PAGE} at a time: each with its id, title, tldr (null: none yet, write one), state (new, working, needs: waits on him, answered, pending: handed off), status5 (its status as his page says it), counts, ask, summary (reply), tasks and one line of the newest message; `
    + 'thread_get reads one with its messages. closed: true (or state "closed") adds the closed ones of the past week (to reopen one); ids, state, offset and limit narrow it; bodies: true adds the messages.',
  input: {
    task: TASK_ARG,
    closed: z.boolean().optional().describe('Also the closed ones of the past week'),
    state: z.enum(LIST_STATES).optional().describe('Only this state: new, working, needs, answered, pending, open (all open ones) or closed'),
    ids: z.array(THREAD_ID).min(1).max(PAGE_IDS_MAX).optional().describe('Only these threads, open or closed'),
    offset: z.number().int().min(0).optional().describe('Skip this many (the next page)'),
    limit: z.number().int().min(1).max(PAGE_THREADS_MAX).optional().describe(`At most this many (default ${THREAD_LIST_PAGE})`),
    bodies: z.boolean().optional().describe('Each thread with its messages, each cut to body_max'),
    body_max: z.number().int().min(100).max(16000).optional().describe(`With bodies: characters of each message and answer (default ${THREAD_BODY_MAX})`),
  },
  handler: async (args, call, caller) => {
    const id = await ownTask(args, call)
    const { ids, state, offset, limit } = args as PageAsk
    // A closed thread is read only when asked for: by closed, by state closed, or by its id.
    const withClosed = args.closed === true || state === 'closed' || !!ids
    // An agent reads rows; `_full`, a person and a program (no `answer`) the page's threads whole.
    const got = await call('GET', `/tasks/${encodeURIComponent(id)}/threads?${withClosed ? '' : 'open=1&'}${pageQuery(caller?.answer ? 'lean' : 'whole', args as PageAsk)}`) as Record<string, unknown>
    // A server from before the page (2026-12-24) sends the whole list: the same cut, here.
    const { open_count: open, missing = [], next: _next, ...body } = got.page ? got as ReturnType<typeof threadsPage> : threadsPage(got, args as PageAsk)
    // Threads its task keeps private from the caller are left out at the exit (core/org/thread-kept-read.ts), which says so.
    const kept = typeof body.kept_private === 'string' ? ` ${body.kept_private}` : ''
    const said = `"${String(body.title)}" has ${open} open thread(s)${body.closed_count ? ` (${String(body.closed_count)} closed this week)` : ''}.${kept}${copyWords(body)}`
    const next = kept ? 'Ask that task with task_send for what you need of them.' : 'No further action is required.'
    if (!ids && !state && offset === undefined && limit === undefined) return withOutcome(body, said, next)
    const matched = body.page.total
    return withOutcome(
      { ...body, matched, ...(missing.length ? { missing } : {}) },
      `${said} ${matched} match${state ? ` state ${state}` : ''}${ids ? ` of the ${ids.length} id(s) asked` : ''}.`
        + (missing.length ? ` Not here: ${missing.join(', ')} (a closed thread is kept a week; a merged one is under the thread it went to).` : ''),
      next,
    )
  },
  answer: { kind: 'content', whole: READ_WHOLE, shape: ({ result, args, max }) => threadListAnswer(result, args, max) },
  tags: { readonly: true, remote: 'allow' },
})

/** Thread_get's answer to an agent: the thread's head and its newest messages, cut (threadRead). */
function threadGetAnswer(result: unknown, args: Record<string, unknown>, cap: number): unknown {
  const r = objOf(result)
  const t = r.thread as ThreadLike | undefined
  if (!t?.id) return result
  const total = Array.isArray(t.messages) ? t.messages.length : 0
  if (typeof args.message === 'string') return threadMessageAnswer(r, t, args, cap)
  if (args.unread && t.unread_here) return threadUnreadAnswer(r, t, args.unread, cap)
  const build = (limit: number, bodyMax: number) => {
    const view = threadRead(t, { limit, bodyMax })
    const earlier = typeof view.earlier_messages === 'number' ? view.earlier_messages : 0
    return {
      ...receiptBase(r, ['copy']),
      thread: view,
      next: [
        earlier ? `${earlier} earlier message(s): thread_get {"id":"${t.id}","limit":${Math.min(200, total)}}.` : '',
        `One message whole: thread_get {"id":"${t.id}","message":"<tm-id>"}; change it with thread_update {"id":"${t.id}",...}.`,
      ].filter(Boolean).join(' '),
    }
  }
  // What the call named stays; what it left to Walnut gives way until the answer fits: the
  // bodies get shorter first, then fewer of the newest messages are shown.
  const fits = (v: unknown) => JSON.stringify(v).length <= pageBudget(Math.min(cap, CONTENT_MAX_CHARS))
  let limit = typeof args.limit === 'number' ? args.limit : THREAD_GET_MESSAGES
  const maxes = typeof args.body_max === 'number' ? [args.body_max] : [THREAD_BODY_MAX, 400, 250, 150]
  let out = build(limit, maxes[0])
  for (const max of maxes.slice(1)) { if (fits(out)) return out; out = build(limit, max) }
  while (limit > 1 && !fits(out)) { limit = limit > 10 ? Math.floor(limit * 0.8) : limit - 1; out = build(limit, maxes[maxes.length - 1]) }
  return out
}

/**
 * Thread_get with `unread`: each message he has not read, whole, in time order, with his words it stands under, and the `covers` that
 * settles exactly these. What does not fit is named with the call that goes on after the last one shown, never cut or left out unsaid
 * (2026-12-28: one summary over 19 replies lost 12 points of replies its writer was never shown).
 */
function threadUnreadAnswer(r: Record<string, unknown>, t: ThreadLike, unread: unknown, cap: number): unknown {
  const here = t.unread_here!, from = typeof unread === 'string' ? here.read.findIndex((x) => x.id === unread) + 1 : 0
  // The one it goes on after is read by now, or is no message here: nothing is skipped, so it starts over, and says so.
  const again = typeof unread === 'string' && !from && here.read.length ? `${unread} is not among what he has not read now, so this starts at the first. ` : ''
  const build = (n: number) => {
    const left = here.read.length - from - n, last = here.read[from + n - 1]
    return {
      ...receiptBase(r, ['copy']),
      thread: { ...threadReceipt(t), ...unreadRead(t, from, n) },
      next: again + (left
        ? `${left} more he has not read: thread_get {"id":"${t.id}","unread":"${last?.id}"}. Read them before you write one reply over all.`
        : here.read.length ? `One reply that says all of these: thread_update {"id":"${t.id}","reply":"...","covers":"${here.covers}"}.` : 'He has read everything here.'),
    }
  }
  let n = here.read.length - from
  const over = () => JSON.stringify(build(n)).length > pageBudget(cap)
  while (n > 1 && over()) n--
  const page = build(n)
  // One message alone with no room here is cut by the answer's cap (answer.ts): it is said, with what holds it whole.
  return n === 1 && over() ? { ...page, next: `${here.read[from]!.id} may be cut here: thread_get {"id":"${t.id}","_full":true} holds it whole. ${page.next}` } : page
}

/**
 * Thread_get with `message`: that message whole, up to THREAD_GET_MAX. His words
 * and the answer (each at most THREAD_ANSWER_MAX, 16,000) may not fit together; then his words come whole and the answer
 * is left out, with its length and the call that reads it whole (`part: "answer"`), never cut.
 */
function threadMessageAnswer(r: Record<string, unknown>, t: ThreadLike, args: Record<string, unknown>, cap: number): unknown {
  const part = args.part === 'text' || args.part === 'answer' ? args.part : 'both'
  const id = String(args.message)
  const build = (p: 'both' | 'text' | 'answer', next: string) => ({
    ...receiptBase(r, ['copy']),
    thread: threadRead(t, { message: id, part: p }),
    next,
  })
  const plain = `Change the thread with thread_update {"id":"${t.id}",...}.`
  const out = build(part, plain)
  if (JSON.stringify(out).length <= cap - 600 || part !== 'both') return out
  return build('text', `Its answer did not fit beside his words: thread_get {"id":"${t.id}","message":"${id}","part":"answer"} reads it whole. ${plain}`)
}

defineOp({
  name: 'thread_get',
  title: 'Read one Thread',
  description: 'One of your Threads by id, open or closed: its state, status5 (his page\'s status), ask, summary (reply), tasks and its newest messages (the user\'s words and your answer, '
    + `each cut to body_max, each with its tm- id). message reads one message whole (part: only his words or only the answer); "_full": true the whole thread as stored.`,
  input: {
    id: THREAD_ID.describe('The thread (th-...)'),
    limit: z.number().int().min(1).max(200).optional().describe(`Newest messages (default ${THREAD_GET_MESSAGES})`),
    body_max: z.number().int().min(100).max(16000).optional().describe(`Characters of each (default ${THREAD_BODY_MAX})`),
    message: z.string().regex(/^tm-[a-f0-9]{6,32}$/).optional().describe('Only this message, whole'),
    unread: z.union([z.boolean(), z.string().max(40)]).optional().describe('true: only what he has not read, whole; an id: go on after it'),
    part: z.enum(['text', 'answer']).optional().describe('With message: his words or the answer only'),
    task: TASK_ARG,
  },
  handler: async (args, call, caller) => {
    const id = await ownTask(args, call)
    const body = await call('GET', `/tasks/${encodeURIComponent(id)}/threads/${encodeURIComponent(String(args.id))}${args.unread ? '?unread=1' : ''}`) as { task_id?: string; thread: ThreadView; merged_from?: { words?: string } }
    const t = body.thread
    const messages = (t.messages ?? []) as Array<{ id: string; at: string; answer?: { at: string } }>
    if (typeof args.message === 'string' && !messages.some((m) => m.id === args.message)) {
      throw new OwnRefusalError('no_message', `No message ${args.message} in thread ${t.id}: thread_get {"id":"${t.id}"} lists its message ids.${copyWords(body)}`, { status: 404 })
    }
    // His questions with no answer on record, by the rule a close's refusal names (core/org/thread-owed.ts).
    const open = unansweredCount({ ...t, messages } as OwedThread)
    const result = withOutcome(
      body,
      // A merged thread's id: what happened to it, then the thread it went into (core/org/thread-merged-record.ts).
      `${body.merged_from?.words ? `${body.merged_from.words}; that thread is read here. ` : ''}Thread ${t.id} "${t.title}": ${t.closed ? `closed (${t.closed.how})` : t.state}, ${messages.length} message(s)${open ? `, ${open} with no answer yet` : ''}.${copyWords(body)}`,
      'No further action is required.',
    )
    // His replies on their way are read once they were shown whole: judged on the answer as the caller gets it, cut to its room.
    const shown = caller?.kind === 'agent' ? repliesShownWhole(t as unknown as ThreadLike, caller.answer ? agentAnswer(getOp('thread_get')!, args, result, false, caller.answer.surface) : result) : []
    if (shown.length) await call('POST', `/tasks/${encodeURIComponent(id)}/threads/${encodeURIComponent(t.id)}/shown`, { messages: shown }).catch(() => undefined)
    return result
  },
  // Up to the ceiling so one whole message fits; a read of the newest messages fits itself to a page of the content cap.
  answer: { kind: 'content', max: THREAD_GET_MAX, whole: 'thread_get {"id":"<id>","message":"<tm-id>"}', shape: ({ result, args, max }) => threadGetAnswer(result, args, max) },
  tags: { readonly: true, remote: 'allow' },
})

/** A type, not an interface: withOutcome takes it as a Record. */
/** `card_note`: what the write has to say of the card it wrote (org-threads-v1.ts cardNote). */
type CardRead = { card_note?: string; /** The Requests it titled, a sentence each (core/org/request-call.ts requestDone). */ request_done?: string[] }
type PatchAnswer = { thread: ThreadView; kept_private?: string; merged?: string; merged_on?: { task: string; title: string }; closed_already?: true; skipped?: Array<{ id: string; code: string }> } & CardRead

/** What an acknowledge named that was not read, said in the answer (never a write that read nothing with no word). */
const skippedNote = (body: PatchAnswer): string | null => {
  const over = (body.skipped ?? []).filter((s) => s.code === 'too_many').length;
  const said = (body.skipped ?? []).filter((s) => s.code !== 'too_many').map((s) => `${s.id} (${s.code === 'thread_changed' ? 'filed anew since it was drawn: read the thread again' : s.code === 'he_has_it' ? 'holding words with real words: only his own Acknowledge or reply on his card reads them' : s.code})`);
  // Thousands of names are one count: the same call again reads on.
  if (over) said.push(`${over} more replies (one call reads ${ACK_REPLIES_MAX}: acknowledge again for the rest)`);
  return said.length ? `Not read: ${said.join(', ')}.` : null;
}

/** Thread_update's one write (PATCH the thread, org-threads-v1.ts); thread_split titles the thread it made with it too. */
async function patchThreadCall(call: OpCall, taskId: string, threadId: string, patch: Record<string, unknown>): Promise<PatchAnswer> {
  return await call('PATCH', `/tasks/${encodeURIComponent(taskId)}/threads/${encodeURIComponent(threadId)}`, patch) as PatchAnswer
}

/** The thread a thread branched from (experiment threads_layers, core/org/thread-layers.ts). */
const BRANCH_OF_ARG = z.string().max(40).optional().describe('Another question of the matter of: this thread (th-...) or named parent (tp-...); "" takes it out; refused while threads_layers is off')

/** Thread_update's arguments, named here so a refusal can list them. */
const UPDATE_INPUT = {
  id: THREAD_ID.describe('The thread (th-...)'),
  title: THREAD_TITLE.optional().describe('The matter in a few words of his language, never a question: it outlives his decision (one that asks: rename)'),
  ask: z.string().max(400).optional().describe('One line: what he wants ("" clears it)'),
  // `waiting` is the status question's word for pending (2026-11-23: agents told the line states sent it here and were refused).
  // One enum, not a union: a union's schema costs every load (tests/core/org/thread-op-size.test.ts).
  needs: NEEDS_ARG,
  state: stateArg([...THREAD_STATES, 'waiting', 'done']).describe('wip, snoozed (on others or a time: snooze, or 24 h) or done (his to read)'),
  ...ASK_INPUT,
  ask_owner: z.string().max(128).optional().describe('A team task asking him this very decision: this card stands for it and goes quiet once he answers there; "" takes it off'),
  // As much as a message holds, stored whole (threads-model.ts setReply): cut at 2,000, a text he has to approve was given as a file path (2026-12-28).
  reply: z.string().max(THREAD_ANSWER_MAX).optional().describe('Words for his card, never what your chat reply says; with needs, all he decides on in one call, no update first: he would read it twice. Markdown ("" clears)'),
  covers: z.string().max(100).optional().describe('Time (at) of the newest unread one reply holds: all up to it fold, he reads reply; "#480 <at>": that Request only. Alone: what stands holds'),
  // threads_explicit_open: the thread's own one line and description (core/org/thread-explicit-open.ts); tldr is stored as `latest`.
  tldr: z.string().max(LATEST_MAX * 4).optional().describe(`The thread in one short line (${LATEST_MAX} characters): what it is, where it stands`),
  description: z.string().max(THREAD_DESCRIPTION_MAX).optional().describe(DESCRIPTION_FIELD),
  since_you_wrote: z.string().max(600).optional().describe('Back to needs after he wrote: one line on what you did about it, never in place of his answer'),
  decision: z.string().regex(/^(?:same|new|(?:ask|ak)-[a-z0-9]{4,12})$/i).optional().describe('"same": the decision in new words; "new", over live buttons of a letter or Board choice: ends it for this one, or is refused (thread_create it). With merge_into, "same": both cards ask him one decision'),
  supersedes: SUPERSEDES_ARG,
  separate_reason: SEPARATE_REASON_ARG,
  options: z.array(OPTION_ARG).max(ASK_OPTIONS_MAX).optional().describe(OPTIONS_WHY),
  tasks: z.array(z.string().min(1)).max(12).optional().describe('Those doing its work (replaces all)'),
  add_tasks: z.array(z.string().min(1)).max(12).optional().describe('To add'),
  drop_tasks: z.array(z.string()).max(12).optional().describe('To take off'),
  // `true` reads as "all" (2026-11-23: a node sent known: true and was refused bad_request).
  known: z.union([z.string().regex(/^(tm-[a-f0-9]{6,32}|all)$/), z.literal(true)]).optional().describe('He replied on the card or in quoted user_words to your answers through this message (tm-...) or "all": they leave it'),
  ack_answer: z.string().max(40).optional().describe('He read the answer to this tm-...: only it leaves his card'),
  // His Acknowledge by reply name: an agent's too, on his word.
  // Kept small (thread-op-size.test.ts): the route checks each item (thread-requests.ts parseAckReplies).
  ack_replies: z.array(z.object({ req: z.number(), node: z.string().optional(), name: z.string() })).max(ACK_REPLIES_MAX).optional().describe('Replies he read: request number, name (A1)'),
  answer_off: z.string().max(40).optional().describe('His message (tm-...) with a wrong answer from Walnut: it comes off for good'),
  close: z.enum(['acked', 'dropped']).optional().describe('acked (finished) or dropped (not wanted); progress he has not read counts as handled. Refused over an unread answer or a decision of his: off his list, he believes nobody answered.'),
  close_why: z.string().max(200).optional().describe('With close: why it is over, in one line'),
  user_words: z.string().max(500).optional().describe('His exact words. Alone or with your reply: they answer the decision waiting here, which ends (decision: its id, if several wait). With close: asking for it, from his latest message here, after all else said in it (merge the thread holding them first). With snooze: his "wait until": it leaves Needs you, its decision open. With merge_into: asking to combine them'),
  reopen: z.boolean().optional().describe('Reopen a closed thread'),
  place: z.enum(ACK_PLACES).optional().describe('After his Acknowledge, when his card asks where it goes: closed (over), waiting (on something outside) or working, with place_why'),
  place_why: z.string().max(PLACE_WHY_MAX).optional().describe('What it waits on, or why over'),
  snooze: z.string().max(40).optional().describe('Hide until a time or duration ("4h", "3d", max a year) that wakes you, or news; "" ends it'),
  watch: z.boolean().optional().describe('In his Watching group; never take his off'),
  watch_at: z.string().max(40).optional().describe('Its place there (ISO time)'),
  watch_seen: z.literal(true).optional().describe('Dot off'),
  // The Organize key's stale request (core/org/organize/outdated.ts). A plain string, no union (thread-op-size.test.ts).
  outdated: z.string().max(200).optional().describe('No longer holds: one line why ("" clears); stays, question ends'),
  // Its own route (routes/thread-items-v1.ts); bare types, the route checks each (thread-op-size.test.ts).
  artifacts: z.array(z.object({ kind: z.enum(['link', 'file', 'cr']), ref: z.string(), title: z.string().optional() })).max(20).optional().describe('What it produced: links, files, CRs (replaces the list; [] clears)'),
  merge_into: THREAD_ID.optional().describe('Join with that open thread, the same matter only: one waiting on him stays, else that one. A related one goes under it (branch_of). With left_open once you wrote here, nothing else'),
  left_open: z.string().optional().describe('With merge_into: what is still open here, a line each (a decision, a question, a reply owed, work going on), then its context; nothing: "none", so he need not read. It goes on the kept thread: what you omit is lost. A decision waiting on him moves with its buttons; one he only wrote on does not: ask it there again'),
  // One object, bare types: the route checks it, and takes a list of them too (core/org/request-call.ts).
  request: z.object({ in: z.string().optional(), title: z.string().optional(), about: z.string().optional(), messages: z.array(z.string()).max(50).optional() }).optional().describe('in: a message ("#18"); title: what he wants, his language; about: why (none: kept); messages go in; no in: new'),
  branch_of: BRANCH_OF_ARG,
  branch_name: z.string().max(120).optional().describe('With branch_of a tp- id no thread carries: its name'),
  task: TASK_ARG,
}

defineOp({
  name: 'thread_update',
  title: 'Update a Thread',
  description: 'Change one of your Threads. Common calls: '
    + 'words your chat reply does not say: {"id":"th-...","reply":"<words>","state":"done"}; '
    + 'ask him: {"id":"th-...","needs":"you","reply":"<summary>","user_kind":"<kind>","user_kind_why":"<why>","options":[{"label":"<pick>","recommended":true},{"label":"<other>"}]}; '
    + 'after he reacted: known "<tm-id>" or "all"; over: close "acked" or "dropped" with close_why (user_words quoting him when he asked for it); '
    + 'the same subject as another open thread: {"id":"th-...","merge_into":"th-...","left_open":"..."}. '
    + `A refusal names the call that goes through. Answers a receipt; thread_get reads the thread. ${RULES_IN_PROMPT} ${THREADS_OPTIONS_RULE}`,
  // 2026-11-23: names agents sent for these in real use (72 hours of sessions): read as the declared ones
  // (thread_id is read as id by every thread op: arg-hints.ts).
  ...THREAD_WRITE_NAMES,
  input: UPDATE_INPUT,
  handler: async (args, call) => {
    const id = await ownTask(args, call)
    const threadId = args.id
    const patch = patchOfUpdate(args as Record<string, unknown>)
    const given = Object.keys(patch).filter((k) => patch[k] !== undefined)
    // A merge removes this thread: anything else asked of it would be written and then lost.
    // user_words ride a merge: his words asking to combine the threads; decision "same": the two cards
    // ask him one decision (core/org/thread-merge-way.ts), so a merge refused as two decisions goes.
    if (typeof patch.merge_into === 'string' && patch.decision === 'new') throw badInput('decision "new" with merge_into: two decisions are not merged, they stay two cards. Leave decision out, or send "same" when the two cards ask him one decision.')
    const alone = given.filter((k) => k !== 'merge_into' && k !== 'left_open' && k !== 'user_words' && k !== 'decision')
    if (typeof patch.merge_into === 'string' && alone.length) {
      const rest = Object.fromEntries(alone.map((k) => [k, patch[k]]))
      throw badInput(`merge_into goes alone: this thread is gone after the merge, so ${Object.keys(rest).join(', ')} would be lost. `
        + `Two calls: thread_update ${JSON.stringify({ id: threadId, merge_into: patch.merge_into, left_open: patch.left_open ?? '...' })}, then thread_update ${callArgs({ id: patch.merge_into, ...rest })}.`)
    }
    let body: PatchAnswer
    // One reply that holds the older ones needs no words of his (thread-covered.ts); given with it, they are for a close or an Acknowledge in this call.
    const forOther = patch.close !== undefined || patch.known !== undefined || patch.ack_answer !== undefined || patch.ack_answers !== undefined
    if (typeof patch.covers === 'string' && !forOther) delete patch.user_words
    try {
      // The Outdated flag has its own route (routes/org-organize-v1.ts): the thread's PATCH body does not carry it.
      const { outdated, artifacts, ...rest } = patch
      const others = Object.keys(rest).some((k) => rest[k] !== undefined)
      // The artifacts have their own route too (routes/thread-items-v1.ts), asked first the same way: refused (its switch off, a bad item), nothing lands.
      const items = (thread: string, check?: true) => call('POST', '/org/thread-items', { node: id, thread, artifacts: Array.isArray(artifacts) && artifacts.length ? artifacts : null, ...(check ? { check } : {}) }) as Promise<{ thread: ThreadView }>
      if (artifacts !== undefined && (others || outdated !== undefined)) await items(String(threadId), true)
      // Two writes: with Organize off (or a flag the route refuses) the second would fail after the first
      // landed. The flag's route is asked first to check it (`check`: it writes nothing), so the whole call is refused.
      // `closes`: the other fields close the thread (a close, or its place in Closed). A flag with a close is refused there, before anything lands.
      if (others && outdated !== undefined) await call('POST', '/org/organize/outdated', { node: id, thread: String(threadId), why: outdated, check: true, ...(rest.close || rest.place === 'closed' ? { closes: true } : {}) })
      body = others || (outdated === undefined && artifacts === undefined) ? await patchThreadCall(call, id, String(threadId), rest) : { thread: undefined as unknown as ThreadView }
      if (outdated !== undefined) {
        const flagged = await call('POST', '/org/organize/outdated', { node: id, thread: body.thread?.id ?? String(threadId), why: outdated }) as { thread: ThreadView } & CardRead
        // What it still asks him, though its words are outdated (core/org/asked-answer.ts stillAsksNote).
        body = { ...body, thread: flagged.thread, ...(flagged.card_note ? { card_note: [body.card_note, flagged.card_note].filter(Boolean).join(' ') } : {}) }
      }
      if (artifacts !== undefined) body = { ...body, thread: (await items(body.thread?.id ?? String(threadId))).thread }
    } catch (err) { withCorrectedCall('thread_update', args as Record<string, unknown>, keysOf(UPDATE_INPUT), err) }
    // A finished close of a thread that was closed already closed nothing (core/org/threads-model.ts
    // updateThread): the close it had stands and this reason was not kept, and the receipt says so.
    // Told by the reason: a close that went through stores this call's reason, so another reason on the card is the close it had.
    const why = patch.close ? closeWhyOf(patch.close_why) : ''
    const was = why && body.thread?.closed && body.thread.closed.why !== why ? body.thread.closed : null
    if (was) body = { ...body, closed_already: true }
    const long = [...(body.request_done ?? []), skippedNote(body), body.card_note].filter(Boolean).join(' ') || null
    // A thread kept private from this task (web/routes/thread-kept-gate.ts): its id and the one sentence, with what was left undone.
    if (body.kept_private) return withOutcome(body, body.kept_private, long ?? 'No further action is required.')
    return withOutcome(
      body,
      body.merged ? `Thread ${body.merged} is now under ${body.thread.id} "${body.thread.title}"${body.merged_on ? ` on ${body.merged_on.title}'s Threads (${body.merged_on.task}; yours closed as moved)` : ''} (${body.thread.messages?.length ?? 0} messages).`
        : `${typeof patch.answer_off === 'string' ? `The answer under ${patch.answer_off} is off and never goes back; its question waits for your answer. ` : ''}Thread ${body.thread.id} "${body.thread.title}": ${was ? `was closed already (${[was.how, was.by ? `by ${was.by === 'human' ? 'the user' : was.by === 'agent' ? 'Walnut' : was.by}` : '', was.at ?? ''].filter(Boolean).join(', ')}); this call closed nothing and its ${CLOSE_WHY_FIELD} was not kept` : body.thread.closed ? `closed (${body.thread.closed.how})` : body.thread.state}${body.thread.snoozed && !body.thread.closed && Date.parse(body.thread.snoozed.until) > Date.now() ? `, snoozed until ${body.thread.snoozed.until}` : ''}${body.thread.watched && !body.thread.closed ? `, watched${body.thread.watched.by === 'human' ? ' by the user' : ''}` : ''}${body.thread.askedIn ? `, its decision asked in ${body.thread.askedIn.title} (${body.thread.askedIn.task})` : ''}${body.thread.ackPlaced && !body.thread.closed ? `, placed in ${body.thread.ackPlaced.to}` : ''}.`,
      long ?? (body.merged ? 'Its title, tldr or description no longer say the whole matter? Rewrite them with a thread_update.' : typeof patch.answer_off === 'string' && !body.thread?.closed ? `Answer his question on ${body.thread.id}.` : 'No further action is required.'),
    )
  },
  answer: {
    kind: 'receipt', whole: READ_WHOLE,
    shape: ({ result, args }) => threadWriteReceipt(result, {
      changed: Object.keys(args).filter((k) => k !== 'id' && k !== 'task' && args[k] !== undefined && !((k === 'close' || k === CLOSE_WHY_FIELD || k === 'user_words') && objOf(result).closed_already)),
      ...(objOf(result).merged ? { merged: objOf(result).merged } : {}),
      ...(objOf(result).merged_on ? { merged_on: objOf(result).merged_on } : {}),
      ...(objOf(result).kept_private ? { kept_private: objOf(result).kept_private } : {}),
    }),
  },
  tags: { readonly: false, remote: 'allow' },
})

/** Thread_create's arguments, named here so a refusal can list them. */
const CREATE_INPUT = {
  title: THREAD_TITLE.describe('A few words naming the matter, in the user\'s language, never a question (that is ask): it stays once he decided'),
  text: z.string().min(1).max(16000).optional().describe('Give this or reply (not with chat): its first message, what is new for him, Markdown'),
  reply: z.string().max(THREAD_ANSWER_MAX).optional().describe('The card\'s summary, with evidence paths. Give it with answered too; a needs card without it shows text\'s first line'),
  from: z.enum(['mail', 'task', 'letter', 'trigger', 'node', 'chat']).describe('Where it came from: mail, task (a team\'s work), letter (your letter to him), trigger, node (your own finding), chat (his chat, where your rules say so)'),
  // Required, but no key of the shape: one left out is told by the route how to give it, and a call held on its host is let through.
  request: z.object({ title: z.string(), about: z.string().optional() }).optional().describe('Required, he finds it by this: title, what is wanted, in his language; about, what, why'),
  tldr: z.string().max(LATEST_MAX * 4).optional().describe(`The thread in one short line (${LATEST_MAX} characters): what it is, where it stands, no cause the replies did not give`),
  description: z.string().max(THREAD_DESCRIPTION_MAX).optional().describe(DESCRIPTION_FIELD),
  ref: z.string().max(120).optional().describe('What it points at: a task id, a letter id (lt-...), a mail subject'),
  needs: NEEDS_ARG,
  state: stateArg(['needs', 'answered', 'working', 'pending']).describe('wip, snoozed or done, as thread_update; left out, it asks him to decide'),
  options: z.array(OPTION_ARG).max(ASK_OPTIONS_MAX).optional().describe(OPTIONS_WHY),
  ...ASK_INPUT,
  /** The report door of a task with Threads off (ask-thread-open.ts). */
  same_ask_reason: z.string().max(300).optional().describe('Threads off, after a 409 same_ask: why this is another decision (10+)'),
  supersedes: SUPERSEDES_ARG,
  separate_reason: CREATE_SEPARATE_REASON_ARG,
  into: THREAD_ID.optional().describe('With chat: an open thread his messages go on instead of a new one'),
  messages: z.array(z.string().max(12)).max(12).optional().describe('With chat: his messages of this turn it takes, by number ("#22"); default all still held'),
  tasks: z.array(z.string().min(1)).max(12).optional().describe('Tasks it is about'),
  branch_of: BRANCH_OF_ARG,
  task: TASK_ARG,
}

defineOp({
  name: 'thread_create',
  title: 'Open a Thread yourself',
  description: 'Opens one of your Threads, for something that reached you the user must act on or asked to follow (a mail he must answer, '
    + 'a team\'s question only he can settle, news he asked to hear about), never as a progress feed: shown as opened by you and where from; his reply is filed under it. '
    + 'It waits on him (needs, the default), so it names user_kind and user_kind_why: {"title":"<a few words>","tldr":"<one line>","description":"<his ask and why, then what done looks like>","from":"mail","request":{"title":"...","about":"..."},"reply":"<summary>",'
    + `"user_kind":"<kind>","user_kind_why":"<why>","options":[...]}; state done when it only tells him a result. `
    + 'For his chat: {"from":"chat","title":"...","tldr":"...","description":"...","request":{"title":"...","about":"..."}} takes every message of his still held this turn, or the ones messages names. '
    + `${RULES_IN_PROMPT} ${THREADS_OPTIONS_RULE}`,
  ...THREAD_WRITE_NAMES,
  input: CREATE_INPUT,
  handler: async (args, call) => {
    const id = await ownTask(args, call)
    const open = openOfCreate(args as Record<string, unknown>)
    // None given is said as null: the route refuses that.
    if (!args.into && !(args.request as { title?: string } | undefined)?.title?.trim()) open.request = null
    let body: { thread: ThreadView; open_threads?: string[]; same_matter?: string } & CardRead
    try {
      body = await call('POST', `/tasks/${encodeURIComponent(id)}/threads/open`, open) as typeof body
    } catch (err) { withCorrectedCall('thread_create', args as Record<string, unknown>, keysOf(CREATE_INPUT), err) }
    const chat = (body as { words?: unknown }).words
    // A thread for his chat (or the open one it went on), with what it took.
    if (typeof chat === 'string') return withOutcome(body, chat, 'No further action is required.')
    const long = body.card_note
    // After its receipt, the node's other open threads (open_threads): it judges itself whether the new one repeats one.
    const { same_matter: sameMatter, card_note: _note, ...opened } = body
    const others = opened.open_threads?.length ? ` Your other open threads are listed in open_threads. ${sameMatter ?? ''}` : ''
    return withOutcome(opened, `Opened thread ${body.thread.id} "${body.thread.title}" (${body.thread.state}).`, `${long ? `${long} ` : ''}His reply to it is filed under it; keep it current with thread_update.${others}`)
  },
  // A chat open's list of every open thread (a node held 61 on 12-19) does not fit a receipt's 2,000 characters.
  answer: { kind: 'receipt', max: CONTENT_MAX_CHARS, whole: READ_WHOLE, shape: ({ result }) => threadWriteReceipt(result, Array.isArray(objOf(result).open_threads) ? { open_threads: objOf(result).open_threads } : {}) },
  tags: { readonly: false, remote: 'allow' },
})

/** Thread_split's arguments, named here so a refusal can list them. */
const SPLIT_INPUT = {
  id: THREAD_ID.describe('The thread holding the message'),
  message: z.string().regex(/^tm-[a-f0-9]{6,32}$/).describe('The message to take out (thread_get shows the ids)'),
  merge_into: THREAD_ID.optional().describe('Move it straight into this open thread instead of a new one'),
  keep_open: z.boolean().optional().describe('Keep the thread it leaves open even when nothing is left open on it (by default that one closes, as acked)'),
  // Branch out on the retired request view (core/org/thread-branch-out.ts): his Branch out of a request, a session's too.
  request: z.boolean().optional().describe('Its whole request with follow-ups, as a sub-thread'),
  // 2026-11-24: a node sent a title with its split and was refused bad_args, then needed a second call.
  title: THREAD_TITLE.optional().describe('The new thread\'s title (not with merge_into)'),
  task: TASK_ARG,
}

type SplitAnswer = { thread: ThreadView; from?: ThreadView; from_closed?: boolean; merged_into?: string; already_split?: boolean; answer_stayed?: boolean }

/** What became of a split's `title`: `thread` is the thread with it; `words` say why it was not applied. */
interface SplitTitle { thread?: ThreadView; words: string }

/**
 * Thread_split's `title`, written after the split with thread_update's own write, so the split
 * route keeps its contract. Only on the thread the message is alone in now (with merge_into it
 * joins a thread that keeps its own title); one Walnut split out before this call (already_split)
 * takes it too. A refused title leaves the split done.
 */
async function titleSplitThread(taskId: string, args: Record<string, unknown>, body: SplitAnswer, call: OpCall): Promise<SplitTitle> {
  if (typeof args.title !== 'string') return { words: '' }
  if (typeof args.merge_into === 'string') return { words: `title was not applied: with merge_into the message goes into ${args.merge_into}, which keeps its own title.` }
  try {
    return { thread: (await patchThreadCall(call, taskId, body.thread.id, { title: args.title })).thread, words: '' }
  } catch (err) {
    return { words: `title was not applied: ${err instanceof Error ? err.message : String(err)}` }
  }
}

/**
 * The words for a split's source, from what the server's answer states and nothing else: it
 * closed with the split only when the answer says `from_closed`; a closed source the answer does
 * not explain is just said to be closed.
 */
function splitSourceWords(from: ThreadView | undefined, closedBySplit: boolean): string {
  if (!from) return ''
  if (closedBySplit) {
    return ` ${from.id} "${from.title}" CLOSED with it (acked): every message left on it was answered and he had reacted. `
      + `Reopen it with thread_update {"id":"${from.id}","reopen":true}, or pass keep_open: true next time to keep it open.`
  }
  return ` ${from.id} "${from.title}" is ${from.closed ? `closed (${from.closed.how})` : from.state} with ${from.messages?.length ?? 0} message(s).`
}

/**
 * What a server older than merge_into and keep_open did with them: it ignores both, so its answer
 * lacks `merged_into` (a new thread was made instead) and it may close the source. Said plainly,
 * with the call that finishes what was asked; empty when the server applied what was asked.
 */
function notAppliedWords(args: Record<string, unknown>, body: SplitAnswer): { words: string; keys: string[] } {
  const keys: string[] = []
  const parts: string[] = []
  if (typeof args.merge_into === 'string' && !body.merged_into) {
    keys.push('merge_into')
    parts.push(`This server did not apply merge_into (it is older than that option): the message went to a NEW thread ${body.thread.id} instead of ${args.merge_into}. `
      + `Finish the move with thread_update {"id":"${body.thread.id}","merge_into":"${args.merge_into}"}.`)
  }
  if (args.keep_open === true && body.from?.closed && body.from_closed === undefined) {
    keys.push('keep_open')
    parts.push(`keep_open was not applied by this server, or ${body.from.id} was closed already: it is closed (${body.from.closed.how}). `
      + `Reopen it with thread_update {"id":"${body.from.id}","reopen":true} if it should stay open.`)
  }
  return { words: parts.join(' '), keys }
}

defineOp({
  name: 'thread_split',
  title: 'Split a Thread message out',
  description: 'Takes one message (tm-..., thread_get shows the ids) out of one of your Threads: into a new thread of its own (a merge that was wrong), or with merge_into straight into another open thread, in one call. '
    + '{"id":"th-...","message":"tm-...","title":"..."}, or {"id":"th-...","message":"tm-...","merge_into":"th-...","keep_open":true}. Answers a receipt of both threads.',
  // 2026-11-23: an agent sent `into` for the thread to move it into.
  renamedInput: [{ from: 'into', to: 'merge_into' }],
  input: SPLIT_INPUT,
  handler: async (args, call) => {
    const id = await ownTask(args, call)
    const given = args as Record<string, unknown>
    let split: SplitAnswer
    try {
      split = await call('POST', `/tasks/${encodeURIComponent(id)}/threads/${encodeURIComponent(String(args.id))}/split`, {
        message: args.message,
        ...(typeof args.merge_into === 'string' ? { merge_into: args.merge_into } : {}),
        ...(args.keep_open === true ? { keep_open: true } : {}),
        ...(args.request === true ? { request: true } : {}),
      }) as SplitAnswer
    } catch (err) { withCorrectedCall('thread_split', given, keysOf(SPLIT_INPUT), err) }
    const title = await titleSplitThread(id, given, split, call)
    const body: SplitAnswer = title.thread ? { ...split, thread: title.thread } : split
    const named = title.thread ? ` "${title.thread.title}"` : ''
    const titleWords = title.words ? ` ${title.words}` : ''
    /** The answer, naming what was asked and not applied. */
    const marked = (keys: string[] = []) => {
      const all = [...keys, ...(title.words ? ['title'] : [])]
      return all.length ? { ...body, not_applied: all } : body
    }
    // It left its answer behind: his question waits, which is what comes next, before any title.
    const answerIt = body.answer_stayed === true ? `Answer his question on ${body.thread.id}.` : ''
    const giveTitle = (ifNone = '') => title.thread ? answerIt || 'No further action is required.'
      : `${answerIt && `${answerIt} `}Give it a title with thread_update {"id":"${body.thread.id}","title":"..."}${ifNone}.`
    // Walnut took it out before this call, or it was alone on its thread: done, nothing moved.
    if (body.already_split && !body.merged_into) {
      return withOutcome(marked(), `Already done: ${String(args.message)} is its own thread ${body.thread.id}${named}.${titleWords}`, giveTitle(' if it has none'))
    }
    const source = splitSourceWords(body.from, body.from_closed === true)
      + (body.answer_stayed === true ? ' The answer it shared with his other messages there stayed there: this one has none yet.' : '')
    const ignored = notAppliedWords(given, body)
    if (ignored.keys.length) {
      return withOutcome(marked(ignored.keys), `The message is its own thread now: ${body.thread.id}${named}.${source} ${ignored.words}${titleWords}`,
        ignored.keys.includes('merge_into') ? `thread_update {"id":"${body.thread.id}","merge_into":"${String(args.merge_into)}"}`
          : title.thread && body.from ? `thread_update {"id":"${body.from.id}","reopen":true} if it should stay open.` : giveTitle())
    }
    if (body.merged_into) {
      return withOutcome(marked(), `Moved ${String(args.message)} into ${body.thread.id} "${body.thread.title}" (${body.thread.messages?.length ?? 0} messages, ${body.thread.state}).${source}${titleWords}`,
        `${answerIt && `${answerIt} `}Update ${body.thread.id} with thread_update {"id":"${body.thread.id}",...} if its ${title.words ? 'title or ' : ''}summary changed.`)
    }
    // threads_layers: a split of the thread's own message hangs under it; one a merge brought in stands alone (threads-store.ts splitThread).
    const under = (body.thread as { branchOf?: { id?: string } }).branchOf?.id
    const place = under ? ` It hangs under ${under} as another question of its matter.` : ''
    return withOutcome(marked(), `The message is its own thread now: ${body.thread.id}${named}.${place}${source}${titleWords}`, giveTitle())
  },
  answer: {
    kind: 'receipt', whole: READ_WHOLE,
    // Only what the server's answer states: from_closed and merged_into when it sent them.
    shape: ({ result }) => threadWriteReceipt(result, Array.isArray(objOf(result).not_applied) ? { not_applied: objOf(result).not_applied } : {}),
  },
  tags: { readonly: false, remote: 'allow' },
})

defineOp({
  name: 'thread_file',
  title: 'File a request as a Thread',
  description: 'Files words of the user\'s that Walnut did not file itself (a request he made elsewhere, or before Threads existed) on your Threads (the user\'s requests, one per subject), '
    + 'as a new thread or under thread. Quote his words; never your own. A new thread lists your other open threads (merge it if one matter), '
    + 'then gets a short title with thread_update.',
  input: {
    text: z.string().min(1).max(THREAD_ANSWER_MAX).describe('The user\'s words, quoted'),
    thread: THREAD_ID.optional().describe('Put it under this thread'),
    separate_reason: z.string().max(400).optional().describe('Optional: why his words are none of your open threads'),
    at: z.string().optional().describe('When he said it (ISO); default now'),
    answers: z.boolean().optional().describe('With thread: you say they are his answer to the decision waiting there; it ends only if Walnut finds them in a message he wrote after it was asked. Without it, it keeps asking him'),
    task: TASK_ARG,
  },
  handler: async (args, call) => {
    const id = await ownTask(args, call)
    const body = await call('POST', `/tasks/${encodeURIComponent(id)}/threads`, {
      text: args.text, ...(args.answers ? { answers: true } : {}), ...(args.thread ? { thread: args.thread } : {}), ...(args.at ? { at: args.at } : {}),
      ...(typeof args.separate_reason === 'string' ? { separate_reason: args.separate_reason } : {}),
    }) as { thread: ThreadView; created: boolean; open_threads?: string[]; words?: string; kept_private?: string }
    // Filed on a thread kept private from this task (web/routes/thread-kept-gate.ts): its id and the one sentence.
    if (body.kept_private) return withOutcome(body, body.kept_private, 'No further action is required.')
    return withOutcome(body, body.created ? `Filed as a new thread ${body.thread.id}.${body.words ? ` ${body.words}` : ''}` : `Filed under ${body.thread.id} "${body.thread.title}".${body.words ? ` ${body.words}` : ''}`,
      body.created ? `Give it a short title with thread_update {"id":"${body.thread.id}","title":"..."}.` : 'No further action is required.')
  },
  answer: {
    // A new thread's receipt lists the other open threads (open_threads): the same room as thread_create's.
    kind: 'receipt', max: CONTENT_MAX_CHARS, whole: READ_WHOLE,
    shape: ({ result }) => threadWriteReceipt(result, {
      ...(typeof objOf(objOf(result).message).id === 'string' ? { message_id: objOf(objOf(result).message).id } : {}),
      ...(Array.isArray(objOf(result).open_threads) ? { open_threads: objOf(result).open_threads } : {}),
    }),
  },
  tags: { readonly: false, remote: 'allow' },
})

defineOp({
  name: 'thread_move',
  title: 'Move a Thread to another node',
  description: 'Moves one of your open Threads (the user\'s requests, one per subject) to another node\'s Threads (another VP, Main, or the node whose team a task is in), '
    + 'with everything on it: his messages, the answers, its state, watch and tasks; it reads "Moved here from" there, and it closes on yours as moved, pointing at it. '
    + THREADS_MOVE_RULE,
  input: {
    id: THREAD_ID.describe('The thread (th-...)'),
    to: z.string().min(1).describe('Where it goes: a node\'s task id, a task (one with Threads keeps it, else its team\'s node), a project name or the name the user gave a VP'),
    why: z.string().max(400).optional().describe('One line both nodes read: why it moves'),
    task: TASK_ARG,
  },
  handler: async (args, call) => {
    const id = await ownTask(args, call)
    const body = await call('POST', `/tasks/${encodeURIComponent(id)}/threads/${encodeURIComponent(String(args.id))}/move`, {
      to: args.to, ...(args.why ? { why: args.why } : {}),
    }) as { thread: ThreadView; moved_to: { task: string; title: string } }
    return withOutcome(body, `Thread ${body.thread.id} "${body.thread.title}" moved to ${body.moved_to.title} (${body.moved_to.task}); it is closed on the Threads it left.`,
      `${body.moved_to.title} keeps it now and was told; you no longer follow it.`)
  },
  answer: { kind: 'receipt', shape: ({ result }) => threadWriteReceipt(result, { ...(objOf(result).moved_to ? { moved_to: objOf(result).moved_to } : {}) }) },
  tags: { readonly: false, remote: 'allow' },
})
