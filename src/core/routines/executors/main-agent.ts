/**
 * main-agent executor — delivers the routine's instructions to the main agent:
 * the CURRENT Main task's conversation, resolved at every run
 * (runMainAgentWithPrompt → routines/main-target.ts). The TYPE string
 * 'main-agent' is a legacy storage format (saved jobs carry it); it no longer
 * runs on the home chat's taskless lane session.
 *
 * NOTE: jobs with this executor type are dispatched through the cron engine's
 * legacy 'main' path (timer.ts), which owns the notification/wake plumbing.
 * This definition still provides run() (used if the legacy path is ever
 * retired) plus the validate/configSchema that drive the REST API and UI form.
 */

import type { ExecutorDefinition } from '../types.js';

export type MainAgentExecutorDeps = {
  broadcastCronNotification: (text: string, jobName: string, opts?: { agentWillRespond?: boolean }) => Promise<void>;
  /** `setAside` / `ranAlready` / `followed`: what the session executor said of a trigger fire (ExecutorRunResult). */
  runMainAgentWithPrompt: (prompt: string, jobName: string, job?: import('../../cron/types.js').CronJob, ctx?: import('../../cron/types.js').ExecutorRunContext) => Promise<void | { setAside?: true; ranAlready?: true; followed?: true }>;
  queueCronNotificationForAgent?: (text: string, jobName: string) => void;
};

export function createMainAgentExecutor(deps: MainAgentExecutorDeps): ExecutorDefinition {
  return {
    type: 'main-agent',
    label: 'Home Chat',
    description: 'Deliver the instructions into your home chat conversation at the scheduled time.',
    configSchema: [
      {
        name: 'instructions',
        label: 'Instructions',
        kind: 'textarea',
        required: true,
        placeholder: 'What should Walnut be told?',
      },
    ],
    validate(config: unknown) {
      if (typeof config !== 'object' || config === null) {
        return { ok: false, error: 'config must be an object' };
      }
      const c = config as Record<string, unknown>;
      if (typeof c.instructions !== 'string' || !c.instructions.trim()) {
        return { ok: false, error: 'instructions is required' };
      }
      return { ok: true, config: { instructions: c.instructions.trim() } };
    },
    async run(job, _executor, message, ctx) {
      // A fire another machine may have delivered already (ctx.inDoubt) tells no second notification: the Main task's
      // queue, which takes its id once, is the only way it goes again.
      if (!ctx?.inDoubt) await deps.broadcastCronNotification(message, job.name, { agentWillRespond: false });
      // With the leader switch's takeover on (ctx.onceById) a fire for the agent's next cycle goes the same way as one for
      // now: into the Main task's queue by its message id, which the queue takes once. Off, it is queued as before.
      if (job.wakeMode === 'now' || ctx?.onceById) {
        // Delivered through the session executor, which marks the run sent when the row is stored (ctx.markSent).
        // A trigger fire's gate and message id ride along (cron/trigger-apply.ts): one its deadline calls timed out
        // stores nothing, and a replay of a fire that may have landed is the same row, never a second one.
        const res = await deps.runMainAgentWithPrompt(message, job.name, job, ctx && {
          slotMs: ctx.slotMs, messageId: ctx.messageId, markSent: ctx.markSent, stillWanted: ctx.stillWanted,
          ...(ctx.fire ? { fire: ctx.fire } : {}),
          ...(ctx.onceById ? { onceById: true as const } : {}), ...(ctx.inDoubt ? { inDoubt: true as const } : {}),
        });
        if (res?.setAside) return { status: 'ok', setAside: true, summary: 'set aside: the Main task took nothing (the org is off)' };
        if (res?.ranAlready) return { status: 'ok', ranAlready: true, summary: 'This fire ran already in the Main task: nothing was sent again' };
        if (res?.followed) return { status: 'ok', followed: true, summary: 'This fire\'s session in the Main task was begun already: it is followed, nothing was sent again' };
      } else {
        deps.queueCronNotificationForAgent?.(message, job.name);
      }
      return { status: 'ok', summary: message };
    },
  };
}
