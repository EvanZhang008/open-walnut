/**
 * The ::highlight paint rules (web/src/utils/highlight-rules.ts): one unlinked sheet,
 * installed only for the highlight names registered now.
 *
 * 2026-11-01 (C38): with ~90 ::highlight rules linked, Blink resolved a highlight
 * style per name for every element on every style recalc, and a pop back to a long
 * conversation's main page spent 44 of its 91 ms recalculating style. The ratchets
 * below fail on a new ::highlight rule in a linked stylesheet, on a new file that
 * paints into the document's highlight registry, and on a highlight name the app
 * paints with no rule in highlights.css (it would paint nothing).
 *
 * 2026-12-17: every rule goes into the page as the pseudo-element alone. A dark page
 * resolved 8.03 styles for each new chat element where a light one resolved 3.54: the
 * dark rules were written `[data-theme="dark"] ::highlight(x)`, and with anything before
 * the pseudo-element Blink resolves every highlight style again for each element the rule
 * matches, which on a dark page is every element. The installer now takes the theme's
 * selector off a dark rule and puts the rule in only while the page wears that theme. The
 * ratchets below hold that: no rule is installed under a selector but the few named, a dark
 * rule stands after the light rules of its name (bare, it wins by order alone), and the two
 * dark forms carry the same rules.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  PRUNE_DELAY_MS, gateHighlightRules, highlightFamily, highlightThemeOf, installHighlightRules, splitHighlightRules,
  type HighlightRuleBlock, type HighlightTheme,
} from '@/utils/highlight-rules';
import { highlightRulePlace } from '../../web/css-subject-keys';
import { markHighlightName } from '@/hooks/useThreadMarks';
import { THREAD_HUES } from '@/utils/thread-tree';
import { HL_SEARCH, HL_SEARCH_ACTIVE, HL_SELMATCH } from '@/utils/dom-text-search';
import { HL_COMMENT, HL_COMMENT_SENT, HL_HELD_QUOTE, HL_PIN, HL_PIN_FLASH } from '@/utils/pin-highlights';
import { HL_FIND, HL_FIND_ACTIVE, HL_PAGE_SELMATCH } from '@/utils/page-find';
import { HL_THREADS_FOUND } from '@/components/org/threads-found-marks';

const WEB_SRC = path.resolve(__dirname, '../../web/src');
const SHEET = path.join(WEB_SRC, 'styles/highlights.css');
const sheet = readFileSync(SHEET, 'utf8');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const files = walk(WEB_SRC);
const rel = (p: string) => path.relative(WEB_SRC, p);

/** Rule names in highlights.css. */
function namesInSheet(): Set<string> {
  return new Set([...sheet.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/::highlight\(\s*([\w-]+)\s*\)/g)].map((m) => m[1]!));
}

describe('highlight families', () => {
  it('groups a hue, a neutral state and an -active twin', () => {
    expect(highlightFamily('thread-mark-214')).toBe('thread-mark-214');
    expect(highlightFamily('thread-mark-done-214')).toBe('thread-mark-214');
    expect(highlightFamily('thread-mark-live-214')).toBe('thread-mark-214');
    expect(highlightFamily('thread-mark-unread-neutral')).toBe('thread-mark-neutral');
    expect(highlightFamily('thread-mark-neutral')).toBe('thread-mark-neutral');
    expect(highlightFamily('walnut-find-active')).toBe('walnut-find');
    expect(highlightFamily('walnut-pin-flash')).toBe('walnut-pin');
    expect(highlightFamily('walnut-doc-comment-current')).toBe('walnut-doc-comment');
    expect(highlightFamily('walnut-comment-sent')).toBe('walnut-comment');
    expect(highlightFamily('walnut-page-selmatch')).toBe('walnut-page-selmatch');
  });
});

describe('splitHighlightRules on highlights.css', () => {
  const blocks = splitHighlightRules(sheet);

  it('reads every rule of the sheet, each under a highlight family', () => {
    const ruleCount = (sheet.replace(/\/\*[\s\S]*?\*\//g, '').match(/::highlight\(/g) ?? []).length;
    expect(blocks.length).toBe(ruleCount);
    expect(blocks.filter((b) => b.family === '').map((b) => b.css)).toEqual([]);
  });

  it('keeps a hue family whole: open, resolved and live, light and both dark forms', () => {
    const family = blocks.filter((b) => b.family === 'thread-mark-214');
    for (const name of ['thread-mark-214', 'thread-mark-done-214', 'thread-mark-live-214']) {
      expect(family.some((b) => !b.theme && b.css.startsWith(`::highlight(${name}) {`))).toBe(true);
      expect(family.some((b) => b.theme === 'dark' && b.css.startsWith(`::highlight(${name}) {`))).toBe(true);
      expect(family.some((b) => b.theme === 'system' && b.css.startsWith(`@media (prefers-color-scheme: dark) { ::highlight(${name}) {`))).toBe(true);
    }
  });

  it('takes the theme\'s selector off a dark rule and tags the rule with its theme', () => {
    const split = splitHighlightRules([
      '::highlight(walnut-pin) { background-color: red; }',
      '[data-theme="dark"] ::highlight(walnut-pin) { background-color: blue; }',
      '@media (prefers-color-scheme: dark) {',
      '  :root:not([data-theme]) ::highlight(walnut-pin) { background-color: blue; }',
      '}',
    ].join('\n'));
    expect(split).toEqual([
      { family: 'walnut-pin', css: '::highlight(walnut-pin) { background-color: red; }' },
      { family: 'walnut-pin', css: '::highlight(walnut-pin) { background-color: blue; }', theme: 'dark' },
      { family: 'walnut-pin', css: '@media (prefers-color-scheme: dark) { ::highlight(walnut-pin) { background-color: blue; } }', theme: 'system' },
    ]);
  });

  it('keeps any other selector as written, for every theme', () => {
    const written = [
      '[data-find-boxes] ::highlight(walnut-find) { background-color: transparent; }',
      // Not the system's dark form: another media query, and the picked form inside a media query.
      '@media (min-width: 600px) { :root:not([data-theme]) ::highlight(walnut-find) { color: red; } }',
      '@media (prefers-color-scheme: dark) { [data-theme="dark"] ::highlight(walnut-find) { color: red; } }',
      '@media (prefers-color-scheme: dark) { :root:not([data-theme]) [data-find-boxes] ::highlight(walnut-find) { color: red; } }',
      ':root:not([data-theme]) ::highlight(walnut-find) { color: red; }',
    ];
    expect(splitHighlightRules(written.join('\n'))).toEqual(written.map((css) => ({ family: 'walnut-find', css })));
  });

  it('writes a list out as one rule for each selector, each with its own theme taken off or kept', () => {
    const split = splitHighlightRules([
      '@media (prefers-color-scheme: dark) {',
      '  :root:not([data-theme]) ::highlight(walnut-find),',
      '  :root:not([data-theme]) [data-find-boxes] ::highlight(walnut-find) { background-color: blue; }',
      '}',
      '[data-theme="dark"] ::highlight(walnut-pin), .box:is(.a, .b) ::highlight(walnut-pin-flash), [data-x="a,b"] ::highlight(walnut-comment) { color: red; }',
    ].join('\n'));
    expect(split).toEqual([
      { family: 'walnut-find', css: '@media (prefers-color-scheme: dark) { ::highlight(walnut-find) { background-color: blue; } }', theme: 'system' },
      { family: 'walnut-find', css: '@media (prefers-color-scheme: dark) { :root:not([data-theme]) [data-find-boxes] ::highlight(walnut-find) { background-color: blue; } }' },
      { family: 'walnut-pin', css: '::highlight(walnut-pin) { color: red; }', theme: 'dark' },
      { family: 'walnut-pin', css: '.box:is(.a, .b) ::highlight(walnut-pin-flash) { color: red; }' },
      { family: 'walnut-comment', css: '[data-x="a,b"] ::highlight(walnut-comment) { color: red; }' },
    ]);
  });

  it('does not split a list inside a quoted string, whatever brackets and commas it holds', () => {
    const split = splitHighlightRules([
      '[data-x="a)b,c"] ::highlight(walnut-pin), [data-y=\'(,\'] ::highlight(walnut-comment), [data-z="a\\",b"] ::highlight(walnut-find) { color: red; }',
    ].join('\n'));
    expect(split).toEqual([
      { family: 'walnut-pin', css: '[data-x="a)b,c"] ::highlight(walnut-pin) { color: red; }' },
      { family: 'walnut-comment', css: '[data-y=\'(,\'] ::highlight(walnut-comment) { color: red; }' },
      { family: 'walnut-find', css: '[data-z="a\\",b"] ::highlight(walnut-find) { color: red; }' },
    ]);
  });

  it('round-trips: every block parses as one rule again, with no theme to take off', () => {
    for (const b of blocks) expect(splitHighlightRules(b.css)).toEqual([{ family: b.family, css: b.css }]);
  });
});

describe('the gate', () => {
  class FakeRegistry extends Map<string, unknown> {}
  const blocks: HighlightRuleBlock[] = splitHighlightRules(sheet);

  function setup(theme?: HighlightTheme) {
    const reg = new FakeRegistry();
    const style = { textContent: '' as string | null };
    const timers: Array<{ fn: () => void; at: number }> = [];
    const clock = { t: 0 };
    const gate = gateHighlightRules(reg as never, style, blocks, (fn, ms) => { timers.push({ fn, at: clock.t + ms }); return 0; }, () => clock.t, reg, theme);
    /** Move the clock and run the timers that are due. */
    const advance = (ms: number) => {
      clock.t += ms;
      for (;;) {
        const due = timers.findIndex((x) => x.at <= clock.t);
        if (due < 0) break;
        timers.splice(due, 1)[0]!.fn();
      }
    };
    return { reg, style, timers, gate, advance };
  }

  it('installs nothing until a name is registered, then that family at once', () => {
    const { reg, style, gate } = setup();
    expect(style.textContent).toBe('');
    reg.set('thread-mark-done-152', {});
    expect([...gate.installed()]).toEqual(['thread-mark-152']);
    expect(style.textContent).toContain('::highlight(thread-mark-152)');
    expect(style.textContent).toContain('::highlight(thread-mark-done-152)');
    expect(style.textContent).not.toContain('thread-mark-214');
  });

  it('keeps a family while any of its names is registered, and drops it a minute after the last goes', () => {
    const { reg, style, gate, advance } = setup();
    reg.set('walnut-find', {});
    reg.set('walnut-find-active', {});
    reg.delete('walnut-find-active');
    advance(PRUNE_DELAY_MS);
    expect(gate.installed().has('walnut-find')).toBe(true);
    reg.delete('walnut-find');
    advance(PRUNE_DELAY_MS - 1);
    expect(gate.installed().has('walnut-find')).toBe(true);
    advance(1);
    expect(gate.installed().size).toBe(0);
    expect(style.textContent).toBe('');
  });

  it('a family that leaves and comes back between pages keeps its rules: the sheet is not rewritten', () => {
    const reg = new FakeRegistry();
    let text: string | null = '';
    let writes = 0;
    const style = { get textContent() { return text; }, set textContent(v: string | null) { writes++; text = v; } };
    const timers: Array<{ fn: () => void; at: number }> = [];
    const clock = { t: 0 };
    const gate = gateHighlightRules(reg as never, style, blocks, (fn, ms) => { timers.push({ fn, at: clock.t + ms }); return 0; }, () => clock.t);
    const advance = (ms: number) => {
      clock.t += ms;
      for (let due = timers.findIndex((x) => x.at <= clock.t); due >= 0; due = timers.findIndex((x) => x.at <= clock.t)) timers.splice(due, 1)[0]!.fn();
    };
    reg.set('thread-mark-214', {});
    reg.set('thread-mark-28', {});
    const before = writes;
    // A push to a page without hue 28, a pop back 30 s later, and a minute on.
    reg.delete('thread-mark-28');
    advance(30_000);
    reg.set('thread-mark-28', {});
    advance(PRUNE_DELAY_MS * 2);
    expect(writes).toBe(before);
    expect(gate.installed().has('thread-mark-28')).toBe(true);
  });

  it('clear() starts the clock for every installed family', () => {
    const { reg, gate, advance } = setup();
    reg.set('walnut-pin', {});
    reg.set('thread-mark-neutral', {});
    reg.clear();
    advance(PRUNE_DELAY_MS);
    expect(gate.installed().size).toBe(0);
  });

  it('keeps the sheet order (a dark rule after its light one)', () => {
    const { reg, style } = setup('dark');
    reg.set('walnut-pin', {});
    const rules = style.textContent!.split('\n').filter((r) => r.startsWith('::highlight(walnut-pin) {'));
    // Two rules of one weight: the later one, the dark fill, wins.
    expect(rules).toHaveLength(2);
    expect(rules[0]).toBe(blocks.find((b) => !b.theme && b.css.startsWith('::highlight(walnut-pin) {'))!.css);
    expect(rules[1]).toBe(blocks.find((b) => b.theme === 'dark' && b.css.startsWith('::highlight(walnut-pin) {'))!.css);
  });

  /** The selectors of the rules in the sheet, a media query's rule with its query. */
  const selectorsIn = (text: string | null) => (text ?? '').split('\n').filter(Boolean).map((r) => (r.startsWith('@media') ? `${r.slice(0, r.indexOf('{')).trim()} | ${r.slice(r.indexOf('{') + 1, r.indexOf('{', r.indexOf('{') + 1)).trim()}` : r.slice(0, r.indexOf('{')).trim()));

  it('puts a dark rule in only under its theme, as the pseudo-element alone', () => {
    const light = '::highlight(thread-mark-neutral)';
    const inSystemDark = '@media (prefers-color-scheme: dark) | ::highlight(thread-mark-neutral)';
    // A page that follows the system: the light rule, and the dark one in the system's media query.
    const system = setup('system');
    system.reg.set('thread-mark-neutral', {});
    expect(selectorsIn(system.style.textContent).filter((x) => x.endsWith(light))).toEqual([light, inSystemDark]);
    // The person picked dark: the light rule, then the dark one, both bare.
    const dark = setup('dark');
    dark.reg.set('thread-mark-neutral', {});
    expect(selectorsIn(dark.style.textContent).filter((x) => x.endsWith(light))).toEqual([light, light]);
    // The person picked light: the light rule alone, whatever the system says.
    const picked = setup('');
    picked.reg.set('thread-mark-neutral', {});
    expect(selectorsIn(picked.style.textContent).filter((x) => x.endsWith(light))).toEqual([light]);
    for (const { style } of [system, dark, picked]) {
      expect(style.textContent).not.toContain('[data-theme');
      expect(style.textContent).not.toContain(':root');
    }
  });

  it('follows the theme as it changes, and rewrites the sheet only for a family with a dark rule', () => {
    const reg = new FakeRegistry();
    let text: string | null = '';
    let writes = 0;
    const style = { get textContent() { return text; }, set textContent(v: string | null) { writes++; text = v; } };
    const gate = gateHighlightRules(reg as never, style, blocks, () => 0, () => 0, reg, 'system');
    // walnut-search has no dark rule: a change of theme leaves the sheet alone.
    reg.set('walnut-search', {});
    const before = writes;
    gate.setTheme('dark');
    gate.setTheme('');
    expect(writes).toBe(before);
    reg.set('walnut-pin', {});
    gate.setTheme('dark');
    expect(selectorsIn(text).filter((x) => x.endsWith('::highlight(walnut-pin)'))).toEqual(['::highlight(walnut-pin)', '::highlight(walnut-pin)']);
    const dark = writes;
    gate.setTheme('dark');
    expect(writes).toBe(dark);
    gate.setTheme('system');
    expect(selectorsIn(text).filter((x) => x.endsWith('::highlight(walnut-pin)'))).toEqual(['::highlight(walnut-pin)', '@media (prefers-color-scheme: dark) | ::highlight(walnut-pin)']);
    gate.setTheme('');
    expect(selectorsIn(text).filter((x) => x.endsWith('::highlight(walnut-pin)'))).toEqual(['::highlight(walnut-pin)']);
  });

  it('reads the theme from <html>: dark when picked, the system\'s with no pick, none when light is picked', () => {
    expect(highlightThemeOf('dark')).toBe('dark');
    expect(highlightThemeOf(null)).toBe('system');
    expect(highlightThemeOf(undefined)).toBe('system');
    expect(highlightThemeOf('light')).toBe('');
    expect(highlightThemeOf('')).toBe('');
  });

  it('a page follows its <html data-theme> from the first rule on', () => {
    class Registry extends Map<string, unknown> {}
    const registry = new Registry();
    const style = { textContent: '' as string | null, dataset: {} as Record<string, string> };
    let theme: string | null = 'dark';
    let changed: (() => void) | undefined;
    let watched: unknown;
    class Observer {
      constructor(fn: () => void) { changed = fn; }
      observe(_root: unknown, options: unknown) { watched = options; }
    }
    const doc = {
      defaultView: { CSS: { highlights: registry }, MutationObserver: Observer },
      documentElement: { getAttribute: (name: string) => (name === 'data-theme' ? theme : null) },
      createElement: () => style,
      head: { appendChild: () => undefined },
    };
    installHighlightRules(doc as never, sheet);
    new Registry().set('walnut-pin', {});
    const pin = () => selectorsIn(style.textContent).filter((x) => x.endsWith('::highlight(walnut-pin)'));
    expect(pin()).toEqual(['::highlight(walnut-pin)', '::highlight(walnut-pin)']);
    expect(watched).toEqual({ attributes: true, attributeFilter: ['data-theme'] });
    theme = null;
    changed!();
    expect(pin()).toEqual(['::highlight(walnut-pin)', '@media (prefers-color-scheme: dark) | ::highlight(walnut-pin)']);
    theme = 'light';
    changed!();
    expect(pin()).toEqual(['::highlight(walnut-pin)']);
  });

  it('installed a second time, a page keeps its one sheet and its one observer, and takes the theme of now', () => {
    class Registry extends Map<string, unknown> {}
    const registry = new Registry();
    const sheets: Array<{ textContent: string | null; dataset: Record<string, string> }> = [];
    let theme: string | null = null;
    let observers = 0;
    class Observer {
      constructor(_fn: () => void) { observers++; }
      observe() { /* watched from the first install on */ }
    }
    const doc = {
      defaultView: { CSS: { highlights: registry }, MutationObserver: Observer },
      documentElement: { getAttribute: (name: string) => (name === 'data-theme' ? theme : null) },
      createElement: () => { const style = { textContent: '' as string | null, dataset: {} as Record<string, string> }; sheets.push(style); return style; },
      head: { appendChild: () => undefined },
    };
    installHighlightRules(doc as never, sheet);
    registry.set('walnut-pin', {});
    const pin = () => selectorsIn(sheets[0]!.textContent).filter((x) => x.endsWith('::highlight(walnut-pin)'));
    expect(pin()).toEqual(['::highlight(walnut-pin)', '@media (prefers-color-scheme: dark) | ::highlight(walnut-pin)']);
    // Run again (a hot reload runs main.tsx again) after the person picked dark, with nothing telling the first observer.
    theme = 'dark';
    installHighlightRules(doc as never, sheet);
    installHighlightRules(doc as never, sheet);
    expect({ sheets: sheets.length, observers }).toEqual({ sheets: 1, observers: 1 });
    expect(pin()).toEqual(['::highlight(walnut-pin)', '::highlight(walnut-pin)']);
  });

  it('a sheet that could not be split goes in whole, once, however often the page installs', () => {
    class Registry extends Map<string, unknown> {}
    const sheets: Array<{ textContent: string | null; dataset: Record<string, string> }> = [];
    const doc = {
      defaultView: { CSS: { highlights: new Registry() } },
      documentElement: { getAttribute: () => null },
      createElement: () => { const style = { textContent: '' as string | null, dataset: {} as Record<string, string> }; sheets.push(style); return style; },
      head: { appendChild: () => undefined },
    };
    // What the splitter cannot read as text: it throws, and the installer falls back to the sheet as given.
    const unsplit = { replace() { throw new Error('not a sheet the splitter reads'); }, toString: () => '::highlight(walnut-pin) { color: red; }' } as unknown as string;
    installHighlightRules(doc as never, unsplit);
    installHighlightRules(doc as never, unsplit);
    installHighlightRules(doc as never, sheet);
    expect(sheets.length).toBe(1);
    expect(sheets[0]!.textContent).toBe(unsplit);
  });

  it('ignores a name with no rules and is installed once per registry', () => {
    const { reg, style, gate } = setup();
    reg.set('not-a-walnut-paint', {});
    expect(style.textContent).toBe('');
    expect(gateHighlightRules(reg as never, { textContent: '' }, blocks)).toBe(gate);
  });

  it('patches the prototype in a page: a wrapper handed out again is still gated (WebKit)', () => {
    // WebKit drops CSS.highlights' JS wrapper when no script holds it; the next
    // one has none of the first's own properties. The page installs on the
    // prototype so every wrapper of the registry goes through the gate.
    class Registry extends Map<string, unknown> {}
    const first = new Registry();
    const style = { textContent: '' as string | null, dataset: {} as Record<string, string> };
    const doc = {
      defaultView: { CSS: { highlights: first } },
      createElement: () => style,
      head: { appendChild: () => undefined },
    };
    // The test runner loads CSS as empty text, so the sheet is passed in.
    installHighlightRules(doc as never, sheet);
    expect(Object.getOwnPropertyNames(first)).toEqual([]);
    const again = new Registry();
    again.set('walnut-find', {});
    expect(style.textContent).toContain('::highlight(walnut-find)');
  });

  it('installs the families already registered before it', () => {
    const reg = new FakeRegistry([['walnut-held-quote', {}]]);
    const style = { textContent: '' as string | null };
    gateHighlightRules(reg as never, style, blocks);
    expect(style.textContent).toContain('::highlight(walnut-held-quote)');
  });
});

/**
 * The rules that go into the page with something before the pseudo-element, each with why. Blink
 * resolves every highlight style again for each element such a rule matches and for its children,
 * so one that can match a whole page (a theme, a mode of <html>) does not belong here: carry it as
 * the installer carries the dark rules.
 */
const INSTALLED_UNDER: Record<string, string> = {
  '[data-find-boxes] ::highlight(walnut-find)': 'WebKit\'s boxed find (page-find.ts BoxPaint): the attribute is set on the one chat being searched, in WebKit only',
  '[data-find-boxes] ::highlight(walnut-find-active)': 'WebKit\'s boxed find: the same chat',
  '@media (prefers-color-scheme: dark) | :root:not([data-theme]) [data-find-boxes] ::highlight(walnut-find)': 'WebKit\'s boxed find on a page that follows a dark system: the fill a boxed match had there before the dark rules went in bare (highlights.css says why it is kept)',
};

describe('the rules as they go into the page', () => {
  const blocks = splitHighlightRules(sheet);
  /** A block's selector, a media query's rule with its query. */
  const selectorOf = (css: string) => (css.startsWith('@media') ? `${css.slice(0, css.indexOf('{')).trim()} | ${css.slice(css.indexOf('{') + 1, css.indexOf('{', css.indexOf('{') + 1)).trim()}` : css.slice(0, css.indexOf('{')).trim());
  const nameOf = (css: string) => /::highlight\(\s*([\w-]+)\s*\)/.exec(css)![1]!;

  it('are the pseudo-element alone, but for the few named', () => {
    const under = blocks.map((b) => selectorOf(b.css)).filter((selector) => highlightRulePlace(selector.split(' | ').pop()!) !== 'alone');
    expect(under.filter((selector) => !(selector in INSTALLED_UNDER)), 'a ::highlight rule with a selector before it makes Blink resolve EVERY highlight style again (::selection and each ::highlight name) for each element it matches and for its children, on every style recalc. For a theme, write it as the dark rules are written (the installer takes the selector off); for anything narrower, name it in INSTALLED_UNDER with why it can match only a few elements').toEqual([]);
    expect(Object.keys(INSTALLED_UNDER).filter((selector) => !under.includes(selector)), 'named but gone').toEqual([]);
  });

  it('carry a theme only as the two dark forms, the same rules in both', () => {
    const body = (css: string) => (css.startsWith('@media') ? css.slice(css.indexOf('{') + 1, css.lastIndexOf('}')).trim() : css);
    const dark = blocks.filter((b) => b.theme === 'dark').map((b) => body(b.css));
    const system = blocks.filter((b) => b.theme === 'system').map((b) => body(b.css));
    expect(dark.length).toBeGreaterThan(20);
    expect(system).toEqual(dark);
    for (const b of blocks.filter((x) => x.theme === 'system')) expect(b.css.startsWith('@media (prefers-color-scheme: dark) { ::highlight(')).toBe(true);
    // No rule the installer left as written still names a theme of its own, but the one named above.
    const themed = blocks.filter((b) => !b.theme && /data-theme|prefers-color-scheme/.test(b.css)).map((b) => selectorOf(b.css));
    expect(themed).toEqual(['@media (prefers-color-scheme: dark) | :root:not([data-theme]) [data-find-boxes] ::highlight(walnut-find)']);
  });

  it('put a dark rule after every light rule of its name: bare, it wins by order alone', () => {
    const lastLight = new Map<string, number>();
    blocks.forEach((b, i) => { if (!b.theme && !b.css.startsWith('@media') && highlightRulePlace(selectorOf(b.css)) === 'alone') lastLight.set(nameOf(b.css), i); });
    const early = blocks.map((b, i) => ({ b, i })).filter(({ b, i }) => b.theme && (lastLight.get(nameOf(b.css)) ?? Infinity) > i).map(({ b }) => b.css);
    expect(early, 'a dark rule before the light rule of its name (or with none): as installed both weigh the same, so the later one wins').toEqual([]);
  });

  it('keep a rule that stays under a selector after the dark rules of its name, as it was weighed before', () => {
    // `[data-find-boxes] ::highlight(x)` outweighs a bare dark rule wherever it stands; written
    // `[data-theme="dark"] ::highlight(x)` the dark rule weighed the same and lost only by coming first.
    const firstUnder = new Map<string, number>();
    blocks.forEach((b, i) => { if (!b.theme && selectorOf(b.css) in INSTALLED_UNDER && !firstUnder.has(nameOf(b.css))) firstUnder.set(nameOf(b.css), i); });
    const late = blocks.map((b, i) => ({ b, i })).filter(({ b, i }) => b.theme === 'dark' && (firstUnder.get(nameOf(b.css)) ?? Infinity) < i).map(({ b }) => b.css);
    expect(late).toEqual([]);
  });
});

describe('ratchets', () => {
  it('no linked stylesheet has a ::highlight rule (they go in highlights.css)', () => {
    const offenders = files
      .filter((f) => f.endsWith('.css') && f !== SHEET)
      .filter((f) => /::highlight\(\s*[\w-]+\s*\)\s*[,{]/.test(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('highlights.css is only ever imported as text', () => {
    const offenders = files
      .filter((f) => /\.(ts|tsx|css)$/.test(f))
      .filter((f) => /highlights\.css(?!\?raw)['"]/.test(readFileSync(f, 'utf8')))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  // Every file that paints into a highlight registry, with the names it paints in
  // THIS document. A new one fails here until its names have rules in highlights.css
  // and it is listed. Frame documents (an HTML preview's own page) bring their own
  // small sheet; since previews run in a sandboxed origin, the console no longer reaches one:
  // the preview's injected bridge script paints its marks itself (src/web/preview-bridge-script.ts).
  const PAINTERS: Record<string, readonly string[]> = {
    'hooks/useThreadMarks.ts': [
      ...THREAD_HUES.flatMap((h) => [markHighlightName(h, false), markHighlightName(h, true), markHighlightName(h, false, false, true)]),
      ...(['waiting', 'answering', 'unread', 'failed', 'read', 'resolved'] as const).map((s) => markHighlightName(0, false, true, false, s)),
      markHighlightName(0, false, true), markHighlightName(0, true, true),
    ],
    'utils/dom-text-search.ts': [HL_SEARCH, HL_SEARCH_ACTIVE, HL_SELMATCH],
    'utils/pin-highlights.ts': [HL_PIN, HL_PIN_FLASH, HL_HELD_QUOTE, HL_COMMENT, HL_COMMENT_SENT],
    'utils/page-find.ts': [HL_FIND, HL_FIND_ACTIVE, HL_PAGE_SELMATCH],
    'components/sessions/EngineSettingsPopoverBody.tsx': ['engine-settings-help-match'],
    // The searched words on the thread cards a Threads view's search found.
    'components/org/threads-found-marks.ts': [HL_THREADS_FOUND],
    // Mentions only (a comment, the pins' consumer, the gate itself).
    'hooks/useQuotePinPaint.ts': [],
    'components/sessions/SessionDiffView.tsx': [],
    'utils/highlight-rules.ts': [],
    // Patches registries so a removed highlight repaints in WebKit; paints nothing.
    'utils/highlight-repaint.ts': [],
  };

  it('every file that reaches a highlight registry is listed', () => {
    const touching = files
      .filter((f) => /\.(ts|tsx)$/.test(f))
      .filter((f) => /CSS\??\.highlights|\.highlights\b/.test(readFileSync(f, 'utf8')))
      .map(rel)
      .sort();
    expect(touching).toEqual(Object.keys(PAINTERS).sort());
  });

  it('every name the app paints in its own document has a rule in highlights.css', () => {
    const have = namesInSheet();
    const missing = Object.entries(PAINTERS).flatMap(([f, names]) => names.filter((n) => !have.has(n)).map((n) => `${f}: ${n}`));
    expect(missing).toEqual([]);
  });
});
