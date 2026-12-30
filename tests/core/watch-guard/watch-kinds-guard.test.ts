/**
 * A new way to arm a watch must be one the watch guard looks at. Read off the ops an agent calls and
 * the schedules a job can have, so a new op with a time in its input fails here until it says which
 * kind (sources.ts), alarm or loop finds it when it stops.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../../src/ops/index.js';
import { listOps } from '../../../src/ops/registry.js';
import { BUILTIN_ALARMS } from '../../../src/core/health-monitor/alarms.js';
import { WATCH_LOOPS } from '../../../src/core/watch-guard/loops.js';
import { WATCHED_BY_ALARM, watchSources, type WatchReads } from '../../../src/core/watch-guard/sources.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');
/** An input that sets a time or a pace: the op may arm something that tells later. */
const TIMED = /^(?:every|every_.+|interval.*|schedule|at|when|until|.+_until|remind.*|due.*|deadline.*|check_after|expires.*|.+_at|after|in|not_before)$/;

/** What finds each one when it stops: a kind of sources.ts, `alarm:<id>` or `loop:<id>`. */
const FOUND_BY: Record<string, readonly string[]> = {
  trigger_create: ['trigger-stopped', 'trigger-unreadable', 'trigger-machine-fault', 'trigger-stalled', 'host-away', 'due-missed'],
  trigger_update: ['trigger-stopped', 'trigger-unreadable', 'trigger-machine-fault', 'trigger-stalled', 'host-away', 'due-missed'],
  task_watch: ['task-watch-unheard', 'loop:status-reconcile'],
  usage_watch: ['loop:real-use'],
  task_update: ['clock-late'],
  board_remind: ['clock-late'],
  org_report: ['loop:report-clock'],
  thread_update: ['loop:thread-recheck'],
};
/** A time in the input that arms nothing. */
const ARMS_NOTHING: Record<string, string> = {
  task_create: 'due_date is a date shown on the task',
  thread_file: 'at is when the user said it',
  health_alarm_set: 'muted_until ends a mute: the alarm judges again by itself',
  task_switch_engine: 'when picks now or the end of the turn',
  task_move: 'when picks now or the end of the turn',
  team_stop: 'when picks now or the end of the turn',
  hint_set: 'every_turns is a pace of a line in a message',
  router_route: 'deadline is a day written on the question card the user reads',
};

const kinds = watchSources({} as WatchReads);

describe('every way to arm a watch is looked at', () => {
  const timed = listOps().filter((op) => !op.tags?.readonly && Object.keys(op.input ?? {}).some((k) => TIMED.test(k)));

  it('an op whose input sets a time names what finds it when it stops', () => {
    const missing = timed.filter((op) => !(op.name in FOUND_BY) && !(op.name in ARMS_NOTHING))
      .map((op) => `${op.name} (${Object.keys(op.input ?? {}).filter((k) => TIMED.test(k)).join(', ')})`);
    expect(missing, 'give it a kind in watch-guard/sources.ts (or a heartbeat, loops.ts) and name it here; ARMS_NOTHING when the time arms nothing').toEqual([]);
  });

  it('what is named exists, and the lists name only real ops', () => {
    for (const [op, by] of Object.entries(FOUND_BY)) {
      expect(listOps().some((o) => o.name === op), op).toBe(true);
      for (const b of by) {
        if (b.startsWith('loop:')) expect(Object.keys(WATCH_LOOPS), op).toContain(b.slice(5));
        else if (b.startsWith('alarm:')) expect(BUILTIN_ALARMS.map((a) => a.id), op).toContain(b.slice(6));
        else expect(Object.keys(kinds), op).toContain(b);
      }
    }
    for (const op of Object.keys(ARMS_NOTHING)) expect(timed.map((o) => o.name), op).toContain(op);
    for (const alarm of Object.values(WATCHED_BY_ALARM)) expect(BUILTIN_ALARMS.map((a) => a.id)).toContain(alarm);
  });

  it('a new kind of schedule is judged by a source', () => {
    const text = fs.readFileSync(path.join(ROOT, 'src/core/cron/types.ts'), 'utf8');
    const schedules = [...new Set([...text.matchAll(/^\s*\| \{ kind: '([a-z]+)'/gm)].map((m) => m[1]))].sort();
    // at: clock-late. every, cron: routine-missed, routine-failing, and the trigger kinds.
    expect(schedules).toEqual(['at', 'cron', 'every']);
  });
});
