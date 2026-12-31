/**
 * A task's search document waits out its cooldown only for what Walnut writes at a turn's end
 * (src/core/search/task-doc-wait.ts, wiring.ts TASK_REINDEX_MIN_INTERVAL_MS).
 *
 * 2026-12-31: every turn rewrote the task's summary and note 2 to 4 times, each a document written into
 * the index, whose files were the server's largest writer. What a person looks a task up by, and a note
 * someone writes, must still be found within seconds.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { EventBus, EventNames } from '../../../src/core/event-bus.js';
import { addNote, addTask, compareAndSetNote, getTask, updateNote, updateSummary, updateTask } from '../../../src/core/task-manager.js';
import { taskToDoc } from '../../../src/core/search/serializers.js';
import { createTaskHeadWatch, newestTaskDoc, tasksLeftWaiting } from '../../../src/core/search/task-doc-wait.js';
import { getSearchV2Index, resetSearchV2IndexForTests, startSearchV2Wiring, type SearchV2Wiring } from '../../../src/core/search/wiring.js';
import type { Task } from '../../../src/core/types.js';

const made = (over: Partial<Task> = {}): Task => ({ id: 't-1', title: 'Repaint the quay sign', description: 'Two coats.', project: 'marina', tags: ['team:paint'], ...over }) as Task;

describe('createTaskHeadWatch', () => {
  it('says a change of the title, description, project or tags, and of nothing else', () => {
    const changed = createTaskHeadWatch(() => null);
    expect(changed(made())).toBe(true);
    expect(changed(made())).toBe(false);
    expect(changed(made({ note: 'rewritten at the end of a turn', summary: 'also this', phase: 'NEED_ACTION' } as Partial<Task>))).toBe(false);
    for (const over of [{ title: 'Repaint the pier sign' }, { description: 'Three coats.' }, { project: 'pier' }, { tags: ['team:wood'] }, { tags: [] }, { plugin_only: 'acme' }] as Partial<Task>[]) {
      expect(changed(made(over)), JSON.stringify(over)).toBe(true);
      expect(changed(made()), 'and back').toBe(true);
    }
  });

  it('a task not seen since the start is judged by its document', () => {
    const doc = taskToDoc(made({ summary: 'what the last turn did', note: 'long' } as Partial<Task>))! as { title: string; summary: string; meta: string };
    const fresh = () => createTaskHeadWatch(() => doc);
    const turn = { summary: 'what the last turn did' } as Partial<Task>;
    expect(fresh()(made({ ...turn, note: 'newer' } as Partial<Task>))).toBe(false);
    expect(createTaskHeadWatch(() => { throw new Error('locked'); })(made(turn)), 'a document that cannot be read').toBe(true);
    for (const over of [{ title: 'Repaint the pier sign' }, { description: 'Three coats.' }, { description: 'Two' }, { description: '' }, { project: 'pier' }, { tags: ['team:wood'] }, { tags: [] }] as Partial<Task>[]) {
      expect(fresh()(made({ ...turn, ...over })), JSON.stringify(over)).toBe(true);
    }
  });
});

describe('the search wiring', () => {
  let bus: EventBus;
  let wiring: SearchV2Wiring | null = null;
  beforeAll(() => { process.env.WALNUT_SEARCH_V2_SEMANTIC = '0'; });
  afterEach(async () => { await wiring?.stop(); wiring = null; });
  afterAll(() => { delete process.env.WALNUT_SEARCH_V2_SEMANTIC; resetSearchV2IndexForTests(); });

  async function until(check: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 20_000;
    while (!check() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    expect(check(), what).toBe(true);
  }

  it('holds a turn\'s own note, and sends a new title or a note someone wrote at once with it', async () => {
    bus = new EventBus();
    wiring = startSearchV2Wiring(bus, { firstPassDelayMs: null });
    const index = getSearchV2Index();
    const { task } = await addTask({ title: 'Repaint the quay sign', project: 'marina' });
    const doc = () => index.getDoc('task', task.id);
    bus.emit(EventNames.TASK_CREATED, { task }, ['*'], { source: 'test' });
    await until(() => doc() !== null, 'a new task is indexed at once');

    const turnEnds = async (note: string) => {
      const { task: after, updated } = await compareAndSetNote(task.id, (await getTask(task.id)).note ?? '', note);
      expect(updated).toBe(true);
      bus.emit(EventNames.TASK_UPDATED, { task: after, fields: ['note'] }, ['*'], { source: 'test' });
    };
    await turnEnds('first quillberry note');
    // A second task, queued after it: once it is in, the flush that would have carried the note has run.
    const { task: other } = await addTask({ title: 'Oil the winch', project: 'marina' });
    bus.emit(EventNames.TASK_CREATED, { task: other }, ['*'], { source: 'test' });
    await until(() => index.getDoc('task', other.id) !== null, 'the flush after the note ran');
    expect(doc()!.note).not.toContain('quillberry');

    const { task: renamed } = await updateTask(task.id, { title: 'Repaint the pier sign' });
    bus.emit(EventNames.TASK_UPDATED, { task: renamed }, ['*'], { source: 'test' });
    await until(() => doc()!.title === 'Repaint the pier sign', 'a new title is indexed at once');
    expect(doc()!.note).toContain('quillberry');

    await updateNote(task.id, 'a brindlewort note written by hand');
    await until(() => doc()!.note.includes('brindlewort'), 'a note someone wrote is indexed at once');
    await addNote(task.id, 'a sorrelwick line');
    await until(() => doc()!.note.includes('sorrelwick'), 'an entry someone added is indexed at once');
    await updateSummary(task.id, 'a hazelmoor summary');
    await until(() => doc()!.summary.includes('hazelmoor'), 'a summary someone wrote is indexed at once');
  }, 90_000);

  it('a note that waited when the server stopped goes in after the next start', async () => {
    bus = new EventBus();
    wiring = startSearchV2Wiring(bus, { firstPassDelayMs: null });
    const { task } = await addTask({ title: 'Grease the slipway', project: 'marina' });
    bus.emit(EventNames.TASK_CREATED, { task }, ['*'], { source: 'test' });
    await until(() => getSearchV2Index().getDoc('task', task.id) !== null, 'indexed');
    const { task: after } = await compareAndSetNote(task.id, '', 'a tarnwick note');
    bus.emit(EventNames.TASK_UPDATED, { task: after, fields: ['note'] }, ['*'], { source: 'test' });
    await wiring.stop();
    expect(getSearchV2Index().getDoc('task', task.id)!.note).not.toContain('tarnwick');

    // The next server, with a cooldown short enough to see it end.
    wiring = startSearchV2Wiring(bus, { firstPassDelayMs: null, taskMinIntervalMs: 1_000 });
    await wiring.firstPass();
    await until(() => getSearchV2Index().getDoc('task', task.id)!.note.includes('tarnwick'), 'the note that waited is indexed');
  }, 90_000);

  it('finds what waited however long no server ran, with a document written since the start', async () => {
    const index = getSearchV2Index();
    for (const { ref } of index.db.prepare(`SELECT ref FROM doc WHERE kind = 'task'`).all() as Array<{ ref: string }>) index.remove('task', ref);
    const HOUR = 3_600_000;
    const stopped = Date.now() - 10 * HOUR;
    const at = (ms: number) => new Date(ms).toISOString();
    const waited = made({ id: 't-waited', updated_at: at(stopped - 60_000) } as Partial<Task>);
    const written = made({ id: 't-written', updated_at: at(stopped - 120_000) } as Partial<Task>);
    const old = made({ id: 't-old', updated_at: at(stopped - 30 * HOUR) } as Partial<Task>);
    index.upsert({ ...taskToDoc(waited)!, updatedAt: stopped - 600_000 });
    index.upsert(taskToDoc(written)!);
    const newest = newestTaskDoc(index.db);
    const since = made({ id: 't-since', updated_at: at(Date.now()) } as Partial<Task>);
    index.upsert(taskToDoc(since)!);
    // Not in the index and long untouched: a task the index leaves out is not asked for at every start.
    expect(await tasksLeftWaiting(index.db, [waited, written, old, since], newest, HOUR / 2)).toEqual([{ id: 't-waited', now: false }]);
    // Its turn's summary waits as its note does; a rename in the last seconds before the stop does not.
    const left = (over: Partial<Task>) => tasksLeftWaiting(index.db, [made({ ...waited, ...over })], newest, HOUR / 2);
    expect(await left({ summary: 'what the turn did' } as Partial<Task>)).toEqual([{ id: 't-waited', now: false }]);
    for (const over of [{ title: 'Repaint the pier sign' }, { description: 'Three coats.' }, { tags: [] }] as Partial<Task>[]) {
      expect(await left(over), JSON.stringify(over)).toEqual([{ id: 't-waited', now: true }]);
    }
  });
});
