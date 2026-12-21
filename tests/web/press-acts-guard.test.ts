/**
 * A key that acts on the press itself also acts on a click that no press made.
 *
 * 2026-12-21: 22 keys acted in a bare `onMouseDown` and had no `onClick`: the file picker's Up,
 * Select folder, Close, Retry and its rows' Select, the mention palette's folder pick, the command
 * palette's refresh, the eleven keys of the notes' bubble menu, the Back keys of its two command
 * panels, the tag editor's suggestions. Where the keyboard can put the focus on one (the file
 * picker's keys after its path field, the tag editor's suggestions, a command panel's Back key),
 * Enter and Space did nothing; a click a script makes did nothing on any. One place did both by
 * hand (the mention palette's tabs).
 *
 * The rule, read from the source: a `<button>` with a press handler (`onMouseDown`,
 * `onPointerDown`, `onMouseUp`, `onPointerUp`, `onTouchStart`) that does more than hold the focus
 * or stop the event has a click handler too, or spreads `pressActs`
 * (web/src/components/controls/press-acts.ts). A key whose click comes another way (a shared
 * control that passes its caller's `onClick` on, a drag's start) is listed with why. Only
 * `<button>` is read: a shared control (`Tab`, `Chip`) is read where it draws its own.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { walk } from './css-scan';
import { WEB_SRC } from './ui-standard-scan';
import { openingTags, topLevelProps } from './jsx-scan';
import { stripComments } from './source-text-scan';
import { keyIsTheKeysOwn, pressActs } from '../../web/src/components/controls/press-acts';

const PRESS = ['onMouseDown', 'onPointerDown', 'onMouseUp', 'onPointerUp', 'onTouchStart'];

/** Keys that act on a press and whose click comes another way, by `file | a word of the tag`, each with why. */
const CLICK_COMES_ANOTHER_WAY: Record<string, string> = {
  'components/sessions/SessionDiffView.tsx | session-diff-rendered-lineno': 'a line number: a press starts a range that the pointer drags out and the release ends (onMouseUp on the same key)',
  // The shared controls: the press only keeps the control under the pointer (keepPress), the
  // caller's onClick comes through `{...rest}` and does the acting.
  'components/controls/Chip.tsx | wn-chip': 'the press keeps the chip (keepPress); the caller\'s onClick arrives in {...rest}',
  'components/controls/Disclosure.tsx | wn-disclosure': 'the press keeps the control (keepPress); the caller\'s onClick arrives in {...rest}',
  'components/controls/Tabs.tsx | wn-tab': 'the press keeps the tab (keepPress); the caller\'s onClick arrives in {...rest}',
  'components/apps-page/HomeTile.tsx | apps-home-more': 'a menu key: the press takes the focus and keeps the key; onClick and onKeyDown come from useMenuButton\'s buttonProps',
};

/** What a press handler does besides holding the focus (`preventDefault`) and stopping the event. */
function acts(handler: string): boolean {
  const body = handler
    .replace(/^\{|\}$/g, '')
    .replace(/\(?\s*\w*\s*\)?\s*=>/, '')
    .replace(/\b\w+\.(?:preventDefault|stopPropagation)\(\)/g, '')
    .replace(/[{};\s]/g, '');
  return body.length > 0;
}

interface PressKey { file: string; line: number; tag: string }

/** The buttons of one file that act on a press and have no click handler of their own. */
function pressOnlyKeys(file: string, src: string): PressKey[] {
  const code = stripComments(src);
  const out: PressKey[] = [];
  let from = 0;
  for (const tag of openingTags(code, 'button', true)) {
    const at = code.indexOf(tag, from);
    from = at + tag.length;
    const props = topLevelProps(tag);
    const pressed = PRESS.some((name) => props.has(name) && acts(props.get(name)!));
    if (!pressed || props.has('onClick') || /\{\s*\.\.\.pressActs\(/.test(tag)) continue;
    out.push({ file, line: code.slice(0, at).split('\n').length, tag });
  }
  return out;
}

describe('a key that acts on the press acts on a click with no press too', () => {
  const sources = walk(WEB_SRC, ['.tsx'])
    .filter((f) => !/\.test\.tsx?$/.test(f))
    .sort()
    .map((f) => ({ file: path.relative(WEB_SRC, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }));
  const found = sources.flatMap((s) => pressOnlyKeys(s.file, s.src));
  const listed = (k: PressKey) => Object.keys(CLICK_COMES_ANOTHER_WAY).find((e) => { const [file, word] = e.split(' | '); return file === k.file && k.tag.includes(word!); });

  it('no button acts on a press alone', () => {
    expect(sources.length).toBeGreaterThan(400);
    const dead = found.filter((k) => !listed(k)).map((k) => `${k.file}:${k.line} ${k.tag.replace(/\s+/g, ' ').slice(0, 130)}`);
    expect(dead, 'this key acts in a press handler and has no onClick: Enter, Space and a script\'s click do nothing on it. Spread pressActs(act) from components/controls/press-acts.ts, or act in onClick; a key whose click comes another way joins CLICK_COMES_ANOTHER_WAY with why').toEqual([]);
  });

  it('each listed key is still there', () => {
    const seen = new Set(found.map(listed));
    expect(Object.keys(CLICK_COMES_ANOTHER_WAY).filter((e) => !seen.has(e)), 'gone, or it has a click handler of its own now: take it out of CLICK_COMES_ANOTHER_WAY').toEqual([]);
    for (const why of Object.values(CLICK_COMES_ANOTHER_WAY)) expect(why.length).toBeGreaterThan(20);
  });

  it('finds a key that hears the press only', () => {
    const tsx = [
      '<button className="a" onMouseDown={(e) => { e.preventDefault(); go(); }}>A</button>',
      '<button className="b" onMouseDown={(e) => e.preventDefault()} onClick={go}>B</button>',
      '<button className="c" onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}>C</button>',
      '<button className="d" {...pressActs(() => go())}>D</button>',
      '<button className="e" onPointerDown={() => start()}>E</button>',
      '{/* <button onMouseDown={() => go()}>in a comment</button> */}',
      '<button className="f" onMouseDown={(e) => { e.preventDefault(); go(); }} onClick={(e) => { if (e.detail === 0) go(); }}>F</button>',
      '<button className="g" title={`a > b`} onMouseDown={press}>G</button>',
      // A spread that is not pressActs brings no click the guard can see.
      '<button className="h" {...waitProps(gate)} onMouseDown={() => go()}>H</button>',
      // Two press handlers: the one that acts counts, whichever comes first.
      '<button className="i" onMouseDown={(e) => e.preventDefault()} onPointerDown={() => go()}>I</button>',
      '<button className="j" onMouseUp={() => go()}>J</button>',
      '<button className="k" onTouchStart={() => go()}>K</button>',
    ].join('\n');
    expect(pressOnlyKeys('x.tsx', tsx).map((k) => k.line)).toEqual([1, 5, 8, 9, 10, 11, 12]);
  });

  it('pressActs: a press acts once, a click with no press acts, the pointer\'s own click does not', () => {
    const calls: string[] = [];
    const key = pressActs(() => calls.push('act'));
    const event = (over: object) => ({ button: 0, detail: 1, preventDefault: () => calls.push('held'), ...over }) as unknown as Parameters<typeof key.onMouseDown>[0];
    // A mouse: the press holds the focus where it was and acts; its click acts no second time.
    key.onMouseDown(event({}));
    key.onClick(event({ detail: 1 }));
    expect(calls).toEqual(['held', 'act']);
    // Enter or Space on the key, or a script's click: a click with no press behind it.
    calls.length = 0;
    key.onClick(event({ detail: 0 }));
    expect(calls).toEqual(['act']);
    // Any mouse button's press acts, as it did before the keys shared this.
    calls.length = 0;
    key.onMouseDown(event({ button: 2 }));
    expect(calls).toEqual(['held', 'act']);
  });

  it('keyIsTheKeysOwn: Enter and Space on a focused key are the key\'s, not its panel\'s', () => {
    const on = (inKey: boolean) => ({ closest: (selector: string) => (inKey && selector.includes('button') ? {} : null) }) as unknown as EventTarget;
    expect(keyIsTheKeysOwn({ key: 'Enter', target: on(true) })).toBe(true);
    expect(keyIsTheKeysOwn({ key: ' ', target: on(true) })).toBe(true);
    // The field's own Enter picks the highlighted row; other keys are the panel's wherever the focus is.
    expect(keyIsTheKeysOwn({ key: 'Enter', target: on(false) })).toBe(false);
    expect(keyIsTheKeysOwn({ key: 'Escape', target: on(true) })).toBe(false);
    expect(keyIsTheKeysOwn({ key: 'ArrowDown', target: on(true) })).toBe(false);
    expect(keyIsTheKeysOwn({ key: 'Enter', target: null })).toBe(false);
  });
});
