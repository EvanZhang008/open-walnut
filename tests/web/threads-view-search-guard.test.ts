/**
 * Guard: every place that draws an agent's Threads view offers its search (experiment threads_search,
 * web/src/components/org/ThreadsViewSearch.tsx). The class is enumerated from the source: every file
 * under web/src that renders the Threads list (`<OrgThreads`) must mount, once for each list it
 * renders, the search's three parts (the bar's key, the field row, the host around the list's
 * scroller) and build the controller (useThreadsViewSearch), or be listed below with why it has no
 * search of its own. A new renderer, or a second list in a file, fails here until someone decides.
 * Threads only mode (ThreadsOnlyView) has its key on the session header's tool row (2026-12-09).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const WEB_SRC = join(__dirname, '../../web/src');

/** Renderers of the Threads list without a search, by path under web/src, and why. */
const NO_SEARCH: Record<string, string> = {};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx$/.test(name) ? [p] : [];
  });
}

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
});
