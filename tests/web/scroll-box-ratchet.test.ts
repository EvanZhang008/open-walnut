/**
 * A new scroll box says why it does not leave WebKit's scrolling nodes behind in the Mac app.
 *
 * In the macOS app, WebKit keeps the scrolling-tree node of a scroll box the reader scrolled by wheel
 * once the box stops being one (the page removes it, hides it with `display: none` or
 * `visibility: hidden`, or its content fits), with the box's layers and tiles, until the app quits
 * (web/src/utils/wheel-scrolled.ts; 2026-12-10: 10 -> 95 nodes in 12 hours of his use). So a box
 * that comes and goes in normal use while the reader scrolls it costs memory each time. Such a box
 * stays the same element while what is in it changes (web/src/components/common/KeptBox.tsx), or
 * lives in a part of the page that stays (Home behind other pages: web/src/utils/home-away.ts).
 *
 * The boxes that exist are in scroll-box-baseline.json (as found 2026-12-10, from the source:
 * scroll-box-scan.ts). A box made since must be listed in ADDED with why it is not one of those
 * (made per open and rarely scrolled, scrolled only by the page, mounted once for the page's life,
 * a kept box). A box that goes leaves the baseline: SCROLL_BOX_RECORD=1 on this file drops it (it
 * never adds one). The scroller census (web/src/utils/scroller-census.ts) says which boxes really
 * leave nodes behind in his use; a box it names belongs in a kept place, not in ADDED.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { codeScrollBoxes, cssScrollBoxes, scanScrollBoxes, type ScrollBoxes } from './scroll-box-scan';

const BASELINE = path.join(__dirname, 'scroll-box-baseline.json');

/**
 * Scroll boxes made since the baseline: `file :: selector list` for a stylesheet rule, `file :: code`
 * (then `file :: code#2`, `#3`...) for each extra place in component code, each with why it does not
 * come and go under the reader's wheel.
 */
const ADDED: Record<string, string> = {
  'styles/chat-thread-refs.css :: .chat-thread-ref > .thread-ref-card > .org-thread-list': 'never scrolled: nothing bounds its height, so it is as tall as the one card it holds and has nothing to scroll; it is a scroll box only so the card\'s name, keys and field pin to it and not to the chat around it',
  'styles/choice-controls.css :: .wn-chips.wn-chips-strip': 'the row of task chips over a Threads list (ThreadOriginFilter.tsx, the one ChipGroup drawn as a strip): one element for as long as its list is drawn and a task below has a thread in it, a pick only draws its chips again; it goes with the list, never while he scrolls it, and scrolls sideways only, where the chips are wider than the list',
  'styles/thread-card-boxes.css :: .session-top[data-room="lean"][data-words] .top-thread-list .org-thread-box.is-decision > .org-thread-decision-words': 'the one element of a decision\'s words on the card above a chat: it is drawn with the card and stays through every room; only in this one does it scroll, and only where the words are longer than the room',
  'styles/input-box.css :: .mic-field.mic-field-area.mic-field-over > textarea': 'made per edit: the field over a thread\'s title or description (thread-words-edit.tsx) is there from his press until his save or Escape, and scrolls only while the words as typed are taller than as drawn',
  'styles/top-thread-row.css :: .top-row-float': 'a popover made per open and closed by Escape, a press outside or its title (TopThreadRow.tsx): it scrolls the one card it floats while it is up, never comes and goes while he scrolls it',
  'components/org/land-on-decision.ts :: code': 'made per open: the words of the decision on the one card .top-row-float floats, there until that popover closes; they scroll only where they are longer than the room its question and choices leave, and never come and go while he scrolls them (his first input ends the fitting)',
  'styles/agent-memory.css :: .am-split > .am-body-wrap > .am-body': 'the reading body of a session\'s What it reads dialog (MemoryFold.tsx, SessionContextLayers.tsx): made when the dialog opens and gone when it closes, the one element its text scrolls in while it is up, never comes and goes while he scrolls it',
  'styles/globals.css :: .app-modal-message': 'made per open and rarely scrolled: the message of a confirm, alert or prompt dialog (ConfirmDialog.tsx) is drawn when the dialog opens and goes with it on a key of the dialog, Escape or a press on the scrim; it scrolls only when its words are taller than the window, so the dialog\'s keys stay in it, and never comes and goes while he scrolls it',
  'styles/globals.css :: .notes-wikilink-disambig-list': 'made per open and rarely scrolled: the "Multiple notes named X" picker lists the few notes that share one name and closes on a pick',
  'styles/thread-organize.css :: .org-organize-menu': 'made per open and rarely scrolled: the Organize menu is drawn while its key is open and goes on a pick, Escape or a press outside (ThreadOrganizeKey.tsx); its heading, at most six rows and foot scroll only in a window with less room than they need (useMenuPlacement caps its height)',
  'styles/thread-organize.css :: .app-modal.org-organize-prompt': 'made per open and rarely scrolled: the prompt dialog of one Organize action is drawn by his press on "View prompt" and goes on Close, Escape or a press on the scrim (ThreadOrganizePrompt.tsx); the panel itself scrolls only in a window shorter than the dialog, as its text and field keep to 40vh',
  'styles/thread-organize.css :: .org-organize-prompt-text': 'made per open: the prompt in force inside that dialog, there from his "View prompt" until he closes the dialog or presses Edit, never coming and going by itself while he reads it. A prompt longer than 40vh of the window is scrolled here, so one such reading can leave one node behind; a prompt is opened now and then to read or change it, not in the normal use of the list',
  'styles/thread-time.css :: .is-by-time .org-thread-box-sent.org-thread-box-sent': 'the same place in the Time view: it scrolls only when his own words are taller than the field he wrote them in',
  'styles/thread-keys-below.css :: .org-thread.is-keys-below .org-thread-box-sent': 'one per reply he sends, gone at its answer; it scrolls only when his own words are taller than the field he wrote them in, so he rarely wheels it',
};

const key = (file: string, selector: string) => `${file} :: ${selector}`;
const CODE_KEY = /^code(#\d+)?$/;
/** How many extra places in a file's component code ADDED excuses. */
const codeAdded = (file: string) => Object.keys(ADDED).filter((k) => k.startsWith(`${file} :: `) && CODE_KEY.test(k.slice(file.length + 4))).length;

describe('scroll boxes: a new one says why it leaves no WebKit node behind', () => {
  const now = scanScrollBoxes();
  const was = JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as ScrollBoxes;
  if (process.env.SCROLL_BOX_RECORD === '1') {
    // Only drops what went: a new box is never recorded, it is listed in ADDED with its reason.
    const css: Record<string, string[]> = {};
    for (const [file, sels] of Object.entries(was.css)) {
      const kept = sels.filter((s) => now.css[file]?.includes(s));
      if (kept.length) css[file] = kept;
    }
    const code: Record<string, number> = {};
    for (const [file, n] of Object.entries(was.code)) {
      const m = Math.min(n, now.code[file] ?? 0);
      if (m) code[file] = m;
    }
    fs.writeFileSync(BASELINE, `${JSON.stringify({ css, code }, null, 2)}\n`);
    was.css = css;
    was.code = code;
  }

  it('every scroll box in a stylesheet is in the baseline or in ADDED with its reason', () => {
    const fresh: string[] = [];
    for (const [file, sels] of Object.entries(now.css)) {
      for (const sel of sels) if (!was.css[file]?.includes(sel) && !ADDED[key(file, sel)]) fresh.push(key(file, sel));
    }
    expect(fresh, 'A new scroll box. If it comes and goes in normal use while the reader scrolls it, keep it the '
      + 'same element (KeptBox) or in a part of the page that stays; else add it to ADDED in this file with why '
      + `(web/src/utils/wheel-scrolled.ts says what WebKit keeps):\n${fresh.join('\n')}`).toEqual([]);
  });

  it('every scroll box made in component code is in the baseline or in ADDED with its reason', () => {
    const fresh: string[] = [];
    for (const [file, n] of Object.entries(now.code)) {
      const allowed = (was.code[file] ?? 0) + codeAdded(file);
      if (n > allowed) fresh.push(`${file}: ${n} places (baseline ${was.code[file] ?? 0})`);
    }
    expect(fresh, `A new scroll box in component code (see the first case):\n${fresh.join('\n')}`).toEqual([]);
  });

  it('the baseline follows every box that went', () => {
    const gone: string[] = [];
    for (const [file, sels] of Object.entries(was.css)) {
      for (const sel of sels) if (!now.css[file]?.includes(sel)) gone.push(key(file, sel));
    }
    for (const [file, n] of Object.entries(was.code)) if ((now.code[file] ?? 0) < n) gone.push(`${file}: ${now.code[file] ?? 0} places (baseline ${n})`);
    expect(gone, `Fewer scroll boxes than recorded: drop them with\nSCROLL_BOX_RECORD=1 bun --bun vitest run tests/web/scroll-box-ratchet.test.ts\n${gone.join('\n')}`).toEqual([]);
  });

  it('ADDED names only boxes that exist and are new', () => {
    const stale = Object.keys(ADDED).filter((k) => {
      const [file, sel] = k.split(' :: ');
      if (CODE_KEY.test(sel!)) return (now.code[file!] ?? 0) < (was.code[file!] ?? 0) + codeAdded(file!);
      return !now.css[file!]?.includes(sel!) || !!was.css[file!]?.includes(sel!);
    });
    expect(stale).toEqual([]);
  });

  it('finds the boxes it guards', () => {
    const all = Object.values(now.css).flat();
    for (const known of ['.session-history', '.chat-tool-block-result', '.chat-input-textarea', '.todo-panel-list']) expect(all, known).toContain(known);
    expect(cssScrollBoxes('a.css', '.a { overflow-y: auto } .b, .c { overflow: hidden scroll } .d { overflow: hidden } .e { overflow-x: overlay }'))
      .toEqual(['.a', '.b, .c', '.e']);
    expect(codeScrollBoxes("style={{ overflowY: 'auto' }}\nel.style.overflowY = tall ? 'auto' : 'hidden';\n.x { overflow-y: scroll; }")).toBe(3);
    // Not a box: a comparison, a test of a computed style, a comment.
    expect(codeScrollBoxes("if (cs.overflowY === 'auto') {}\n/(auto|scroll)/.test(cs.overflowY);\n// overflow: auto\n/* overflowY: 'scroll' */")).toBe(0);
    // A comment opener inside a string opens no comment (review 2026-12-10: '/apps/:appId/*' hid code).
    expect(codeScrollBoxes("const path = '/apps/:appId/*';\nconst s = { overflowY: 'auto' }; // overflow: auto\nconst t = '*/';")).toBe(1);
  });
});
