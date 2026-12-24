import { z } from 'zod';
import { defineOp } from './registry.js';
import { startTask, THREAD_HANDOFF_ARG } from './task-execution.js';
import { handOffLine, type HandOffResult } from '../core/org/thread-handoff-line.js';
import { NO_REPLY_ASKED, sendBehindSlowHostLine, REPLY_ARRIVES_HINT, withOutcome } from './outcome.js';
import { stoppedTargetAnswerLine } from '../core/sessions/stopped-target-words.js';
import { MESSAGE_TEXT_HINT } from '../core/team-charter.js';
import { fitPage, line, nextPageCall, objOf, pageBudget, pageOf, pageWords, pick, receiptBase } from './org-answer-shapes.js';
import { OwnRefusalError, badInput } from './own-refusal.js';
import { agentReport } from '../core/org/report-outside.js';
import type { MorningReport } from '../core/org/morning-report.js';

/** Rows of org_get an agent reads when the call names no limit. */
const ORG_ROWS_PAGE = 30;
const COUNT_KEYS = ['open', 'running', 'needs_you', 'to_read', 'waiting'] as const;

/** One org_get row in short: its counts that are not zero, its contact and the few waiting on the user. */
function orgRow(row: unknown): Record<string, unknown> {
  const r = objOf(row);
  const contact = objOf(r.contact);
  const waiting = Array.isArray(r.waiting_on_user) ? r.waiting_on_user : [];
  return {
    ...pick(r, ['id']), title: line(r.title, 80), kind: r.kind, ...pick(r, ['phase', 'director']),
    ...Object.fromEntries(COUNT_KEYS.filter((k) => typeof r[k] === 'number' && r[k] !== 0).map((k) => [k, r[k]])),
    ...(r.contact ? { contact: { ...pick(contact, ['id', 'kind']), title: line(contact.title, 60) } } : {}),
    ...(waiting.length ? { waiting_on_user: waiting.map((w) => ({ ...pick(w, ['id']), title: line(objOf(w).title, 60) })) } : {}),
  };
}

/** A write's receipt naming the task it changed: its id and title, never the whole task. */
const taskReceipt = (result: unknown): Record<string, unknown> => {
  const r = objOf(result);
  return { ...receiptBase(r), ...(r.task ? { task: pick(r.task, ['id', 'title', 'org_name', 'project']) } : {}) };
};

defineOp({
  name: 'org_get',
  title: 'Read the org',
  description:
    'The org above the work, one level at a time. For the main agent (or with no task): one row per project, '
    + 'with its counts (open, running, needs_you = waiting on the user, waiting = parked), the few tasks waiting on '
    + 'the user, and its `contact`: the project\'s lead (its VP), the one to talk to with org_send. '
    + 'For a project lead: its teams (the project\'s open top-level tasks) and `directors`, the Directors under it. '
    + 'For any other task: its workers. A row with director: true is a Director. '
    + `Pass \`of\` to read another node. Read this before reading tasks one by one. Rows are short (counts that are not zero), ${ORG_ROWS_PAGE} at a time (offset, limit).`,
  input: {
    of: z.string().min(1).optional().describe('Task id whose reports to list; default: your own task'),
    offset: z.number().int().min(0).optional().describe('Skip this many rows (the next page)'),
    limit: z.number().int().min(1).max(200).optional().describe(`At most this many rows (default ${ORG_ROWS_PAGE})`),
  },
  handler: async ({ of }, call) => {
    const body = await call('GET', `/org/reports${of ? `?of=${encodeURIComponent(String(of))}` : ''}`) as {
      of?: string; rows?: unknown[]; directors?: unknown[];
    };
    const rows = Array.isArray(body?.rows) ? body.rows : [];
    const directors = Array.isArray(body?.directors) ? body.directors.length : 0;
    return withOutcome(
      { ...body, rows },
      (rows.length ? `${rows.length} report${rows.length === 1 ? '' : 's'}.` : 'Nothing open reports here.')
        + (directors ? ` ${directors} Director${directors === 1 ? '' : 's'} right under this VP (directors).` : ''),
      'For detail on a project, org_send to it; read one task with task_get.',
    );
  },
  answer: {
    kind: 'content',
    shape: ({ result, args, max }) => {
      const r = objOf(result);
      const all = Array.isArray(r.rows) ? r.rows : [];
      const { rows, page: window } = pageOf(all, args, ORG_ROWS_PAGE);
      const directors = Array.isArray(r.directors) ? r.directors : undefined;
      return fitPage(rows.map(orgRow), window.offset, window.total, (shown, page) => {
        const more = nextPageCall('org_get', args, page);
        return {
          ...receiptBase(r),
          rows: shown, page,
          ...(directors ? { directors: directors.slice(0, 20).map((d) => ({ ...pick(d, ['id', 'project']), title: line(objOf(d).title, 80) })), ...(directors.length > 20 ? { directors_more: directors.length - 20 } : {}) } : {}),
          outcome: `${String(r.outcome ?? '')} Showing ${pageWords(page, 'rows')}.`.trim(),
          ...(more ? { next: `Next page: ${more}. ${String(r.next ?? '')}` } : {}),
        };
      }, pageBudget(max));
    },
  },
  routes: [{ method: 'GET', path: '/org/reports' }],
  tags: { readonly: true, remote: 'allow' },
});

defineOp({
  name: 'org_send',
  title: 'Talk to a project or a team',
  description:
    'Message the one who answers for a project (its lead, its VP) or any task by id, the way the main '
    + 'agent talks to its org. A project with no lead gets one the first time (Walnut makes it, hidden '
    + 'from the board); a contact with no session yet is started with your text, one with a session gets it as a '
    + 'message. Use it for status, coordination or a short evidence handoff, not to send an independent goal into '
    + 'the old team\'s conversation: task_create gives that goal a fresh task and session. A contact\'s project or '
    + 'area does not prove it owns the same deliverable. '
    + 'More for work the contact already gave a task (a follow-up, a correction, the next step of the same '
    + 'deliverable): pass that task\'s id as `task`, and Walnut sends it to that task directly; the contact '
    + 'reads it in its next team update ("Main added ..."), so it spends no turn passing it on. '
    + 'Asks for a reply by default when it goes down or across; a note up the org (to your own VP, or to Main) '
    + 'asks for none unless you pass expect_reply=true.',
  input: {
    to: z.string().min(1).describe('A project name ("Inbox" for the Inbox), "Main" (or "CEO"), a VP by its name or "<project> VP", or a task id'),
    task: z.string().min(1).optional().describe('A task in that contact\'s team that already owns this work: the message goes to it directly, and the contact sees it in its next update'),
    title: z.string().min(1).max(200).optional().describe('One-line TL;DR the reader sees first'),
    text: z.string().min(1).describe(`What you ask or hand over. ${MESSAGE_TEXT_HINT}`),
    expect_reply: z.boolean().optional().describe('Ask for a reply. Default true down or across the org; false for a note up to your own VP or Main (pass true to ask a question up)'),
    thread: THREAD_HANDOFF_ARG,
  },
  handler: async ({ to, task, title, text, expect_reply, thread }, call) => {
    const contact = await call('POST', '/org/contact', { to, ...(task ? { task } : {}) }) as {
      task?: { id?: string; title?: string }; kind?: string; started?: boolean; project?: string;
      handedOverBy?: { id: string; title: string }; via?: { id?: string; title?: string; kind?: string; org_role?: string };
    };
    const id = contact?.task?.id;
    if (!id) throw new OwnRefusalError('not_found', `No contact for "${String(to)}". Read org_get for the projects.`, { status: 404 });
    // A lead that handed its project over: the message goes to the lead that took it, and the caller is told.
    const who = `${contact.task?.title ?? id} (${id}, ${contact.kind ?? 'task'})`
      + (contact.via && contact.via.id !== id
        ? `, in the team of ${contact.via.title ?? contact.via.id}${contact.via.org_role === 'lead' ? ', which reads it in its next update' : ''}` : '')
      + (contact.handedOverBy ? `, which took ${contact.project ?? 'the project'} over from "${contact.handedOverBy.title}" (${contact.handedOverBy.id})` : '');
    const send = async () => {
      const sent = await call('POST', '/messages', {
        to: id, text, ...(title ? { title } : {}), ...(expect_reply !== undefined ? { expect_reply } : {}), ...(thread ? { thread } : {}),
      }) as Record<string, unknown>;
      const asked = typeof sent?.requestId === 'string' && sent.requestId;
      // The contact's host did not take its last message in time: this one waits behind it.
      const waiting = sendBehindSlowHostLine(sent?.waiting, sent?.requestId, sent?.messageId);
      const moved = sent?.thread_handoff ? ` ${handOffLine(sent.thread_handoff as HandOffResult)}` : '';
      // Its session stands on an error: since when and why, and where a request went instead (stopped-target.ts).
      const stopped = sent?.stoppedTarget ? ` ${stoppedTargetAnswerLine(sent.stoppedTarget as Parameters<typeof stoppedTargetAnswerLine>[0])}` : '';
      const queuedFor = (sent?.stoppedTarget as { outcome?: string } | undefined)?.outcome === 'hand_up'
        ? `${String(sent.targetTitle ?? sent.targetTaskId)} (${String(sent.targetTaskId)})` : who;
      return withOutcome({ ...(sent ?? {}), contact }, `Message queued for ${queuedFor}. Do NOT resend.${stopped}${waiting ? ` ${waiting}` : ''}${moved}`,
        asked ? `You asked for a reply (${sent.requestId}). ${REPLY_ARRIVES_HINT}` : NO_REPLY_ASKED);
    };
    if (contact.started) return send();
    try {
      const started = await startTask(id, {
        message: title ? `${String(title)}\n\n${String(text)}` : String(text),
        ...(expect_reply !== undefined ? { expect_reply } : {}),
        ...(thread ? { thread } : {}),
      }, call);
      const askedStart = typeof (started as { requestId?: unknown })?.requestId === 'string'
      return withOutcome({ ...started, contact }, `Started ${who} with your message.`, askedStart ? REPLY_ARRIVES_HINT : NO_REPLY_ASKED);
    } catch (err) {
      // It has a session after all (one the contact read did not see, or a start that
      // won the race): a running task gets the message the way task_send gives it.
      if (err instanceof Error && /\(session_exists\)/.test(err.message)) return send();
      throw err;
    }
  },
  answer: {
    kind: 'receipt',
    shape: ({ result }) => {
      const r = objOf(result);
      const contact = objOf(r.contact);
      return { ...receiptBase(r), contact: { ...pick(contact.task, ['id', 'title']), ...pick(contact, ['kind', 'project']) } };
    },
  },
  routes: [
    { method: 'POST', path: '/org/contact' },
    { method: 'POST', path: '/messages' },
    { method: 'POST', path: '/tasks/:id/start' },
  ],
  timeoutMs: 40_000,
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'org_vp_set',
  title: 'Put a project under another VP',
  description:
    'One VP (a project lead) may lead several projects: the user does this by dragging a project onto another '
    + 'in the org chart. `vp` names the project whose lead takes this project over; "" gives the project back its '
    + 'own lead. No task changes project. On a take-over, the project\'s own lead is closed and its open workers '
    + 'report to the new lead; giving it back reopens that lead and returns the workers in its project. It changes '
    + 'who answers for the project, so do it only when the user asked for it or agreed to it.',
  input: {
    project: z.string().min(1).describe('The project to move'),
    vp: z.string().describe('The project whose lead leads it from now on; "" = its own lead again'),
  },
  handler: async ({ project, vp }, call) => {
    const body = await call('POST', '/org/vp', { project, vp }) as {
      project?: string; vp?: string; lead?: { title?: string }; moved?: string[]; unchanged?: boolean;
    };
    const name = body?.project ?? String(project);
    const outcome = body?.unchanged
      ? `Nothing changed: ${name} was already so.`
      : body?.vp
        ? `${name} is now led by ${body.lead?.title ?? `${body.vp}'s VP`}; ${body.moved?.length ?? 0} worker(s) moved to it.`
        : `${name} has its own VP again; ${body?.moved?.length ?? 0} worker(s) went back to it.`;
    return withOutcome(body ?? {}, outcome, 'org_get shows the projects and who leads them.');
  },
  answer: {
    kind: 'receipt',
    shape: ({ result }) => {
      const r = objOf(result);
      return { ...receiptBase(r), ...(r.lead ? { lead: pick(r.lead, ['id', 'title']) } : {}), ...(Array.isArray(r.moved) ? { moved: r.moved.length } : {}) };
    },
  },
  routes: [{ method: 'POST', path: '/org/vp' }],
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

// The org chart's "+ New VP", "+ New project" and a node's "Name and instructions", for agents as for
// the user (2026-10-27, the user: "all human action can be done by agent also"). The write records
// who made it; the Org page shows it, and the user may change it back.
defineOp({
  name: 'org_node_create',
  title: 'Make a VP or a project on the org chart',
  description:
    'Makes a new project with its own VP (kind "project"), or a VP with no project of its own yet (kind "vp"), '
    + 'which projects are then put under with org_vp_set. `instructions` are the VP\'s standing instructions: its '
    + 'session prompt carries Walnut\'s default for a VP and then them (write only what to add), and the Org page shows '
    + 'that you wrote them. A name another VP or project uses is refused. A closed VP of that project comes back with a '
    + 'clean slate; when the user wrote its instructions, pass `override_user: true` (else 409 user_wrote), only when the '
    + 'user asked for it.',
  input: {
    kind: z.enum(['project', 'vp']).describe('"project": a project with its own VP; "vp": a VP to put projects under'),
    name: z.string().min(1).describe('The project\'s name, or the VP\'s'),
    vp_name: z.string().optional().describe('kind "project" only: its VP\'s name, when not the project\'s'),
    instructions: z.string().optional().describe('The VP\'s standing instructions (at most 4000 characters, Walnut\'s default included for an agent\'s own lines)'),
    override_user: z.boolean().optional().describe('The user asked for this: bring back a closed VP whose instructions the user wrote, and your words count as the user\'s (they replace Walnut\'s default)'),
  },
  handler: async ({ kind, name, vp_name, instructions, override_user }, call) => {
    const body = await call('POST', kind === 'vp' ? '/org/vps' : '/org/projects', {
      name, ...(vp_name ? { vpName: vp_name } : {}), ...(instructions !== undefined ? { instructions } : {}),
      ...(override_user ? { override_user: true } : {}),
    }) as { task?: { id?: string; title?: string; project?: string } };
    const lead = body?.task;
    return withOutcome(body ?? {}, `Made ${lead?.title ?? name} (${lead?.id ?? 'no id'}).`, 'org_get shows it; org_node_edit names or instructs it.');
  },
  answer: { kind: 'receipt', shape: ({ result }) => taskReceipt(result) },
  routes: [{ method: 'POST', path: '/org/vps' }, { method: 'POST', path: '/org/projects' }],
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'org_node_edit',
  title: 'Name or instruct the CEO or a VP',
  description:
    'Renames a VP or writes the standing instructions of the CEO or a VP, as the user does on the org chart. '
    + 'Name the node by `task_id` (the CEO\'s or a VP\'s task), or by `project` for that project\'s VP (made first '
    + 'when the project has none). `instructions` replace the earlier ones whole; "" clears them. Walnut\'s default '
    + 'for the role always comes first and your words are added after it, below it: write only what to add. The node\'s '
    + 'session hears what changed in them with a message (the user\'s own words within minutes, an agent\'s within a day), and the Org page shows who wrote them and when. With '
    + '`override_user: true`, passed only when the user asked for the change, your words count as the user\'s: they '
    + 'replace Walnut\'s default, and they may replace or clear words the user wrote (else 409 user_wrote).',
  input: {
    task_id: z.string().optional().describe('The CEO\'s or a VP\'s task id'),
    project: z.string().optional().describe('Or: the project whose VP this is'),
    name: z.string().optional().describe('A VP\'s new name; its project\'s name or "" gives it back'),
    instructions: z.string().optional().describe('The new standing instructions, whole; "" clears them (at most 4000 characters, Walnut\'s default included for an agent\'s own lines)'),
    override_user: z.boolean().optional().describe('The user asked for this change: your words count as the user\'s (they replace Walnut\'s default), and may replace or clear words the user wrote'),
    wording_only: z.boolean().optional().describe('The edit changes no rule, only its words: its running session is not told the reworded lines (the answer lists them); a line added or removed is told all the same'),
  },
  handler: async ({ task_id, project, name, instructions, override_user, wording_only }, call) => {
    if (!task_id === !project) throw badInput('Name the node by task_id or by project, one of them.');
    const edit = {
      ...(name !== undefined ? { name } : {}), ...(instructions !== undefined ? { instructions } : {}),
      ...(override_user ? { override_user: true } : {}), ...(wording_only ? { wording_only: true } : {}),
    };
    const path = task_id ? `/org/nodes/${encodeURIComponent(String(task_id))}` : `/org/projects/${encodeURIComponent(String(project))}/vp`;
    const body = await call('PUT', path, edit) as { task?: { id?: string; title?: string; org_name?: string }; note?: string };
    const who = body?.task?.org_name ? `the ${body.task.org_name} VP` : body?.task?.title ?? 'the node';
    return withOutcome(body ?? {}, `Saved for ${who}.${body?.note ? ` ${body.note}` : ''}`, 'Its session reads what changed with a coming message.');
  },
  answer: { kind: 'receipt', shape: ({ result }) => taskReceipt(result) },
  routes: [{ method: 'PUT', path: '/org/nodes/:id' }, { method: 'PUT', path: '/org/projects/:project/vp' }],
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'org_avatar_set',
  title: 'Set the Org avatar of the CEO, a VP, a router, a leader or a task',
  description:
    'Sets the small picture a node wears on the Org page and the phone, as the user does with "Edit name and avatar…". '
    + 'Give ONE of: `preset` ("<character>:<colour>", characters ceo, walnut, sailor, robot, house, mailbox, party, pigeon, '
    + 'clock, owl, headset, detective, scholar, painter, guard, chef; colours 0 to 13), `svg` (your own drawing: one '
    + '<svg viewBox="0 0 100 100">…</svg> of plain shapes, no script, images or links, at most 24000 characters; '
    + 'the Org style is one fat round blob with a two-dot face and one or two small features of its role), or `reset: true` '
    + 'for the default the org hands out. When the user asks you to change your own avatar, draw it and set it on your own task.',
  input: {
    task_id: z.string().describe('The task whose avatar it is (the CEO\'s, a VP\'s, a router\'s, a leader\'s or any task\'s id)'),
    preset: z.string().optional().describe('A preset: "<character>:<colour 0-13>", e.g. "owl:8"'),
    svg: z.string().optional().describe('Your own SVG drawing (square viewBox, shapes only)'),
    reset: z.boolean().optional().describe('true: back to the default avatar'),
  },
  handler: async ({ task_id, preset, svg, reset }, call) => {
    const body = await call('PUT', `/org/avatars/${encodeURIComponent(String(task_id))}`, {
      ...(preset !== undefined ? { preset } : {}), ...(svg !== undefined ? { svg } : {}), ...(reset ? { reset: true } : {}),
    }) as { task?: { id?: string; title?: string; org_avatar?: unknown } };
    const what = reset ? 'Back to the default avatar' : 'Avatar set';
    return withOutcome(body ?? {}, `${what} for ${body?.task?.title ?? task_id}.`, 'The Org page shows it at once while "Org avatars" is on (Settings › Experimental).');
  },
  answer: { kind: 'receipt', shape: ({ result }) => taskReceipt(result) },
  routes: [{ method: 'PUT', path: '/org/avatars/:taskId' }],
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

// A node's duty switches (src/core/org/duties/): one per registry entry, off by default.
defineOp({
  name: 'org_duty_set',
  title: 'Turn a duty of the CEO or a VP on or off',
  description:
    'Turns one of the org\'s node duties on or off for the CEO or a VP, as the switch in its Memory & instructions '
    + 'panel does. Every duty is off until turned on. With no `duty`, lists them. Duties: "reflection" '
    + '(reads the sessions the node manages, finds where the user was frustrated, overruled a decision, or needed many rounds, '
    + 'corrects that session and writes the lesson as team guidance).',
  input: {
    task_id: z.string().optional().describe('The CEO\'s or a VP\'s task id (omit with no duty to list them)'),
    duty: z.string().optional().describe('The duty id, e.g. "reflection"'),
    on: z.boolean().optional().describe('true turns it on, false off'),
  },
  handler: async ({ task_id, duty, on }, call) => {
    if (!duty) {
      const body = await call('GET', '/org/duties') as { duties?: Array<{ id: string; name: string }> };
      return withOutcome(body ?? {}, `${body?.duties?.length ?? 0} duties.`, 'Pass task_id, duty and on to switch one.');
    }
    if (!task_id || typeof on !== 'boolean') throw badInput('Name the node (task_id) and pass on: true or false.');
    const body = await call('PUT', `/org/nodes/${encodeURIComponent(String(task_id))}/duties/${encodeURIComponent(String(duty))}`, { on }) as { task?: { title?: string; org_name?: string } };
    const who = body?.task?.org_name ? `the ${body.task.org_name} VP` : body?.task?.title ?? 'the node';
    return withOutcome(body ?? {}, `${duty} is ${on ? 'on' : 'off'} for ${who}.`, on ? 'It runs from now on; no restart needed.' : 'It stops acting for this node now.');
  },
  answer: {
    kind: 'receipt',
    shape: ({ result }) => {
      const r = objOf(result);
      return { ...taskReceipt(r), ...(Array.isArray(r.duties) ? { duties: r.duties.map((d) => pick(d, ['id', 'name', 'on'])) } : {}) };
    },
  },
  routes: [{ method: 'GET', path: '/org/duties' }, { method: 'PUT', path: '/org/nodes/:id/duties/:duty' }],
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

// The report the user asks Main or a lead for (2026-10-31: "give me a report tomorrow morning"):
// src/core/org/morning-report.ts, POST /api/v1/org/report.
defineOp({
  name: 'org_report',
  title: 'The user\'s report: what needs him, what finished, what moved',
  description:
    'Main\'s or a lead\'s report for the user, built from Walnut\'s live record: what needs him (each with the one-tap '
    + 'way to answer: its decision letter, or its options), what finished and what moved since a time, and your Brief. '
    + 'Alone it returns the report; send:true sends it to his inbox now (only when he asked for a report); at schedules it ("08:00" = the next time the '
    + 'clock reads it, an ISO time, or "8h"), and Walnut sends it then by itself, covering everything since you asked. '
    + 'Use at when he asks for a report at a time ("give me a report tomorrow morning"); one per node, a new time '
    + 'replaces the old. It is a letter he asked for, so it is never refused as a report.',
  input: {
    at: z.string().optional().describe('When to send it: "HH:MM" (server clock), an ISO time, or a duration like "8h"'),
    send: z.boolean().optional().describe('Send it to the user\'s inbox now'),
    since: z.string().optional().describe('What counts as moved: an ISO time or a duration back like "12h" (default 12h; for `at`, the time you asked)'),
    of: z.string().optional().describe('Task id of Main or a lead; default your own task'),
  },
  handler: async (args, call, caller) => {
    const answer = await call('POST', '/org/report', args) as {
      report?: MorningReport; letterId?: string; scheduledAt?: string; since?: string;
    };
    // An agent reads the subjects the report quotes of outside letters framed (morning-report.ts agentReport).
    const body = answer?.report && caller?.kind === 'agent' && !caller.pluginId ? { ...answer, report: agentReport(answer.report) } : answer;
    if (body?.scheduledAt) {
      return withOutcome(body, `Scheduled: Walnut sends the report at ${body.scheduledAt}, covering everything since ${body.since}.`,
        'Nothing to do until then; it needs no turn of yours.');
    }
    if (body?.letterId) return withOutcome(body, `Sent to the user's inbox (${body.letterId}).`, 'His answers in its thread come to this session.');
    return withOutcome(body ?? {}, answer?.report?.subject ?? 'Report built.', 'send:true sends it; at schedules it.');
  },
  // Built and not sent, the report is what was asked for (content); sent or scheduled, a receipt.
  answer: {
    kind: 'content',
    shape: ({ result }) => {
      const r = objOf(result);
      if (!r.letterId && !r.scheduledAt) return result;
      return { ...receiptBase(r), ...(r.report ? { report: pick(r.report, ['subject']) } : {}) };
    },
  },
  routes: [{ method: 'POST', path: '/org/report' }],
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

// Watching (src/core/org/org-pins.ts): the user's one list of tasks he keeps in view, Home's
// Watching section and the Org page's Watching tab of the node a task's work belongs to. The op
// keeps the name it had when a task was pinned to a node, so sessions that learned it still work.
defineOp({
  name: 'org_pin',
  title: 'Watch a task (Home and the Org page)',
  description:
    'Watches a task as the user does with the eye on Home or the Org page: it is kept at the top of the home task '
    + 'panel (Watching), on the Watching tab of the Org node its work belongs to (its VP, and the CEO), and under '
    + 'that node in the Org list. Watch only what the user asked to keep in view. unpin:true stops watching it. '
    + 'The same as task_update watched_at.',
  input: {
    task: z.string().min(1).describe('The task to watch'),
    node: z.string().min(1).optional().describe('Not needed: the task shows under the node its work belongs to. Accepted from older callers ("main", a project\'s name, a VP\'s name)'),
    unpin: z.boolean().optional().describe('Stop watching it instead'),
  },
  handler: async ({ task, node, unpin }, call) => {
    const id = encodeURIComponent(String(task));
    const body = unpin
      ? await call('DELETE', `/org/pins/${id}`)
      : await call('PUT', `/org/pins/${id}`, node ? { node } : {});
    const out = body as { task?: { title?: string }; nodeName?: string; changed?: boolean };
    const what = out?.task?.title ?? String(task);
    const where = out?.nodeName ? ` (on the Org page under ${out.nodeName})` : '';
    if (!out?.changed) return withOutcome(out ?? {}, unpin ? `${what} was not watched.` : `${what} was already watched${where}.`, 'Nothing changed.');
    return withOutcome(out, unpin ? `Stopped watching ${what}.` : `Watching ${what}${where}.`, 'Home and the Org page show it at once.');
  },
  answer: { kind: 'receipt', shape: ({ result }) => taskReceipt(result) },
  routes: [{ method: 'PUT', path: '/org/pins/:taskId' }, { method: 'DELETE', path: '/org/pins/:taskId' }],
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});
