/**
 * The reader's own input that ends a hold (web/src/utils/reader-hold-input.ts): his wheel, finger,
 * press and keys, and never input the hold says is not his (a card's own field over the text).
 * 2026-12-20: an open file card's passage hold heard only the wheel and the press, and a PageDown
 * inside it was put back.
 */
import { describe, expect, it } from 'vitest';
import { onReaderInput, READER_HOLD_INPUTS } from '../../web/src/utils/reader-hold-input';

describe('onReaderInput', () => {
  it('ends the hold on the reader\'s wheel, finger, press and keys', () => {
    expect([...READER_HOLD_INPUTS].sort()).toEqual(['keydown', 'pointerdown', 'touchstart', 'wheel']);
    const box = new EventTarget();
    const heard: string[] = [];
    onReaderInput(box, (e) => heard.push(e.type));
    for (const t of ['keydown', 'wheel', 'pointerdown', 'touchstart', 'scroll', 'keyup', 'pointermove']) box.dispatchEvent(new Event(t));
    expect(heard).toEqual(['keydown', 'wheel', 'pointerdown', 'touchstart']);
  });

  it('a key or press on what the hold ignores is not the reader moving the box', () => {
    const box = new EventTarget();
    const card = new EventTarget();
    let ended = 0;
    onReaderInput(box, () => { ended++; }, { ignore: (t) => t === card });
    // Dispatched on the box with the card as the target, as a key typed in the card's field reaches it.
    const typed = new Event('keydown');
    Object.defineProperty(typed, 'target', { value: card });
    box.dispatchEvent(typed);
    expect(ended).toBe(0);
    box.dispatchEvent(new Event('keydown'));
    expect(ended).toBe(1);
  });

  it('listens in the capture phase when asked, and stops listening once let go', () => {
    const box = new EventTarget();
    const seen: Array<boolean | undefined> = [];
    const add = box.addEventListener.bind(box);
    box.addEventListener = ((t: string, l: EventListenerOrEventListenerObject, o?: AddEventListenerOptions | boolean) => {
      seen.push(typeof o === 'object' ? o.capture : o);
      add(t, l, o);
    }) as typeof box.addEventListener;
    let ended = 0;
    const off = onReaderInput(box, () => { ended++; }, { capture: true });
    expect(seen).toEqual([true, true, true, true]);
    off();
    box.dispatchEvent(new Event('keydown'));
    expect(ended).toBe(0);
  });
});
