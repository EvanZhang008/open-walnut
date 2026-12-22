/**
 * The cut-off text's native tooltip (web/src/utils/truncation-peek.ts cutTip) is not looked for while
 * the rows move under a still pointer. Chromium sends pointerover each time the element under a
 * pointer that does not move changes, as a chat scrolls under it (a held PageUp, the wheel's frames) or
 * as new rows come in above; each one walked up to six ancestors with getComputedStyle, which right
 * after a step's commit lays out the new rows (2026-12-21: 0.34 to 0.66 s of a held PageUp's main
 * thread, findCutText under onOver). What a person sees stays: the tooltip of the text under the
 * still pointer is set once the rows are still (no pointerover, wheel or scroll for a moment), and at
 * once on the pointer's next move.
 */
import { parseHTML } from 'linkedom';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const html = `<!doctype html><html><body>
  <div class="chat">
    <div class="row"><span class="cut" id="a">The first cut-off line of a row</span></div>
    <div class="row"><span class="cut" id="b">The second cut-off line, scrolled under the pointer</span></div>
    <div class="row"><span class="cut" id="c">The third cut-off line</span></div>
    <div class="row"><span class="cut" id="d">The fourth cut-off line</span></div>
    <div class="row"><span class="cut" id="e">The fifth cut-off line</span></div>
    <div class="row"><span class="cut" id="f">The sixth cut-off line</span></div>
    <div class="row"><span class="cut" id="g">The seventh cut-off line</span></div>
    <div class="row"><span class="cut" id="h">The eighth cut-off line</span></div>
  </div>
  <div class="other-pane"><div class="row"><span class="cut" id="z">A line in another pane</span></div></div>
</body></html>`;

const g = globalThis as Record<string, unknown>;
const saved: Record<string, unknown> = {};
let doc: Document;
let win: Window & typeof globalThis;
let underPointer: Element | null = null;
const styles = vi.fn((el: Element) => ({
  textOverflow: el.classList.contains('cut') ? 'ellipsis' : 'clip',
  webkitLineClamp: 'none', visibility: 'visible', opacity: '1', whiteSpace: 'normal',
}) as unknown as CSSStyleDeclaration);

function send(type: string, target: Element, x: number, y: number, buttons = 0): void {
  const e = new win.Event(type, { bubbles: true });
  for (const [k, v] of Object.entries({ clientX: x, clientY: y, buttons, pointerType: 'mouse' })) Object.defineProperty(e, k, { value: v });
  target.dispatchEvent(e);
}
const el = (id: string) => doc.getElementById(id)!;

beforeAll(async () => {
  const parsed = parseHTML(html);
  win = parsed.window as unknown as Window & typeof globalThis;
  doc = parsed.document as unknown as Document;
  for (const k of ['window', 'document', 'Element', 'HTMLElement', 'Node', 'getComputedStyle', 'innerWidth']) saved[k] = g[k];
  g.window = win;
  g.document = doc;
  for (const k of ['Element', 'HTMLElement', 'Node']) g[k] = (win as unknown as Record<string, unknown>)[k];
  g.getComputedStyle = styles;
  g.innerWidth = 1200;
  // Each line is cut: its text is wider than its box.
  for (const s of Array.from(doc.querySelectorAll('.cut'))) {
    Object.defineProperty(s, 'clientWidth', { value: 100 });
    Object.defineProperty(s, 'scrollWidth', { value: 300 });
  }
  (doc as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => underPointer;
  vi.useFakeTimers();
  const { installTruncationPeek } = await import('../../web/src/utils/truncation-peek');
  installTruncationPeek();
});
afterAll(() => { vi.useRealTimers(); for (const [k, v] of Object.entries(saved)) g[k] = v; });
beforeEach(() => { styles.mockClear(); });

/** The pointer comes to (x, y) on `on` from somewhere else: each case starts from a pointer that moved. */
function arrive(on: Element, x: number, y: number): void {
  send('pointermove', on, x + 100, y);
  underPointer = on;
  send('pointerover', on, x, y);
  send('pointermove', on, x, y);
}

describe('the cut text tooltip waits while the rows move under a still pointer', () => {
  it('a pointer that moves onto a cut line gets its tooltip at once', () => {
    send('pointermove', el('a'), 300, 20);
    underPointer = el('a');
    send('pointerover', el('a'), 40, 20);
    expect(el('a').getAttribute('title')).toBe('The first cut-off line of a row');
  });

  it('a row moved under the still pointer is not looked at, and gets its tooltip once the rows are still', () => {
    arrive(el('a'), 40, 20);
    vi.advanceTimersByTime(300);
    styles.mockClear();
    underPointer = el('b');
    send('pointerover', el('b'), 40, 20);
    expect(styles, 'no computed style read while the rows move under a still pointer').not.toHaveBeenCalled();
    expect(el('b').getAttribute('title')).toBeNull();
    vi.advanceTimersByTime(300);
    expect(styles, 'the look once the rows stop').toHaveBeenCalled();
    expect(el('b').getAttribute('title'), 'the line under the still pointer has its tooltip once the rows stop').toBe('The second cut-off line, scrolled under the pointer');
  });

  it('while the rows keep scrolling nothing is looked at; once they stop, one look', () => {
    arrive(el('a'), 40, 20);
    vi.advanceTimersByTime(300);
    styles.mockClear();
    underPointer = el('c');
    send('pointerover', el('c'), 40, 20);
    // The box keeps scrolling (its scroll events alone, no row changing under the pointer for a while).
    for (let i = 0; i < 6; i++) { vi.advanceTimersByTime(100); send('scroll', el('c').closest('.chat')!, 40, 20); }
    underPointer = el('d');
    send('pointerover', el('d'), 40, 20);
    for (let i = 0; i < 3; i++) { vi.advanceTimersByTime(100); send('scroll', el('d').closest('.chat')!, 40, 20); }
    expect(styles, 'no computed style read during the scroll').not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(styles, 'one look once it stops').toHaveBeenCalled();
    expect(el('d').getAttribute('title')).toBe('The fourth cut-off line');
    expect(el('c').getAttribute('title'), 'the line that only passed under the pointer is not looked at').toBeNull();
    const looks = styles.mock.calls.length;
    vi.advanceTimersByTime(1_000);
    expect(styles.mock.calls.length, 'the look after the scroll runs once').toBe(looks);
  });

  it('another pane scrolling does not put the look off', () => {
    arrive(el('a'), 40, 20);
    vi.advanceTimersByTime(300);
    underPointer = el('f');
    send('pointerover', el('f'), 40, 20);
    for (let i = 0; i < 4; i++) { vi.advanceTimersByTime(100); send('scroll', el('z').closest('.other-pane')!, 40, 20); }
    expect(el('f').getAttribute('title'), 'set 160 ms after the rows under the pointer stopped').toBe('The sixth cut-off line');
  });

  it('a tooltip owed for a still pointer is set at once when the pointer moves', () => {
    arrive(el('a'), 40, 20);
    vi.advanceTimersByTime(300);
    underPointer = el('e');
    send('pointerover', el('e'), 40, 20);
    expect(el('e').getAttribute('title')).toBeNull();
    send('pointermove', el('e'), 44, 20);
    expect(el('e').getAttribute('title')).toBe('The fifth cut-off line');
  });

  it('a press held when the rows stop keeps the tooltip owed: the move after it sets it', () => {
    arrive(el('a'), 40, 20);
    vi.advanceTimersByTime(300);
    underPointer = el('g');
    send('pointerover', el('g'), 40, 20);
    send('pointerdown', el('g'), 40, 20, 1);
    styles.mockClear();
    vi.advanceTimersByTime(300);
    expect(styles, 'no look while the press is held').not.toHaveBeenCalled();
    send('pointerup', el('g'), 40, 20);
    send('pointermove', el('g'), 44, 20);
    expect(el('g').getAttribute('title')).toBe('The seventh cut-off line');
  });

  it('a press that ended unheard: the next move is the pointer arriving, its tooltip set at once', () => {
    arrive(el('a'), 40, 20);
    vi.advanceTimersByTime(300);
    underPointer = el('h');
    send('pointerdown', el('h'), 40, 20, 1);
    // No pointerup reached the page (a menu took it); the pointer has not moved.
    send('pointermove', el('h'), 40, 20);
    expect(el('h').getAttribute('title')).toBe('The eighth cut-off line');
  });
});
