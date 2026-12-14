/**
 * Enter in a field of a block that draws what the field sends (reader-place.ts SENDS_INTO_ATTR: a chat
 * thread card's Reply row) holds that block's top, not the field's, for as long as the field is there
 * (web/src/components/sessions/reader-anchor.ts `press`).
 *
 * 2026-12-13: Enter made the field the held place, and his words drawn above it in the card moved the
 * whole card up by their height (99 px in the browser walk, chat-thread-card-reply.spec.ts).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act, useLayoutEffect } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { PRESS_MS, SEND_HOLD_MS, useReaderAnchor } from '../../web/src/components/sessions/reader-anchor';
import { SENDS_INTO_ATTR, sendsInto } from '../../web/src/components/sessions/reader-place';
import { chat, installPage, page, six, sixRows, type Chat } from './reader-anchor-model';

let pressTimers: Array<() => void> = [];
const realSetTimeout = globalThis.setTimeout;
beforeAll(installPage);
beforeEach(() => {
  page.reset();
  pressTimers = [];
  vi.spyOn(performance, 'now').mockImplementation(() => page.clock);
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((cb: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms === PRESS_MS) { pressTimers.push(cb); return 0; }
    return realSetTimeout(cb, ms, ...rest);
  }) as typeof setTimeout);
});
afterEach(() => vi.restoreAllMocks());

/** Row 3 as a card (top at 300 on screen) with a field laid over its fifth line, focused. */
function cardWithField(c: Chat, into: boolean): HTMLTextAreaElement {
  if (into) c.rows[3]!.setAttribute(SENDS_INTO_ATTR, '');
  const field = document.createElement('textarea');
  field.getBoundingClientRect = () => c.lines[3]![4]!.getBoundingClientRect();
  c.lines[3]![4]!.appendChild(field);
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => field });
  return field;
}
const enter = (el: Element, shift = false) => {
  const e = new window.Event('keydown', { bubbles: true });
  Object.defineProperty(e, 'key', { value: 'Enter' });
  Object.defineProperty(e, 'shiftKey', { value: shift });
  el.dispatchEvent(e);
};

describe('a send from a field in a block that draws it', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });
  async function mount(c: Chat) {
    const put: Array<[number, string]> = [];
    // One ref for the chat's life: a new one each render would read the place again at every commit.
    const boxRef = { current: c.box };
    function Probe(_p: { n: number }) {
      const a = useReaderAnchor({ boxRef, chat: 'c', reading: () => true, onPut: (by, why) => put.push([by, why]) }, true);
      useLayoutEffect(() => { a.settle(); });
      return null;
    }
    function Draws({ n, change }: { n: number; change: () => void }) { useLayoutEffect(() => { change(); }, [n]); return null; } // eslint-disable-line react-hooks/exhaustive-deps
    root = createRoot(document.createElement('div'));
    let n = 0;
    const draw = (change: () => void = () => {}) => act(async () => {
      n++;
      root!.render(createElement('div', null, createElement(Draws, { n, change }), createElement(Probe, { n })));
    });
    await draw();
    return { put, draw };
  }

  it('his words drawn above the field leave the block where it stands, while the field is there', async () => {
    const c = sixRows();
    const field = cardWithField(c, true);
    const { put, draw } = await mount(c);
    enter(field);
    // His words, drawn inside the card above the field: holding the field scrolled by 120.
    await draw(() => { c.above[3] = 120; });
    expect(put).toEqual([]);
    expect(c.state.scrollTop).toBe(1500);
    // The send still on its way past the press's moment: the block is still the place.
    pressTimers[0]!();
    await draw(() => { c.above[3] = 150; });
    expect(put).toEqual([]);
    // The row closed (the field left): the hold ends at the next moment, and the middle is the place again.
    field.remove();
    pressTimers[1]!();
    await draw(() => { c.above[3] = 170; });
    expect(put).toEqual([[20, 'commit']]);
  });

  it('a block taller than the view, its top above it: his words drawn above the field still leave it where it stands', async () => {
    // 2026-12-13, his long chat: the card was 769 px tall, its top 188 px above the view, and the
    // middle line stood under the field. Held by the middle, his words moved the card up by their
    // height (140 px; 99 px in the browser walk with a card 1334 px tall).
    const c = chat([0, 1, 2, 3, 4, 5].map(six), 2000);
    // Row 3 from -200 to 400 on screen; the field on its fifth line at 200; the middle (400) in row 4.
    // (The model draws what lands in a row at that row's very top: under the block's top, above the field.)
    const field = cardWithField(c, true);
    const { put, draw } = await mount(c);
    enter(field);
    await draw(() => { c.above[3] = 120; });
    expect(put).toEqual([]);
    expect(c.state.scrollTop).toBe(2000);
  });

  it('a field scrolled off above the view at the Enter: what it sends lands above the view, and the middle is held as before', async () => {
    // He typed, wheeled on to the next turn with the field still focused, then pressed Enter: held
    // by the block's top, every line he sees would move down by his words' height.
    const c = chat([0, 1, 2, 3, 4, 5].map(six), 2500);
    // Row 3 from -700 to -100 on screen, its field at -300; the middle (400) in row 4.
    const field = cardWithField(c, true);
    const { put, draw } = await mount(c);
    enter(field);
    await draw(() => { c.above[3] = 120; });
    expect(put).toEqual([[120, 'commit']]);
  });

  it('a field in no such block, in a row whose top is above the view: Enter holds the field', async () => {
    const c = chat([0, 1, 2, 3, 4, 5].map(six), 2000);
    const field = cardWithField(c, false);
    const { put, draw } = await mount(c);
    enter(field);
    await draw(() => { c.above[3] = 120; });
    expect(put).toEqual([[120, 'commit']]);
  });

  it('a row left open (a refused send) gives the middle back after SEND_HOLD_MS', async () => {
    const c = sixRows();
    const field = cardWithField(c, true);
    const { put, draw } = await mount(c);
    enter(field);
    await draw(() => { c.above[3] = 120; });
    expect(put).toEqual([]);
    // The field is still there well past the longest send: the next moment ends the hold.
    page.clock += SEND_HOLD_MS + 1;
    pressTimers[0]!();
    expect(pressTimers).toHaveLength(1);
    await draw(() => { c.above[3] = 150; });
    expect(put).toEqual([[30, 'commit']]);
  });

  it('Shift+Enter is a new line, not a send: the field is held, as a press on any control is', async () => {
    const c = sixRows();
    const field = cardWithField(c, true);
    const { put, draw } = await mount(c);
    enter(field, true);
    await draw(() => { c.above[3] = 120; });
    expect(put).toEqual([[120, 'commit']]);
  });

  it('a field in no such block: Enter holds the field, as a press on any control does', async () => {
    const c = sixRows();
    const field = cardWithField(c, false);
    const { put, draw } = await mount(c);
    enter(field);
    await draw(() => { c.above[3] = 120; });
    expect(put).toEqual([[120, 'commit']]);
  });

  it('sendsInto: only a field typed in sends into its block', () => {
    const block = document.createElement('section');
    block.setAttribute(SENDS_INTO_ATTR, '');
    const field = document.createElement('textarea');
    const key = document.createElement('button');
    block.append(field, key);
    expect(sendsInto(field)).toBe(block);
    expect(sendsInto(key)).toBeNull();
    expect(sendsInto(document.createElement('textarea'))).toBeNull();
  });
});
