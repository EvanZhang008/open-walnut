/**
 * Every click is measured (web/src/utils/click-latency.ts), on a fake clock and fake frames:
 * `click` is the click's own time to its first frame drawn, `clickSettled` the time to the frame
 * after its last long frame once a quiet stretch passed (capped), a click over either budget logs
 * one line naming what was clicked (never its text) and the traced action it started, and a click
 * the page was hidden during, or a script's click, is not counted.
 */
import { describe, it, expect } from 'vitest';
import { parseHTML } from 'linkedom';
import { CAP_MS, QUIET_MS, createClickLatency, describeClickTarget } from '../../web/src/utils/click-latency';
import { CLIENT_BUDGETS, type BudgetName } from '../../src/core/usage-watch/client-budgets';

function harness() {
  let t = 1_000;
  let hidden = false;
  const frames: Array<() => void> = [];
  const tasks: Array<() => void> = [];
  const samples: Array<[BudgetName, number]> = [];
  const notes: Array<{ message: string; data: Record<string, unknown> }> = [];
  const c = createClickLatency({
    now: () => t,
    raf: (cb) => { frames.push(cb); },
    afterPaint: (then) => { frames.push(() => { const frameAt = t; tasks.push(() => then(t, frameAt)); }); },
    afterDispatch: () => () => {},
    recordClick: (ms) => { samples.push(['click', ms]); },
    chatDraws: () => ({ n: 0, renderMs: 0, commitMs: 0 }),
    hidden: () => hidden,
    record: (name, ms) => { samples.push([name, ms]); },
    note: (message, data) => { notes.push({ message, data }); },
    cause: () => () => ({ activePhases: ['ui:fullscreen-enter(+40ms)'] }),
  });
  /** One frame: its callbacks at `at`, then the tasks they posted `drawMs` later. */
  const frame = (at: number, drawMs = 4) => {
    t = at;
    for (const cb of frames.splice(0)) cb();
    t = at + drawMs;
    for (const cb of tasks.splice(0)) cb();
  };
  /** Frames every `every` ms from `from` until `to`. */
  const run = (from: number, to: number, every = 16) => { for (let at = from; at <= to; at += every) frame(at); };
  const click = (at: number, target: EventTarget | null = null, isTrusted = true) => c.onClick({ timeStamp: at, target, isTrusted });
  const of = (name: BudgetName) => samples.filter(([n]) => n === name).map(([, ms]) => ms);
  return {
    c, frame, run, click, of, notes, frames,
    setTime: (v: number) => { t = v; },
    hide: () => { hidden = true; c.noteHidden(); },
  };
}

describe('createClickLatency', () => {
  it('a fast click: its first frame drawn, settled there once a quiet stretch passes', () => {
    const h = harness();
    h.setTime(1_005); // the click waited 5 ms for the page
    h.click(1_000);
    h.frame(1_016); // drawn at 1,020
    expect(h.of('click')).toEqual([20]);
    expect(h.of('clickSettled')).toEqual([]); // not settled until QUIET_MS pass with no long frame
    h.run(1_032, 1_020 + QUIET_MS + 16);
    expect(h.of('clickSettled')).toEqual([20]);
    expect(h.notes).toEqual([]);
  });

  it('the work before the first frame counts in both numbers', () => {
    const h = harness();
    h.setTime(1_180); // the click's handler ran 180 ms before the page got to a frame
    h.click(1_000);
    h.frame(1_190);
    expect(h.of('click')).toEqual([194]);
    h.run(1_206, 1_500);
    expect(h.of('clickSettled')).toEqual([194]);
  });

  it('long frames after the first paint push settled to the frame after the last one', () => {
    const h = harness();
    h.setTime(1_002);
    h.click(1_000);
    h.frame(1_016); // painted 1,020
    h.frame(1_032);
    h.frame(1_232); // a 200 ms frame: a heavy render after the first paint
    h.frame(1_248);
    h.frame(1_398); // another, 150 ms
    h.run(1_414, 1_398 + QUIET_MS + 16);
    expect(h.of('click')).toEqual([20]);
    expect(h.of('clickSettled')).toEqual([398]);
    const line = h.notes.find((n) => n.message === 'click over budget');
    expect(line?.data).toMatchObject({ paintMs: 20, settledMs: 398, longFrames: 2, longestFrameMs: 200, activePhases: ['ui:fullscreen-enter(+40ms)'] });
  });

  it('a page that never goes quiet has no settled sample, and says so', () => {
    const h = harness();
    h.setTime(1_001);
    h.click(1_000);
    h.frame(1_016);
    for (let at = 1_100; at <= 1_000 + CAP_MS + 100; at += 80) h.frame(at); // every frame long
    expect(h.of('click')).toEqual([20]);
    expect(h.of('clickSettled')).toEqual([]);
    expect(h.notes[0]?.data).toMatchObject({ capped: true, paintMs: 20 });
    expect(h.notes[0]?.data.settledMs).toBeUndefined();
    expect(h.frames).toHaveLength(0); // the watch stopped
  });

  it('one gap longer than the cap (an alert, a sleep) is no work of the click', () => {
    const h = harness();
    h.setTime(1_001);
    h.click(1_000);
    h.frame(1_016);
    h.frame(1_032);
    h.frame(1_032 + CAP_MS + 500);
    h.run(1_032 + CAP_MS + 516, 1_032 + CAP_MS + 900);
    expect(h.of('click')).toEqual([20]);
    expect(h.of('clickSettled')).toEqual([]);
    expect(h.notes).toEqual([]);
    expect(h.frames).toHaveLength(0);
  });

  it('a label click forwarded to its input (same task, same time) is one click', () => {
    const h = harness();
    h.setTime(1_002);
    h.click(1_000);
    h.click(1_000);
    h.frame(1_016);
    h.run(1_032, 1_400);
    expect(h.of('click')).toEqual([20]);
    expect(h.of('clickSettled')).toEqual([20]);
  });

  it('a slow first paint is over budget and names the click and its traced action', () => {
    const h = harness();
    const { document } = parseHTML('<div class="session-panel-head" data-testid="session-panel-fullscreen-key"><button class="btn btn-icon panel-fs-btn" aria-label="Repaint the shed"><svg><path id="p"/></svg></button></div>');
    const path = document.getElementById('p');
    h.setTime(1_010);
    h.click(1_000, path);
    h.c.nameClick('fullscreen-yield', { type: 'message', timeStamp: 1_005 }); // not this click's handler
    h.c.nameClick('file-open', { type: 'click', timeStamp: 900 }); // another click's
    h.c.nameClick('fullscreen-enter', { type: 'click', timeStamp: 1_000 });
    h.c.nameClick('something-later', { type: 'click', timeStamp: 1_000 }); // the first name wins
    h.frame(1_400);
    h.run(1_416, 1_700);
    expect(h.of('click')).toEqual([404]);
    expect(h.notes).toHaveLength(1);
    expect(h.notes[0]?.data).toMatchObject({
      target: 'button.panel-fs-btn < div.session-panel-head', action: 'fullscreen-enter',
      paintMs: 404, budget: { paint: CLIENT_BUDGETS.click, settled: CLIENT_BUDGETS.clickSettled },
    });
    expect(JSON.stringify(h.notes)).not.toMatch(/shed/); // never the label's words
  });

  it('a script click is not counted, nor a click the page was hidden during', () => {
    const h = harness();
    h.click(1_000, null, false);
    h.run(1_016, 1_400);
    expect(h.of('click')).toEqual([]);

    h.setTime(2_000);
    h.click(2_000);
    h.frame(2_016);
    h.hide();
    h.run(2_032, 2_400);
    expect(h.of('click')).toEqual([20]);
    expect(h.of('clickSettled')).toEqual([]);
    expect(h.frames).toHaveLength(0);
  });

  it('a second click ends the first at its next frame, each measured from its own time', () => {
    const h = harness();
    h.setTime(1_001);
    h.click(1_000);
    h.frame(1_016); // first painted at 1,020
    h.frame(1_132); // a long frame: first busy until 1,132
    h.setTime(1_140);
    h.click(1_140);
    h.frame(1_150);
    h.run(1_166, 1_600);
    expect(h.of('click')).toEqual([20, 14]);
    // The first was cut short: a settle time that stopped early would read short, so it has none.
    expect(h.of('clickSettled')).toEqual([14]);
  });

  it('a label\'s click forwarded to its control (another time stamp) is still one click', () => {
    const h = harness();
    const input = { tagName: 'INPUT' } as unknown as EventTarget;
    const label = { control: input } as unknown as EventTarget;
    h.setTime(1_002);
    h.click(1_000, label);
    h.click(1_001, input);
    h.frame(1_016);
    h.run(1_032, 1_400);
    expect(h.of('click')).toEqual([20]);
    expect(h.of('clickSettled')).toEqual([20]);
  });

  it('a slow click cut short by the next still logs its slow first frame, with no settle time', () => {
    const h = harness();
    h.setTime(1_300);
    h.click(1_000);
    h.frame(1_310); // painted 1,314: 314 ms
    h.setTime(1_320);
    h.click(1_320);
    h.frame(1_330);
    h.run(1_346, 1_700);
    expect(h.of('click')).toEqual([314, 14]);
    expect(h.notes.find((n) => n.data.paintMs === 314)?.data).toMatchObject({ cut: true });
    expect(h.notes.find((n) => n.data.paintMs === 314)?.data.settledMs).toBeUndefined();
  });

  it('over-budget lines are capped per minute', () => {
    const h = harness();
    let at = 1_000;
    for (let i = 0; i < 40; i++) {
      h.setTime(at + 200);
      h.click(at);
      h.run(at + 210, at + 600);
      at += 1_000;
    }
    expect(h.of('click')).toHaveLength(40);
    expect(h.notes.filter((n) => n.message === 'click over budget')).toHaveLength(30);
    h.c.flushNotes(); // the page going hidden says how many it did not log
    expect(h.notes.some((n) => n.message === 'click over budget (more not logged)' && n.data.count === 10)).toBe(true);
  });
});

describe('describeClickTarget', () => {
  const doc = (html: string) => parseHTML(html).document;

  it('the control: tag, role and most specific class, and its parent\'s class; never text or a test id', () => {
    const d = doc('<ul class="todo-list" data-testid="host-profile-box-one"><li role="option" class="task-row selected" title="Water the beds" data-testid="row-waterbeds"><span id="s">Water the beds</span></li></ul>');
    expect(describeClickTarget(d.getElementById('s'))).toBe('li[option].task-row < ul.todo-list');
  });

  it('a container role is where the click is, not the control: the clicked element is named', () => {
    const d = doc('<div role="dialog" class="settings-dialog"><span id="x">words</span></div>');
    expect(describeClickTarget(d.getElementById('x'))).toBe('span < div.settings-dialog');
  });

  it('a text node is its element; no element is (none)', () => {
    const d = doc('<div><button class="send-btn">Send now</button></div>');
    expect(describeClickTarget(d.querySelector('button')!.firstChild)).toBe('button.send-btn');
    expect(describeClickTarget(null)).toBe('(none)');
  });
});
