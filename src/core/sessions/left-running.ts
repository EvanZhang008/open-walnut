/**
 * What a session still had running or watching when an engine switch or a move stopped it: its
 * background commands and subagents, an armed wakeup, its repeating jobs, and (a move) the check
 * scripts of the task's triggers, which run on a host of their own and stay there. None of it can
 * be carried as a process, so each is named to the session that takes over, with the words that
 * start it again, and to the user on the switch (`EngineSwitchState.moved`). Which of it is still
 * wanted takes judgement (a test run may have ended, a script may read a file only the old host
 * has), so the new session decides; this file only makes sure nothing stops unsaid.
 *
 * Two steps, for the facts live in two places: `liveNow` reads the runner's memory BEFORE the old
 * CLI stops (it is cleared then) and is kept on the switch, so a restart half way loses nothing;
 * `describeRunning` reads the words (a command's text, a wakeup's prompt) from the transcript after.
 */
import { log } from '../../logging/index.js';
import type { SessionHistoryMessage, SessionHistoryTool } from '../session-history.js';
import { cliHostOf } from './session-row-owner.js';
import type { EngineSwitchState, LeftRunning, RunningItem, SessionRecord } from '../types.js';

/** At most this many of each kind are named one by one; the rest are counted. */
const NAMED_MAX = 12;
const COMMAND_MAX = 1_500;
const PROMPT_MAX = 2_000;
/** A wakeup due this long before the stop had not fired yet (the CLI's timer is a little late). */
const WAKEUP_LATE_MS = 60_000;
const RUNNING = new Set(['running', 'pending', 'paused']);

const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)} [cut: ${s.length - max} more characters]` : s);
const at = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** How long the runner may take to attach to a session it does not hold (after a restart). */
const ATTACH_MS = 5_000;

/**
 * What the runner knows runs in the session now. One it does not hold (after a restart) is attached first, unless its
 * host says nothing of its own runs there or is lost; `attach`: in any case. Never throws: null when nothing is known.
 */
export async function liveNow(rec: Pick<SessionRecord, 'claudeSessionId'> & Partial<Pick<SessionRecord, 'host' | 'engine'>>, opts: { hostLost?: boolean; attach?: boolean } = {}): Promise<LeftRunning | null> {
  try {
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    const sid = rec.claudeSessionId;
    const acp = sessionRunner.findAcpSession(sid);
    if (acp) return { at: new Date().toISOString(), tasks: acp.backgroundCommands.map((command) => ({ command: cut(command, COMMAND_MAX) })) };
    const { withDeadline } = await import('../../lib/with-deadline.js');
    const { ownerView } = await import('./replaced-session.js');
    const runs = async () => { const v = await ownerView(rec); return !!v?.alive && v.hold !== 'idle' && !v.wakeupOnly; };
    const live = opts.hostLost || !(opts.attach || await runs()) ? sessionRunner.findByClaudeId(sid)
      : await withDeadline(sessionRunner.getOrAttachLiveSession(sid).catch(() => undefined), ATTACH_MS, () => undefined);
    const snap = live?.backgroundTasksSnapshot?.(sid) as { tasks?: Array<Record<string, unknown>> } | null | undefined;
    const tasks = (snap?.tasks ?? [])
      // A Walnut subagent runs in a session of its own: it goes on, and its answer follows the task (subagents/registry.ts).
      .filter((t) => RUNNING.has(String(t.status)) && !t.endedPerLevel && t.taskType !== 'walnut_subagent' && !t.ownedBySubagent
        // A call the turn itself waits for is the turn's: it is cut, and said, with that turn.
        && (t.isBackgrounded === true || String(t.taskType).includes('teammate')))
      .map((t) => ({
        ...(typeof t.toolUseId === 'string' ? { tool_use_id: t.toolUseId } : {}),
        ...(typeof t.taskType === 'string' ? { type: t.taskType } : {}),
        ...(typeof t.description === 'string' && t.description ? { description: t.description.slice(0, 300) } : {}),
        ...(typeof t.startedAt === 'number' ? { started_at: t.startedAt } : {}),
      }));
    return { at: new Date().toISOString(), tasks };
  } catch (err) {
    log.session.warn('engine switch: what the old session had running could not be read', { sessionId: rec.claudeSessionId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

function toolsOf(messages: readonly SessionHistoryMessage[]): Array<{ tool: SessionHistoryTool; atMs: number }> {
  return messages.flatMap((m) => (m.tools ?? []).map((tool) => ({ tool, atMs: Date.parse(m.timestamp ?? '') })));
}

/** The wakeup still armed at `stoppedMs`: the newest ScheduleWakeup, unless it fired, failed or was a stop. */
export function armedWakeup(messages: readonly SessionHistoryMessage[], stoppedMs: number): { dueMs: number; prompt?: string; reason?: string } | null {
  const last = toolsOf(messages).filter((t) => t.tool.name === 'ScheduleWakeup' && !t.tool.isError).at(-1);
  if (!last || last.tool.input.stop === true) return null;
  const delay = Number(last.tool.input.delaySeconds);
  const dueMs = last.atMs + delay * 1000;
  if (!Number.isFinite(dueMs) || dueMs < stoppedMs - WAKEUP_LATE_MS) return null;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  return { dueMs, ...(text(last.tool.input.prompt) ? { prompt: text(last.tool.input.prompt) } : {}), ...(text(last.tool.input.reason) ? { reason: text(last.tool.input.reason) } : {}) };
}

/** A check trigger of the task whose script runs on the host it left. */
export interface LeftWatch {
  id: string; name: string; run: string; cwd?: string; toCwd?: string;
  /** Paused now: only counted, for it checks nothing until someone resumes it. */
  paused?: boolean;
}

/** Old folder to new: the pieces a move set up, longest source first. */
export function mappedPath(p: string, pieces: ReadonlyArray<{ source: string; dest: string; applied: boolean }>): string | undefined {
  const hit = pieces.filter((x) => x.applied && (p === x.source || p.startsWith(`${x.source}/`))).sort((a, b) => b.source.length - a.source.length)[0];
  return hit ? `${hit.dest}${p.slice(hit.source.length)}` : undefined;
}

/** The task's armed check triggers whose script runs on `host`. Never throws. */
export async function watchesOn(taskId: string, host: string, pieces: ReadonlyArray<{ source: string; dest: string; applied: boolean }> = []): Promise<LeftWatch[]> {
  try {
    const { getCronService } = await import('../../web/routes/cron.js');
    const jobs = await getCronService()?.list({ includeDisabled: true, recompute: false }) ?? [];
    const { triggersOf } = await import('../routines/trigger-completion-pause.js');
    const { asLocalIfOwnRow } = await import('../hosts/this-machine-row.js');
    const out: LeftWatch[] = [];
    for (const job of triggersOf(jobs, taskId)) {
      // A plugin template's check runs on this machine whatever host its task is on.
      if (!job.check || job.check.template || await asLocalIfOwnRow(job.check.host || '__local__') !== host) continue;
      const toCwd = job.check.cwd ? mappedPath(job.check.cwd, pieces) : undefined;
      out.push({ id: job.id, name: job.name, run: job.check.run, ...(job.check.cwd ? { cwd: job.check.cwd } : {}), ...(toCwd ? { toCwd } : {}), ...(job.enabled ? {} : { paused: true }) });
    }
    return out;
  } catch (err) {
    log.session.warn('task move: the task\'s triggers could not be read', { taskId, host, error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}

export interface RunningWords {
  /** For the session that takes over; empty when nothing was left. */
  brief: string;
  /** For the user, one plain line each. */
  lines: string[];
  /** The same, one by one, each with a line of its own to show. */
  items: RunningItem[];
}

export interface DescribeOptions {
  live: LeftRunning | null | undefined;
  messages: readonly SessionHistoryMessage[];
  /** The text of tool calls the active context no longer holds (a compaction dropped them). */
  commandsOf?: (toolUseIds: readonly string[]) => Promise<Map<string, string>>;
  /** The old host in words for the new session, which reads them on another machine (default: `from`). */
  fromThere?: string;
  /** The old host in words, and whether its machine could not be reached (nothing there was stopped for sure). */
  from: string;
  hostLost?: boolean;
  crons?: readonly string[];
  /** The items are for a move not made yet (movePreview): their words say what would happen. */
  before?: boolean;
  /** The reader is the session these ran in, back after a move that failed. */
  toOldSession?: boolean;
  /** A move: the host it goes to (as trigger_update takes it), and the watches it leaves behind. */
  toHost?: string;
  watches?: readonly LeftWatch[];
}

export async function describeRunning(o: DescribeOptions): Promise<RunningWords> {
  const there = o.fromThere ?? o.from;
  const rows: string[] = [];
  const short: string[] = [];
  const items: RunningItem[] = [];
  const stop = (kind: RunningItem['kind'], name: string, more: Partial<RunningItem> = {}) => items.push({
    kind, name, ...more, after: 'stops',
    words: o.before ? `${name}: stops on ${o.from}; the new session is asked to start it again` : `${name}: ${o.hostLost ? 'was running' : 'stopped'} on ${o.from}; the new session was asked to start it again`,
  });
  const tasks = o.live?.tasks ?? [];
  const byId = new Map(toolsOf(o.messages).flatMap(({ tool }) => {
    const words = tool.input.command ?? tool.input.prompt;
    return tool.toolUseId && typeof words === 'string' ? [[tool.toolUseId, words] as const] : [];
  }));
  const missing = tasks.flatMap((t) => (t.tool_use_id && !byId.has(t.tool_use_id) ? [t.tool_use_id] : []));
  if (missing.length && o.commandsOf) for (const [id, words] of await o.commandsOf(missing).catch(() => new Map<string, string>())) byId.set(id, words);
  for (const t of tasks.slice(0, NAMED_MAX)) {
    const words = t.command ?? (t.tool_use_id ? byId.get(t.tool_use_id) : undefined);
    const agent = !!t.type && /agent|teammate|workflow/.test(t.type);
    const kind = agent ? 'Background subagent' : 'Background command';
    rows.push(`- ${kind}${t.started_at ? `, started ${at(t.started_at)}` : ''}${t.description ? ` (${t.description})` : ''}${words ? `:\n\`\`\`\n${cut(words, COMMAND_MAX)}\n\`\`\`` : '; its text is in the full transcript'}`);
    const name = t.description ?? (words ? words.split('\n')[0]!.slice(0, 80) : kind);
    short.push(name);
    stop(agent ? 'subagent' : 'command', name, words && !agent ? { command: words.slice(0, 300) } : {});
  }
  if (tasks.length > NAMED_MAX) rows.push(`- ${tasks.length - NAMED_MAX} more background commands or subagents (the full transcript names them).`);
  const stoppedMs = Date.parse(o.live?.at ?? '') || Date.now();
  const wake = armedWakeup(o.messages, stoppedMs);
  if (wake) {
    rows.push(`- A wakeup due ${at(wake.dueMs)}${wake.reason ? ` (${wake.reason})` : ''}${wake.prompt ? `, with the prompt:\n\`\`\`\n${cut(wake.prompt, PROMPT_MAX)}\n\`\`\`` : ''}`);
    short.push(`a wakeup due ${at(wake.dueMs)}`);
    stop('timer', `Wakeup due ${at(wake.dueMs)}${wake.reason ? ` (${wake.reason})` : ''}`);
  }
  // The last line may be a note on deleted ones, no job itself (engine-records.ts sessionCronLines).
  const jobs = (o.crons ?? []).filter((c) => c.startsWith('`'));
  for (const c of o.crons ?? []) rows.push(jobs.includes(c) ? `- Repeating job ${c}` : c);
  for (const c of jobs) stop('timer', `Repeating job ${c.slice(0, 200)}`);
  if (jobs.length) short.push(`${jobs.length} repeating job${jobs.length === 1 ? '' : 's'}`);

  const brief: string[] = [];
  const lines: string[] = [];
  if (rows.length) {
    brief.push(o.toOldSession ? `Running here until the move stopped it, and nothing starts it again by itself:\n${rows.join('\n')}\nStart again now what the task still needs; for one that may have finished, look at its result first.`
      : `The earlier session had this running on ${there}. ${o.hostLost ? 'That machine could not be reached, so whether it still runs there is not known' : 'It stopped there with that session'}, and nothing starts it again by itself:\n${rows.join('\n')}\n`
      + 'Start again now what the task still needs, with this session\'s paths; for one that may have finished, look at its result first. An address the user was given for one of these (a dev server) led to the old machine: tell them where it is now.');
    lines.push(`${o.hostLost ? 'Was running' : 'Stopped'} on ${o.from}: ${short.slice(0, 5).join('; ')}${short.length > 5 ? `; ${short.length - 5} more` : ''}. The new session was given each one to start again.`);
  }
  const armed = o.watches?.filter((w) => !w.paused) ?? [];
  const paused = (o.watches?.length ?? 0) - armed.length;
  if (armed.length && o.toHost) {
    const calls = armed.slice(0, NAMED_MAX).map((w) => {
      const args = { id: w.id, host: o.toHost, ...(w.cwd ? { cwd: w.toCwd ?? '<its folder here, or "" for none>' } : {}) };
      return `- "${w.name}"${w.cwd ? `, in ${w.cwd}` : ''}: \`${cut(w.run, 400)}\`\n  trigger_update ${JSON.stringify(args)}`;
    });
    if (armed.length > NAMED_MAX) calls.push(`- ${armed.length - NAMED_MAX} more: trigger_list with this task's id shows them.`);
    brief.push(`This task's triggers whose check script still runs on ${there}, not here:\n${calls.join('\n')}\n`
      + `Each goes on there only while that machine is up, and reads the old folder. Move every one whose script works here (try it with trigger_test and this host first; it keeps what it has seen); leave one that reads something only ${there} has, and fix a path in \`run\` with the same call.`);
    for (const w of armed) items.push({ kind: 'watch', name: w.name, id: w.id, after: 'stays', words: o.before ? `${w.name}: its check stays on ${o.from} until the new session moves it` : `${w.name}: its check stayed on ${o.from} when the task moved; the new session was asked to move it` });
    lines.push(`Still on ${o.from}: the check of ${armed.length} trigger${armed.length === 1 ? '' : 's'} (${armed.slice(0, 5).map((w) => w.name).join('; ')}${armed.length > 5 ? '; ...' : ''}). The new session was asked to move each one that can run on the new host.`);
  }
  if (paused && o.toHost) brief.push(`${paused} paused trigger${paused === 1 ? '' : 's'} of this task would still check on ${there} when resumed: trigger_update moves one the same way.`);
  // An earlier move's list is still in the conversation this one carries.
  if (brief.length && o.toHost) brief.unshift('As of this move; a list like this from an earlier move in the conversation is out of date.');
  return { brief: brief.join('\n\n'), lines, items };
}

/**
 * A move that failed after it had stopped the old session: that session holds the task again, idle, with its turn
 * and its background work gone. It is told what was cut, in a notice that starts a turn, so the work goes on.
 * Nothing is said when nothing was cut. Never throws.
 */
export async function tellCutShort(taskId: string, sw: EngineSwitchState, why: string): Promise<void> {
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const rec = await getSessionByClaudeId(sw.from_session_id);
    if (!rec || rec.archived) return;
    const { readActiveContext, toolWords } = await import('./engine-switch-context.js');
    const { hostLabel } = await import('../transfer/transfer.js');
    const { sessionCronLines } = await import('../transfer/engine-records.js');
    const messages = (await readActiveContext(rec)).messages;
    const { brief } = await describeRunning({
      live: sw.left_running, messages, from: hostLabel(cliHostOf(rec)), commandsOf: (ids) => toolWords(rec, ids), crons: sessionCronLines(messages), toOldSession: true,
    });
    const turn = sw.asked_person ? 'You were waiting for the user\'s answer to a question or a permission prompt, and that prompt is gone: ask it again if the work still needs it.'
      : sw.turn_cut ? 'Your running turn was stopped for it, so its last step may not have finished: check it, then go on with what you were doing.' : '';
    if (!brief && !turn) return;
    // A finished task with no turn to go on with stays finished: a notice here would make it work.
    const { getTask } = await import('../task-manager.js');
    if (!turn && (await getTask(taskId).catch(() => null))?.phase === 'COMPLETE') return;
    const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
    const { clause } = await import('../../utils/format.js');
    const text = buildWalnutMessage({
      kind: 'notification',
      attrs: { from: 'Walnut', 'about-task': taskId, outcome: 'move-failed', note: 'automated Walnut status notice' },
      body: [`The move of this task to ${hostLabel(sw.to.host || '__local__')} did not happen (${clause(why)}), and you go on here.`, turn, brief].filter(Boolean).join('\n\n'),
    });
    const { deliverToSession } = await import('./session-send-core.js');
    await deliverToSession(rec, { busText: text, enqueueText: text, source: 'walnut-notify', taskId });
  } catch (err) {
    log.session.warn('task move: the session it had stopped could not be told what was cut', { taskId, sessionId: sw.from_session_id, error: err instanceof Error ? err.message : String(err) });
  }
}

/** How long a preview reads the transcript for the words of what runs; past it, it names what the runner knows. */
const PREVIEW_READ_MS = 8_000;

/** What a move of the session to `toHost` would wait for, stop and leave behind. Changes nothing. */
export async function movePreview(rec: SessionRecord, toHost: string): Promise<{ waitsFor?: string; running: RunningItem[] }> {
  const { switchHold } = await import('./engine-switch.js');
  const { withDeadline } = await import('../../lib/with-deadline.js');
  const { normalizeHost } = await import('../transfer/planner.js');
  const { hostLabel } = await import('../transfer/transfer.js');
  const { readActiveContext } = await import('./engine-switch-context.js');
  const { sessionCronLines } = await import('../transfer/engine-records.js');
  const from = normalizeHost(rec.host);
  const [hold, live, messages, watches] = await Promise.all([
    switchHold(rec, { detail: true }), liveNow(rec),
    withDeadline(readActiveContext(rec).then((c) => c.messages, () => []), PREVIEW_READ_MS, () => []),
    rec.taskId ? watchesOn(rec.taskId, from) : [],
  ]);
  const { items } = await describeRunning({ live, messages, from: hostLabel(from), crons: sessionCronLines(messages), before: true, toHost, watches });
  const turn: RunningItem[] = hold === 'turn' || hold === 'queue'
    ? [{ kind: 'turn', name: 'The turn it is in', after: 'goes_on', words: 'It is in a turn: the move waits for that to end, or stops it now and the new session goes on from there' }]
    : hold === 'person' ? [{ kind: 'turn', name: 'Its question to you', after: 'goes_on', words: 'It waits for an answer: the new session asks again' }] : [];
  return { ...(hold === 'free' || hold === 'wakeup' ? {} : { waitsFor: hold }), running: [...turn, ...items] };
}
