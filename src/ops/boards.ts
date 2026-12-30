/**
 * Board ops: the standing surface a leader keeps for the user (skill walnut-board).
 *
 * A board belongs to a task. Its html is written by that task's session or any
 * task in its tree; Walnut keeps the chat threads (a human's questions typed on
 * the Board tab, a session's answers), the user's notes, the board's projects
 * (one area of this board each, NOT a Walnut project) and their status, the
 * user's read ticks and answers to choices, and reminders beside it. The web UI
 * renders the html with live `<walnut-task>` chips. Routes: src/web/routes/board-v1.ts.
 *
 * A team shares ONE board: `task` defaults to the board owner of the calling
 * session's own task (GET /me, then GET /tasks/<it>/board/owner: the task itself
 * when it has a board, else the nearest ancestor with one, else the root of the
 * tree), so a worker updates its leader's board without naming the leader.
 * Naming `task` writes any other board: every session may write every board,
 * and Walnut records the writer. What the user does on the page (tick a point,
 * answer a choice, mark a section seen, add a lane task, answer a card
 * suggestion, delete a board) an agent does through the `api` op on the same
 * routes (board-v1.ts, board-kanban-v1.ts); the Board shows who did it.
 */
import { z } from 'zod';
import type { OpCall } from './core.js';
import { defineOp } from './registry.js';
import { withOutcome } from './outcome.js';
import { OwnRefusalError, SHORTENED_TEXT_CODE, badInput } from './own-refusal.js';
import { MESSAGE_TEXT_HINT } from '../core/team-charter.js';
import { BOARD_GET_BUDGET, BOARD_PART_NAMES, boardBudget, boardGetAnswer, boardWriteReceipt, defaultView, selectParts, type BoardPart } from './board-get-view.js';
import { objOf, pick, receiptBase } from './org-answer-shapes.js';
import { holdsPageMark } from './doc-page.js';
import { LIST_MAX } from '../lib/zod-rules.js'

interface CallerMe {
  kind?: string
  task?: { id?: string; title?: string }
}

interface BoardOwnerBody {
  task_id?: string
  self?: boolean
}

interface BoardBody {
  board?: { html?: string; version?: number; updated_at?: string; updated_by?: string } | null
  threads?: Record<string, Array<{ author?: string; ts?: string }>>
  marks?: Record<string, { state?: string; note?: string }>
  projects?: Record<string, { title?: string; status?: string; tasks?: string[]; status_by?: string }>
  checks?: Record<string, { hash?: string; read?: boolean; changed?: boolean }>
  choices?: Record<string, { option?: string; label?: string; text?: string }>
  reminders?: Record<string, { at?: string; fired_at?: string }>
  refs?: Array<{ id: string; title?: string; phase?: string }>
  cards?: Record<string, { summary?: string; lane_suggested?: unknown }>
  team?: Array<{ id: string; phase?: string }>
}

/**
 * "cards: 14 open, 6 with no summary from you, 2 suggestions the user has not
 * answered" (G19); '' from a server that sends no kanban fields.
 */
export function cardsLine(b: BoardBody): string {
  if (!Array.isArray(b.team)) return '';
  const cards = b.cards ?? {};
  const open = (b.team ?? []).filter((t) => t.phase !== 'COMPLETE');
  const bare = open.filter((t) => !cards[t.id]?.summary).length;
  const team = new Set((b.team ?? []).map((t) => t.id));
  const suggested = Object.entries(cards).filter(([id, c]) => team.has(id) && c.lane_suggested).length;
  return `cards: ${open.length} open, ${bare} with no summary from you, ${plural(suggested, 'suggestion')} the user has not answered`;
}

export const TASK_ARG = z.string().min(1).optional().describe(
  'Task whose board this is; defaults to your team\'s shared board (yours, else your nearest leader\'s that has one).');

export interface BoardTarget {
  taskId: string
  /** The board belongs to a leader above the caller, not to the caller's own task. */
  shared: boolean
}

export async function resolveBoardTask(args: Record<string, unknown>, call: OpCall): Promise<BoardTarget> {
  const raw = args.task ?? args.task_id;
  const given = typeof raw === 'string' ? raw.trim() : '';
  if (given) return { taskId: given, shared: false };
  // Only an answer that names no task means the caller has none; a server that did not answer is not the caller's slip.
  const me = await call('GET', '/me').then((b) => b as CallerMe, (err: unknown) => {
    const status = (err as { status?: unknown }).status;
    if (typeof status === 'number' && status < 500) return undefined;
    throw err;
  });
  const id = me?.task?.id;
  if (!id) throw badInput('No task of your own to find a board on: pass task (the leader\'s id).');
  const owner = await call('GET', boardPath(id, '/owner')).then((b) => b as BoardOwnerBody, () => undefined);
  const ownerId = typeof owner?.task_id === 'string' && owner.task_id ? owner.task_id : id;
  return { taskId: ownerId, shared: ownerId !== id };
}

export function boardPath(taskId: string, tail = ''): string {
  return `/tasks/${encodeURIComponent(taskId)}/board${tail}`;
}

const SHARED = ' (your leader\'s, shared with your team)';
/** "lead01" or "lead01 (your leader's, shared with your team)" */
const boardOf = (t: BoardTarget) => `${t.taskId}${t.shared ? SHARED : ''}`;
/** "lead01's board" or "lead01's board (your leader's, shared with your team)" */
export const boardOfPossessive = (t: BoardTarget) => `${t.taskId}'s board${t.shared ? SHARED : ''}`;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "version 3, 2 threads (4 messages from the user), 1 mark" */
function boardSummary(b: BoardBody): string {
  const threads = Object.entries(b.threads ?? {});
  const fromUser = threads.reduce((n, [, msgs]) => n + msgs.filter((m) => m.author === 'user').length, 0);
  const marks = Object.keys(b.marks ?? {}).length;
  const parts = [
    `version ${b.board?.version ?? 0}`,
    `${threads.length} thread${threads.length === 1 ? '' : 's'}${fromUser ? ` (${fromUser} message${fromUser === 1 ? '' : 's'} from the user)` : ''}`,
    `${marks} mark${marks === 1 ? '' : 's'}`,
  ];
  return parts.join(', ');
}

const STATUS_ORDER = ['decide', 'wip', 'wait', 'done'];
const LIST_CAP = 8;

function capped(items: string[]): string {
  return items.length > LIST_CAP ? `${items.slice(0, LIST_CAP).join('; ')}; and ${items.length - LIST_CAP} more` : items.join('; ');
}

function dueReminders(b: BoardBody, nowMs: number): string[] {
  return Object.entries(b.reminders ?? {})
    .filter(([, r]) => !!r.fired_at || (Date.parse(r.at ?? '') <= nowMs))
    .map(([id]) => id);
}

/** Enough of the user's own words on a choice to know it has them; the whole text is under `choices`. */
const CHOICE_WORDS_SHOWN = 120;

/** `deploy-when "Run it now", in their words: "only after the backup…"`, or the words alone. */
function choiceLine(id: string, c: { option?: string; label?: string; text?: string }): string {
  const text = c.text?.replace(/\s+/g, ' ').trim() ?? '';
  const words = text ? `"${text.length > CHOICE_WORDS_SHOWN ? `${text.slice(0, CHOICE_WORDS_SHOWN)}…` : text}"` : '';
  if (!c.option) return `${id} in their own words: ${words}`;
  return `${id} "${c.label ?? c.option}"${words ? `, in their words: ${words}` : ''}`;
}

/**
 * The user's side of the board in a few sentences: projects by status, read
 * ticks, answered choices with their labels, reminders. Empty parts are left out.
 */
function itemsSummary(b: BoardBody, nowMs: number): string {
  const out: string[] = [];
  const projects = Object.values(b.projects ?? {});
  if (projects.length) {
    const counts = STATUS_ORDER.map((s) => [s, projects.filter((p) => p.status === s).length] as const).filter(([, n]) => n);
    const none = projects.filter((p) => !p.status || !STATUS_ORDER.includes(p.status)).length;
    const parts = [...counts.map(([s, n]) => `${n} ${s}`), ...(none ? [`${none} without a status`] : [])];
    const byUser = Object.entries(b.projects ?? {}).filter(([, p]) => p.status && p.status_by === 'human');
    const picked = byUser.length ? ` The user set ${capped(byUser.map(([id, p]) => `${id} to ${p.status}`))}.` : '';
    out.push(`${plural(projects.length, 'project')}: ${parts.join(', ')}.${picked}`);
  }
  const checks = Object.values(b.checks ?? {});
  if (checks.length) {
    const read = checks.filter((c) => c.read).length;
    const changed = checks.filter((c) => c.changed).length;
    out.push(`${read} of ${plural(checks.length, 'point')} read${changed ? `, ${changed} changed since read` : ''}.`);
  }
  const answered = Object.entries(b.choices ?? {});
  if (answered.length) {
    out.push(`${plural(answered.length, 'choice')} answered: ${capped(answered.map(([id, c]) => choiceLine(id, c)))}.`);
  }
  const reminders = Object.entries(b.reminders ?? {});
  if (reminders.length) {
    const due = dueReminders(b, nowMs);
    const pending = reminders.filter(([id]) => !due.includes(id))
      .map(([id, r]) => `${id} at ${r.at ?? '?'}`);
    const parts = [
      ...(due.length ? [`${due.length} due (${capped(due)})`] : []),
      ...(pending.length ? [`${pending.length} pending (${capped(pending)})`] : []),
    ];
    out.push(`Reminders: ${parts.join(', ')}.`);
  }
  return out.join(' ');
}

const NO_BOARD_NEXT = 'Make one: read the skill (walnut tools call skill_read \'{"dirName":"walnut-board"}\'), then board_set.';
const EDIT_NEXT = 'Keep it current with board_edit; answer the user\'s thread messages with board_post.';

const PARTS_ARG = z.array(z.enum(BOARD_PART_NAMES)).min(1).max(LIST_MAX).optional().describe(
  'Only these parts: html (the exact page and its version, read it before board_edit), threads, marks, projects, ' +
  'checks, choices, reminders, section_seen, tasks (the live state of each task the board names), lanes, cards, ' +
  'team, kanban_seen, kanban (the last four), all. Without it you get the whole board when it is small, else a summary');

/** The call, as the tool takes it (`walnut tools call board_get` takes the same JSON). */
const getCall = (args: Record<string, unknown>) => `board_get ${JSON.stringify(args)}`;

defineOp({
  name: 'board_get',
  title: 'Read a task\'s board',
  description:
    'Read your team\'s Board (or the one of the task you name): its html, the chat threads, the user\'s notes ' +
    '(`marks`), the board\'s projects and their status (status_by "human" is the user\'s pick), read ticks, ' +
    'answers to choices, reminders, the live state of each task the board names, and the kanban. A tick or an ' +
    'answer an agent made carries `by` / `by_name`; one with none is the user\'s. A big board answers a summary ' +
    `(counts and short lists, over ${BOARD_GET_BUDGET.toLocaleString('en-US')} characters of JSON); name \`parts\` ` +
    'for what you need, and read parts ["html"] before every board_edit. `thread` (and `since`) narrow the ' +
    'threads to one thread (and newer messages). No board yet means a leader has not made one: the walnut-board ' +
    'skill says how. Anything the user does on the page you may do too, with the api op on its route.',
  input: {
    task: TASK_ARG,
    parts: PARTS_ARG,
    thread: z.string().min(1).max(128).optional().describe('Only this thread\'s messages (a <walnut-thread id>)'),
    since: z.string().optional().describe('Only thread messages after this ISO time'),
    html_from: z.number().int().min(0).optional().describe('With parts ["html"]: the html from this character on (a page too long for one answer comes in parts; html_window names the next)'),
  },
  handler: async (args, call) => {
    const target = await resolveBoardTask(args, call);
    const body = await call('GET', boardPath(target.taskId)) as BoardBody;
    // A kanban write makes a board file with no page (html ''): its cards are kept, but there is nothing to edit yet.
    const hasFile = !!body.board && typeof body.board.html === 'string';
    const has = hasFile && body.board!.html!.trim() !== '';
    const nowMs = Date.now();
    const items = has ? itemsSummary(body, nowMs) : '';
    const due = has ? dueReminders(body, nowMs) : [];
    const cards = cardsLine(body);
    const full = { task_id: target.taskId, ...body } as Record<string, unknown>;
    const thread = typeof args.thread === 'string' && args.thread.trim() ? args.thread.trim() : undefined;
    const since = typeof args.since === 'string' && args.since.trim() ? args.since.trim() : undefined;
    if (since && Number.isNaN(Date.parse(since))) throw badInput(`since must be an ISO time (e.g. 2026-11-10T07:00:00Z), not "${since}".`);
    const picked = selectParts(full, args.parts as BoardPart[] | undefined, thread, since);
    const view = picked ? null : defaultView(full, due);
    const result = picked ?? view!.body;
    const base = has
      ? `Board of ${boardOf(target)}: ${boardSummary(body)}, ${body.board!.html!.length} chars of html, last written ${body.board!.updated_at ?? 'unknown'} by ${body.board!.updated_by ?? 'unknown'}.${items ? ` ${items}` : ''}${cards ? ` ${cards}.` : ''}`
      : hasFile
        ? `The board of ${boardOf(target)} has no page yet, only its kanban cards.${cards ? ` ${cards}.` : ''}`
        : `Task ${boardOf(target)} has no board yet.`;
    const dueLine = due.length ? `A reminder the user set is due on ${due.join(', ')}: raise it with the user now. ` : '';
    const task = { task: target.taskId };
    let outcome = base;
    let next = has ? `${dueLine}${EDIT_NEXT}` : NO_BOARD_NEXT;
    if (picked) {
      const names = (args.parts as string[] | undefined) ?? ['threads'];
      const shown = (picked.threads ?? {}) as Record<string, unknown[]>;
      const narrowed = !Object.hasOwn(picked, 'threads') ? ''
        : thread
        ? ` Thread "${thread}": ${Object.hasOwn(shown, thread) ? plural(shown[thread].length, 'message') : 'no such thread'}${since ? ` after ${since}` : ''}.`
        : since ? ` Thread messages after ${since}.` : '';
      const size = JSON.stringify(result).length;
      const big = size > BOARD_GET_BUDGET && !(names.length === 1 && names[0] === 'html')
        ? ` This answer is ${size.toLocaleString('en-US')} characters: ask for fewer parts, one thread, or since.` : '';
      outcome = `${base} Parts: ${names.join(', ')}.${narrowed}${big}`;
    } else if (view!.summarized) {
      outcome = `${base} The whole board is ${view!.fullChars.toLocaleString('en-US')} characters of JSON, over the ` +
        `${BOARD_GET_BUDGET.toLocaleString('en-US')} one read returns, so this is a summary: counts and short lists ` +
        'under `summary`, the size of each left-out part under `part_chars`.';
      next = `${has ? `For an edit, read the exact html first: ${getCall({ ...task, parts: ['html'] })}. ` : ''}` +
        `${body.threads && Object.keys(body.threads).length ? `One thread's messages: ${getCall({ ...task, parts: ['threads'], thread: '<id>' })}. ` : ''}` +
        `Any other part the same way (parts: ${BOARD_PART_NAMES.filter((p) => p !== 'refs').join(', ')}). ${next}`;
    }
    return withOutcome(result, outcome, next);
  },
  answer: { kind: 'content', shape: ({ result, args, max }) => boardGetAnswer(result, args, (full) => dueReminders(full as unknown as BoardBody, Date.now()), boardBudget(max)) },
  tags: { readonly: true, remote: 'allow' },
});

defineOp({
  name: 'board_set',
  title: 'Write a task\'s whole board',
  description:
    'Write the whole Board html of your team (or of the task you name): the first version, or a rebuild ' +
    'when the structure changes. For everything else use board_edit. The html may use <walnut-task id>, ' +
    '<walnut-thread id title>, <walnut-mark id>, <walnut-project id>, <walnut-check id>, ' +
    '<walnut-choice id options recommended title>, <walnut-strip>, <walnut-unread> and data-project="id" on a ' +
    'section; the walnut-board skill has the template. Any session may write any board; Walnut records who wrote it.',
  input: {
    task: TASK_ARG,
    html: z.string().min(1).describe('The complete html document'),
    version: z.number().int().optional().describe('The version you read; the write is refused if the board moved on'),
    same_ask_reason: z.string().optional().describe('Only for a new <walnut-choice> Walnut refused as already asked (409 same_ask): one line saying why it is a different decision'),
  },
  handler: async (args, call) => {
    // A board_get window ends with the part-of-a-longer-document line: written whole, it would
    // replace the page with that part (board-get-view.ts htmlWindow). Refused for every caller.
    if (holdsPageMark(args.html)) {
      throw new OwnRefusalError(SHORTENED_TEXT_CODE, 'board_set refused: this html is one part of the page (a board_get window; it ends with "[Walnut: this is part of a longer document"). '
        + 'Writing it would replace the whole board with that part. Change the page with board_edit, quoting exact text from the part, '
        + 'or read the whole page first: board_get {"parts":["html"],"_full":true}.', { invalidArgs: true });
    }
    const target = await resolveBoardTask(args, call);
    const body = await call('PUT', boardPath(target.taskId), {
      html: args.html,
      ...(args.version !== undefined ? { version: args.version } : {}),
      ...(args.same_ask_reason ? { same_ask_reason: args.same_ask_reason } : {}),
    }) as BoardBody;
    return withOutcome(
      { task_id: target.taskId, ...body },
      `Board of ${boardOf(target)} written: version ${body.board?.version ?? '?'}, ${String(args.html).length} chars. The user sees it on the Board tab.`,
      EDIT_NEXT,
    );
  },
  answer: {
    kind: 'receipt', whole: 'board_get {"parts":["html"]}', shape: ({ result }) => boardWriteReceipt(result),
    partial: { html: 'board_edit {"edits":[{"old":"<exact text>","new":"<its replacement>"}]}' },
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'board_edit',
  title: 'Edit a task\'s board in place',
  description:
    'Replace exact strings in the Board html of your team (or of the task you name). Each `old` must occur ' +
    'exactly once in the current html, or nothing is written and the error names the edit that failed; ' +
    'several edits apply in order, all or none. This is the normal way to update a board. Editing the text ' +
    'inside a <walnut-check> brings that point back unread for the user.',
  input: {
    task: TASK_ARG,
    edits: z.array(z.object({
      old: z.string().min(1).describe('Exact text to replace; must occur once'),
      new: z.string().describe('Replacement text'),
    })).min(1).max(50).describe('Replacements, applied in order'),
    version: z.number().int().optional().describe('The version you read; the write is refused if the board moved on'),
    same_ask_reason: z.string().optional().describe('Only for a new <walnut-choice> Walnut refused as already asked (409 same_ask): one line saying why it is a different decision'),
  },
  handler: async (args, call) => {
    const target = await resolveBoardTask(args, call);
    const edits = args.edits as Array<{ old: string; new: string }>;
    const body = await call('POST', boardPath(target.taskId, '/edits'), {
      edits,
      ...(args.version !== undefined ? { version: args.version } : {}),
      ...(args.same_ask_reason ? { same_ask_reason: args.same_ask_reason } : {}),
    }) as BoardBody;
    return withOutcome(
      { task_id: target.taskId, ...body },
      `Board of ${boardOf(target)} updated: ${edits.length} edit${edits.length === 1 ? '' : 's'}, now version ${body.board?.version ?? '?'}.`,
      EDIT_NEXT,
    );
  },
  answer: { kind: 'receipt', whole: 'board_get {"parts":["html"]}', shape: ({ result }) => boardWriteReceipt(result) },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'board_post',
  title: 'Post in a board thread',
  description:
    'Post your answer or note in one thread of the Board (a <walnut-thread id> on the page). Use it to answer ' +
    'a question the user typed under a section; Walnut delivered that question to you naming the thread. ' +
    'The user reads the thread, not your chat. One message per post: never paste a history as one blob. ' +
    'Update the section itself with board_edit when the answer changes a status or a decision.',
  input: {
    task: TASK_ARG,
    thread: z.string().min(1).max(128).describe('The thread id (the <walnut-thread id> attribute)'),
    text: z.string().min(1).max(8192).describe(
      `Your message, in light markdown (bold, italic, \`code\`, lists, code blocks, quotes, links); line breaks are kept. ${MESSAGE_TEXT_HINT}`),
  },
  handler: async (args, call) => {
    const target = await resolveBoardTask(args, call);
    const body = await call('POST', boardPath(target.taskId, `/threads/${encodeURIComponent(String(args.thread))}`), {
      text: args.text,
    }) as Record<string, unknown> & { message?: { id?: string } };
    const id = typeof body.message?.id === 'string' ? body.message.id : '';
    return withOutcome(
      { task_id: target.taskId, ...body },
      `Posted ${id ? `${id} ` : ''}in thread "${String(args.thread)}" of ${boardOfPossessive(target)}.`,
      'If the answer changed a status or a decision, update that section with board_edit too.',
    );
  },
  answer: {
    kind: 'receipt',
    shape: ({ result }) => {
      const r = objOf(result);
      return { ...receiptBase(r), ...(r.message ? { message: pick(r.message, ['id', 'ts', 'author']) } : {}), ...(r.delivery ? { delivery: pick(r.delivery, ['state', 'to', 'reason']) } : {}) };
    },
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'board_post_delete',
  title: 'Delete a post from a board thread',
  description:
    'Delete one post from a thread of your team\'s Board (or of the task you name): a wrong or outdated ' +
    'answer, yours or another\'s. board_post names the id it made; board_get lists every message id under ' +
    '`threads`. Any session or the user may delete any post; Walnut logs who deleted it. A post the user ' +
    'wrote (author "user") is refused (409 user_wrote) unless you pass override_user: true.',
  input: {
    task: TASK_ARG,
    thread: z.string().min(1).max(128).describe('The thread id (the <walnut-thread id> attribute)'),
    id: z.string().min(1).max(64).describe('The message id (bm-…)'),
    override_user: z.boolean().optional().describe(
      'true: delete a post the user wrote; without it the user\'s own posts stay'),
  },
  handler: async (args, call) => {
    const target = await resolveBoardTask(args, call);
    const thread = String(args.thread);
    const id = String(args.id);
    const body = await call(
      'DELETE',
      boardPath(target.taskId, `/threads/${encodeURIComponent(thread)}/messages/${encodeURIComponent(id)}`)
        + (args.override_user === true ? '?override_user=true' : ''),
    ) as Record<string, unknown>;
    return withOutcome(
      { task_id: target.taskId, ...body },
      `Deleted ${id} from thread "${thread}" of ${boardOfPossessive(target)}.`,
      'Nothing else is needed; post a corrected answer with board_post if one is due.',
    );
  },
  answer: { kind: 'receipt', shape: ({ result }) => ({ ...receiptBase(result), ...(objOf(result).message ? { message: pick(objOf(result).message, ['id', 'ts', 'author']) } : {}) }) },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

const PROJECT_TEXT_ARGS = ['summary', 'latest', 'next', 'waiting', 'meta'] as const;

defineOp({
  name: 'board_project_set',
  title: 'Set a board project\'s status, tasks and card text',
  description:
    'Create or update one project of your team\'s Board (or of the task you name). A board project is one ' +
    'area of this board, one cause or one ticket; it is NOT a Walnut project (a task\'s project field). Its ' +
    'status (decide = needs the user, wip, wait, done) lives in Walnut: every element with ' +
    'data-project="<id>" and every <walnut-project id> on the page recolors on its own, and the strip ' +
    'recounts. The user can pick a status on the page too (you are told when they do); a status the user ' +
    'picked stays theirs: changing or removing it is refused unless you pass override_user: true. ' +
    'The Board tab\'s Overview shows each project as a card: its title, status, tasks, and the card ' +
    'text you set here (summary, latest, next, waiting, meta); set them on every update so the card ' +
    'reads current. Absent fields keep their value; "" clears one; tasks is a full replacement; a ' +
    'project left with no title, status, tasks and text, or delete: true, is removed.',
  input: {
    task: TASK_ARG,
    id: z.string().min(1).max(128).describe('The project id (the data-project / <walnut-project id> value)'),
    title: z.string().max(200).optional().describe('A short name for the area; "" clears it'),
    status: z.enum(['decide', 'wip', 'wait', 'done', '']).optional().describe(
      'decide (needs the user), wip (a task is on it), wait (waiting on someone else), done; "" clears'),
    tasks: z.array(z.string().min(1)).max(200).optional().describe(
      'The task ids working on this area (full ids or unique prefixes); replaces the whole list. The Board ' +
      'tab\'s Overview groups the team by these (a named task\'s own subtasks follow it): a team member no ' +
      'project names falls to "Other tasks" at the end'),
    summary: z.string().max(2000).optional().describe('What this area is, in one to three sentences (the card\'s overview); "" clears'),
    latest: z.string().max(2000).optional().describe('The latest update, newest facts first; Walnut stamps when it changed; "" clears'),
    next: z.string().max(1000).optional().describe('The next step, and who takes it; "" clears'),
    waiting: z.string().max(120).optional().describe('What it waits on, a few words ("2 shelf labels to print"); "" clears'),
    meta: z.string().max(80).optional().describe('A short note for the end of the title row ("6 seed beds"); "" clears'),
    delete: z.boolean().optional().describe('Remove the project'),
    override_user: z.boolean().optional().describe(
      'true: replace (or remove) a status the user picked on the page; without it that status stays'),
  },
  handler: async (args, call) => {
    const target = await resolveBoardTask(args, call);
    const id = String(args.id);
    const body = await call('PUT', boardPath(target.taskId, `/projects/${encodeURIComponent(id)}`), {
      ...(args.title !== undefined ? { title: args.title } : {}),
      ...(args.status !== undefined ? { status: args.status } : {}),
      ...(args.tasks !== undefined ? { tasks: args.tasks } : {}),
      ...Object.fromEntries(PROJECT_TEXT_ARGS.filter((k) => args[k] !== undefined).map((k) => [k, args[k]])),
      ...(args.delete === true ? { delete: true } : {}),
      ...(args.override_user === true ? { override_user: true } : {}),
    }) as { project?: { status?: string; tasks?: string[] } | null };
    const project = body.project;
    return withOutcome(
      { task_id: target.taskId, ...body },
      project
        ? `Project "${id}" of ${boardOfPossessive(target)}: ${project.status || 'no status'}, ${plural(project.tasks?.length ?? 0, 'task')}.`
        : `Project "${id}" removed from ${boardOfPossessive(target)}.`,
      project
        ? 'The page and the Overview card recolor on their own; keep summary, latest and next current here, and the page\'s section with board_edit.'
        : 'Remove its section from the html with board_edit if it is still there.',
    );
  },
  answer: {
    kind: 'receipt',
    shape: ({ result }) => {
      const r = objOf(result);
      const p = objOf(r.project);
      return {
        ...receiptBase(r),
        project: r.project ? { ...pick(p, ['title', 'status', 'status_by']), tasks: Array.isArray(p.tasks) ? p.tasks.length : 0 } : null,
        ...(r.delivery ? { delivery: pick(r.delivery, ['state', 'to', 'reason']) } : {}),
      };
    },
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'board_remind',
  title: 'Set or clear a reminder on a board item',
  description:
    'Set (or clear) a reminder on one <walnut-choice> or <walnut-thread> of your team\'s Board (or of the task ' +
    'you name), for when the user says "later". When it comes due Walnut tells you in this session and the ' +
    'Board shows it due to the user; raise that item with the user then. One reminder per item; a new one ' +
    'replaces it. The user sets them too, with the Remind me control; one the user set is refused (409 ' +
    'user_wrote) unless you pass override_user: true.',
  input: {
    task: TASK_ARG,
    target: z.string().min(1).max(128).describe('The choice or thread id'),
    at: z.string().describe('When, as an ISO-8601 time in the future (at most 90 days out); "" clears the reminder'),
    note: z.string().max(4096).optional().describe('What to raise, in a few words'),
    override_user: z.boolean().optional().describe(
      'true: replace or clear a reminder the user set; only when the user asked for it'),
  },
  handler: async (args, call) => {
    const target = await resolveBoardTask(args, call);
    const item = String(args.target);
    const at = typeof args.at === 'string' ? args.at.trim() : '';
    const body = await call('PUT', boardPath(target.taskId, `/reminders/${encodeURIComponent(item)}`), {
      at: at || null,
      ...(typeof args.note === 'string' && args.note.trim() ? { note: args.note } : {}),
      ...(args.override_user === true ? { override_user: true } : {}),
    }) as { reminder?: { at?: string } | null };
    return withOutcome(
      { task_id: target.taskId, ...body },
      body.reminder
        ? `Reminder on "${item}" of ${boardOfPossessive(target)} set for ${body.reminder.at ?? at}.`
        : `Reminder on "${item}" of ${boardOfPossessive(target)} cleared.`,
      body.reminder
        ? 'Nothing to poll: when it comes due Walnut tells you in this session; raise that item with the user then.'
        : 'Nothing else is needed.',
    );
  },
  answer: { kind: 'receipt', shape: ({ result }) => ({ ...receiptBase(result), reminder: objOf(result).reminder ? pick(objOf(result).reminder, ['at', 'by']) : null }) },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});
