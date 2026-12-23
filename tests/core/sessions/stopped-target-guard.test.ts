/**
 * Guard: every way a session comes to stand on an error is read by the stopped-target rule
 * (src/core/sessions/stopped-target.ts), so a send to it tells its sender since when and why and hands
 * a request up. A new status reason, a new stop cause, or a new place that writes `process_status:
 * 'error'` fails here until it says how it reads.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  STOP_CAUSE_WORDS, STOP_REASON_WORDS, TURN_GAVE_UP_WORDS, TURN_WAIT_WORDS, planStoppedTarget, stopLasts, stoppedSession, stoppedTargetAnswerLine, type PlanDeps,
} from '../../../src/core/sessions/stopped-target.js';
import { chainAbove } from '../../../src/core/sessions/reply-direction.js';
import { TURN_RETRY_REASONS, TURN_RETRY_TRAITS } from '../../../src/core/sessions/turn-run.js';
import type { SessionRecord, StatusReason, Task, TurnRetryReason } from '../../../src/core/types.js';

const ROOT = path.resolve(__dirname, '../../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
/** The source with its comments left out, so quoted words in them count for nothing. */
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

function unionMembers(source: string, name: string): string[] {
  const start = source.indexOf(`export type ${name} =`);
  expect(start, `${name} is declared`).toBeGreaterThanOrEqual(0);
  // It ends at its semicolon, or (a file written without them) at the next line that starts a statement.
  const body = source.slice(start).split(/;|\n(?=[^\s|])/, 1)[0]!;
  return [...body.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
}

function rec(id: string, over: Partial<SessionRecord> = {}): SessionRecord {
  return {
    claudeSessionId: id, taskId: '', project: '', process_status: 'idle', mode: 'default', provider: 'cli',
    startedAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:00:00.000Z', messageCount: 0, ...over,
  } as SessionRecord;
}

function task(id: string, over: Partial<Task> = {}): Task {
  return { id, title: `Task ${id}`, phase: 'IN_PROGRESS', ...over } as Task;
}

/** A refusal as Claude Code words it (hosts/claude-cli-outdated.ts readCliVersionRefusal). */
const TOO_OLD = 'API Error: 400 Claude Code 2.1.322 is too old for this model: version 2.1.323 or newer is required';

describe('every reason a status change carries has words for a stop that kept no error text', () => {
  const members = unionMembers(code('src/core/types.ts'), 'StatusReason');
  it('reads the union', () => expect(members.length).toBeGreaterThan(20));
  it.each(members)('%s', (reason) => {
    expect(STOP_REASON_WORDS[reason as StatusReason], `STOP_REASON_WORDS needs "${reason}"`).toMatch(/\w{3,}/);
  });
  it('names no reason the union lost', () => {
    expect(Object.keys(STOP_REASON_WORDS).filter((k) => !members.includes(k))).toEqual([]);
  });
});

describe('every stop cause the machine-stop rule reads has words for the sender', () => {
  const file = ['src/core/sessions/machine-stop-model.ts', 'src/core/sessions/machine-stop.ts']
    .find((f) => fs.existsSync(path.join(ROOT, f)) && read(f).includes('export type StopCause ='))!;
  const causes = unionMembers(code(file), 'StopCause');
  it.each(causes)('%s', (cause) => {
    expect(STOP_CAUSE_WORDS[cause as keyof typeof STOP_CAUSE_WORDS], `STOP_CAUSE_WORDS needs "${cause}"`).toMatch(/Walnut|turn/);
  });
});

/**
 * Every way Walnut continues a stopped turn by itself (turn-run.ts TURN_RETRY_REASONS) says whether a
 * request waits for it or goes up (TURN_RETRY_TRAITS requestGoesUp, total over the reason type) and
 * how its sender reads it. A new retry reason fails here until it has both, and the plan follows its
 * trait.
 */
const SINCE = '2026-12-22T07:48:00.000Z';
const LATER = Date.parse('2026-12-22T10:50:00.000Z');
const stopOf = (cause: 'cli_outdated' | 'endpoint' | 'error') => ({
  cause, since: SINCE, reason: { cli_outdated: TOO_OLD, endpoint: 'API Error: Connection error (ECONNREFUSED)', error: 'the tool crashed' }[cause],
});

describe('every way Walnut waits on a stopped turn decides where a request goes', () => {
  it.each(TURN_RETRY_REASONS)('%s', async (reason) => {
    expect(typeof TURN_RETRY_TRAITS[reason].requestGoesUp, `TURN_RETRY_TRAITS.${reason}.requestGoesUp`).toBe('boolean');
    expect(TURN_WAIT_WORDS[reason], `TURN_WAIT_WORDS needs "${reason}"`).toMatch(/Walnut/);
    expect(TURN_GAVE_UP_WORDS[reason], `TURN_GAVE_UP_WORDS needs "${reason}"`).toMatch(/someone must start it again/);
    const goesUp = TURN_RETRY_TRAITS[reason].requestGoesUp;
    const waiting = { run: { waits: [{ reason }], stops: [] }, fault: false, now: LATER };
    expect(await stopLasts(stopOf('error'), waiting)).toBe(goesUp);
    // A machine cause with a wait of a known end waits for it too.
    expect(await stopLasts(stopOf('cli_outdated'), waiting)).toBe(goesUp);
    // A wait Walnut gave up on is the same stop, still standing.
    expect(await stopLasts(stopOf('error'), { run: { waits: [], stops: [{ reason }] }, fault: false, now: LATER })).toBe(goesUp);
    // An open fault of the machine lasts, whatever Walnut waits for.
    expect(await stopLasts(stopOf('error'), { ...waiting, fault: true })).toBe(true);
  });

  const none = { run: { waits: [], stops: [] }, fault: false };
  it('with no wait and no fault, only a cause of the machine lasts: a plain error heals with the next message', async () => {
    expect(await stopLasts(stopOf('cli_outdated'), { ...none, now: LATER })).toBe(true);
    expect(await stopLasts(stopOf('endpoint'), { ...none, now: LATER })).toBe(true);
    expect(await stopLasts(stopOf('error'), { ...none, now: LATER })).toBe(false);
  });

  it('a connection that dropped a moment ago is no lasting stop; a Claude Code too old is one at once', async () => {
    const soon = Date.parse(SINCE) + 60_000;
    expect(await stopLasts(stopOf('endpoint'), { ...none, now: soon })).toBe(false);
    expect(await stopLasts(stopOf('endpoint'), { run: { waits: [{ reason: 'endpoint_wait' }], stops: [] }, fault: false, now: soon })).toBe(false);
    expect(await stopLasts(stopOf('cli_outdated'), { ...none, now: soon })).toBe(true);
  });
});

/** Records as the places that stop a session leave them: each reads as stopped, with a reason its sender can read. */
const LEFT_BY: ReadonlyArray<readonly [string, Partial<SessionRecord>]> = [
  ['a host that reports its process exited before its first line', { status_reason: 'daemon_reported_exit', errorMessage: 'Claude Code exited before its first line', errorKind: 'terminal' }],
  ['a start that never came back from its host', { status_reason: 'spawn_outcome_unknown' }],
  ['a start route that failed', { status_reason: 'api_error' }],
  ['a turn that failed', { errorMessage: 'API Error: 500 Internal server error' }],
  ['the health monitor finding the process dead', { status_reason: 'liveness_check_failed', errorKind: 'infra' }],
  ['a snapshot from the host', { status_reason: 'snapshot_projection' }],
];

describe('a session stopped on an error, as each place leaves it', () => {
  it.each(LEFT_BY)('%s reads as stopped, with since and a reason', (_name, leaves) => {
    const s = stoppedSession(rec('sess-stopped', { process_status: 'error', statusUpdatedAt: '2026-12-22T07:34:48.000Z', ...leaves }), 'task-stopped');
    expect(s).not.toBeNull();
    expect(s!.since).toBe('2026-12-22T07:34:48.000Z');
    expect(s!.reason).not.toBe('no error text was kept');
  });

  it('an endpoint wait reads its own start as since', () => {
    const s = stoppedSession(rec('s', {
      process_status: 'error', statusUpdatedAt: '2026-12-22T09:00:00.000Z', errorMessage: 'API Error: Connection error.',
      endpointWait: { state: 'waiting', since: '2026-12-22T07:40:00.000Z', host: '__local__', where: 'this Mac' } as SessionRecord['endpointWait'],
    }));
    expect(s?.since).toBe('2026-12-22T07:40:00.000Z');
  });

  it('a message it failed on moves nothing: since is the first of the failures with no clean end between', () => {
    const move = (timestamp: string, process_status: string) => ({ timestamp, process_status, reason: 'api_error', changed_by: 'session-runner' });
    const at = (h: string) => `2026-12-22T${h}:00.000Z`;
    const history = [move(at('10:45'), 'error'), move(at('10:44'), 'running'), move(at('07:48'), 'error'), move(at('07:47'), 'running'), move(at('07:00'), 'idle'), move(at('05:00'), 'error')];
    const s = stoppedSession(rec('s', { process_status: 'error', statusUpdatedAt: at('10:45'), errorMessage: TOO_OLD, status_history: history as never }));
    expect(s?.since).toBe(at('07:48'));
    expect(s?.sinceAtLeast).toBeUndefined();
    const all = Array.from({ length: 10 }, (_, i) => move(at(`10:${50 - i}`), i % 2 ? 'running' : 'error'));
    const full = stoppedSession(rec('s', { process_status: 'error', statusUpdatedAt: at('10:50'), errorMessage: TOO_OLD, status_history: all as never }))!;
    expect(full.sinceAtLeast).toBe(true);
    expect(stoppedTargetAnswerLine({ ...full, outcome: 'told' })).toMatch(/since at least 2026-12-22T10:42/);
  });

  it.each(['idle', 'running', 'stopped'] as const)('a session %s stands on no error', (status) => {
    expect(stoppedSession(rec('s', { process_status: status, errorMessage: 'an old failure' }))).toBeNull();
  });

  it('an archived session stands on no error', () => {
    expect(stoppedSession(rec('s', { process_status: 'error', archived: true }))).toBeNull();
  });
});

describe('what the sender reads', () => {
  const base = { taskId: 'task-target', sessionId: 's', since: '2026-12-22T07:48:00.000Z', reason: 'turn failed.', cause: 'cli_outdated' as const };
  const now = Date.parse('2026-12-22T10:50:00.000Z');
  it('since when, how long, and why, with no doubled stop', () => {
    expect(stoppedTargetAnswerLine({ ...base, outcome: 'told' }, now))
      .toBe('task-target has stood on an error since 2026-12-22T07:48:00.000Z (3 h 2 min ago): turn failed. '
        + 'Its Claude Code is too old for its model, so its turns fail until Claude Code on that machine is updated.');
  });
  it.each([
    ['hand_up', /went instead to "Lead" \(task-lead\)/],
    ['all_stopped', /Walnut told the user/],
    ['sender_is_next', /You are the nearest working task above it/],
  ] as const)('%s says what happened to the request', (outcome, words) => {
    expect(stoppedTargetAnswerLine({ ...base, outcome, handedTo: { taskId: 'task-lead', title: 'Lead' }, userTold: true }, now)).toMatch(words);
  });
  it('a chain nobody was told of never reads as told, nor as cleared for sure', () => {
    const line = stoppedTargetAnswerLine({ ...base, outcome: 'all_stopped', userTold: false }, now);
    expect(line).toMatch(/got no letter/);
    expect(line).not.toMatch(/Walnut told the user/);
  });
  it('a Walnut wait reads as what Walnut does, a given-up one as what someone must do', () => {
    expect(stoppedTargetAnswerLine({ ...base, cause: 'error', waitReason: 'usage_limit', outcome: 'told' }, now)).toMatch(/usage limit resets/);
    expect(stoppedTargetAnswerLine({ ...base, cause: 'error', gaveUp: 'usage_limit', outcome: 'told' }, now)).toMatch(/someone must start it again/);
  });
  it('a plain failed turn promises word of a second failure only to an asker', () => {
    expect(stoppedTargetAnswerLine({ ...base, cause: 'error', asked: true, outcome: 'told' }, now)).toMatch(/If that turn fails too, you are told/);
    expect(stoppedTargetAnswerLine({ ...base, cause: 'error', outcome: 'told' }, now)).not.toMatch(/you are told/);
  });
});

describe('who takes a request its stopped target cannot', () => {
  const STOPPED = rec('sess-target', { taskId: 'task-target', process_status: 'error', errorMessage: TOO_OLD, statusUpdatedAt: '2026-12-22T07:48:00.000Z' });
  const live = (id: string, taskId: string, host = 'devbox') => rec(id, { taskId, process_status: 'idle', host });
  const down = (id: string, taskId: string) => rec(id, { taskId, process_status: 'error', errorMessage: TOO_OLD, statusUpdatedAt: '2026-12-22T07:50:00.000Z' });
  const blip = (id: string, taskId: string) => rec(id, { taskId, process_status: 'error', errorMessage: 'API Error: 500', host: 'devbox', statusUpdatedAt: '2026-12-22T07:50:00.000Z' });
  const ask = { target: STOPPED, targetTaskId: 'task-target', sender: 'sender', moves: true };

  function deps(tasks: Task[], bySession: Record<string, SessionRecord | null>, over: Partial<PlanDeps> = {}): PlanDeps {
    return {
      tasks: async () => tasks, sessionOf: async (t) => bySession[t.id] ?? null,
      turnOf: async () => ({ waits: [], stops: [] }), faultOf: async () => null, ranSince: async () => false, ownStop: async () => false, admits: async () => true, switchOn: async () => true, ...over,
    };
  }
  const tree = (): Task[] => [
    task('task-target', { parent_task_id: 'lead-1' }), task('lead-1', { parent_task_id: 'lead-2' }), task('lead-2'),
    task('main', { org_role: 'main' } as Partial<Task>),
  ];

  it('the nearest working lead, past a stopped one, and Main last', async () => {
    expect((await chainAbove(tree(), 'task-target', { openOnly: true })).map((t) => t.id)).toEqual(['lead-1', 'lead-2', 'main']);
    const plan = await planStoppedTarget(ask, deps(tree(), { 'lead-1': down('s-l1', 'lead-1'), 'lead-2': live('s-l2', 'lead-2'), main: live('s-main', 'main') }));
    expect(plan.kind).toBe('hand_up');
    if (plan.kind !== 'hand_up') return;
    expect(plan.to).toEqual({ taskId: 'lead-2', title: 'Task lead-2', sessionId: 's-l2' });
    expect(plan.passed.map((p) => p.taskId)).toEqual(['lead-1']);
    expect(plan.stopped).toMatchObject({ taskId: 'task-target', title: 'Task task-target', since: '2026-12-22T07:48:00.000Z', cause: 'cli_outdated' });
  });

  it('a lead not stopped yet on the model its machine refuses is passed; one on another model there takes it', async () => {
    const target = { ...STOPPED, model: 'claude-opus-5-6' } as SessionRecord;
    const lead = (model: string) => ({ ...live('s-l1', 'lead-1', '__local__'), model }) as SessionRecord;
    const to = async (model: string) => {
      const plan = await planStoppedTarget({ ...ask, target }, deps(tree(), { 'lead-1': lead(model), 'lead-2': live('s-l2', 'lead-2') }));
      return plan.kind === 'hand_up' && plan.to.taskId;
    };
    expect(await to('claude-opus-5-6[1m]')).toBe('lead-2');
    expect(await to('claude-sonnet-5-6')).toBe('lead-1');
  });

  it('an open fault of the machine: any shared error lasts, and a lead it covers is passed', async () => {
    const target = { ...blip('sess-target', 'task-target'), host: '__local__', model: 'claude-opus-5-6' } as SessionRecord;
    const lead = { ...live('s-l1', 'lead-1', '__local__'), model: 'claude-opus-5-6' } as SessionRecord;
    const d = deps(tree(), { 'lead-1': lead, 'lead-2': live('s-l2', 'lead-2') }, {
      faultOf: async (r) => (r.host === '__local__' ? { since: LATER, reason: 'API Error: 500', cause: 'error', host: '__local__' } : null),
    });
    const plan = await planStoppedTarget({ ...ask, target }, d);
    expect(plan.kind === 'hand_up' && plan.to.taskId).toBe('lead-2');
    expect(plan.kind === 'hand_up' && plan.stopped.machineFault).toBe(true);
  });

  it('one dropped connection, every lead idle on the same machine: nothing moves and nobody is written to', async () => {
    const target = rec('sess-target', { taskId: 'task-target', process_status: 'error', errorMessage: 'API Error: Connection dropped (ECONNRESET)', statusUpdatedAt: SINCE });
    const d = deps(tree(), { 'lead-1': live('s-l1', 'lead-1', '__local__'), main: live('s-main', 'main', '__local__') });
    expect((await planStoppedTarget({ ...ask, target }, d, Date.parse(SINCE) + 60_000)).kind).toBe('told');
    const later = await planStoppedTarget({ ...ask, target }, d, LATER);
    expect(later.kind === 'hand_up' && later.to.taskId).toBe('lead-1');
  });

  it('a lead Walnut is continuing, or one the send may not reach, is passed', async () => {
    const plan = await planStoppedTarget(ask, deps(tree(), { 'lead-1': live('s-l1', 'lead-1'), 'lead-2': live('s-l2', 'lead-2'), main: live('s-main', 'main') }, {
      turnOf: async (r) => ({ waits: r.claudeSessionId === 's-l1' ? [{ reason: 'usage_limit' as TurnRetryReason }] : [], stops: [] }),
      admits: async (t) => t.id !== 'lead-2',
    }));
    expect(plan.kind === 'hand_up' && plan.to.taskId).toBe('main');
  });

  it('a lead whose last turn only failed once can take it: the request starts a new turn there', async () => {
    const plan = await planStoppedTarget(ask, deps(tree(), { 'lead-1': blip('s-l1', 'lead-1') }));
    expect(plan.kind === 'hand_up' && plan.to.taskId).toBe('lead-1');
  });

  it('only leads Walnut is continuing above: no stopped chain, the sender is told', async () => {
    const plan = await planStoppedTarget(ask, deps(tree(), { 'lead-1': live('s-l1', 'lead-1'), 'lead-2': live('s-l2', 'lead-2'), main: live('s-main', 'main') }, {
      turnOf: async (r) => ({ waits: r.claudeSessionId === 'sess-target' ? [] : [{ reason: 'auto_continue' as TurnRetryReason }], stops: [] }),
    }));
    expect(plan.kind).toBe('told');
  });

  it('a stop Walnut gave up on reads as given up, never as continuing', async () => {
    const plan = await planStoppedTarget({ ...ask, moves: false }, deps(tree(), {}, {
      turnOf: async () => ({ waits: [], stops: [{ reason: 'usage_limit' as TurnRetryReason }] }),
    }));
    expect(plan.kind !== 'none' && plan.stopped).toMatchObject({ gaveUp: 'usage_limit' });
    expect(plan.kind !== 'none' && plan.stopped.waitReason).toBeUndefined();
  });

  it('a COMPLETE lead and a lead with no session are passed by', async () => {
    const tasks = [task('task-target', { parent_task_id: 'done' }), task('done', { parent_task_id: 'nosession', phase: 'COMPLETE' }), task('nosession'),
      task('main', { org_role: 'main' } as Partial<Task>)];
    const plan = await planStoppedTarget(ask, deps(tasks, { done: live('s-done', 'done'), main: live('s-main', 'main') }));
    expect(plan.kind === 'hand_up' && plan.to.taskId).toBe('main');
  });

  it('every one above stopped: all_stopped, with each one passed', async () => {
    const plan = await planStoppedTarget(ask, deps(tree(), { 'lead-1': down('s-l1', 'lead-1'), 'lead-2': down('s-l2', 'lead-2'), main: down('s-main', 'main') }));
    expect(plan.kind).toBe('all_stopped');
    expect(plan.kind === 'all_stopped' && plan.passed.map((p) => p.sessionId)).toEqual(['s-l1', 's-l2', 's-main']);
  });

  it('nobody above at all is no stopped chain: the sender is told', async () => {
    const plan = await planStoppedTarget(ask, deps([task('task-target')], {}));
    expect(plan.kind).toBe('told');
  });

  it('with the switch off, nothing moves, but a stopped chain is still found', async () => {
    const off = { switchOn: async () => false };
    expect((await planStoppedTarget(ask, deps(tree(), { 'lead-1': live('s-l1', 'lead-1') }, off))).kind).toBe('told');
    expect((await planStoppedTarget(ask, deps(tree(), { 'lead-1': down('s-l1', 'lead-1'), 'lead-2': down('s-l2', 'lead-2') }, off))).kind).toBe('all_stopped');
  });

  it('the sender, or the asker of the request it hands on, is the nearest working one above: they decide', async () => {
    const d = deps(tree(), { 'lead-1': live('s-l1', 'lead-1') });
    expect((await planStoppedTarget({ ...ask, sender: 'lead-1' }, d)).kind).toBe('sender_is_next');
    const asker = await planStoppedTarget({ ...ask, asker: 'lead-2' }, deps(tree(), { 'lead-1': down('s-l1', 'lead-1') }));
    expect(asker).toMatchObject({ kind: 'sender_is_next', asker: { taskId: 'lead-2', title: 'Task lead-2' } });
    if (asker.kind !== 'sender_is_next') return;
    const line = stoppedTargetAnswerLine({ ...asker.stopped, outcome: asker.kind, asker: asker.asker });
    expect(line).toContain('is the one that asked for this, "Task lead-2" (lead-2)');
    expect(line).not.toContain('You are the nearest');
  });

  it('a note, a plain turn error, or a send by session id: the sender is only told', async () => {
    const d = deps(tree(), { 'lead-1': live('s-l1', 'lead-1') });
    expect((await planStoppedTarget({ ...ask, moves: false }, d)).kind).toBe('told');
    expect((await planStoppedTarget({ ...ask, target: blip('sess-target', 'task-target') }, d)).kind).toBe('told');
    const { targetTaskId: _drop, ...bySession } = ask;
    expect((await planStoppedTarget(bySession, d)).kind).toBe('told');
  });

  it('a parent loop in bad data ends the walk, and a short legacy parent id is followed', async () => {
    const loop = [task('task-target', { parent_task_id: 'a' }), task('a', { parent_task_id: 'b' }), task('b', { parent_task_id: 'a' })];
    expect((await chainAbove(loop, 'task-target')).map((t) => t.id)).toEqual(['a', 'b']);
    const short = [task('task-target', { parent_task_id: 'mlead1' }), task('mlead1ab-0001')];
    expect((await chainAbove(short, 'task-target')).map((t) => t.id)).toEqual(['mlead1ab-0001']);
  });

  it('Main has no one above it', async () => {
    expect(await chainAbove([task('main', { org_role: 'main' } as Partial<Task>)], 'main')).toEqual([]);
  });
});
