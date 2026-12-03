/**
 * claude-code executor — starts a REAL Claude Code session for the routine,
 * on the local machine or a configured remote host, through the exact same
 * path as the UI's Quick Start (task create → SESSION_START → session-runner).
 *
 * The session shows up in the normal SessionPanel; the user can watch it,
 * open its transcript, and take over the conversation mid-run.
 *
 * Four fields exist for routines that run as one of Walnut's own console agents
 * (Inbox Triage is the first): `walnutAgent` + `agentId` give the session that
 * agent's persona and standing memory, `project` files the run's task where that
 * agent's asks are listed, and `titleTemplate` names the run after its clock and
 * its batch size. All four are OPTIONAL and nothing about an ordinary routine
 * changes when they are absent — that is pinned by a test, because this executor
 * runs every user-authored routine on the box.
 *
 * `engine` is deliberately NOT a field: an omitted engine inherits
 * `config.defaults.engine` inside quickStartSession, so a user who switches
 * Walnut's default engine switches their routines with it.
 */

import { getConfig } from '../../config-manager.js';
import type { RoutineRunStarter } from '../run-start.js';
import type { ExecutorDefinition } from '../types.js';
import type { CronJob } from '../../cron/types.js';
import { clearHostGateNotices, noteHostGateRefusal, resetHostGateNotices } from '../host-gate-notice.js';
import { routineLaunchPlacement, routinePlacementOf } from '../run-placement.js';
import { clockTime, pointInTime } from '../../time-words.js';

/** How a refused run tells the human (a cron notification by default; a seam for tests). */
export interface RoutineGateNotify {
  (input: { title: string; body: string; dedupKey: string }): Promise<void>;
}

async function defaultGateNotify(input: { title: string; body: string; dedupKey: string }): Promise<void> {
  const { addNotification } = await import('../../notifications/store.js');
  await addNotification({ kind: 'cron', severity: 'warning', title: input.title, body: input.body, dedupKey: input.dedupKey });
}

/** Test seam (the dedupe itself lives in ../host-gate-notice.ts, shared with the watcher and session executors). */
export function resetRoutineGateNotices(): void {
  resetHostGateNotices();
}

/**
 * The private channel an init processor uses to tell this executor how many
 * items its batch carried: ONE line, anywhere in the first few lines of the
 * message. The line is consumed here (stripped before the session ever sees it),
 * so it is bookkeeping between two Walnut layers and not text a model reads.
 *
 * A message that has no such line is passed through byte-identical.
 */
const COUNT_HINT_RE = /^[ \t]*WALNUT_TRIAGE_COUNT:[ \t]*(\d{1,9})[ \t]*$/;

/** How far into the message the hint may sit (it is meant to be prepended). */
const COUNT_HINT_SCAN_LINES = 5;

/** The hint's value, or undefined when the message carries none. */
export function readTriageCountHint(message: string): number | undefined {
  const lines = message.split('\n', COUNT_HINT_SCAN_LINES);
  for (const line of lines) {
    const m = COUNT_HINT_RE.exec(line);
    if (m) return Number(m[1]);
  }
  return undefined;
}

/**
 * The run's first message as the session gets it: never as the person's typing (send-frame.ts).
 *
 * The whole text is framed as Walnut's, escaping any envelope inside it, unless the cron engine
 * says the message was joined from an init output that is a fence Walnut built (nothing in it
 * reads as a person's: a triage batch's trigger, triage/batch.ts) and the run's own words. Then
 * the fence stays byte-identical and only the catch-up note and the instructions are framed, each
 * on its own, so the fence is not nested in a peer note (where escaping would turn it into words).
 * The parts must join back to exactly `message`; anything else is framed whole.
 */
export async function routineSessionMessage(
  job: Pick<CronJob, 'id' | 'name'>,
  message: string,
  parts: { lead: string; initOutput: string; instructions: string } | undefined,
): Promise<string> {
  const { frameAsWalnut, readsAsPerson } = await import('../../sessions/send-frame.js');
  const frame = (text: string) => frameAsWalnut(text, 'routine', `routine:${job.id}:${job.name}`);
  const whole = () => frame(stripTriageCountHint(message));
  if (!parts || `${parts.lead}${parts.initOutput}\n\n${parts.instructions}` !== message) return whole();
  const fence = stripTriageCountHint(parts.initOutput).trim();
  if (!fence || readsAsPerson(fence)) return whole();
  const out = [parts.lead.trim(), fence, parts.instructions.trim()]
    .map((text, i) => (i === 1 || !text ? text : frame(text)))
    .filter(Boolean)
    .join('\n\n');
  // A part framing leaves raw (a slash command) would make the whole read as the person's.
  return readsAsPerson(out) ? whole() : out;
}

/** The message with the hint line removed (unchanged when there is none). */
export function stripTriageCountHint(message: string): string {
  const head = message.split('\n', COUNT_HINT_SCAN_LINES);
  if (!head.some((line) => COUNT_HINT_RE.test(line))) return message;
  const lines = message.split('\n');
  const kept = lines.filter((line, i) => !(i < COUNT_HINT_SCAN_LINES && COUNT_HINT_RE.test(line)));
  // A hint on its own line leaves a blank line behind; drop leading blanks so
  // the session's first message still starts with real content.
  while (kept.length > 0 && kept[0].trim() === '') kept.shift();
  return kept.join('\n');
}

/** A catch-up run's task says which run it stands for: "<title> (catch-up for 2026-11-08 08:00)". */
export function catchUpTitle(title: string, runForMs: number | undefined): string {
  if (runForMs === undefined) return title;
  return `${title} (catch-up for ${pointInTime(runForMs, { dated: true })})`;
}

/**
 * Render a task-title template. `{time}` is the run's local HH:MM; `{count}` is
 * the batch size, which only an init processor knows.
 *
 * When the count is unknown, the ` · `-separated SEGMENT that needed it is
 * dropped instead of substituting a zero: "Triage · 14:10" is honest about a
 * batch nobody counted, while "Triage · 14:10 · 0 items" is a claim.
 */
export function renderRoutineTitleTemplate(
  template: string,
  opts: { nowMs: number; count?: number },
): string {
  const withTime = template.split('{time}').join(clockTime(opts.nowMs));
  const rendered = opts.count === undefined
    ? withTime.split(' · ').filter((seg) => !seg.includes('{count}')).join(' · ')
    : withTime.split('{count}').join(String(opts.count));
  return rendered.trim();
}

export function createClaudeCodeExecutor(opts: { notify?: RoutineGateNotify; starter?: () => Promise<RoutineRunStarter> } = {}): ExecutorDefinition {
  const notify = opts.notify ?? defaultGateNotify;
  const starter = opts.starter ?? (async () => (await import('../run-start-deps.js')).routineRunStarter());
  return {
    type: 'claude-code',
    label: 'Claude Code',
    description: 'Start a real Claude Code session in a working directory (local or remote host).',
    configSchema: [
      {
        name: 'instructions',
        label: 'Instructions',
        kind: 'textarea',
        required: true,
        placeholder: 'What should the session do?',
      },
      {
        name: 'cwd',
        label: 'Working directory',
        kind: 'path',
        required: true,
        placeholder: '/path/to/repo',
      },
      {
        name: 'host',
        label: 'Host',
        kind: 'select',
        optionsKey: 'hosts',
      },
      {
        name: 'model',
        label: 'Model',
        kind: 'select',
        optionsKey: 'models',
      },
      {
        name: 'taskTitle',
        label: 'Task title',
        kind: 'text',
        placeholder: 'Defaults to the routine name',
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
      if (typeof c.cwd !== 'string' || !c.cwd.trim()) {
        return { ok: false, error: 'cwd is required' };
      }
      const out: Record<string, unknown> = {
        instructions: c.instructions.trim(),
        cwd: c.cwd.trim(),
      };
      if (typeof c.host === 'string' && c.host.trim() && c.host !== '__local__') {
        out.host = c.host.trim();
      }
      if (typeof c.model === 'string' && c.model.trim()) out.model = c.model.trim();
      if (typeof c.taskTitle === 'string' && c.taskTitle.trim()) out.taskTitle = c.taskTitle.trim();
      // Walnut-agent routines. Each one is only written out when the caller set
      // it, so a routine authored in the form validates to exactly the same
      // object it always did.
      if (c.walnutAgent === true) out.walnutAgent = true;
      if (typeof c.agentId === 'string' && c.agentId.trim()) out.agentId = c.agentId.trim();
      if (typeof c.project === 'string' && c.project.trim()) out.project = c.project.trim();
      if (typeof c.titleTemplate === 'string' && c.titleTemplate.trim()) {
        out.titleTemplate = c.titleTemplate.trim();
      }
      // Server API work may start on another host when its own is full (run-placement.ts).
      // Written out only when portable: a routine without it validates as before.
      const placement = routinePlacementOf(c.placement);
      if (!placement.ok) return { ok: false, error: placement.error };
      if (placement.placement) out.placement = placement.placement;
      return { ok: true, config: out };
    },
    async run(job, executor, message, ctx) {
      const config = executor.config as {
        cwd: string; host?: string; model?: string; taskTitle?: string; instructions?: string;
        walnutAgent?: boolean; agentId?: string; project?: string; titleTemplate?: string; placement?: unknown;
      };

      // Host must exist in config.hosts — fail the run with a clear error
      // instead of letting the session-runner time out on an unknown alias.
      if (config.host) {
        const walnutConfig = await getConfig();
        const hosts = walnutConfig.hosts ?? {};
        if (!hosts[config.host]) {
          const known = Object.keys(hosts);
          return {
            status: 'error',
            error: `unknown host '${config.host}' — configured hosts: ${known.length ? known.join(', ') : '(none)'}`,
          };
        }
      }

      // A walnutAgent run needs a real console agent: quickStartSession throws a
      // 400 for an unknown id, and registry.runExecutor would mark that throw
      // RETRYABLE — so a routine pointing at a deleted agent would be replayed
      // forever. Same shape as the host guard above: refuse with a sentence.
      if (config.walnutAgent && config.agentId) {
        const { resolveAskAgent } = await import('../../sessions/ask-agent.js');
        if (!await resolveAskAgent(config.agentId)) {
          return {
            status: 'error',
            error: `unknown console agent '${config.agentId}' — this routine cannot start a session for it`,
          };
        }
      }

      // The count hint is consumed here, not forwarded: it is bookkeeping
      // between the init processor and this executor.
      const count = readTriageCountHint(message);
      const sessionMessage = await routineSessionMessage(job, message, ctx?.parts);

      let started;
      try {
        // The start is held to a deadline (run-start.ts): a session that never
        // comes up is retried once, then this run is recorded failed.
        started = await (await starter()).start({
          job: { id: job.id, name: job.name },
          runAtMs: job.state?.runningAtMs ?? Date.now(),
          launch: {
            message: sessionMessage,
            cwd: config.cwd,
            host: config.host,
            model: config.model,
            taskTitle: catchUpTitle(config.titleTemplate
              ? renderRoutineTitleTemplate(config.titleTemplate, { nowMs: ctx?.runForMs ?? Date.now(), count })
              : config.taskTitle || `Routine: ${job.name}`, ctx?.runForMs),
            project: config.project || 'Routines',
            source: 'routine',
            // Engine stays unset on purpose: quickStartSession inherits
            // config.defaults.engine for it.
            ...(config.walnutAgent ? { walnutAgent: true } : {}),
            ...(config.agentId ? { agentId: config.agentId } : {}),
            // Whether it may start elsewhere when its host is full, and the instructions its needs are read from.
            ...routineLaunchPlacement(config, stripTriageCountHint(message)),
          },
          // Its task made and its session starting: the run's work is out (cron/sent-run.ts markSent).
          ...(ctx?.markSent ? { onLaunched: ctx.markSent } : {}),
          // A trigger fire under the leader switch's takeover launches under its own session ids, so a fire delivered
          // again (here or after a takeover) finds the run it made and launches nothing twice (run-start.ts).
          ...(ctx?.onceById && ctx.messageId ? { onceKey: ctx.messageId } : {}),
        });
      } catch (err) {
        // A trigger fire's run that is not launched again (run-start.ts onceRun): a final error, never retried.
        const { OnceRefusedError } = await import('../run-start.js');
        if (err instanceof OnceRefusedError) return { status: 'error', error: err.message };
        // The host gate refused (host-start-gate.ts): the run fails with the
        // same sentence every other surface shows, and the human hears once.
        const refused = await noteHostGateRefusal({ jobId: job.id, host: config.host, title: `Routine "${job.name}" could not start`, err, notify });
        if (refused !== null) return { status: 'error', error: refused };
        throw err;
      }
      clearHostGateNotices(job.id);

      // The task id stays in the summary: a later verdict on this run finds its row by it.
      const actual = started.launch ?? config;
      const where = `${actual.cwd}${actual.host ? ` @ ${actual.host}` : ''}`;
      if (started.ranAlready || started.followed) {
        return {
          status: 'ok', ...(started.ranAlready ? { ranAlready: true as const } : { followed: true as const }),
          summary: started.ranAlready
            ? `This fire ran already: task ${started.task.id} was started for it (${where}); nothing was started again`
            : `This fire's run was begun already (task ${started.task.id}, ${where}): its start is followed here, nothing was started again`,
          ...(started.sessionId ? { delivered: { sessionId: started.sessionId } } : {}),
        };
      }
      return {
        status: 'ok',
        summary: started.queued
          ? `Task ${started.task.id} is waiting for a free slot (${where}); not started yet, Walnut starts this run automatically when there is room`
          : started.confirmed
            ? `Started Claude Code session for task ${started.task.id} (${where})`
            : `Starting Claude Code session for task ${started.task.id} (${where}); not confirmed yet, a start that never comes up is retried once and then recorded failed`,
        ...(started.sessionId ? { delivered: { sessionId: started.sessionId, text: sessionMessage } } : {}),
      };
    },
  };
}
