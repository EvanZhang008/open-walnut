/**
 * walnut-agent executor — runs the instructions in a fresh Personal AI session
 * of its own (no chat history, its own task, watchable in the session panel).
 *
 * NOTE: like main-agent, jobs of this type are dispatched through the cron
 * engine's legacy 'isolated' path (timer.ts), which owns the delivery/announce
 * plumbing. run() here mirrors that behavior for future direct dispatch;
 * validate/configSchema drive the REST API and UI form.
 */

import type { CronJob, ExecutorRunContext } from '../../cron/types.js';
import type { ExecutorDefinition } from '../types.js';
import { triggerRunSessionId } from '../routine-run-ids.js';

export type WalnutAgentExecutorDeps = {
  /**
   * `sessionId`: a trigger fire's own session id under the leader switch's takeover (routine-run-ids.ts
   * triggerRunSessionId): the run launches under it, and a run made under it already is that run (`ranAlready`).
   */
  runIsolatedAgentJob: (params: { job: CronJob; message: string; markSent?: ExecutorRunContext['markSent']; sessionId?: string }) => Promise<{
    status: 'ok' | 'error';
    summary?: string;
    error?: string;
    ranAlready?: true;
  }>;
};

export function createWalnutAgentExecutor(deps: WalnutAgentExecutorDeps): ExecutorDefinition {
  return {
    type: 'walnut-agent',
    label: 'Walnut Agent',
    description: 'Run the instructions in a fresh Personal AI session with its own task.',
    configSchema: [
      {
        name: 'instructions',
        label: 'Instructions',
        kind: 'textarea',
        required: true,
        placeholder: 'What should the agent do?',
      },
      {
        name: 'model',
        label: 'Model',
        kind: 'select',
        optionsKey: 'models',
      },
      {
        name: 'timeoutSeconds',
        label: 'Timeout (seconds)',
        kind: 'number',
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
      const out: Record<string, unknown> = { instructions: c.instructions.trim() };
      if (typeof c.model === 'string' && c.model.trim()) out.model = c.model.trim();
      if (typeof c.timeoutSeconds === 'number' && Number.isFinite(c.timeoutSeconds)) {
        out.timeoutSeconds = Math.max(1, Math.floor(c.timeoutSeconds));
      }
      return { ok: true, config: out };
    },
    async run(job, _executor, message, ctx) {
      // The session's launch marks the run sent (cron/sent-run.ts markSent).
      return await deps.runIsolatedAgentJob({
        job, message, ...(ctx?.markSent ? { markSent: ctx.markSent } : {}),
        ...(ctx?.onceById && ctx.messageId ? { sessionId: triggerRunSessionId(ctx.messageId) } : {}),
      });
    },
  };
}
