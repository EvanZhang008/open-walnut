/**
 * task_make_local / task_sync_to_project: a task kept local in a project that syncs to an outside
 * service (src/core/private-tasks/, routes in src/web/routes/private-tasks-v1.ts).
 */
import { z } from 'zod';
import { defineOp } from './registry.js';
import { withOutcome } from './outcome.js';
import { TASK_RECEIPT } from './task-answers.js';

defineOp({
  name: 'task_make_local',
  title: 'Turn a synced task local',
  description:
    'Stop a task syncing to the outside service its project syncs to, and keep it in the same project as a local task '
    + 'with all of its content (title, description, notes, sessions). Its subtasks synced to the same service go with it. '
    + '`outside` says what happens to its copy there: keep (default: left as it is, no longer updated), archive (closed '
    + 'there), or neutralize (its title, description and notes replaced with nothing of the task, then closed). Use it '
    + 'when a task about a private matter (the user\'s own promotion or performance, feedback on a colleague, pay, '
    + 'health, immigration, money, family, a job search, a personal side project) is synced.',
  input: {
    id: z.string().min(1).describe('The task (id or unique prefix)'),
    outside: z.enum(['keep', 'archive', 'neutralize']).optional().describe('What happens to its copy in the outside service (default keep)'),
  },
  handler: async (args, call) => {
    const body = await call('POST', `/tasks/${encodeURIComponent(String(args.id))}/make-local`, {
      ...(args.outside ? { outside: args.outside } : {}),
    }) as { outcome?: string };
    return withOutcome(body, body.outcome ?? 'The task is local.', 'No further action is required.');
  },
  routes: [{ method: 'POST', path: '/tasks/:id/make-local' }],
  answer: TASK_RECEIPT,
  tags: { readonly: false, remote: 'allow' },
});

defineOp({
  name: 'task_sync_to_project',
  title: 'Send a local task to its project\'s service',
  description:
    'Give a local task in a project that syncs to an outside service that source, and send it there now: a task '
    + 'Walnut kept local (judged private, a private word, the check could not answer) or one made local. Sending it out '
    + 'is the user\'s decision and cannot be undone: only a session of the task itself may, and user_words is the one message '
    + 'in which the user asked for this very step, word for word (Walnut looks it up in its record of what they wrote there '
    + 'since the task was kept local). A message about something else is no yes. No such message: leave it to them. When '
    + 'the user wants tasks sent that a check kept out by mistake, `ask: true` asks them instead, for this task and those '
    + 'in `with`, in one letter Walnut writes: nothing is sent until they press Sync in it, and their answer comes back to '
    + 'you. Never ask about tasks they did not ask to have synced: a task kept local is safe as it is.',
  input: {
    id: z.string().min(1).describe('The task (id or unique prefix)'),
    user_words: z.string().min(1).optional().describe('The user\'s message asking to send it out, whole and word for word, in their language'),
    ask: z.boolean().optional().describe('Ask the user in one letter instead of sending: a session of any task may'),
    with: z.array(z.string().min(1)).max(49).optional().describe('With ask: the other kept tasks the same letter asks about (full ids)'),
  },
  handler: async (args, call) => {
    const body = await call('POST', `/tasks/${encodeURIComponent(String(args.id))}/sync-to-project`, {
      ...(args.user_words ? { user_words: args.user_words } : {}),
      ...(args.ask ? { ask: true, ...(args.with ? { with: args.with } : {}) } : {}),
    }) as { service?: string; sync_error?: string; asked?: { letterId: string; count: number } };
    if (body.asked) {
      return withOutcome(
        body,
        `The user has letter ${body.asked.letterId} about ${body.asked.count} task(s); nothing was sent.`,
        'Their answer comes back to this session: nothing goes out before it.',
      );
    }
    return withOutcome(
      body,
      body.sync_error ? `The task now syncs to ${body.service}, but the first push failed: ${body.sync_error}` : `The task now syncs to ${body.service}.`,
      'No further action is required.',
    );
  },
  routes: [{ method: 'POST', path: '/tasks/:id/sync-to-project' }],
  answer: TASK_RECEIPT,
  tags: { readonly: false, remote: 'allow' },
});

defineOp({
  name: 'project_make_local',
  title: 'Stop a project syncing to its outside service',
  description:
    'Turn a whole project local, one batch per call: each task in it that syncs to the project\'s outside service is made '
    + 'local the way task_make_local does it (all content kept, its remote identity released so no pull imports it again, '
    + 'its copy there archived by default or kept), and once none syncs the project itself becomes a Local project. Call '
    + 'again while `remaining` is above 0; check the result between batches. `failed` lists tasks whose copy there could '
    + 'not be closed (they are local all the same).',
  input: {
    name: z.string().min(1).describe('The project name'),
    outside: z.enum(['archive', 'keep']).optional().describe('What happens to each task\'s copy there (default archive: completed there)'),
    limit: z.number().int().min(1).max(200).optional().describe('Tasks per call (default 25)'),
  },
  handler: async (args, call) => {
    const body = await call('POST', `/projects/${encodeURIComponent(String(args.name))}/make-local`, {
      ...(args.outside ? { outside: args.outside } : {}),
      ...(args.limit ? { limit: args.limit } : {}),
    }) as { outcome?: string; done?: boolean };
    return withOutcome(body, body.outcome ?? 'Done.', body.done ? 'No further action is required.' : 'Call project_make_local again to continue.');
  },
  routes: [{ method: 'POST', path: '/projects/:name/make-local' }],
  tags: { readonly: false, remote: 'allow' },
});
