/**
 * Guard: every place that draws an agent's Threads view offers its search (experiment threads_search,
 * web/src/components/org/ThreadsViewSearch.tsx). The class is enumerated from the source: every file
 * under web/src that renders the Threads list (`<OrgThreads`) must mount the search's three parts
 * (the bar's key, the field row, the host around the list's scroller) and build the one controller
 * (useThreadsViewSearch), or be listed below with why it has no search of its own. A new renderer
 * fails here until someone decides which it is.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const WEB_SRC = join(__dirname, '../../web/src');

/** Renderers of the Threads list without a search, by path under web/src, and why. */
const NO_SEARCH: Record<string, string> = {
  'components/sessions/ThreadsOnlyView.tsx': 'Threads only mode: the session column is the list itself with the box under it and no bar of its own to hold the key',
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx$/.test(name) ? [p] : [];
  });
}

/** JSX that renders the list (not its definition, its type or a comment naming it). */
const RENDERS_LIST = /<OrgThreads[\s/>]/;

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

  it.each(renderers.filter((r) => !(r in NO_SEARCH)))('%s mounts the search key, its row and its host', (rel) => {
    const src = readFileSync(join(WEB_SRC, rel), 'utf8');
    expect(src, `${rel}: build the controller`).toMatch(/useThreadsViewSearch\(/);
    expect(src, `${rel}: the bar's key`).toMatch(/<ThreadsSearchKey[\s/>]/);
    expect(src, `${rel}: the field row`).toMatch(/<ThreadsSearchRow[\s/>]/);
    expect(src, `${rel}: the host around the list`).toMatch(/<ThreadsSearchHost[\s/>]/);
  });

  it('lists no renderer that is gone or that now has the search', () => {
    for (const rel of Object.keys(NO_SEARCH)) {
      expect(renderers, `${rel} no longer renders the list: drop it from NO_SEARCH`).toContain(rel);
      expect(readFileSync(join(WEB_SRC, rel), 'utf8'), `${rel} mounts the search now: drop it from NO_SEARCH`).not.toMatch(/<ThreadsSearchKey[\s/>]/);
    }
  });
});
