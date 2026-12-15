/**
 * Child process of tests/core/host-slice-round-allocation.test.ts: how much a push round of a
 * host's copy allocates when nothing the copy holds changed (src/core/host-slice.ts
 * buildChangedHostSlice). Run with the collector off (BUN_JSC_useGC=0), so the process's resident
 * memory grows by everything the round allocated, garbage included.
 *
 * The home: 2,000 tasks (100 teams of 15 under a lead, 500 alone), 1,500 sessions over a few
 * hosts, 150 of them on this machine in the last day on team tasks, so this machine's copy holds
 * 150 sessions and 500 tasks with long descriptions past Latin-1 (about 1 MB of JSON, as the Mac's).
 * It prints one JSON line: the bytes a round grew by after an event with no write, after a write
 * to a task no copy holds (without and with the task store's own index of the new list), and a whole build's with nothing kept (every round's cost before), each
 * the median of ROUNDS.
 */
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '../..');
const home = process.env.HOME!;
if (!home || !process.env.OPEN_WALNUT_HOME?.startsWith(home) || os.homedir() !== home) throw new Error('run me with HOME and OPEN_WALNUT_HOME set to a temp dir');

const ROUNDS = 20;
const tm = await import(path.join(ROOT, 'src/core/task-manager.ts'));
const sdb = await import(path.join(ROOT, 'src/core/session-db.ts'));
const hs = await import(path.join(ROOT, 'src/core/host-slice.ts'));

// Words past Latin-1, as real descriptions hold: such a text is two bytes per character.
const words = (k: number, chars: number) => `step ${k} of the plan \u4e2d\u6587\u7684\u63cf\u8ff0 and its checks `.repeat(Math.ceil(chars / 40)).slice(0, chars);
const leads = await tm.addTasksBulk(Array.from({ length: 100 }, (_, i) => ({ title: `Team ${i}`, project: `project-${i % 10}`, status: 'todo', phase: 'IN_PROGRESS', priority: 'none', source: 'local', category: '', description: words(i, 1500) })) as never);
const workers: { id: string }[] = [];
for (let b = 0; b < 100; b += 20) {
  workers.push(...await tm.addTasksBulk(leads.slice(b, b + 20).flatMap((lead: { id: string; project: string }, j: number) => Array.from({ length: 14 }, (_, k) => ({
    title: `Worker ${b + j}.${k}`, project: lead.project, parent_task_id: lead.id, status: 'todo', phase: 'IN_PROGRESS', priority: 'none', source: 'local', category: '',
    description: words(k, 1500), note: words(k, 3000), summary: words(k, 300),
  }))) as never));
}
const loose = await tm.addTasksBulk(Array.from({ length: 500 }, (_, i) => ({ title: `Loose ${i}`, project: 'Home', status: 'todo', phase: 'TODO', priority: 'none', source: 'local', category: '', description: words(i, 800) })) as never);

const db = sdb.getDb()!;
const now = Date.now();
db.transaction(() => {
  for (let i = 0; i < 1_500; i++) {
    const local = i < 150;
    const last = new Date(now - (local ? i * 60_000 : (2 + (i % 40)) * 86_400_000)).toISOString();
    const taskId = local ? workers[i * 9 % workers.length]!.id : loose[i % loose.length]!.id;
    sdb.putSessionRow(db, {
      claudeSessionId: `sess-${i.toString(16).padStart(8, '0')}-4abc-8def-000000000000`, taskId, project: 'p',
      process_status: i % 3 === 0 ? 'running' : 'stopped', mode: 'bypass', provider: 'cli', engine: 'claude-code', type: 'exec',
      startedAt: last, lastActiveAt: last, last_status_change: last, messageCount: i, cwd: `/work/${i}`,
      host: local ? undefined : ['devbox-a', 'devbox-b', 'gpu-1'][i % 3], title: `Session ${i}`,
    } as never, {} as never, { insert: true });
  }
})();

// The median round, not the mean: on a loaded test host the process now and then grows during a
// round by more than the round allocates, the cause not pinned (2026-12-14, a guard run at load
// 105: a no-op round's mean was 0.31 MB where it is 0.00 MB run alone), while what the round
// itself allocates is the same every round.
const grew = async (before: () => Promise<void>, round: () => Promise<unknown>): Promise<number> => {
  const each: number[] = [];
  for (let i = 0; i < ROUNDS; i++) {
    await before();
    const r0 = process.memoryUsage().rss;
    await round();
    each.push(process.memoryUsage().rss - r0);
  }
  each.sort((a, b) => a - b);
  return Math.round((each[(ROUNDS - 1) >> 1]! + each[ROUNDS >> 1]!) / 2);
};

// Warm: the modules, the stores, every row's kept copy; the hash the daemon holds.
let held = (await hs.buildChangedHostSlice('__local__', null))!;
for (let i = 0; i < 3; i++) held = (await hs.buildChangedHostSlice('__local__', held.hash)) ?? held;
const json = hs.hostSliceJson(held).length;
let n = 0;
const pieces = await import(path.join(ROOT, 'src/core/host-slice-pieces.ts'));
const made0 = pieces._hostSlicePiecesMadeForTesting();
const scans0 = tm._storeStatsForTesting();
const noWrite = await grew(async () => {}, () => hs.buildChangedHostSlice('__local__', held.hash));
const tree = await import(path.join(ROOT, 'src/core/same-ask-tree.ts'));
// A write to a task no copy holds. The task store's own index of the new list (its frozen list,
// by id, by parent) is made once per change for every reader of the store, the status pass and
// the threads reads among them: made before the round, and measured with it as well.
const otherTaskWithIndex = await grew(
  async () => { await tm.updateTask(loose[n++ % loose.length]!.id, { summary: `round ${n}` }); },
  () => hs.buildChangedHostSlice('__local__', held.hash),
);
const otherTask = await grew(
  async () => {
    await tm.updateTask(loose[n++ % loose.length]!.id, { summary: `round ${n}` });
    const list = await tm.taskStoreSnapshot();
    tree.tasksByIdOf(list);
    tree.tasksByParentOf(list);
  },
  () => hs.buildChangedHostSlice('__local__', held.hash),
);
const made1 = pieces._hostSlicePiecesMadeForTesting();
const scans1 = tm._storeStatsForTesting();
// A whole build as every round made one before: nothing kept from the build before it.
const whole = await grew(async () => { pieces._forgetHostSlicePiecesForTesting(); hs._forgetHostSliceBuildsForTesting(); }, () => hs.buildHostSlice('__local__'));
const stats = hs._hostSliceBuildStatsForTesting();
const diag = { madeTasks: made1.tasks - made0.tasks, madeSessions: made1.sessions - made0.sessions, fullScans: scans1.fullScans - scans0.fullScans, copiedRows: scans1.copiedRows - scans0.copiedRows };
process.stdout.write(`${JSON.stringify({ sessions: held.sessions.length, tasks: held.tasks.length, json, noWrite, otherTask, otherTaskWithIndex, whole, stats, diag })}\n`);
process.exit(0);
