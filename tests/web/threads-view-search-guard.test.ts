/**
 * Guard: every place that draws an agent's Threads view offers its search (experiment threads_search,
 * web/src/components/org/ThreadsViewSearch.tsx). The class is enumerated from the source: every file
 * under web/src that renders the Threads list (`<OrgThreads`) must mount, once for each list it
 * renders, the search's three parts (the bar's key, the field row, the host around the list's
 * scroller) and build the controller (useThreadsViewSearch), or be listed below with why it has no
 * search of its own. A new renderer, or a second list in a file, fails here until someone decides.
 * Threads only mode (ThreadsOnlyView) has its key on the session header's tool row (2026-12-09).
 *
 * And every way the search ends goes through its one place keeper (2026-12-10, QA: Esc left a
 * scrolled list 56 to 81 px from where it stood): the search's state is written in one place
 * (`change` in useThreadsViewSearch.ts, which has every mounted view of the node note where its list
 * stands first, noteSearchPlaces), nothing else in web/src writes it, and the list's scroll is put
 * back by restorePlace alone, a write marked as the page's own (markProgrammaticScroll).
 *
 * Off a phone layout the field always shows (2026-12-16): whether it shows is read through the
 * model's helpers in every step of the search, never from the kept `open` itself.
 *
 * And the hits are the list's own thread cards (2026-12-16, the user: "keep the card, only show the
 * relevant ones, and have a rank"): drawn through the one component (threads-found.tsx ThreadsFound),
 * rendered by the cards list alone, into the slot the search's host hands it. No view draws found
 * cards of its own, the list itself never reads the search (a landed answer draws the found cards,
 * not the whole list), and the searched words are painted on the cards by one module that never
 * touches their DOM. What each of these does on screen is the browser specs' to prove
 * (tests/e2e/browser/threads-view-search*.spec.ts); these guards keep who draws what.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const WEB_SRC = join(__dirname, '../../web/src');
const HOOK = 'components/org/useThreadsViewSearch.ts';

/** Renderers of the Threads list without a search, by path under web/src, and why. */
const NO_SEARCH: Record<string, string> = {};

function files(dir: string, re = /\.tsx$/): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p, re);
    return re.test(name) ? [p] : [];
  });
}

/** The code of a file, its comments left out. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** The lines of `src` that write the search's kept state: a call of the page view's setter. */
const stateWrites = (src: string) => code(src).split('\n').filter((l) => /\bsetKept\(/.test(l));

/** JSX that renders the list (not its definition, its type or a comment naming it). */
const RENDERS_LIST = /<OrgThreads[\s/>]/;

const count = (src: string, re: RegExp): number => src.match(new RegExp(re.source, 'g'))?.length ?? 0;

/** What a renderer lacks: each list it renders needs its own key, field row and host. */
function missingParts(src: string): string[] {
  const lists = count(src, RENDERS_LIST);
  const out: string[] = [];
  if (!/useThreadsViewSearch\(/.test(src)) out.push('the controller (useThreadsViewSearch)');
  for (const [part, re] of [['the bar\'s key', /<ThreadsSearchKey[\s/>]/], ['the field row', /<ThreadsSearchRow[\s/>]/], ['the host around the list', /<ThreadsSearchHost[\s/>]/]] as const) {
    const n = count(src, re);
    if (n < lists) out.push(`${part}: ${n} for ${lists} lists`);
  }
  return out;
}

const renderers = files(WEB_SRC)
  .filter((p) => RENDERS_LIST.test(readFileSync(p, 'utf8')))
  .map((p) => relative(WEB_SRC, p));

describe('threads view search guard', () => {
  it('finds the renderers it knows (the pane beside a chat and its layers, the Org rail)', () => {
    expect(renderers).toEqual(expect.arrayContaining([
      'components/sessions/SessionThreadsPane.tsx',
      'components/org/OrgTaskRail.tsx',
    ]));
  });

  it('finds Threads only mode among them, with its search', () => {
    expect(renderers).toContain('components/sessions/ThreadsOnlyView.tsx');
    expect(NO_SEARCH).not.toHaveProperty('components/sessions/ThreadsOnlyView.tsx');
  });

  it('counts each list a file renders: two lists with one search fail', () => {
    const one = 'useThreadsViewSearch(id, t); <ThreadsSearchKey search={s} /> <ThreadsSearchRow search={s} /> <ThreadsSearchHost search={s}><OrgThreads a /></ThreadsSearchHost>';
    expect(missingParts(one)).toEqual([]);
    expect(missingParts(`${one} <OrgThreads b />`)).toHaveLength(3);
    expect(missingParts('<OrgThreads a />')).toHaveLength(4);
  });

  it.each(renderers.filter((r) => !(r in NO_SEARCH)))('%s mounts the search key, its row and its host for each list', (rel) => {
    expect(missingParts(readFileSync(join(WEB_SRC, rel), 'utf8')), rel).toEqual([]);
  });

  it('lists no renderer that is gone or that now has the search', () => {
    for (const rel of Object.keys(NO_SEARCH)) {
      expect(renderers, `${rel} no longer renders the list: drop it from NO_SEARCH`).toContain(rel);
      expect(readFileSync(join(WEB_SRC, rel), 'utf8'), `${rel} mounts the search now: drop it from NO_SEARCH`).not.toMatch(/<ThreadsSearchKey[\s/>]/);
    }
  });

  it('writes the search\'s state in one place, the one that keeps the list\'s place', () => {
    const src = readFileSync(join(WEB_SRC, HOOK), 'utf8');
    const writes = stateWrites(src);
    expect(writes, 'a new way to change the search writes its state through change(), never setKept itself').toHaveLength(1);
    const body = code(src).slice(code(src).indexOf('const change = '));
    expect(body.indexOf('setKept('), 'the one write is inside change()').toBeGreaterThan(0);
    expect(body.slice(0, body.indexOf('setKept(')), 'change() has every view note its place before it writes').toMatch(/noteSearchPlaces\(/);
    expect(code(src).match(/\bnoteSearchPlaces\(/g), 'only change() has the views note their places').toHaveLength(1);
    // Each mounted view registers its own noter, which reads its own list's place.
    expect(code(src)).toMatch(/watchSearchPlace\(node, noter\)/);
    const noter = code(src).slice(code(src).indexOf('const notePlace = '), code(src).indexOf('const noter = '));
    expect(noter, 'the noter reads where its list stands').toMatch(/placeOf\(/);
    // Every way the search opens, gets words, loses them or closes calls change().
    for (const op of ['openField', 'close', 'setQuery', 'setAllAgents']) {
      const at = code(src).indexOf(`const ${op} = `);
      expect(at, op).toBeGreaterThan(0);
      expect(code(src).slice(at, code(src).indexOf('}, [', at)), `${op} goes through change()`).toMatch(/\bchange\(/);
    }
  });

  it('keeps the search\'s state in the hook alone, and puts the list back by restorePlace alone', () => {
    const all = files(WEB_SRC, /\.(ts|tsx)$/).map((p) => ({ rel: relative(WEB_SRC, p), src: code(readFileSync(p, 'utf8')) }));
    expect(all.filter((f) => f.src.includes("'threads.search'")).map((f) => f.rel), 'the page view of the search is read in its hook alone').toEqual([HOOK]);
    expect(all.filter((f) => /\brestorePlace\(/.test(f.src)).map((f) => f.rel).sort()).toEqual(['components/org/threads-search-place.ts', HOOK]);
    const hook = all.find((f) => f.rel === HOOK)!.src;
    expect(hook, 'the hook writes no scroll of its own: restorePlace does').not.toMatch(/scrollTop\s*=[^=]/);
    expect(hook.match(/\brestorePlace\(/g), 'one restore, in the layout effect').toHaveLength(1);
    // The restore's write is the page's own: a held locate never takes it for his scroll.
    const place = all.find((f) => f.rel === 'components/org/threads-search-place.ts')!.src;
    const scrollWrites = place.split('\n').filter((l) => /scrollTop\s*=[^=]/.test(l));
    expect(scrollWrites.length).toBeGreaterThan(0);
    for (const l of scrollWrites) expect(l, 'marked as the page\'s own scroll').toMatch(/markProgrammaticScroll\(scroller\);\s*scroller\.scrollTop\s*=/);
  });

  // 2026-12-11: on Threads only the field's row takes over the view's top padding (81 px), so opening
  // and closing the field moves the list inside its box with nothing of the list drawn: the list's
  // keeper, never told, pulled every card 81 px to a place it had read inside the open field.
  it('has the list\'s keeper read its place again where the cards moved inside the box: as the field opens, and after every restore\'s write', () => {
    const hook = code(readFileSync(join(WEB_SRC, HOOK), 'utf8'));
    const opening = hook.slice(hook.indexOf('if (at.node === node && at.opening && open)'), hook.indexOf('const due = owed.current'));
    expect(opening, 'the render that opened the field').toMatch(/movedSince\(scroller, at\.opening\);\s*tellIfMoved\(scroller, at\.opening\);/);
    expect(hook, 'the restore is given where the list stood as the search ended').toMatch(/restorePlace\(scroller, due\.place, due\.shift, due\.before\)/);
    expect(hook, 'the field coming or going with no change() is read again too').toMatch(/was\.open !== open\) tellKeepersMoved\(scroller\);/);
    expect(hook, 'the jump\'s notice ("let go, a scroll follows") is never sent where no scroll follows').not.toMatch(/\btellKeepers\(/);
    const place = code(readFileSync(join(WEB_SRC, 'components/org/threads-search-place.ts'), 'utf8'));
    const restore = place.slice(place.indexOf('export function restorePlace('));
    expect(restore.slice(0, restore.indexOf('\n}')), 'told after the write, never before').toMatch(/scroller\.scrollTop = to; \}\s*if \(before\) tellIfMoved\(scroller, before\);\s*$/);
    expect(place).not.toMatch(/\btellKeepers\(/);
    const tell = place.slice(place.indexOf('export function tellIfMoved('));
    expect(tell.slice(0, tell.indexOf('\n}')), 'only where the cards moved inside the box').toMatch(/if \(Math\.abs\(movedInside\(scroller, before\)\) >= 0\.5\) tellKeepersMoved\(scroller\);/);
  });

  // The new Threads screen (threads_request_view, components/org/OrgRequestView.tsx) builds no search
  // box of its own (2026-12-10): its three entries keep the search above, the screen drawn inside
  // the list (OrgThreads), and a hit opens its thread's page at its request through the page's own jump.
  describe('the new Threads screen in each of its entries', () => {
    const ENTRIES = ['components/org/OrgTaskRail.tsx', 'components/sessions/SessionThreadsPane.tsx', 'components/sessions/ThreadsOnlyView.tsx']
    const all = () => files(WEB_SRC, /\.(ts|tsx)$/).map((p) => ({ rel: relative(WEB_SRC, p), src: code(readFileSync(p, 'utf8')) }))

    it('is drawn by the list alone, so every entry of the list holds it', () => {
      expect(all().filter((f) => /<OrgRequestView[\s/>]/.test(f.src)).map((f) => f.rel)).toEqual(['components/org/OrgThreads.tsx'])
      expect(all().filter((f) => /<(ThreadsSearchKey|ThreadsSearchRow|ThreadsSearchHost)[\s/>]|SearchField/.test(f.src) && /^components\/org\/(OrgRequestView|request-view-)/.test(f.rel)).map((f) => f.rel), 'no search box of its own').toEqual([])
    })

    it.each(ENTRIES)('%s draws the list inside the search\'s host, so the key and the hits cover the new screen too', (rel) => {
      expect(renderers).toContain(rel)
      const src = code(readFileSync(join(WEB_SRC, rel), 'utf8'))
      expect(missingParts(src), rel).toEqual([])
      const from = src.indexOf('<ThreadsSearchHost')
      const list = src.indexOf('<OrgThreads', from)
      expect(from, rel).toBeGreaterThan(0)
      expect(list, `${rel}: the list inside the host`).toBeGreaterThan(from)
      expect(src.indexOf('</ThreadsSearchHost>', from), `${rel}: the host closes after the list`).toBeGreaterThan(list)
    })

    it('a hit names its request and its search, and the screen opens its page there by its own jump', () => {
      const hook = code(readFileSync(join(WEB_SRC, HOOK), 'utf8'))
      const openHit = hook.slice(hook.indexOf('const openHit = '), hook.indexOf('const backToHits = '))
      expect(openHit).toMatch(/no: row\.req/)
      expect(openHit).toMatch(/openThread\(row\.node, row\.threadId, node, \{ \.\.\.no, search: true \}\)/)
      const view = code(readFileSync(join(WEB_SRC, 'components/org/OrgRequestView.tsx'), 'utf8'))
      // The ask is taken by the page's own `go`, at the request it names, and that request is brought up.
      expect(view).toMatch(/useFocusedThread\(owner\?\.id, all, rootRef, \(t, at\) => \{\s*go\(t\.id, at\.no\);/)
      expect(view).toMatch(/data-testid=org-request\]\[data-no=/)
      // Only on the thread's own page: on the list the same number is another request (numbers are per
      // node), so a thread drawn there (an old card of a task below) is brought up by its card.
      expect(view).toMatch(/\[data-view="thread"\]\[data-thread-id=[^\n]*\[data-testid=org-request\]\[data-no=/)
      expect(view).toMatch(/at\.no !== undefined && all && pageThread\(all, id\)\?\.id === id \? requestOnPage\(/)
      // The page a hit opened stands in place of the list, and the search's end gives the list back. It is
      // the page drawn (a merged thread's target), kept per node beside the open page (a remount keeps it).
      expect(view).toMatch(/showHitPage\(node, \{ thread: hitPage\.thread, back \}\)/)
      expect(view).toMatch(/usePageViewOf<HitPageKept \| null>\(PAGE, 'hitPage', node,/)
      expect(view).toMatch(/setHitPage\(\{ thread: page\.id,/)
      const change = hook.slice(hook.indexOf('const change = '), hook.indexOf('useLayoutEffect(', hook.indexOf('const change = ')))
      expect(change.indexOf('leaveHitPages(node)'), 'the page gives the list back in the render that ends the search').toBeGreaterThan(0)
      expect(change.indexOf('leaveHitPages(node)')).toBeLessThan(change.indexOf('setKept('))
      expect(change.indexOf('dropSearchAsk(node)'), 'a hit no view took yet goes with the search').toBeGreaterThan(0)
      expect(change.indexOf('dropSearchAsk(node)')).toBeLessThan(change.indexOf('setKept('))
      expect(hook, 'with a hit\'s page in place of the list the place owed is the one read as the words came').toMatch(/placeOwed\(a, b, coveredNow\.current \|\| hitPageShown\(node\)\)/)
    })

    it('keeps its rows apart by group, so the list\'s place is found again on the right row', () => {
      const view = code(readFileSync(join(WEB_SRC, 'components/org/OrgRequestView.tsx'), 'utf8'))
      for (const row of view.match(/<li [^>]*data-testid="org-request-thread"[^>]*>/g) ?? ['']) expect(row).toMatch(/data-group=/)
      const place = code(readFileSync(join(WEB_SRC, 'components/org/threads-search-place.ts'), 'utf8'))
      expect(place).toMatch(/\[data-testid="org-request-thread"\]/)
    })
  })

  describe('the field always shown off a phone', () => {
    const hook = code(readFileSync(join(WEB_SRC, HOOK), 'utf8'))
    const place = code(readFileSync(join(WEB_SRC, 'components/org/threads-search-place.ts'), 'utf8'))

    it('never reads the kept `open` on its own: every step of the search is asked with the layout', () => {
      expect(hook).not.toMatch(/\bkept\.open\b/)
      expect(place).not.toMatch(/\bk\.open\b/)
      const steps = hook.match(/searchStepOf\([^)]*\)/g) ?? []
      expect(steps.length).toBeGreaterThan(0)
      for (const call of steps) expect(call, 'a step asked without the layout').toMatch(/, phone\)$/)
    })
  })

  describe('the hits as the list\'s own thread cards', () => {
    const ENTRIES = ['components/org/OrgTaskRail.tsx', 'components/sessions/SessionThreadsPane.tsx', 'components/sessions/ThreadsOnlyView.tsx']
    const FOUND = 'components/org/threads-found.tsx'
    const MARKS = 'components/org/threads-found-marks.ts'
    const LIST = 'components/org/OrgThreads.tsx'
    const VIEW = 'components/org/ThreadsViewSearch.tsx'
    const all = () => files(WEB_SRC, /\.(ts|tsx)$/).map((p) => ({ rel: relative(WEB_SRC, p), src: code(readFileSync(p, 'utf8')) }))
    const using = (re: RegExp) => all().filter((f) => re.test(f.src)).map((f) => f.rel).sort()

    it('are drawn through the one component, rendered by the cards list alone, once', () => {
      expect(using(/<ThreadsFound[\s/>]/)).toEqual([LIST])
      const list = code(readFileSync(join(WEB_SRC, LIST), 'utf8'))
      expect(list.match(/<ThreadsFound[\s/>]/g)).toHaveLength(1)
    })

    it('go through a portal into the slot the host hands the list, and only the component reads it', () => {
      expect(using(/\bThreadsFoundContext\b/), 'the context is made and read in the component, and given by the host').toEqual([VIEW, FOUND])
      const found = code(readFileSync(join(WEB_SRC, FOUND), 'utf8'))
      expect(found).toMatch(/useContext\(ThreadsFoundContext\)/)
      expect(found).toMatch(/createPortal\(/)
      expect(found, 'no card of its own: each is the list\'s').not.toMatch(/<(ThreadItem|ThreadCard|PoppedThreadCard)[\s/>]/)
      const view = code(readFileSync(join(WEB_SRC, VIEW), 'utf8'))
      expect(view.match(/<ThreadsFoundContext\.Provider /g), 'given once, around the list').toHaveLength(1)
      // The heavy list never reads the search: an answer that lands draws the found cards alone.
      const list = code(readFileSync(join(WEB_SRC, LIST), 'utf8'))
      expect(list).not.toMatch(/ThreadsFoundContext|useThreadsViewSearch/)
    })

    it.each(ENTRIES)('%s draws no found card of its own', (rel) => {
      const src = code(readFileSync(join(WEB_SRC, rel), 'utf8'))
      expect(src).not.toMatch(/<(ThreadsFound|ThreadItem|ThreadCard)[\s/>]|ThreadsFoundContext|threads-found/)
    })

    it('marks the searched words on them from one module, which paints ranges and writes nothing into a card', () => {
      // One painter of the name, called by the component alone.
      expect(using(/\bHL_THREADS_FOUND\b/)).toEqual([MARKS])
      expect(using(/\bmarkFoundCards\(/)).toEqual([FOUND, MARKS].sort())
      const marks = code(readFileSync(join(WEB_SRC, MARKS), 'utf8'))
      expect(marks).toMatch(/applyHighlights\(/)
      // Reads only: no node made, moved or rewritten, no attribute or style set.
      expect(marks).not.toMatch(/createElement|appendChild|insertBefore|replaceChild|\.remove\(|innerHTML|textContent\s*=|setAttribute|\.hidden\s*=|\.style\.|classList/)
    })
  })

  // 2026-12-16 review: the phone rule that hid the view's bar keyed on the media query alone, so a
  // narrow window that is no phone (the browser extension's side panel) lost its bar under the
  // always-shown field. Every rule of the search's sheet that hides something names the field a
  // phone's key opened.
  it('hides a view\'s bar only under the field a phone\'s key opened, never by the window\'s width alone', () => {
    const css = readFileSync(join(WEB_SRC, 'styles/threads-view-search.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const hiding = [...css.matchAll(/([^{}]+)\{[^{}]*display:\s*none[^{}]*\}/g)].flatMap((m) => m[1]!.split(',').map((sel) => sel.trim()))
    expect(hiding.length).toBeGreaterThan(0)
    for (const sel of hiding) expect(sel).toMatch(/\.threads-search-row\.is-phone\b/)
    // The class is the component's word for that field: set exactly where the field is not the always-shown one.
    const view = code(readFileSync(join(WEB_SRC, 'components/org/ThreadsViewSearch.tsx'), 'utf8'))
    expect(view).toMatch(/search\.always \? 'threads-search-row' : 'threads-search-row is-phone'/)
  })

  it('the checks above catch a second writer and a way that skips change()', () => {
    expect(stateWrites('const change = () => { placeOf(s); setKept(n); };\nconst x = () => setKept(y);')).toHaveLength(2);
    expect(stateWrites('// setKept(n) in a comment\nconst change = () => setKept(n);')).toHaveLength(1);
  });
});
