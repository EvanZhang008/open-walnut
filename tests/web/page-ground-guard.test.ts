/**
 * Page grounds, one rule (standard.md "Page grounds"; web/src/styles/card-page.css): a page made of
 * cards draws a grey ground with white cards (`CardPage` + `.page-card`), a page you work in keeps
 * the white ground.
 *
 * 2026-11-26, the UI audit on the user's data at 1512 wide: Apps and Settings drew white cards on
 * #F5F5F7, while Agents, Commands and Routines drew bordered cards on white with their content at
 * the left. 2026-11-29, the user picked plan A on the audit's card: "方案 A：都用灰底白卡".
 *
 * Every page the router draws is enumerated from the source (the core apps' screens in
 * core-apps-lazy.tsx and every routed page in App.tsx), so a new page fails here until it is named
 * a card page or a working page below, and a card page fails while it draws the white page's
 * `.card` or skips the ground.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(__dirname, '../..');
const WEB = path.join(ROOT, 'web/src');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** Comments blanked, so a word in a comment never counts. */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`])\/\/[^\n]*/g, (m, pre: string) => pre + ' '.repeat(m.length - pre.length));
}

type Ground = { kind: 'cards' } | { kind: 'work' | 'redirect'; why: string };
const CARDS: Ground = { kind: 'cards' };
const work = (why: string): Ground => ({ kind: 'work', why });

/** Every page, by its core app id (`core:<id>`) or its route in App.tsx. */
const GROUND: Record<string, Ground> = {
  'core:home': work('the Home console: task list and session columns you work in'),
  'core:notes': work('the note editor and its tree, a document you write in'),
  'core:calendar': work('the calendar grid, a schedule you read and drag events on'),
  'core:mail': work('the three-pane mail console you read and answer mail in'),
  'core:tasks': work('the task board, rows and lanes you sort and drag'),
  'core:passwords': work('three panes of vault items you read and edit'),
  'core:routines': CARDS,
  'core:apps': CARDS,
  'core:settings': CARDS,
  '/org': work('the org chart and its threads, a working console'),
  '/open-ref': work('a hand-off page opened from another app: one centred card, no page around it'),
  '/connect-extension': work('the extension pairing card centred alone on an empty page, like a sign-in'),
  '/agents': CARDS,
  '/commands': CARDS,
  '/memory': work('a list and a reader side by side, the memory you read and edit'),
  '/plugins/new': work('a form that makes a new app: a hero, a prompt box and its steps'),
  '/apps/:appId/*': work('a plugin App draws its own page inside its frame'),
  '/tasks/:id': { kind: 'redirect', why: 'opens the task on Home, draws no page of its own' },
  '/sessions': { kind: 'redirect', why: 'opens the session on Home, draws no page of its own' },
};

/** The card pages that paint the ground themselves instead of wearing CardPage, and the sheet that
 *  does it: full bleed with their own scrollers. */
const OWN_GROUND: Record<string, { sheet: string; rule: RegExp }> = {
  'core:apps': { sheet: 'web/src/styles/apps-page.css', rule: /\.apps-page\s*\{[^}]*background:\s*var\(--page-ground\)/ },
  'core:settings': { sheet: 'web/src/styles/settings-shell.css', rule: /--settings-pane-bg:\s*var\(--page-ground\)/ },
};

/** The core apps' screens: `id: () => import('<file>')` in core-apps-lazy.tsx; Home's screen is
 *  empty there (the console draws Home itself), so it has no file. */
function coreScreens(): Map<string, string | null> {
  const src = code(read('web/src/apps/core-apps-lazy.tsx'));
  const body = src.slice(src.indexOf('const LOADERS'), src.indexOf('\n}\n', src.indexOf('const LOADERS')));
  const out = new Map<string, string | null>();
  for (const m of body.matchAll(/^\s*(\w+):\s*(?:async\s*)?\(\)\s*=>\s*(?:Promise\.all\(\[\s*)?(?:import\('([^']+)'\))?/gm)) {
    out.set(`core:${m[1]}`, m[2] ? resolve(m[2], path.join(WEB, 'apps')) : null);
  }
  return out;
}

/** The routed pages of App.tsx (not a Navigate, not null) and the file of each one's component. */
function routedPages(): Map<string, string | null> {
  const src = code(read('web/src/App.tsx'));
  const imports = new Map<string, string>();
  for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*'([^']+)'/g)) {
    for (const name of m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop()!)) imports.set(name, m[2]);
  }
  const out = new Map<string, string | null>();
  for (const m of src.matchAll(/<Route\s+path="([^"]+)"\s+element=\{\s*<\s*(\w+)/g)) {
    if (m[2] === 'Navigate') continue;
    const from = imports.get(m[2]);
    out.set(m[1], from ? resolve(from, WEB) : 'web/src/App.tsx');
  }
  return out;
}

function resolve(spec: string, base: string): string {
  const abs = spec.startsWith('@/') ? path.join(WEB, spec.slice(2)) : path.resolve(base, spec);
  for (const ext of ['.tsx', '.ts', '/index.tsx']) if (fs.existsSync(abs + ext)) return path.relative(ROOT, abs + ext);
  throw new Error(`cannot resolve ${spec}`);
}

/** A page's file and the console components it imports, two levels down (its cards and forms). */
function pageFiles(file: string): string[] {
  const seen = new Set<string>([file]);
  let level = [file];
  for (let depth = 0; depth < 2; depth++) {
    const next: string[] = [];
    for (const f of level) {
      for (const m of code(read(f)).matchAll(/from\s+'([^']+)'/g)) {
        if (!m[1].startsWith('@/components/') && !m[1].startsWith('.')) continue;
        let r: string;
        try { r = resolve(m[1], path.dirname(path.join(ROOT, f))); } catch { continue; }
        if (!r.endsWith('.tsx') || seen.has(r)) continue;
        seen.add(r);
        next.push(r);
      }
    }
    level = next;
  }
  return [...seen];
}

/** A layer over the page (a dialog), not a card on its ground: it keeps the white page's `.card`. */
const OVER_THE_PAGE = new Set(['modal', 'wn-overlay', 'wn-dialog']);

/** The white page's `.card` written in a className="..." or className={`...`} (its static parts). */
function bareCards(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/className=(?:"([^"]*)"|\{\s*`([^`]*)`\s*\}|\{\s*'([^']*)'\s*\})/g)) {
    const tokens = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, ' ').split(/\s+/).filter(Boolean);
    if (tokens.includes('card') && !tokens.some((t) => OVER_THE_PAGE.has(t))) out.push(tokens.join(' '));
  }
  return out;
}

const pages = () => new Map([...coreScreens(), ...routedPages()]);

describe('page grounds: card pages are grey with white cards, working pages white', () => {
  it('every page the router draws is named a card page or a working page', () => {
    const all = pages();
    expect(all.size).toBeGreaterThan(12);
    const unnamed = [...all.keys()].filter((p) => !GROUND[p]);
    expect(unnamed, 'Name the new page in GROUND: a page made of cards wears CardPage (styles/card-page.css), a page you work in keeps the white ground (say why)').toEqual([]);
    expect(Object.keys(GROUND).filter((p) => !all.has(p)), 'Drop these from GROUND: no such page now').toEqual([]);
    for (const g of Object.values(GROUND)) if (g.kind !== 'cards') expect(g.why.length).toBeGreaterThan(20);
  });

  it('a card page draws the grey ground: it wears CardPage or paints --page-ground itself', () => {
    const off: string[] = [];
    for (const [page, file] of pages()) {
      const wears = !!file && /<CardPage\b/.test(code(read(file)));
      if (GROUND[page]?.kind === 'cards') {
        const own = OWN_GROUND[page];
        if (!file || (own ? !own.rule.test(code(read(own.sheet))) : !wears)) off.push(`${page} (${file}) draws no grey ground`);
      } else if (wears) {
        off.push(`${page} (${file}) is a working page but wears CardPage`);
      }
    }
    expect(off).toEqual([]);
  });

  it('a card on a card page is a .page-card, never the white page\'s .card', () => {
    const off: string[] = [];
    for (const [page, file] of pages()) {
      if (!file || GROUND[page]?.kind !== 'cards' || page === 'core:settings') continue;
      for (const f of pageFiles(file)) {
        for (const c of bareCards(code(read(f)))) off.push(`${f} (on ${page}): className="${c}"`);
      }
    }
    expect(off, 'Write className="... page-card" (globals.css): on the grey ground a card is the card page\'s card').toEqual([]);
  });

  it('the card page keeps one ground and one card, from one set of tokens', () => {
    const css = code(read('web/src/styles/card-page.css'));
    expect(css).toMatch(/\.app-content-area:has\(> \.card-page, > \.app-routed-page > \.card-page\)\s*\{[^}]*background:\s*var\(--page-ground\)/);
    expect(css).toMatch(/\.card-page\s*\{[^}]*--fg-muted:\s*var\(--page-muted\)/);
    const globals = code(read('web/src/styles/globals.css'));
    expect(globals).toMatch(/\.page-card\s*\{[^}]*background:\s*var\(--page-card-bg\);[^}]*border:\s*1px solid var\(--page-card-border\);[^}]*border-radius:\s*var\(--radius-lg\)/);
    // Settings' pane, groups and help text are the card page's tokens, not a second set.
    const shell = code(read('web/src/styles/settings-shell.css'));
    for (const [token, from] of [['settings-group-bg', 'page-card-bg'], ['settings-group-border', 'page-card-border'], ['settings-help-fg', 'page-muted']]) {
      expect(shell).toMatch(new RegExp(`--${token}:\\s*var\\(--${from}\\)`));
      expect(shell.match(new RegExp(`--${token}:`, 'g'))?.length, `--${token} is set once, from --${from}`).toBe(1);
    }
  });
});

// In the main window every routed page sits in App.tsx's `.app-routed-page` box (display: contents,
// so Home's siblings never change on a switch); in the pop-out window the page is the area's own
// child (popout/PopoutAppView.tsx). A rule of the page area that asks for a page as its child names
// both forms, or it holds in one window only.
describe('the page area finds its page in both windows', () => {
  const cssFiles = (dir: string, out: string[] = []): string[] => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) cssFiles(p, out);
      else if (e.name.endsWith('.css')) out.push(p);
    }
    return out;
  };

  it('every `.app-content-area > X` or `:has(> X)` has its `> .app-routed-page > X` twin in the same rule', () => {
    const missing: string[] = [];
    const own = (page: string) => page !== '.app-routed-page' && page !== '.main-page-wrapper';
    for (const file of cssFiles(path.join(ROOT, 'web/src'))) {
      const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const rel = path.relative(ROOT, file);
      for (const rule of css.matchAll(/([^{}]+)\{/g)) {
        const selector = rule[1]!.replace(/\s+/g, ' ').trim();
        if (!selector.includes('.app-content-area')) continue;
        // In a `:has(...)` list: each `> X` beside its `> .app-routed-page > X`.
        for (const has of selector.matchAll(/\.app-content-area:has\(([^)]*)\)/g)) {
          const items = has[1]!.split(',').map((i) => i.trim());
          for (const item of items) {
            const page = /^> (\.[\w-]+)$/.exec(item)?.[1];
            if (page && own(page) && !items.includes(`> .app-routed-page > ${page}`)) missing.push(`${rel}: ${has[0]}`);
          }
        }
        // A direct child: its twin in the same selector list.
        for (const child of selector.matchAll(/\.app-content-area > (\.[\w-]+)/g)) {
          if (own(child[1]!) && !selector.includes(`.app-content-area > .app-routed-page > ${child[1]}`)) missing.push(`${rel}: ${selector}`);
        }
      }
    }
    expect(missing, 'name the page inside `.app-routed-page` too (App.tsx)').toEqual([]);
  });
});
