/**
 * The page side of the speed budgets (web/src/utils/client-budgets.ts), on a fake clock and fake
 * frames: a measure ends only once the frame after its end has been drawn (a frame, then a task),
 * Cmd+N's measure waits for its composer and gives up on one that never comes, a measure the page
 * was hidden during is dropped, and the window leaves the page once per flush (nothing when
 * empty), never per sample. The key budget's hook (input-latency-monitor.ts) counts a key only
 * when its `input` changed the box, once.
 */
import { describe, it, expect } from 'vitest';
import { createClientBudgets, type BudgetSender } from '../../web/src/utils/client-budgets';
import { initInputLatencyMonitor } from '../../web/src/utils/input-latency-monitor';
import { DRAFT_COMPOSER, newTaskComposerReady } from '../../web/src/keyboard/new-task-ready';
import type { BudgetReport } from '../../src/core/usage-watch/client-budgets';

function harness() {
  let t = 1_000;
  let hidden = false;
  const frames: Array<() => void> = [];
  const tasks: Array<() => void> = [];
  const sent: Array<{ report: BudgetReport; how: 'live' | 'beacon' }> = [];
  const send: BudgetSender = (report, how) => { sent.push({ report, how }); };
  const notes: Array<{ message: string; data: Record<string, unknown> }> = [];
  const b = createClientBudgets({
    note: (message, data) => { notes.push({ message, data }); },
    now: () => t,
    raf: (cb) => { frames.push(cb); },
    task: (cb) => { tasks.push(cb); },
    hidden: () => hidden,
    send,
  });
  /** One frame: its callbacks at `at`, then the tasks they posted `drawMs` later (style, layout, paint). */
  const frame = (at: number, drawMs = 4) => {
    t = at;
    for (const cb of frames.splice(0)) cb();
    t = at + drawMs;
    for (const cb of tasks.splice(0)) cb();
  };
  return {
    b, sent, frame, frames, notes,
    setTime: (v: number) => { t = v; },
    hide: (v: boolean) => { hidden = v; if (v) b.noteHidden(); },
    stats: () => { b.flush('live'); return sent.at(-1)?.report.stats; },
  };
}

describe('createClientBudgets', () => {
  it('a measure ends after the frame that follows its end is drawn, from its own start', () => {
    const h = harness();
    // A send pressed at 1,000 (the key's own time), the server's answer at 1,150.
    const m = h.b.start('send', 1_000);
    h.setTime(1_150);
    m.done();
    m.done(); // a second end is the same measure
    expect(h.sent).toHaveLength(0);
    h.frame(1_160); // the frame's callbacks at 1,160, its paint done at 1,164
    expect(h.stats()?.send).toMatchObject({ n: 1, max: 164, over: 0 });
  });

  it('a start later than now (another clock) or none starts now', () => {
    const h = harness();
    h.setTime(2_000);
    h.b.start('send', 9_999).done();
    h.frame(2_010);
    expect(h.stats()?.send?.max).toBe(14);
  });

  it('Cmd+N waits for its composer on screen, then that frame drawn', () => {
    const h = harness();
    let ready = false;
    h.setTime(1_010);
    h.b.until('newTask', 1_000, () => ready);
    h.frame(1_016);
    h.frame(1_033);
    ready = true;
    // Ready in this frame's callbacks: this frame draws it, and the task after its paint (1,054)
    // ends the measure, not another frame (which read 1,070, one frame too many).
    h.frame(1_050);
    h.frame(1_066);
    expect(h.stats()?.newTask).toMatchObject({ n: 1, max: 54 });
  });

  it('Cmd+N with the composer ready at the key waits for the next frame, drawn', () => {
    const h = harness();
    h.setTime(1_005);
    h.b.until('newTask', 1_000, () => true);
    h.frame(1_016);
    expect(h.stats()?.newTask).toMatchObject({ n: 1, max: 20 });
  });

  it('a composer that never comes is no sample', () => {
    const h = harness();
    h.b.until('newTask', 1_000, () => false);
    for (let at = 1_016; at < 12_000; at += 1_000) h.frame(at);
    expect(h.frames).toHaveLength(0); // it stopped looking
    expect(h.stats()).toBeUndefined();
    // It says so, once: a Cmd+N whose composer never came is never silent.
    expect(h.notes).toEqual([{ message: 'newTask never ready', data: expect.objectContaining({ waitedMs: expect.any(Number) }) }]);
  });

  it('a measure over its budget says where its time went, step by step, and one within says nothing', () => {
    const h = harness();
    const m = h.b.start('send', 1_000);
    h.setTime(1_030); m.mark('hints');
    h.setTime(1_040); m.mark('bubble');
    h.setTime(1_190); m.mark('rpc');
    m.done();
    h.frame(1_230); // painted at 1,234
    expect(h.notes).toEqual([{ message: 'send over budget', data: { ms: 234, budget: 200, steps: { hints: 30, bubble: 10, rpc: 150 }, paint: 44, frame: 4 } }]);
    h.setTime(2_000);
    const fast = h.b.start('send', 2_000);
    h.setTime(2_050); fast.mark('rpc'); fast.done();
    h.frame(2_060);
    expect(h.notes).toHaveLength(1);
    // A Cmd+N over its budget says so too (no steps: its measure has none).
    h.setTime(3_000);
    h.b.until('newTask', 3_000, () => true);
    h.frame(3_200);
    expect(h.notes.at(-1)).toEqual({ message: 'newTask over budget', data: { ms: 204, budget: 150 } });
  });

  it('a page switch that filled late says from, to and each stage, and waits for the page to fill', () => {
    const h = harness();
    let present = false;
    let filled = false;
    // Clicked at 1,000, the route committed at 1,180 (the transition render), its box at once.
    h.setTime(1_180);
    present = true;
    h.b.until('pageSwitch', 1_000, () => present, { data: { from: 'home', to: 'org' }, committed: 1_180, filled: () => filled });
    h.frame(1_200); // the box's frame drawn at 1,204: the measure is 204 ms
    h.frame(1_216);
    h.frame(1_400); // a long frame while the chats mount
    filled = true;
    h.frame(1_416); // filled, drawn at 1,420
    expect(h.stats()?.pageSwitch).toMatchObject({ n: 1, max: 204 });
    // Shown in time, filled late: a line of its own kind.
    expect(h.notes).toEqual([{ message: 'pageSwitch filled late', data: {
      ms: 204, budget: 300, from: 'home', to: 'org',
      steps: { commit: 180, present: 0, paint: 24 }, filled: 420, longestFrame: 184,
    } }]);
  });

  it('a page switch complete as it showed is filled in that frame; the first frame after the paint counts', () => {
    const h = harness();
    // Clicked at 1,000, committed at 1,300, complete at once: filled is the shown time.
    h.setTime(1_300);
    h.b.until('pageSwitch', 1_000, () => true, { data: { from: 'home', to: 'notes' }, committed: 1_300, filled: () => true });
    h.frame(1_310);
    expect(h.notes).toEqual([{ message: 'pageSwitch over budget', data: {
      ms: 314, budget: 300, from: 'home', to: 'notes',
      steps: { commit: 300, present: 0, paint: 14 }, filled: 314, longestFrame: 0,
    } }]);
    // Shown at once, then a long first frame before it fills: that frame is the longest.
    h.notes.length = 0;
    let filled = false;
    h.setTime(2_000);
    h.b.until('pageSwitch', 2_000, () => true, { data: { from: 'notes', to: 'org' }, committed: 2_000, filled: () => filled });
    h.frame(2_010);
    h.frame(2_900);
    filled = true;
    h.frame(2_916);
    expect(h.notes[0]).toMatchObject({ message: 'pageSwitch filled late', data: { ms: 14, filled: 920, longestFrame: 890 } });
  });

  it('a page switch stopped before it drew: carried on, nothing; left, a wait over budget is its time', () => {
    const h = harness();
    // A route that only redirects: the next switch carries it on.
    h.setTime(1_100);
    const first = h.b.until('pageSwitch', 1_000, () => false, { data: { from: 'home', to: 'cron' }, committed: 1_100, filled: () => true });
    h.frame(1_116);
    expect(first.waiting()).toBe(true);
    first.stop(false);
    expect(first.waiting()).toBe(false);
    h.frame(1_132);
    expect(h.stats()?.pageSwitch).toBeUndefined();
    expect(h.notes).toEqual([]);
    // Org still loading 700 ms after the click when he clicked Home: that wait is its time.
    h.setTime(2_100);
    const left = h.b.until('pageSwitch', 2_000, () => false, { data: { from: 'home', to: 'org' }, committed: 2_100, filled: () => true });
    h.frame(2_200);
    h.setTime(2_700);
    left.stop(true);
    expect(h.stats()?.pageSwitch).toMatchObject({ n: 1, max: 700 });
    expect(h.notes).toEqual([{ message: 'pageSwitch left before shown', data: { waitedMs: 700, budget: 300, from: 'home', to: 'org' } }]);
    // Left 200 ms after its click: nothing kept, nothing said.
    h.notes.length = 0;
    h.setTime(3_100);
    const quick = h.b.until('pageSwitch', 3_000, () => false, { data: { from: 'home', to: 'notes' }, committed: 3_100, filled: () => true });
    h.setTime(3_200);
    quick.stop(true);
    expect(h.notes).toEqual([]);
  });

  it('a page switch stopped after it drew keeps its time; a late one says it was left before it filled', () => {
    const h = harness();
    h.setTime(2_400);
    const late = h.b.until('pageSwitch', 2_000, () => true, { data: { from: 'home', to: 'org' }, committed: 2_400, filled: () => false });
    h.frame(2_410);
    expect(late.waiting()).toBe(false);
    late.stop(true);
    expect(h.stats()?.pageSwitch).toMatchObject({ n: 1, max: 414 });
    expect(h.notes).toEqual([{ message: 'pageSwitch over budget', data: expect.objectContaining({ ms: 414, filled: null, left: true }) }]);
    // One shown in time says nothing.
    h.notes.length = 0;
    h.setTime(3_000);
    const quick = h.b.until('pageSwitch', 3_000, () => true, { data: { from: 'org', to: 'home' }, committed: 3_000, filled: () => false });
    h.frame(3_010);
    quick.stop(true);
    expect(h.notes).toEqual([]);
  });

  it('a page switch drawn late and hidden before it filled keeps its time and says so', () => {
    const h = harness();
    h.setTime(1_500);
    h.b.until('pageSwitch', 1_000, () => true, { data: { from: 'home', to: 'tasks' }, committed: 1_500, filled: () => false });
    h.frame(1_510);
    h.hide(true);
    h.frame(1_530);
    expect(h.stats()?.pageSwitch).toMatchObject({ n: 1, max: 514 });
    expect(h.notes).toEqual([{ message: 'pageSwitch over budget', data: expect.objectContaining({ ms: 514, filled: null, hidden: true }) }]);
  });

  it('drops a measure the page was hidden during', () => {
    const h = harness();
    const m = h.b.start('send', 1_000);
    h.hide(true);
    h.setTime(5_000);
    h.hide(false);
    m.done();
    h.frame(5_010);
    h.b.until('newTask', 900, () => true);
    h.frame(5_030);
    h.frame(5_040);
    expect(h.stats()).toBeUndefined();
    // A measure that starts after the page is back counts.
    h.setTime(6_000);
    h.b.start('send').done();
    h.frame(6_010);
    expect(h.stats()?.send?.n).toBe(1);
  });

  it('drops a measure that began while the page was hidden: its frame comes only once the person is back', () => {
    const h = harness();
    h.hide(true);
    h.setTime(2_000);
    const m = h.b.start('send');
    h.setTime(2_031);
    m.mark('rpc');
    m.done();
    h.hide(false);
    h.frame(149_140); // the first frame of the page back in front, minutes later
    // One the page is shown again before its answer: it began unseen all the same.
    h.hide(true);
    h.setTime(150_000);
    const late = h.b.start('send');
    h.hide(false);
    h.setTime(150_400);
    late.done();
    h.frame(150_410);
    expect(h.notes).toEqual([]);
    expect(h.stats()).toBeUndefined();
    // On a page in front that draws no frame as long, it is the person's wait: kept, over the budget.
    h.setTime(151_000);
    h.b.start('send').done();
    h.frame(153_000);
    expect(h.stats()?.send).toMatchObject({ n: 1, over: 1, max: 2_004 });
    expect(h.notes).toEqual([{ message: 'send over budget', data: expect.objectContaining({ ms: 2_004 }) }]);
  });

  it('records a finished sample and sends the window once per flush, nothing when empty', () => {
    const h = harness();
    h.b.flush('live');
    expect(h.sent).toHaveLength(0);
    for (const ms of [300, 700, 1_400]) h.b.record('chatOpen', ms);
    h.setTime(61_000);
    h.b.flush('beacon');
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ how: 'beacon', report: { windowMs: 60_000, stats: { chatOpen: { n: 3, p50: 700, max: 1_400, over: 1 } } } });
    h.b.flush('live');
    expect(h.sent).toHaveLength(1);
  });
});

describe('the key budget hook (input-latency-monitor.ts)', () => {
  class FakeDoc {
    listeners = new Map<string, Set<(e: Event) => void>>();
    addEventListener(type: string, l: (e: Event) => void) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type)!.add(l);
    }
    removeEventListener(type: string, l: (e: Event) => void) { this.listeners.get(type)?.delete(l); }
    emit(type: string, e: Partial<Event>) { for (const l of this.listeners.get(type) ?? []) l(e as Event); }
  }

  function keys() {
    const doc = new FakeDoc();
    const shown: number[] = [];
    let t = 1_000;
    const g = globalThis as Record<string, unknown>;
    const hadWindow = 'window' in g;
    if (!hadWindow) g.window = { location: { pathname: '/x' } };
    const frames: Array<() => void> = [];
    const stop = initInputLatencyMonitor({
      now: () => t, raf: (cb) => { frames.push(cb); }, report: () => {}, client: 'browser', target: doc,
      keyShown: (k) => { shown.push(k.at); },
    });
    const box = { tagName: 'TEXTAREA' };
    return {
      shown, box,
      key: (at: number, target: object = box) => { t = at + 2; doc.emit('keydown', { timeStamp: at, target } as unknown as Partial<Event>); },
      input: (target: object = box, isTrusted = true) => doc.emit('input', { target, isTrusted } as unknown as Partial<Event>),
      frame: () => { for (const cb of frames.splice(0)) cb(); },
      cleanup: () => { stop(); if (!hadWindow) delete g.window; },
    };
  }

  it('counts a key whose input changed the box, from the keydown\'s own time, once', () => {
    const k = keys();
    k.key(1_000);
    k.input();
    k.input(); // an IME's second input for the same key
    expect(k.shown).toEqual([1_000]);
    k.cleanup();
  });

  it('a key that changes nothing (an arrow, a shortcut) or an input elsewhere is no sample', () => {
    const k = keys();
    k.key(1_000);          // an arrow: no input follows
    k.key(1_100);
    k.input({ tagName: 'INPUT' }); // another box's input
    k.key(1_200, { tagName: 'DIV' }); // not editable
    k.input();
    expect(k.shown).toEqual([]);
    k.cleanup();
  });

  it('a key with no input by its frame (Enter that sends, Esc) owns no later input: a shortcut\'s text, dictation, a paste from the menu', () => {
    const k = keys();
    k.key(1_000); // Enter: the send empties the box later, no input of its own
    k.frame();
    k.input();    // seconds later, dictation or a menu paste into the same box
    expect(k.shown).toEqual([]);
    k.cleanup();
  });

  it('an input the page made itself is no key\'s', () => {
    const k = keys();
    k.key(1_000);
    k.input(k.box, false); // a synthetic input event (a shortcut inserting text)
    expect(k.shown).toEqual([]);
    k.cleanup();
  });
});

describe('the Cmd+N ready check (keyboard/new-task-ready.ts)', () => {
  const box = (value = '') => ({
    value, matches: (s: string) => s === DRAFT_COMPOSER, getClientRects: () => [{}] as unknown as DOMRectList, closest: () => null,
  });

  it('from a draft with words, the box it left is not the new composer; the new draft is', () => {
    const old = box('half a task');
    let active: ReturnType<typeof box> = old;
    const ready = newTaskComposerReady(old, () => active);
    expect(ready()).toBe(false); // the first look runs in the keydown, before the new draft opens
    active = box();
    expect(ready()).toBe(true);
  });

  it('an empty draft is the one Cmd+N reuses: ready at once', () => {
    const empty = box();
    expect(newTaskComposerReady(empty, () => empty)()).toBe(true);
  });

  it('anything but a draft composer on screen is not ready', () => {
    const other = { ...box(), matches: () => false };
    expect(newTaskComposerReady(null, () => other)()).toBe(false);
    const hidden = { ...box(), getClientRects: () => [] as unknown as DOMRectList };
    expect(newTaskComposerReady(null, () => hidden)()).toBe(false);
    expect(newTaskComposerReady(null, () => null)()).toBe(false);
  });
});
