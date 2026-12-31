import { describe, expect, it } from 'vitest';
import { bindDecisionOwner, resolveDecisionOwner, toldAnswered } from '../../src/core/decision-owner.js';
import type { Task } from '../../src/core/types.js';
import type { StatusReport } from '../../src/core/user-status.js';

const task = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, project: 'Juniper', parent_task_id: 'root',
  phase: 'NEED_ACTION', status: 'todo', user_status: { state: 'needs', source: 'session', ask: `Choose the release plan for ${id}?`, decision: { id: `ask-${id.repeat(4)}`, key: id } }, ...over } as Task);
const root = task('root', { parent_task_id: undefined });
const report = (same_as: string): StatusReport => ({ state: 'needs', ask: 'Confirm the already owned release decision?', same_as, at: '2026-11-15T00:00:00Z' });

describe('a pointer through a task that gave way (sessions/standing-pointer.ts)', () => {
  const ASK = 'Confirm the already owned release decision?';
  const gaveWayTo = (keeper: string): Task => task('gave', {
    standing_asks: [{ ask: 'gave:status', with: `${keeper}:status`, at: '2026-11-15T00:00:00Z', node: keeper }],
    status_report: { ...report(keeper), decision_owner: { taskId: keeper, askKey: 'k', standing: `${keeper}:status` } },
    user_status: { state: 'waiting' },
  } as Partial<Task>);

  it('a teammate waiting on it keeps waiting on it', () => {
    const all = [root, gaveWayTo('elsewhere'), task('mate')];
    expect(resolveDecisionOwner(all[2]!, 'gave', all)).toMatchObject({ id: 'gave', ask: ASK });
  });

  it('never the place it gave way to: each would wait on the other and nobody would show it', () => {
    const all = [root, gaveWayTo('keeper'), task('keeper')];
    expect(resolveDecisionOwner(all[2]!, 'gave', all)).toBeUndefined();
  });
});

describe('explicit decision roots', () => {
  it('binds the current decision, including normalized empty areas', () => {
    const a = task('a', { router_area_id: '' }); const b = task('b');
    expect(bindDecisionOwner(a, report('b'), [root, a, b])?.decision_owner).toMatchObject({ taskId: 'b', decisionId: 'ask-bbbb' });
  });
  it('rejects another team, another area, live prompts and missing pointer roots', () => {
    const a = task('a');
    for (const b of [task('b', { parent_task_id: undefined, project: 'Maple' }), task('b', { router_area_id: 'x' }),
      task('b', { user_status: { state: 'needs', source: 'prompt', ask: 'Allow Bash?' } }),
      task('b', { status_report: report('c') })]) expect(bindDecisionOwner(a, report('b'), [root, a, b])).toBeNull();
  });
  it('resolves a bound intermediate owner to its new root without reviving the dependent ask', () => {
    const a = task('a'); const b = task('b'); const c = task('c');
    const ref = { taskId: 'b', decisionId: 'ask-bbbb', askKey: 'old' };
    b.status_report = { ...report('c'), ask_id: 'ask-bbbb', decision_owner: { taskId: 'c', decisionId: 'ask-cccc', askKey: 'old' } };
    b.user_status = { state: 'waiting', sameAsk: { id: 'c', title: 'c', ask: c.user_status!.ask!, key: '', stamp: '', at: report('c').at } };
    expect(resolveDecisionOwner(a, 'b', [root, a, b, c], ref)?.id).toBe('c');
    expect(bindDecisionOwner(a, report('b'), [root, a, b, c])?.same_as).toBe('c');
    // A rapid write targeting a root that leads back to self is refused under the shared writer lock.
    expect(bindDecisionOwner(c, report('b'), [root, a, b, c])).toBeNull();
    b.status_report.ask_id = 'ask-new1';
    expect(resolveDecisionOwner(a, 'b', [root, a, b, c], ref)).toBeUndefined();
  });
  it('follows an ordinary fold and rejects a cycle or a changed binding', () => {
    const a = task('a'); const b = task('b'); const c = task('c');
    b.status_report = { ...report(''), same_as: undefined, ask_id: 'ask-bbbb' };
    b.user_status = { state: 'waiting', sameAsk: { id: 'c', title: 'c', ask: c.user_status!.ask!, key: '', stamp: '', at: report('c').at } };
    expect(resolveDecisionOwner(a, 'b', [root, a, b, c], { taskId: 'b', decisionId: 'ask-bbbb', askKey: '' })?.id).toBe('c');
    b.user_status.sameAsk!.answered = true;
    b.status_report.decision_owner = { taskId: 'c', decisionId: 'ask-cccc', askKey: '' };
    c.phase = 'COMPLETE'; c.status = 'done'; c.user_status = { state: 'done' };
    expect(resolveDecisionOwner(a, 'b', [root, a, b, c], { taskId: 'b', decisionId: 'ask-bbbb', askKey: '' })).toMatchObject({ id: 'c', answered: true });
    b.user_status.sameAsk!.answered = undefined;
    c.phase = 'NEED_ACTION'; c.status = 'todo'; c.status_report = report('b');
    expect(bindDecisionOwner(a, report('b'), [root, a, b, c])).toBeNull();
  });
});

describe('a pointer an older Walnut stored with no decision id, its words cut to some of them', () => {
  // The real shape of such a key: the small words left out, plurals cut.
  const ASK = 'Shall I order the oak boards for the raised bed?', KEY = 'order oak board raised bed';
  const at = (h: number) => `2026-11-15T0${h}:00:00.000Z`;
  const owner = (since: string, over: Partial<StatusReport> = {}) => task('b', {
    status_report: { state: 'needs', ask: ASK, ask_id: 'ask-bbbb', ask_since: since, at: at(4), ...over }, user_status: { state: 'needs', source: 'session', ask: ASK, decision: { id: 'ask-bbbb', key: 'b' } } });
  const see = (b: Task, ref: object = {}) => resolveDecisionOwner(task('a'), 'b', [root, task('a'), b], { taskId: 'b', askKey: KEY, at: at(2), ...ref });
  it('holds while that task has asked this question since before the pointer was set, and not one it asked later', () => {
    expect(see(owner(at(1)))).toMatchObject({ id: 'b', ask: ASK });
    expect(see(owner(at(3)))).toBeUndefined();
    expect(see(owner(at(1)), { at: undefined })).toBeUndefined();
    expect(see(owner(at(1)), { decisionId: 'ask-cccc' })).toBeUndefined();
  });
  it('holds on a card of that task the same way, where one decision alone has waited since then', () => {
    const b = task('b', { user_status: { state: 'working' } } as Partial<Task>);
    const held = (...since: string[]) => () => ({ decisions: since.map((x, i) => ({ thread: `th-0a0b0c0${i}`, ask: `${ASK} (${i})`, open: true, since: x })), threads: [] });
    const now = (...since: string[]) => resolveDecisionOwner(task('a'), 'b', [root, task('a'), b], { taskId: 'b', askKey: KEY, at: at(2) }, held(...since));
    expect(now(at(1), at(3))).toMatchObject({ card: 'th-0a0b0c00' });
    expect(now(at(3))).toBeUndefined();
    expect(now(at(1), at(1))).toBeUndefined();
  });
});

describe('a pointer to a task that shows what it left for him at its close', () => {
  const ref = { taskId: 'b', decisionId: 'ask-bbbb', askKey: 'k' };
  const b = task('b', { status_report: { ...report(''), same_as: undefined, ask_id: 'ask-bbbb' }, user_status: { state: 'needs', source: 'session', ask: 'Left for you when this task was closed: order the twine', heldAsk: true } });
  const asking = (id: string) => () => ({ decisions: [{ thread: 'th-0a0b0c0d', ask: 'Which pot holds the basil?', id, open: true }], threads: [] });
  it('finds its question on a card of that task, and nowhere when the card asks another one', () => {
    const a = task('a');
    const now = (id: string) => resolveDecisionOwner(a, 'b', [root, a, b], ref, asking(id));
    expect(now('ask-bbbb')).toMatchObject({ id: 'b', card: 'th-0a0b0c0d' });
    expect(now('ask-cccc')).toBeUndefined();
  });
});

describe('the place of a pointer to a task that was told he answered there', () => {
  const TOLD = '2026-11-15T02:00:00.000Z';
  const pointed = (over: object = {}): StatusReport => ({ ...report('b'), decision_owner: { taskId: 'b', decisionId: 'ask-bbbb', askKey: 'k', at: report('b').at, told_at: TOLD, ...over } });
  const tasks = (over: Partial<Task> = {}) => new Map([['b', task('b', over)]]);
  const withdrawn = (at: string, over: object = {}): Partial<Task> => ({ asks_withdrawn: [{ key: 'k', ask: 'Which one?', at, ...over }] } as unknown as Partial<Task>);

  it('is answered, by its decision id, in the words of the asking task alone; one that is gone by its id', () => {
    expect(toldAnswered(pointed(), tasks())).toEqual({ id: 'b', title: 'b', ask: report('b').ask, decision: { id: 'ask-bbbb', key: 'ask-bbbb' }, answered: true });
    expect(toldAnswered(pointed(), new Map())).toMatchObject({ title: 'the task b', answered: true });
  });
  it('is none when it was not told, told of an end that is no answer, or names a card, a letter or another team', () => {
    for (const over of [{ told_at: undefined }, { apart: 'ended' }, { thread: 'th-0a0b0c0d' }, { letter: 'lt-1' }, { standing: 'b:status' }]) expect(toldAnswered(pointed(over), tasks()), JSON.stringify(over)).toBeUndefined();
  });
  it('is none once an answer given there was taken back after the note, not before it, nor one only told through that task', () => {
    expect(toldAnswered(pointed(), tasks(withdrawn('2026-11-15T03:00:00.000Z')))).toBeUndefined();
    expect(toldAnswered(pointed(), tasks(withdrawn('2026-11-15T01:00:00.000Z')))).toBeDefined();
    expect(toldAnswered(pointed(), tasks(withdrawn('2026-11-15T03:00:00.000Z', { via: { id: 'c', title: 'c' } })))).toBeDefined();
  });
  it('stays when the answer taken back is that of another question there: by the decision id where both carry one, else by the key of the pointed words', () => {
    const LATER = '2026-11-15T03:00:00.000Z';
    expect(toldAnswered(pointed(), tasks(withdrawn(LATER, { key: 'other' })))).toBeDefined();
    expect(toldAnswered(pointed(), tasks(withdrawn(LATER, { askId: 'ask-cccc' })))).toBeDefined();
    // The same decision, asked in other words since the pointer was set.
    expect(toldAnswered(pointed(), tasks(withdrawn(LATER, { key: 'other', askId: 'ask-bbbb' })))).toBeUndefined();
    expect(toldAnswered(pointed({ decisionId: undefined }), tasks(withdrawn(LATER, { askId: 'ask-bbbb' })))).toBeUndefined();
  });
});
