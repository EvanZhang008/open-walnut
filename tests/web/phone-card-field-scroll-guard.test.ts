/**
 * On a phone a swipe that starts on a card's field scrolls the list the card is in.
 *
 * 2026-12-24: the phone layout keeps a swipe on the composer inside it (`overscroll-behavior: contain`,
 * phone-layout.css), which is right for the box at a chat's end, where nothing under it scrolls. A thread
 * card's field is the same box (ReplyComposer draws ChatInput), so the list stood still under it: a wheel
 * or a swipe with the pointer there moved nothing. The field a card draws gets the plain behaviour back.
 *
 * Held here, over every stylesheet of web/src: a rule that keeps the scroll inside a message box is given
 * back for `.reply-composer` under the same media, by a rule that wins over it; and no other text field
 * keeps the scroll to itself unless it is listed with why. The walk that uses it: thread-sweep-still.spec.ts at 390 px.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scanCss, walk, type Decl } from './css-scan';

const WEB_SRC = path.resolve(__dirname, '../../web/src');
const PROP = /^overscroll-behavior(-y|-block)?$/;
/** A selector whose subject is a text field: the words of one, not its box or its list. */
const FIELD = /(?:\btextarea|[-_.]textarea|[-_](?:input|field)|\binput)(?::[\w-]+(?:\([^)]*\))?|\[[^\]]*\]|\.[\w-]+)*$/;
const BOX = /\.chat-input-textarea$/;
/** Fields that keep the scroll to themselves on purpose: `<file> <selector>`, and why. */
const KEEPS: Readonly<Record<string, string>> = {
  'styles/phone-layout.css .app-shell-navigation .chat-input-textarea': 'the composer at a chat\'s end: nothing under it scrolls, and the page must not move',
};

const classes = (s: string) => (s.match(/\.[\w-]+/g) ?? []).length;
/** Fields that keep a swipe, and those of them that a card's field is not given back from. */
export function kept(decls: readonly Decl[]): { keeps: string[]; cardless: string[] } {
  const own = decls.filter((d) => PROP.test(d.prop)).flatMap((d, at) => d.selectors.map((sel) => ({ ...d, sel, at })));
  const keeps = own.filter((d) => !/^auto$/.test(d.value.trim()) && FIELD.test(d.sel));
  const name = (d: Decl & { sel: string }) => `${d.file} ${d.sel}`;
  const given = (k: (typeof own)[number]) => own.some((d) => d.value.trim() === 'auto' && BOX.test(d.sel) && /\.reply-composer\b/.test(d.sel)
    && d.atRules.join() === k.atRules.join() && (classes(d.sel) > classes(k.sel) || (classes(d.sel) === classes(k.sel) && d.at > k.at)));
  return { keeps: keeps.map(name), cardless: keeps.filter((k) => BOX.test(k.sel) && !given(k)).map(name) };
}

describe('a swipe on a card\'s field scrolls its list', () => {
  it('reads the shapes', () => {
    const of = (css: string) => kept(scanCss('x.css', css));
    const phone = (css: string) => `@media (max-width: 768px) { ${css} }`;
    const keep = '.shell .chat-input-textarea { overscroll-behavior: contain; }';
    const back = '.shell .reply-composer .chat-input-textarea { overscroll-behavior: auto; }';
    expect(of(phone(keep)).cardless).toEqual(['x.css .shell .chat-input-textarea']);
    expect(of(phone(keep + back)).cardless).toEqual([]);
    // Given back under another media, or by a rule that loses: still kept.
    expect(of(phone(keep) + back).cardless).toHaveLength(1);
    expect(of(phone(`.reply-composer .chat-input-textarea { overscroll-behavior: auto; } ${keep}`)).cardless).toHaveLength(1);
    // Another field, and a list (no field): the first is named.
    expect(of('.answer-box-input { overscroll-behavior: contain; } .menu-list { overscroll-behavior: contain; }').keeps).toEqual(['x.css .answer-box-input']);
  });

  it('no field in a card keeps the swipe', () => {
    const decls = walk(WEB_SRC, ['.css']).flatMap((f) => scanCss(path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')));
    const { keeps, cardless } = kept(decls);
    expect(cardless, 'give the card\'s field its swipe back: `.reply-composer .chat-input-textarea { overscroll-behavior: auto }` under the same media').toEqual([]);
    expect([...new Set(keeps)].sort(), 'a field that keeps the scroll to itself, listed with why').toEqual(Object.keys(KEEPS).sort());
    // The card's field is the box the rule names.
    const field = fs.readFileSync(path.join(WEB_SRC, 'components/chat/ReplyComposer.tsx'), 'utf8');
    expect(field).toMatch(/className="[^"]*\breply-composer\b[^"]*"/);
    expect(field).toMatch(/<ChatInput\b/);
  });
});
