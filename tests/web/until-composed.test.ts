import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { untilComposed, watchComposing } from '../../web/src/utils/until-composed';

const { document, Event } = parseHTML('<!doctype html><html><body></body></html>');
watchComposing(document as unknown as Document);
const say = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true }));
let box: HTMLElement;
let done: boolean;
const wait = () => { done = false; void untilComposed()?.then(() => { done = true; }); };

beforeEach(() => { vi.useFakeTimers(); box = document.body.appendChild(document.createElement('div')) as unknown as HTMLElement; });
afterEach(async () => { box.remove(); await vi.advanceTimersByTimeAsync(2_000); vi.useRealTimers(); });

describe('a wait for the word an input method is composing', () => {
  it('is none when nothing is composed, and ends a moment after the word is picked', async () => {
    expect(untilComposed()).toBeNull();
    say(box, 'compositionstart');
    wait();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(done).toBe(false);
    say(box, 'compositionend');
    await vi.advanceTimersByTimeAsync(79);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(untilComposed()).toBeNull();
  });

  it('covers the next word too when it begins before the last one has settled', async () => {
    say(box, 'compositionstart');
    wait();
    say(box, 'compositionend');
    await vi.advanceTimersByTimeAsync(40);
    say(box, 'compositionstart');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(done).toBe(false);
    expect(untilComposed()).not.toBeNull();
    say(box, 'compositionend');
    await vi.advanceTimersByTimeAsync(80);
    expect(done).toBe(true);
  });

  it('ends when the editor closes under the word, with no event for it', async () => {
    say(box, 'compositionstart');
    wait();
    box.remove();
    await vi.advanceTimersByTimeAsync(600);
    expect(done).toBe(true);
    expect(untilComposed()).toBeNull();
  });

  it('ends by itself on Android, whose keyboard holds the last word as composed after it is typed', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 15)' });
    say(box, 'compositionstart');
    wait();
    await vi.advanceTimersByTimeAsync(4_000);
    say(box, 'compositionupdate');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(done).toBe(true);
    say(box, 'compositionupdate'); // the same word goes on
    expect(untilComposed()).not.toBeNull();
    say(box, 'compositionend');
    vi.unstubAllGlobals();
  });
});
