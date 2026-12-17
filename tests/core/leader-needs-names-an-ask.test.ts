/**
 * A leader reads Needs you from below only for a question it carries up (askRollsUp). 2026-12-17:
 * a worker waited on the person's approval (source `approval`, which no leader carries, rollUpAsks)
 * and its leader read Needs you with no ask and no `asks`: the line said only "Waiting", and the
 * leader's own Working report (task_report_set, task_update) could not change it, because the
 * worker rule ran first. The class: every status the sync gives a leader that reads Needs you
 * names what to answer, its own `ask` or the `asks` below it; so does the pure rule, whatever its
 * input. The cross product walks every kind of worker, a worker not derived yet included.
 */
import { describe, it, expect } from 'vitest';
import { workerStatus } from '../../src/core/worker-status.js';
import { childrenByParent, completeStatusFacts, statusOf, type StatusFacts } from '../../src/core/user-status-sync.js';
import { approvalAtWork, askRollsUp, rollUpAsks, type UserStatus } from '../../src/core/user-status.js';
import type { Task } from '../../src/core/types.js';

const NOW = Date.parse('2026-12-17T17:00:00Z');
const AT = new Date(NOW - 60_000).toISOString();
const task = (id: string, parent?: string, status?: UserStatus, extra: Partial<Task> = {}): Task => ({
  id, title: `Task ${id}`, phase: 'IN_PROGRESS', session_id: `s-${id}`,
  ...(parent ? { parent_task_id: parent } : {}), ...(status ? { user_status: status } : {}), ...extra,
} as Task);
function facts(tasks: Task[]): StatusFacts {
  const f: StatusFacts = {
    followWorkers: true, sessions: new Map(tasks.map((t) => [t.session_id!, { processStatus: 'idle' }])),
    sessionsOf: new Map(tasks.map((t) => [t.id, [t.session_id!]])), titles: new Map(),
    letters: new Map(), choices: new Map(), requestsFrom: new Map(), triggers: new Map(), schedules: new Map(),
  };
  completeStatusFacts(f, tasks);
  return f;
}

/** Every kind of worker status a leader meets, the ones that ask nothing of it included. */
const WORKERS: Record<string, UserStatus> = {
  approval: { state: 'needs', source: 'approval', ask: 'Stash the working-tree changes', category: 'decide' },
  'approval mid-turn': { state: 'needs', source: 'approval', ask: 'Stash the working-tree changes', working: true },
  'needs with no ask': { state: 'needs' },
  // Not derived yet: its phase alone (NEED_ACTION reads as a handback).
  'not derived, handed back': undefined as unknown as UserStatus,
  'needs with a blank ask': { state: 'needs', source: 'session', ask: '  ' },
  'snoozed ask': { state: 'needs', source: 'session', ask: 'Pick one', snoozed: { until: '2099-01-01T00:00:00Z' } },
  'real ask': { state: 'needs', source: 'session', ask: 'Approve the rollout?' },
  'a prompt': { state: 'needs', source: 'prompt', ask: 'Answer the Bash prompt in its session.' },
  working: { state: 'working', now: 'Building' },
  waiting: { state: 'waiting', kind: 'outside', waitingOn: 'CI' },
  read: { state: 'read', toRead: 'result', waitingOn: 'The result is ready' },
  done: { state: 'done' },
};
const OWN_REPORTS = {
  working: { state: 'working', now: 'My subtasks fix their parts', at: AT },
  waiting: { state: 'waiting', waiting_kind: 'task', waiting_on: 'Its subtasks', at: AT },
  none: undefined,
} as const;

describe('a leader reads Needs you only for a question it can name', () => {
  for (const [ownName, report] of Object.entries(OWN_REPORTS)) {
    for (const [workerName, worker] of Object.entries(WORKERS)) {
      for (const beside of ['alone', 'beside a working worker'] as const) {
        it(`own report ${ownName}, worker ${workerName}, ${beside}`, () => {
          const lead = task('lead', undefined, undefined, report ? { status_report: report } as Partial<Task> : {});
          const tasks = [lead, task('w1', 'lead', worker, worker?.state === 'done' ? { phase: 'COMPLETE' } : worker ? {} : { phase: 'NEED_ACTION' })];
          if (beside !== 'alone') tasks.push(task('w2', 'lead', WORKERS.working));
          const { status } = statusOf(lead, facts(tasks), childrenByParent(tasks), NOW);
          if (status.state === 'needs') expect(!!status.ask?.trim() || !!status.asks?.length, JSON.stringify(status)).toBe(true);
          // A worker's question makes the leader Needs you exactly when it rolls up.
          if (askRollsUp(worker)) expect(status.state).toBe('needs');
          // A worker running its turn with an approval up still works, for its leader too.
          if (approvalAtWork(worker)) expect(status.state).toBe('working');
        });
      }
    }
  }

  it('the reported case: a worker waiting on an approval leaves its leader on its own Working report', () => {
    const lead = task('lead', undefined, undefined, { status_report: OWN_REPORTS.working } as Partial<Task>);
    const tasks = [lead, task('w1', 'lead', WORKERS.approval), task('w2', 'lead', WORKERS.waiting)];
    const f = facts(tasks);
    // Its own turn is running and says Working: that is what it reads, never Needs you with no ask.
    f.sessions.set('s-lead', { processStatus: 'running' });
    const { status, own } = statusOf(lead, f, childrenByParent(tasks), NOW);
    expect(own?.state).toBe('working');
    expect(status.state).toBe('working');
    expect(status.ask).toBeUndefined();
    expect(status.now).toBe(own?.now);
  });

  it('the pure rule and the roll-up agree on every worker kind', () => {
    const own: UserStatus = { state: 'waiting', kind: 'task', waitingOn: 'Its workers' };
    for (const [name, worker] of Object.entries(WORKERS)) {
      if (!worker) continue;
      const carried = rollUpAsks([{ id: 'w', title: 'W', phase: worker.state === 'done' ? 'COMPLETE' : 'IN_PROGRESS', user_status: worker }]);
      const next = workerStatus({ ...own, ...(carried.length ? { asks: carried } : {}) }, [worker]);
      expect(next.state === 'needs', name).toBe(carried.length > 0);
    }
  });

  it('the pure rule never gives Needs you without the asks it names, whatever its input', () => {
    const owns: UserStatus[] = [{ state: 'working' }, { state: 'waiting', kind: 'task', waitingOn: 'x' }, { state: 'read', toRead: 'result' }];
    const kinds = Object.values(WORKERS).filter(Boolean);
    for (const own of owns) for (const a of kinds) for (const b of kinds) {
      const next = workerStatus(own, [a, b]);
      if (next.state === 'needs') expect(!!next.ask || !!next.asks?.length, JSON.stringify([own, a, b])).toBe(true);
    }
  });

  it('a worker idle on an approval is named in its leader\'s wait, never as Needs you', () => {
    // (A leader already waiting on a task keeps its own words, as for any wait on its workers.)
    const next = workerStatus({ state: 'read', toRead: 'turn' }, [WORKERS.approval]);
    expect(next).toMatchObject({ state: 'waiting', waitingOn: 'A worker waits on your approval' });
  });
});
