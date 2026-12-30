/**
 * Human-inbox ops — how an agent writes to the ONE human who reads its letters.
 *
 * The default is NOT to send (2026-10-05, the user: "only the most important
 * information"; notifications go to the inbox only when the user asked).
 *
 * Send a letter, reply in an existing letter's thread; and read the inbox the way
 * the user does (list, one letter by id, read / pin / archive), since whatever a
 * person can do in Walnut an agent can do too (2026-10-27: Main could not read a
 * letter it wanted to pass on). The envelope (which session, task, project, host)
 * is stamped server-side from the caller's session id, so the descriptions below
 * spend their words on the thing the model actually has to get right: writing a
 * letter worth reading. A task may answer a letter in the user's place, recorded as
 * its answer; a plugin's letter (an approval of a step outside Walnut) refuses it.
 *
 * WHERE THE REFUSALS LIVE. Nothing here validates: this module only DECLARES the
 * op, and `bind` is executed by src/ops/executor.ts as an HTTP call from the
 * CALLER's own process, so a check in this file would run inside the session's CLI
 * and be advisory. Every rule is enforced where the op is SERVED:
 * `sendLetterAsCallerOnce` (core/human-inbox/letter-ops.ts) and the store behind it,
 * which is the one path both the HTTP route and the cloud replica's relay share.
 * That is also where the per-run letter budget lives
 * (core/human-inbox/triage-quota.ts); the refusal's text tells the model what to
 * do instead, and the clause below is what stops that refusal being a surprise.
 */

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { defineOp } from './registry.js'
import { inboxItemsSchema } from '../core/human-inbox/item-schema.js'
import { MESSAGE_TEXT_HINT } from '../core/team-charter.js'
import { USER_KINDS, USER_KIND_ABOUT_PARAM, USER_KIND_PARAM, USER_KIND_WHY_PARAM, USER_KIND_WORDS_PARAM } from '../core/org/user-kind.js'
import { awayAnswer, withOutcome } from './outcome.js'
import { PROOF_IN_PLACE_RULE } from '../core/org/thread-rules.js'
import { LIST_MAX } from '../lib/zod-rules.js'
import { fitPage, line, nextPageCall, objOf, pageBudget, pick, receiptBase } from './org-answer-shapes.js'
import { OwnRefusalError, badInput } from './own-refusal.js'
import { OUTSIDE_DATA_NOTE } from '../core/outside-content.js'
import { agentReadsFramed } from './outside-api-routes.js'
import { DEFERRED_READ_BYTES, compactEnvelope, envelope, readLetter, type LetterRow } from './letter-rows.js'
import { joinedInstruction, type JoinedLetter } from '../core/human-inbox/joined-letter.js'
import { ALSO_MAX, CREDENTIAL_KINDS } from '../core/human-inbox/credential-ask.js'

/** The sender's newest unanswered decision letter and the words naming them all, from the send's answer (duplicate-letter.ts). */
function openAskOf(body: unknown): { letterId: string; subject: string; sentAt: string; hint: string } | undefined {
  const o = (body as { openAsk?: unknown } | undefined)?.openAsk as Record<string, unknown> | undefined
  return o && typeof o.letterId === 'string' && typeof o.hint === 'string'
    ? { letterId: o.letterId, subject: String(o.subject ?? ''), sentAt: String(o.sentAt ?? ''), hint: o.hint }
    : undefined
}

/** The open letter a send joined instead of making one (core/human-inbox/joined-letter.ts). */
function joinedOf(body: unknown): JoinedLetter | undefined {
  const b = body as { outcome?: unknown; joined?: unknown } | undefined
  const j = b?.joined as Record<string, unknown> | undefined
  if (b?.outcome !== 'joined' || !j || typeof j.id !== 'string') return undefined
  return {
    id: j.id, why: 'same_sign_in', yours: j.yours === true, sentBy: String(j.sentBy ?? 'another sender'),
    ...(typeof j.sentByTaskId === 'string' ? { sentByTaskId: j.sentByTaskId } : {}), turnAdded: j.turnAdded === true,
    answerHere: j.answerHere === true,
    ...(typeof j.machine === 'string' ? { machine: j.machine } : {}),
  }
}

/** An update filed to a thread instead of a letter (core/human-inbox/letter-to-thread.ts). */
function filedOf(body: unknown): { threadId: string; title: string; created: boolean; state: string; clipped?: true; ignoredThread?: string } | undefined {
  const f = (body as { filedToThread?: unknown } | undefined)?.filedToThread as Record<string, unknown> | undefined
  return f && typeof f.threadId === 'string'
    ? {
      threadId: f.threadId, title: String(f.title ?? ''), created: f.created === true, state: String(f.state ?? ''),
      ...(f.clipped === true ? { clipped: true as const } : {}),
      ...(typeof f.ignoredThread === 'string' ? { ignoredThread: f.ignoredThread } : {}),
    }
    : undefined
}

const LETTER_TYPE = z.enum(['completion', 'action_required', 'review', 'info'])

const ACTION = z.object({
  id: z.string().min(1).describe('Stable id you receive back when the human picks this option'),
  label: z.string().min(1).describe('Button text, e.g. "Option A: cache the result"'),
  description: z.string().optional().describe('One line of trade-off shown under the button'),
  recommended: z.boolean().optional().describe('The one option you recommend: shown first; a bare yes from the user picks it'),
})

defineOp({
  name: 'human_inbox_send',
  title: 'Send the human a letter',
  description:
    'Send your user a letter they read in Walnut (web or phone) and can reply to. The inbox is only for '
    + 'what needs them, and every letter buzzes their phone: send one when you are blocked on their '
    + 'decision, when something must have their review, or when they asked for it (a digest or report they '
    + 'set up, "tell me when X"). Never for a notification they did not ask for: progress, a finished step, '
    + 'a parked task, an FYI. Your task and its session already show those. When unsure, do not send. '
    + 'An info letter is only for a report the user asked for, and says so with user_asked:true: without it it is refused '
    + '(409 info_not_inbox; put progress or an FYI in your task\'s thread or note instead). '
    + 'A task answering another task\'s request (Main, a lead) sends its result in its reply to that task, '
    + 'which tells the user, never also as a letter. '
    + 'One place per update: any task that keeps Threads (Main, a VP, a task with Threads on) puts a result, answer or update about one of the user\'s '
    + 'Threads in that thread only (its card line, or thread_update), whether he is in the chat or away, never also a letter; a decision on it is its needs line; the inbox is for what has no thread. '
    + 'From a task that keeps Threads, Walnut files an info or completion letter as an update of its thread (the one `thread` names, else the open one titled with that very subject, else a new one), with no letter and no buzz, unless user_asked or pin. '
    + 'A letter from or about a snoozed task (start date still to come) is refused (409 task_snoozed) unless '
    + 'snooze_reason says why it cannot wait for that date. '
    + 'One letter per question: the same subject again within 10 minutes is refused (409 duplicate_letter, '
    + 'the first letter named; reply in its thread instead, or pass resend_reason), and a decision letter '
    + 'sent while others of yours are unanswered comes back with openAsk naming them: settle one the new letter repeats. '
    + 'The user sees one decision once: leave one that another task already asks to that task. An action_required letter is refused '
    + '(409 same_ask, that task named) when your own status already asks the user, or another team asks him about the same ticket. '
    + 'An action_required letter is for a decision that is the user\'s own, and says which kind with user_kind and '
    + 'user_kind_why (409 user_kind without them); undoing what an agent broke and choosing between reasonable options are never the user\'s. '
    + 'One phone screen; link long artifacts by path instead of pasting them. '
    + 'A letter never holds the only copy of a result\'s proof: ' + PROOF_IN_PLACE_RULE + ' '
    + 'Body: markdown (usual) or self-contained html with inline styles, exactly one. '
    + 'type=action_required (you need a decision) REQUIRES `actions`, at least one: the human taps one and '
    + 'that choice comes back into this session; without them the letter is a dead end and is refused. '
    + 'One he only reads is review (info only for a report he asked for). A few agents have a per-run letter budget (Inbox Triage: one summary plus three '
    + 'action_required); going over it is refused with the next move spelled out. Never write who you are; the '
    + 'sender (session, task, host) is stamped for you. Returns the letter id, which you need to reply.',
  // The words of a design review, asked for until 2026-12-23: read by nothing now.
  retiredInput: ['design_review'],
  input: {
    subject: z.string().min(1).describe('One line the human reads first, like an email subject'),
    type: LETTER_TYPE.describe(
      'completion | action_required | review | info. action_required also requires `actions`; info requires user_asked:true'),
    markdown: z.string().optional().describe(`Letter body as markdown (exactly one of markdown | html). ${MESSAGE_TEXT_HINT}`),
    html: z.string().optional().describe(
      'Letter body as self-contained HTML, no scripts (inline styles only). The one body that may '
      + 'carry inline media as data: URIs — a chart image, an audio digest as '
      + '<audio controls src="data:audio/mpeg;base64,...">, or a clip as '
      + '<video controls src="data:video/mp4;base64,...">. Up to 100MB (hours of audio, or a '
      + 'screen recording); remote URLs are blocked. A payload this big cannot ride argv — write '
      + 'the whole JSON to a file and pass it as '
      + '`walnut tools call human_inbox_send @/path/payload.json` (the file is transferred in '
      + 'batches for you, so size is not your problem).'),
    text: z.string().optional().describe('Short plain-text preview for the envelope row and the phone push'),
    actions: z.array(ACTION).min(1).max(LIST_MAX).optional().describe(
      'The options rendered as buttons. REQUIRED (at least one) when type=action_required, and '
      + 'rejected on any other type: a decision letter with no options is one the human cannot answer'),
    items: inboxItemsSchema.optional().describe('Independent email items. Supply exact account/message and safe display data for every email in a summary, with a mark_read action where it applies. Walnut adds Talk to CEO and New task to every item itself; task intents are dropped, and no tool, args, label or target on op actions. These do not answer the whole letter.'),
    task_refs: z.array(z.string()).max(LIST_MAX).optional().describe('Task ids this letter is about; rendered as clickable pills'),
    pin: z.boolean().optional().describe('Pin it to the top of the inbox (digests, standing reports)'),
    credential_ask: z.object({
      host: z.string().min(1).max(200).describe('The machine holding the credential and where renewal must run, not the login target. Use __local__ for this computer.'),
      kind: z.enum(['ssh-certificate', 'login-cookie', 'login']),
      expiresAt: z.number().finite().positive().optional().describe('Credential expiry as epoch milliseconds, when known'),
      stops: z.string().max(120).optional().describe('What stops when it runs out, as a noun phrase in the user\'s language ("the nightly backups"): the sign-in card says it first, with the time from expiresAt, and so does a letter Walnut wrote; say it in your own body too. Send the ask again to change it ("" removes it): no new turn.'),
      run: z.string().max(160).optional().describe('The renewal command to run on host: the letter and the card show it as the step.'),
      also: z.array(z.object({
        host: z.string().min(1).max(200),
        kind: z.enum(['ssh-certificate', 'login-cookie', 'login']),
        expiresAt: z.number().finite().positive().optional(),
        stops: z.string().max(120).optional(),
        run: z.string().max(160).optional(),
      })).max(ALSO_MAX).optional().describe('Another credential of the same machine, or other machines this same letter asks the user to renew in the same sign-in round, each with the step for it in the body; Walnut sends no separate letter for them while this one is open.'),
    }).optional().describe('For a credential renewal letter: identify its machine and kind, and state where to run the exact renewal command in the body. Same credential requests from any task or from Walnut itself reuse the open letter about that machine.'),
    user_asked: z.boolean().optional().describe(
      'The user themself asked this task for this letter or report. Required on every info letter. Only then does a letter of Main or a lead about one of its open threads go out '
      + '(only when he asked in his own words for it as a letter, not just for the result). It also keeps an info or completion letter '
      + 'of a task that keeps Threads out of that task\'s Threads (a digest he set up, "tell me when X")'),
    thread: z.string().regex(/^th-[a-f0-9]{6,32}$/).optional().describe(
      'From a task that keeps Threads, with info or completion: the open thread (th-...) this update belongs to'),
    snooze_reason: z.string().optional().describe(
      'Required when this task, or one in task_refs, is snoozed (its start date is still to come): one line '
      + 'the user reads saying why this cannot wait for that date. It leads the letter'),
    user_kind: z.enum(USER_KINDS).optional().describe(USER_KIND_PARAM),
    user_kind_why: z.string().max(300).optional().describe(USER_KIND_WHY_PARAM),
    user_kind_words: z.string().max(500).optional().describe(USER_KIND_WORDS_PARAM),
    user_kind_about: z.string().max(200).optional().describe(USER_KIND_ABOUT_PARAM),
    resend_reason: z.string().optional().describe(
      'Only to send again a letter with the same subject as one you sent in the last 10 minutes: one line '
      + 'saying why it must be a new letter. Never stored'),
    same_ask_reason: z.string().optional().describe(
      'Only after a 409 same_ask, when this really is a different decision from the one that task (or your own status) asks: one line '
      + '(10+ characters) saying why. Never stored'),
  },
  bind: { method: 'POST', path: '/human-inbox' },
  mapResult: ({ body }) => {
    // Saved on this host while the server is away (a host's follower): its own words.
    const away = awayAnswer(body)
    if (away) return away
    const notice = (body as { outcome?: unknown; notice?: unknown; message?: unknown } | undefined)
    // A caller with no session sent an info letter nobody asked for (core/human-inbox/info-letter-rule.ts).
    if (notice?.outcome === 'notice') return { outcome: 'notice', notice: notice.notice, instruction: String(notice.message ?? '') }
    const filed = filedOf(body)
    if (filed) {
      return {
        threadId: filed.threadId,
        filedToThread: filed,
        instruction:
          `Filed as an update of your thread ${filed.threadId} "${filed.title}"${filed.created ? ' (opened for it)' : ''}, not a letter: `
          + 'routine progress goes to threads, a letter only for what needs him right away (a decision, a review, or a letter he asked for: user_asked). '
          + (filed.ignoredThread ? `${filed.ignoredThread} is not one of your open threads, so it went by its subject. ` : '')
          + (filed.clipped ? 'It was longer than a thread summary holds and was cut: keep updates short, link the rest by path. ' : '')
          + (filed.created ? 'When it is about a thread you had open already, name that one (`thread`) next time: Walnut does not guess it. ' : '')
          + 'Keep that thread current with thread_update.',
      }
    }
    // No new letter: the ask joined an open one, maybe another sender's (core/human-inbox/joined-letter.ts).
    // Another's id is never handed back as `letterId`, the field a caller reads as its own letter.
    const joined = joinedOf(body)
    if (joined) {
      return {
        ...(joined.yours ? { letterId: joined.id } : {}),
        joinedLetter: joined,
        instruction: joinedInstruction(joined),
      }
    }
    const added = (body as { addedToThread?: unknown } | undefined)?.addedToThread === true
    const openAsk = openAskOf(body)
    return {
      letterId: (body as { id?: unknown } | undefined)?.id,
      ...(added ? { addedToThread: true } : {}),
      ...(openAsk ? { openAsk } : {}),
      instruction:
        (openAsk ? `${openAsk.hint} ` : '')
        + (added
          ? 'The user is away from your chat, so this update joined your letter of this absence (one thread, one buzz). '
          : 'The letter is in the human\'s inbox. ')
        + 'If they answer, their reply arrives as a message in '
        + 'this session; continue the thread with human_inbox_reply and that letterId.',
    }
  },
  tags: { readonly: false, remote: 'allow' },
})

defineOp({
  name: 'human_inbox_reply',
  title: 'Reply in a letter thread',
  description:
    'Append your answer to a letter you already sent, once the human has replied or clicked an '
    + 'option. Same standard as the letter itself: answer the question first, keep it to a few '
    + 'sentences, link anything long. This flips the letter back to unread and notifies them, so '
    + 'reply here rather than only in the session, otherwise your answer never leaves this host. '
    + 'Post each reply once: the same text as your latest reply there, within 10 minutes, is refused (409 duplicate_reply).',
  input: {
    letter: z.string().min(1).describe('Letter id from human_inbox_send (lt-...)'),
    text: z.string().min(1).describe('Your reply as plain text (always required: it is the thread line)'),
    markdown: z.string().optional().describe('Optional richer body rendered under the reply'),
    html: z.string().optional().describe('Optional self-contained HTML body, no scripts'),
    items: inboxItemsSchema.optional().describe('New independent email items for this reply only. Item and action ids must be unique across the whole letter and thread.'),
  },
  bind: { method: 'POST', path: '/human-inbox/:letter/reply' },
  answer: {
    kind: 'receipt', whole: 'human_inbox_get {"id":"<id>"}',
    shape: ({ result, args }) => {
      // Only the letter the reply landed in is summed up; any other answer (held for the leader) passes as it is.
      if (!objOf(result).letter) return result
      const l = objOf(objOf(result).letter)
      const turns = Array.isArray(l.thread) ? l.thread.length : undefined
      // The server's own outcome and next, when it gives them, are what happened: kept.
      return {
        outcome: `Replied in ${String(l.id ?? args.letter)}${turns !== undefined ? ` (turn ${turns})` : ''}; it is unread for the user again.`,
        next: 'His answer arrives as a message in this session.',
        ...receiptBase(result),
        letter: { ...pick(l, ['id', 'subject', 'read']), ...(turns !== undefined ? { turns } : {}) },
      }
    },
  },
  tags: { readonly: false, remote: 'allow' },
})

// ─── Reading the inbox, as the user does ─────────────────────────────────────

/** Rows of human_inbox_list an agent reads when the call names no limit. */
const INBOX_LIST_PAGE = 20

defineOp({
  name: 'human_inbox_list',
  title: 'List the letters in the user\'s inbox',
  description:
    'The letters in your user\'s inbox, newest first, as the inbox lists them (subject, type, sender, '
    + 'read, pinned, answered; no documents), one line each, 20 at a time (offset for the next). `task_id` keeps the letters that task sent or that name it. '
    + 'A letter whose words came from outside (a plugin\'s, the mail router\'s, a mail summary) has them under `outside`, framed as data. '
    + 'Read one with human_inbox_get.',
  input: {
    task_id: z.string().optional().describe('Only letters this task sent, or that name it in their task pills'),
    archived: z.boolean().optional().describe('The archive instead of the inbox'),
    unread: z.boolean().optional().describe('Only letters the user has not read'),
    limit: z.number().int().min(1).max(200).optional().describe('At most this many (default 30; 20 to an agent)'),
    offset: z.number().int().min(0).optional().describe('Skip this many, newest first (the next page)'),
  },
  handler: async ({ task_id, archived, unread, limit, offset }, call, caller) => {
    const body = await call('GET', `/human-inbox${archived ? '?archived=1' : ''}`) as { letters?: LetterRow[]; unreadCount?: number }
    const all = Array.isArray(body?.letters) ? body.letters : []
    const task = typeof task_id === 'string' ? task_id.trim() : ''
    const kept = all
      .filter((l) => !task || l.sender?.taskId === task || (l.taskRefs ?? []).includes(task))
      .filter((l) => !unread || !l.read)
    const from = typeof offset === 'number' ? offset : 0
    const letters = kept.slice(from, from + (typeof limit === 'number' ? limit : 30)).map((l) => envelope(l, agentReadsFramed(caller)))
    return withOutcome(
      { letters, total: kept.length, unreadCount: body?.unreadCount ?? 0, ...(from ? { offset: from } : {}) },
      letters.length ? `${kept.length} letter${kept.length === 1 ? '' : 's'}${kept.length > letters.length ? `, ${from ? `${from + 1}-${from + letters.length}` : `the newest ${letters.length}`} shown` : ''}.` : 'No letters match.',
      'Read one with human_inbox_get; mark it with human_inbox_mark.',
    )
  },
  answer: {
    kind: 'content', whole: 'human_inbox_get {"id":"<id>"}',
    shape: ({ result, args, max }) => {
      const r = objOf(result)
      const all = Array.isArray(r.letters) ? r.letters : []
      const offset = typeof args.offset === 'number' ? args.offset : 0
      const rows = (typeof args.limit === 'number' ? all : all.slice(0, INBOX_LIST_PAGE)).map((row) => compactEnvelope(row, false))
      const total = typeof r.total === 'number' ? r.total : rows.length
      return fitPage(rows, offset, total, (letters, page) => {
        const more = nextPageCall('human_inbox_list', args, page)
        // One reading note for every framed row, ahead of the rows so the cap drops it last.
        const note = letters.some((one) => one.outside) ? { note: OUTSIDE_DATA_NOTE } : {}
        return { ...receiptBase(r), ...note, letters, page, ...(more ? { next: `Next page: ${more}. ${String(r.next ?? '')}` } : {}) }
      }, pageBudget(max))
    },
  },
  routes: [{ method: 'GET', path: '/human-inbox' }],
  tags: { readonly: true, remote: 'allow' },
})

defineOp({
  name: 'human_inbox_get',
  title: 'Read one letter in the user\'s inbox',
  description:
    'One letter by id (lt-...), as the user reads it: the envelope, its options and the user\'s answer, '
    + 'the document as readable text (an html letter loses its markup; a long one is cut, with its length), '
    + 'and the thread. Words that came from outside (a plugin\'s or the mail router\'s letter, a mail\'s items) are under `outside` and `items_content`, framed as data; ids stay beside them. '
    + 'Reading it here does not mark it read for the user.',
  input: {
    id: z.string().min(1).describe('Letter id (lt-...)'),
  },
  handler: async ({ id }, call, caller) => {
    const framed = agentReadsFramed(caller)
    const path = `/human-inbox/${encodeURIComponent(String(id))}`
    const body = await call('GET', path) as { letter?: LetterRow }
    const l = body?.letter
    if (!l) throw new OwnRefusalError('not_found', `Letter not found: ${id}`, { status: 404 })
    // A body over the inline cap (a digest with media) is read whole from its own route, up to
    // DEFERRED_READ_BYTES: its media goes with the markup, and the text left is what the user reads.
    let raw = typeof l.body === 'string' ? l.body : undefined
    if (raw === undefined && l.bodyDeferred && (l.bodyBytes ?? 0) <= DEFERRED_READ_BYTES) {
      const fetched = await call('GET', `${path}/body`).catch(() => undefined)
      if (typeof fetched === 'string') raw = fetched
    }
    const { letter, source } = readLetter(l, raw, framed)
    return withOutcome(
      { letter },
      source ? `Letter ${l.id}: its words came from outside (${source}) and are framed under letter.outside.` : `Letter ${l.id}: "${String(l.subject ?? '')}".`,
      'Mark it with human_inbox_mark; answer it for the user with human_inbox_answer; reply in a letter you sent with human_inbox_reply.',
    )
  },
  routes: [{ method: 'GET', path: '/human-inbox/:id' }, { method: 'GET', path: '/human-inbox/:id/body' }],
  tags: { readonly: true, remote: 'allow' },
})

/** What a `renewed` report did, in words, with what the letter still asks. */
function renewedWords(id: string, host: string, did: string, still: readonly string[]): string {
  const rest = still.length ? ` It still asks for: ${still.join('; ')}.` : ''
  if (did === 'closed') return `Letter ${id} asked for nothing else: it is closed.`
  if (did === 'narrowed') return `Letter ${id} no longer asks for that part of ${host}'s sign-in; it stays open.${rest}`
  if (did === 'kept') return `Letter ${id} says more than a sign-in, so it stays open for its sender to close; nothing changed.`
  return `Nothing changed in letter ${id}: it is closed already, does not ask for ${host}'s sign-in, or names an expiry still ahead (then pass valid_until, the new expiry).${rest}`
}

defineOp({
  name: 'human_inbox_mark',
  title: 'Mark a letter read, pinned or archived',
  description:
    'Sets a letter\'s read, pinned or archived flag, as the user does in the inbox (any of the three, '
    + 'true or false). Archive only what the user no longer needs to see: a letter you sent that is '
    + 'settled, or one the user asked you to clear; an unread decision letter stays for the user. '
    + '`settled` closes a decision letter nobody needs to answer any more (the thing it asked was done '
    + 'outside Walnut, the blocker cleared, the question is moot): it leaves the inbox with your one-line '
    + 'reason, which the user reads. Settle your own decision letter the moment its ask is moot. '
    + '`renewed` says the sign-in a letter asks for was renewed on one machine (check it first), whoever '
    + 'sent the letter: that part leaves it, and a letter only about signing in closes itself once nothing is left. '
    + '`redact_credentials` takes a credential out of a letter written before sending refused them: '
    + 'each line the sync\'s secret scan flags is replaced, so the file syncs again.',
  input: {
    id: z.string().min(1).describe('Letter id (lt-...)'),
    read: z.boolean().optional().describe('Read (true) or unread (false)'),
    pinned: z.boolean().optional().describe('Pinned to the top (true) or not (false)'),
    archived: z.boolean().optional().describe('Archived (true) or back in the inbox (false)'),
    settled: z.string().min(3).max(200).optional().describe(
      'Settle an unanswered decision letter: one line saying why nobody needs to answer it now (e.g. "The agreement was accepted; build 140 uploaded")'),
    renewed: z.object({
      host: z.string().min(1).max(200).describe('The machine whose sign-in was renewed, by its key or name in Settings ("__local__" = the machine Walnut\'s own server runs on)'),
      kinds: z.array(z.enum(CREDENTIAL_KINDS)).min(1).max(CREDENTIAL_KINDS.length).optional().describe('Only these parts of its sign-in; left out: all of it'),
      valid_until: z.union([z.string().min(1).max(40), z.number().positive()]).optional().describe('When the renewed credential runs out (ISO time or epoch ms); needed while the expiry the letter names is still ahead'),
    }).optional().describe('A machine of a sign-in letter whose sign-in you checked was renewed'),
    redact_credentials: z.boolean().optional().describe(
      'Take out each line that holds a credential (the sync\'s secret scan), in the body and the thread; the letter stays otherwise as it is'),
  },
  handler: async ({ id, read, pinned, archived, settled, renewed, redact_credentials }, call, caller) => {
    const framed = agentReadsFramed(caller)
    const sets = ([['read', read], ['pin', pinned], ['archive', archived]] as const).filter(([, v]) => typeof v === 'boolean')
    const reason = typeof settled === 'string' ? settled.trim() : ''
    if (!sets.length && !reason && !renewed && redact_credentials !== true) throw badInput('Name at least one of read, pinned, archived, settled, renewed, redact_credentials.')
    let letter: unknown
    let redacted: number | undefined
    let part: string | undefined
    let stillAsks: string[] = []
    if (redact_credentials === true) {
      const body = await call('POST', `/human-inbox/${encodeURIComponent(String(id))}/redact-credentials`, {}) as { letter?: LetterRow; lines?: number }
      letter = body?.letter ? envelope(body.letter, framed) : letter
      redacted = typeof body?.lines === 'number' ? body.lines : 0
    }
    if (renewed) {
      const body = await call('POST', `/human-inbox/${encodeURIComponent(String(id))}/settle`, { renewed }) as { letter?: LetterRow; renewed?: string; still_asks?: string[] }
      letter = body?.letter ? envelope(body.letter, framed) : letter
      part = String(body?.renewed)
      stillAsks = body?.still_asks ?? []
    }
    if (reason) {
      const body = await call('POST', `/human-inbox/${encodeURIComponent(String(id))}/settle`, { reason }) as { letter?: LetterRow }
      letter = body?.letter ? envelope(body.letter, framed) : letter
    }
    for (const [what, v] of sets) {
      const key = what === 'read' ? 'read' : what === 'pin' ? 'pinned' : 'archived'
      const body = await call('POST', `/human-inbox/${encodeURIComponent(String(id))}/${what}`, { [key]: v }) as { letter?: LetterRow }
      letter = body?.letter ? envelope(body.letter, framed) : letter
    }
    return withOutcome(
      { letter, ...(redacted !== undefined ? { redactedLines: redacted } : {}), ...(part ? { renewed: part, still_asks: stillAsks } : {}) },
      part ? renewedWords(String(id), String((renewed as { host?: unknown }).host), part, stillAsks) : redacted === undefined ? `Letter ${id} updated.` : redacted > 0 ? `Letter ${id}: ${redacted} line(s) with a credential taken out.` : `Letter ${id} holds no credential; nothing changed.`,
      'human_inbox_list shows the inbox as the user sees it.')
  },
  answer: { kind: 'receipt', shape: ({ result }) => ({ ...receiptBase(result), ...(objOf(result).renewed ? { renewed: objOf(result).renewed, still_asks: objOf(result).still_asks } : {}), ...(objOf(result).letter ? { letter: compactEnvelope(objOf(result).letter) } : {}) }) },
  routes: [
    { method: 'POST', path: '/human-inbox/:id/redact-credentials' },
    { method: 'POST', path: '/human-inbox/:id/read' },
    { method: 'POST', path: '/human-inbox/:id/pin' },
    { method: 'POST', path: '/human-inbox/:id/archive' },
    { method: 'POST', path: '/human-inbox/:id/settle' },
  ],
  tags: { readonly: false, remote: 'allow' },
})

defineOp({
  name: 'human_inbox_answer',
  title: 'Answer a letter in the user\'s place',
  description:
    'Answers a letter in your user\'s inbox for them, as they would there: pick one of its options '
    + '(`action_id`, with an optional `note`) or write a reply (`text`). Only when your user asked you to, '
    + 'or the answer is plainly theirs already (they said it to you), and always with `user_words`: exactly what '
    + 'they said, quoted in their language, naming the option or the step you answer with. The letter, its sender '
    + 'and the inbox record that your task answered on those words, not the user, and the letter stays unread for '
    + 'them. An answer that approves a step that is hard to undo or leaves Walnut (rewriting git history, '
    + 'unpublishing a release, deleting, publishing or sending outward, spending, credentials or permissions) is '
    + 'refused (human-approval-required) unless `user_words` ask for that step by name; naming the option ("all as '
    + 'recommended", "yes", "A") is not enough, and one vague line such as "clear everything" approves none of them: '
    + 'ask the user about that step by name. A '
    + 'plugin\'s letter (an approval of a step outside Walnut, such as a mail send) is the user\'s alone: refused '
    + 'too; tell the user what you would answer.',
  input: {
    id: z.string().min(1).describe('Letter id (lt-...)'),
    action_id: z.string().optional().describe('The option to pick (its id, from human_inbox_get actions)'),
    note: z.string().optional().describe('With action_id: a note beside the choice'),
    text: z.string().optional().describe('Without action_id: a reply in the thread, in the user\'s place'),
    user_words: z.string().optional().describe(
      'REQUIRED: the user\'s own words this answer rests on, quoted exactly (their language), naming each step that is hard to undo or leaves Walnut'),
  },
  handler: async ({ id, action_id, note, text, user_words }, call, caller) => {
    const path = `/human-inbox/${encodeURIComponent(String(id))}`
    const pick = typeof action_id === 'string' ? action_id.trim() : ''
    const words = typeof text === 'string' ? text.trim() : ''
    if (!pick && !words) throw badInput('Name action_id (an option) or text (a reply).')
    // Checked where the op is served (core/human-inbox/answer-approval.ts); passed through as given.
    const quoted = typeof user_words === 'string' ? { userWords: user_words } : {}
    const out = pick
      ? await call('POST', `${path}/answer`, { actionId: pick, ...(typeof note === 'string' && note.trim() ? { freeText: note.trim() } : {}), ...quoted })
      // The same words to the same letter are the same reply: a retry is never a second turn.
      : await call('POST', `${path}/human-reply`, { text: words, clientId: `op-${createHash('sha256').update(`${id}\n${words}`).digest('hex').slice(0, 32)}`, ...quoted })
    const r = out as { letter?: LetterRow; delivery?: { status?: string; reason?: string } }
    const status = r?.delivery?.status
    return withOutcome(
      { ...(r?.letter ? { letter: envelope(r.letter, agentReadsFramed(caller)) } : {}), ...(r?.delivery ? { delivery: r.delivery } : {}) },
      `Letter ${id} answered for the user${status ? `; to its sender: ${status}${r.delivery?.reason ? ` (${r.delivery.reason})` : ''}` : ''}.`,
      'Tell the user what you answered when they asked you to.',
    )
  },
  answer: {
    kind: 'receipt',
    shape: ({ result }) => {
      const r = objOf(result)
      return { ...receiptBase(r), ...(r.letter ? { letter: compactEnvelope(r.letter) } : {}), ...(r.delivery ? { delivery: pick(r.delivery, ['status', 'reason']) } : {}) }
    },
  },
  routes: [
    { method: 'POST', path: '/human-inbox/:id/answer' },
    { method: 'POST', path: '/human-inbox/:id/human-reply' },
  ],
  tags: { readonly: false, remote: 'allow' },
})
