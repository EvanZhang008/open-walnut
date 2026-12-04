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
    expect(h.notes).toEqual([{ message: 'send over budget', data: { ms: 234, budget: 200, steps: { hints: 30, bubble: 10, rpc: 150 }, paint: 44 } }]);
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
      keyShown: (at) => { shown.push(at); },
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
