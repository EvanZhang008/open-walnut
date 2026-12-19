/**
 * A pane stacked above a node's chat keeps one height while its cards load, fold or change, so the
 * chat under it never moves (2026-11-22, the user, on opening the VP: "it goes up, down, up, down";
 * the rail above the chat was sized by its content up to 45% and grew from its loading line to its
 * cards, pushing the chat down by about 390px).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const css = fs.readFileSync(path.join(__dirname, '../../web/src/styles/org-rail.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const root = path.join(__dirname, '../../web/src');
const files = (dir: string, ext: RegExp): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(path.join(dir, e.name), ext) : ext.test(e.name) ? [path.join(dir, e.name)] : []);
/** Every style sheet of the app, comments out, and every rule in them. */
const sheets = files(path.join(root, 'styles'), /\.css$/).map((f) => ({ file: path.relative(root, f), css: fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '') }));
const allRules = sheets.flatMap((s) => [...s.css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ file: s.file, sel: m[1]!.trim(), body: m[2]! })));
const rulesOf = (sel: RegExp) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => sel.test(m[1]!.trim())).map((m) => m[2]!);

describe('the rail above a chat keeps its height', () => {
  it('is a function of the node\'s height alone, never its content\'s height', () => {
    const base = rulesOf(/^\.org-rail\.is-top$/);
    // 45% of the node; on a short node up to a fixed room while the chat keeps a fixed room.
    expect(base.join(';')).toMatch(/(?:^|;)\s*height:\s*max\(45%, min\(var\(--org-rail-top-room\), calc\(100% - var\(--org-rail-chat-room\)\)\)\)/);
    expect(base.join(';')).toMatch(/--org-rail-top-room:\s*\d+px/);
    expect(base.join(';')).toMatch(/--org-rail-chat-room:\s*\d+px/);
    // In every sheet of the app, one rule gives the stacked rail a height (full screen aside): no
    // other sheet can size it by its content again, or cap it.
    const sized = allRules.flatMap((r) => r.sel.split(',').map((sel) => ({ file: r.file, sel: sel.trim(), body: r.body })))
      // Rules whose subject is the rail itself (its last compound), not something drawn inside it.
      .filter((r) => /\.org-rail\.is-top[^\s>+~]*$/.test(r.sel) && !/open-walnut-fullscreen/.test(r.sel))
      .filter((r) => /(?:^|;)\s*(?:max-height|min-height|height|flex|flex-basis|flex-grow)\s*:/.test(r.body))
      .map((r) => `${r.file}: ${r.sel}`);
    expect(sized).toEqual(['styles/org-rail.css: .org-rail.is-top']);
  });
});

/**
 * A list the pane above the chat cuts fades its foot while rows are below it (2026-12-18, a walk at
 * 800 and 390 wide: Threads, as cards and as a tree, ended on half a row at the pane's foot). The
 * class is every list the rail draws: its own scroller (Threads, the Brief, All tasks) and the
 * search's hits over it. The Board is a page of its own with its own lanes, in no scroller of the rail.
 */
describe('a list the rail above a chat cuts fades its foot', () => {
  const bare = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const rail = bare(fs.readFileSync(path.join(root, 'components/org/OrgTaskRail.tsx'), 'utf8'));
  const search = bare(fs.readFileSync(path.join(root, 'components/org/ThreadsViewSearch.tsx'), 'utf8'));
  const fn = (code: string, name: string) => { const at = code.search(new RegExp(`function ${name}[(<]`)); return at < 0 ? '' : code.slice(at, code.indexOf('\n}\n', at)); };

  it('one component draws the rail\'s scroller, and it reads what is below', () => {
    // The class is written once in the app's code: a new list of the rail cannot draw a scroller of its own.
    const drawn = files(path.join(root, 'components'), /\.tsx?$/).flatMap((f) => (bare(fs.readFileSync(f, 'utf8')).match(/org-rail-body/g) ?? []).map(() => path.relative(root, f)));
    expect(drawn).toEqual(['components/org/OrgTaskRail.tsx']);
    const body = fn(rail, 'RailBody');
    expect(body).toMatch(/useCutListFade\(cut, bodyRef\)/);
    expect(body).toMatch(/className=\{`org-rail-body[^>]*\{\.\.\.more\}>/);
  });

  it('every list of the rail says whether the pane cuts it', () => {
    const uses = rail.match(/<RailBody\b[^>]*>/g) ?? [];
    expect(uses.length).toBeGreaterThanOrEqual(3);
    for (const use of uses) expect(use).toMatch(/\bcut=\{cut\}/);
    // The hits of a search cover the Threads in a scroller of their own: both of its layers read the same.
    expect(rail.match(/<ThreadsSearchHost\b[^>]*>/g)).toEqual(['<ThreadsSearchHost search={search} cut={cut}>']);
    const layers = [...search.matchAll(/function (\w+)\([^)]*\)[^{]*\{(?:(?!\nfunction )[\s\S])*?className="threads-search-layer/g)].map((m) => m[1]!);
    expect(layers.sort()).toEqual(['FoundLayer', 'RowsLayer']);
    for (const layer of layers) {
      expect(fn(search, layer), layer).toMatch(/useCutListFade<HTMLDivElement>\(cut\)/);
      expect(fn(search, layer), layer).toMatch(/className="threads-search-layer[^>]*\{\.\.\.fade\.more\}>/);
    }
    expect((search.match(/className="threads-search-layer/g) ?? []).length).toBe(layers.length);
    // A layer that fades shows what is under it: while the hits cover the list, the list is not drawn.
    expect(search).toMatch(/className=\{`threads-search-host\$\{search\.showHits \? ' is-covered' : ''\}`\}/);
    // By opacity: a part of a card can set its own visibility back, never its opacity above the list's.
    expect(rulesOf(/^\.org-rail\.is-top \.threads-search-host\.is-covered > \.org-rail-body$/).join(';').trim()).toMatch(/^opacity:\s*0;?$/);
  });

  it('no other part of the rail scrolls by itself above the chat', () => {
    // In every sheet of the app, the rail has one scroller.
    const own = allRules.filter((r) => /\.org-rail\b/.test(r.sel) && /overflow(?:-y)?:\s*(?:auto|scroll)/.test(r.body)).map((r) => `${r.file}: ${r.sel}`);
    expect(own).toEqual(['styles/org-rail.css: .org-rail-body']);
    // The Brief's letter has a scroller of its own elsewhere (org-brief.css): above the chat it gives
    // way to the rail's, as beside the chat and full screen, so the pane's scroller is the one that cuts it.
    const brief = allRules.filter((r) => /\.org-brief-body$/.test(r.sel) && /overflow(?:-y)?:\s*(?:auto|scroll)/.test(r.body)).map((r) => `${r.file}: ${r.sel}`);
    expect(brief).toEqual(['styles/org-brief.css: .org-brief-body']);
    for (const sel of ['.org-rail.is-top .org-brief:not(.is-folded) .org-brief-body', '.org-rail.is-side .org-brief-body', 'html .org-rail.open-walnut-fullscreen .org-brief-body']) {
      const open = rulesOf(new RegExp(`^${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)).join(';');
      expect(open, sel).toMatch(/max-height:\s*none/);
      expect(open, sel).toMatch(/overflow:\s*visible/);
    }
  });

  it('the foot fades only above the chat, with the overlay family\'s fade', () => {
    const SCROLLERS = [".org-rail.is-top .org-rail-body[data-more='true']", ".org-rail.is-top .threads-search-layer[data-more='true']"];
    const masked = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /mask-image/.test(m[2]!));
    // Nothing fades the rail beside the chat or full screen: these two selectors are the only masks.
    expect(masked.flatMap((m) => m[1]!.split(',').map((x) => x.trim()))).toEqual(SCROLLERS);
    const fade = masked.map((m) => m[2]!).join(';');
    expect(fade).toMatch(/(?:^|;)\s*mask-image:\s*var\(--more-below-mask\)/);
    expect(fade).toMatch(/-webkit-mask-image:\s*var\(--more-below-mask\)/);
    // The size and the mask are the overlay family's own, written once: one fade wherever a cut list fades.
    const family = sheets.find((s) => s.file === 'styles/overlay-family.css')!.css;
    expect(family).toMatch(/:root \{ --more-below-fade: \d+px; --more-below-mask: linear-gradient\(to bottom, #000 calc\(100% - var\(--more-below-fade\)\), transparent 100%\); \}/);
    expect(family).toMatch(/(?:^|[;{\s])mask-image: var\(--more-below-mask\)/);
    expect((css + family).split('var(--more-below-fade)').length - 1, 'the gradient is written once').toBe(1);
  });

  it('a row a card keeps at the foot of the view is never dimmed, and the rail names no card to say so', () => {
    // Read from the layout (a descendant that sticks to the bottom, standing at the foot), by the one hook.
    const hook = bare(fs.readFileSync(path.join(root, 'hooks/useMoreBelow.ts'), 'utf8'));
    expect(fn(hook, 'useCutListFade')).toMatch(/useMoreBelow\(cut \? ref : NO_BOX, \[cut\], \{ content: true, solidFoot: true \}\)/);
    expect(hook).toMatch(/setMore\(left > SLACK && !\(solidFoot && footHeld\(box\)\)\)/);
    expect(fn(hook, 'footHeld')).toMatch(/cs\.position === 'sticky' && cs\.bottom !== 'auto'/);
    // What lies over the pane's foot is looked through, a scroller inside a row ends the search, and a
    // row that comes to the foot with no scroll and no resize is read again.
    expect(fn(hook, 'footHeld')).toMatch(/elementsFromPoint\([^)]*\)\.find\(\(hit\) => hit !== box && box\.contains\(hit\)\)/);
    expect(fn(hook, 'footHeld')).toMatch(/cs\.overflowY === 'auto' \|\| cs\.overflowY === 'scroll' \|\| cs\.overflowY === 'hidden'\) return false/);
    expect(hook).toMatch(/solidFoot && typeof MutationObserver === 'function' \? new MutationObserver\(soon\)/);
    // No rule of the pane above the chat names a card's parts, moves a card's row or keeps room for one.
    const stacked = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].flatMap((m) => m[1]!.split(',').map((sel) => [sel.trim(), m[2]!] as const)).filter(([sel]) => /\.org-rail\.is-top/.test(sel));
    expect(stacked.filter(([sel]) => /\.org-thread\b|\.ask-card|ack-all/.test(sel)).map(([sel]) => sel)).toEqual([]);
    expect(stacked.filter(([, body]) => /scroll-padding|padding-bottom/.test(body)).map(([sel]) => sel)).toEqual([]);
  });
});
