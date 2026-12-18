/**
 * Ratchet: a browser spec that answers the task list itself keeps other workers' tasks out.
 *
 * 2026-11-04 (CI run 41770441217): home-navigation.spec.ts's sticky headings case answered
 * `/api/tasks` with its own board, yet a pinned row another worker's spec had just created
 * (kebab-menu-viewport-fit.spec.ts) reached its Satellite tier through a live `task:updated`
 * frame, and every row under it moved 69px mid-measure. The browser fixture server is shared
 * by every parallel worker and the web task store upserts a task from such a frame, so the
 * class is every spec that stubs the task list without filtering those frames.
 *
 * Every file under tests/e2e/browser that fulfills a task list route, or calls answerTaskList,
 * is found here from the source. It must answer through `answerTaskList`
 * (tests/e2e/browser/task-list-stub.ts), keep its frames to the tasks it passed through
 * (`keepTaskFramesTo`, or `foreignTaskFrame` in a socket route of its own), or route the
 * socket without connecting it to the server (no frame reaches the page). PREDATES lists the
 * files that did none of these when this rule came in; it may only shrink: an entry that now
 * follows the rule, or is gone, fails.
 *
 * 2026-11-17: routing the socket used to count as isolated by itself. first-use.spec.ts
 * answered the list with no task but forwarded the server's frames, dropping only
 * `task:created`; a `task:updated` of extension-panel-tasks.spec.ts, running in the other
 * worker, was upserted into its store, so Home no longer read as a first use and the welcome
 * card was gone after a reload. OWN_RULE names the files that connect the socket and keep
 * its frames by a rule of their own, the one they pass the real list through with; a new
 * file uses the shared helpers.
 *
 * 2026-12-13: answerTaskList passed the frames about the tasks it answered. A case answering
 * the fixture's own pw-task-store-sync got the server's copy of it back the minute the session
 * health monitor moved every fixture task left In Progress to Needs action (about 10 minutes
 * after boot), so home-navigation.spec.ts:1159 failed whenever it ran at that minute. Its last
 * case below drives the helper with a frame about an answered task. The two redraw budget specs
 * write their task frames inside the page, and those reach the route as the server's, so the same
 * change dropped them: a spec that writes task frames in the page passes pageSendsTaskFrames on
 * every answerTaskList call (checked from the source below).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Page, Route, WebSocketRoute } from '@playwright/test';
import { answerTaskList, foreignTaskFrame, keepTaskFramesTo, taskEventOfNoTask } from '../e2e/browser/task-list-stub';

const DIR = join(__dirname, '../e2e/browser');

const PREDATES = new Set([
  'ask-chat-earlier-helpers.ts',
  'bare-task-id-pills.spec.ts',
  'board-kanban.spec.ts',
  'completed-archive-lazy-load.spec.ts',
  'filter-bar-board.spec.ts',
  'home-navigation-density.spec.ts',
  'org-alert-answer.spec.ts',
  'phone-home-r4.spec.ts',
  'phone-pages.spec.ts',
  'show-earlier-scroll-anchor.spec.ts',
  'task-url-restoration.spec.ts',
]);

/** A route on the task list: the globs `**\/api/tasks?*`, `?**` and `*`, or the regex
 *  `/\/api\/tasks(\?|$)/`. */
const TASK_LIST_GLOB = /\.route\(\s*['"`]\*\*\/api\/tasks(?:\?\*\*?|\*)['"`]/;
const TASK_LIST_REGEX = 'route(/\\/api\\/tasks(\\?|$)/';
const routesTaskList = (src: string) => TASK_LIST_GLOB.test(src) || src.includes(TASK_LIST_REGEX);

/** Pass the real list through (held, patched or filtered by a rule of their own) and connect
 *  the socket, keeping its task frames by that same rule. Only shrinks, as PREDATES. */
const OWN_RULE = new Set([
  'ask-drawer-order.spec.ts', // replaces the asks in the real list and drops ask frames alike
  'ask-walnut-slot.spec.ts', // hides other Walnut asks from the real list and their frames
  'phone-home-r3.spec.ts', // hides other tasks that ask the user, from the list and the frames
  'phone-session.spec.ts', // holds the real list, never answers it
  'session-hold-turn-subagents.spec.ts', // patches one task of the real list
]);

/** The shared filters, or a socket route that never connects to the server (no frame reaches
 *  the page). A spec with no socket route at all gets every frame. */
const keepsFramesOut = (src: string) =>
  /\banswerTaskList\(|\bkeepTaskFramesTo\(|\bforeignTaskFrame\(/.test(src)
  || (/\.routeWebSocket\(/.test(src) && !/\.connectToServer\(/.test(src));

function members(): Array<{ file: string; isolated: boolean }> {
  return readdirSync(DIR)
    .filter((file) => file.endsWith('.ts'))
    .flatMap((file) => {
      const src = readFileSync(join(DIR, file), 'utf8');
      const answers = /\banswerTaskList\(/.test(src) || (routesTaskList(src) && src.includes('fulfill('));
      if (!answers) return [];
      return [{ file, isolated: keepsFramesOut(src) || OWN_RULE.has(file) }];
    });
}

describe('specs that answer the task list', () => {
  it('finds the class (the scan still matches the source)', () => {
    expect(members().map((m) => m.file)).toContain('home-navigation.spec.ts');
  });

  it('keep other workers\' task frames out, or are listed as predating the rule', () => {
    const open = members().filter((m) => !m.isolated && !PREDATES.has(m.file)).map((m) => m.file);
    expect(open, 'answer the task list with answerTaskList (tests/e2e/browser/task-list-stub.ts)').toEqual([]);
  });

  it('PREDATES only shrinks: every entry still answers the list without the filter', () => {
    const stillOpen = new Set(members().filter((m) => !m.isolated).map((m) => m.file));
    expect([...PREDATES].filter((file) => !stillOpen.has(file)), 'remove these from PREDATES').toEqual([]);
  });

  it('OWN_RULE only shrinks: every entry still answers the list and connects its socket unfiltered', () => {
    const own = new Set(members().filter((m) => OWN_RULE.has(m.file)).map((m) => m.file));
    const stale = [...OWN_RULE].filter((file) => !own.has(file)
      || keepsFramesOut(readFileSync(join(DIR, file), 'utf8')));
    expect(stale, 'remove these from OWN_RULE').toEqual([]);
  });

  it('a socket route that forwards the server counts as open (the 2026-11-17 first-use leak)', () => {
    const forwards = "await page.routeWebSocket('**/ws*', ws => { ws.connectToServer() })";
    expect(keepsFramesOut(forwards)).toBe(false);
    expect(keepsFramesOut(`${forwards}; if (foreignTaskFrame(text, ours)) return`)).toBe(true);
    expect(keepsFramesOut("await page.routeWebSocket('**/ws*', () => {})")).toBe(true);
  });
});

describe('foreignTaskFrame', () => {
  const ours = new Set(['so1']);
  const frame = (name: string, data: unknown) => JSON.stringify({ type: 'event', name, data, seq: 1 });

  it('drops an event about a task the stub never answered', () => {
    expect(foreignTaskFrame(frame('task:updated', { task: { id: 'other-worker-task' } }), ours)).toBe(true);
    expect(foreignTaskFrame(frame('task:created', { task: { id: 'other-worker-task' } }), ours)).toBe(true);
  });

  it('passes the stub\'s own tasks, events without a task, replies and anything unparsable', () => {
    expect(foreignTaskFrame(frame('task:updated', { task: { id: 'so1' } }), ours)).toBe(false);
    expect(foreignTaskFrame(frame('task:updated', {}), ours)).toBe(false);
    expect(foreignTaskFrame(frame('task:deleted', { id: 'other-worker-task' }), ours)).toBe(false);
    expect(foreignTaskFrame(JSON.stringify({ type: 'res', id: 'r1', ok: true, payload: { task: { id: 'x' } } }), ours)).toBe(false);
    expect(foreignTaskFrame('not json', ours)).toBe(false);
  });
});

describe('taskEventOfNoTask', () => {
  const frame = (name: string, data: unknown) => JSON.stringify({ type: 'event', name, data, seq: 1 });

  it('is every task event foreignTaskFrame passes for want of a task', () => {
    for (const text of [
      frame('task:groups-changed', {}),
      frame('task:reordered', { project: 'P', taskIds: ['a', 'b'] }),
      frame('task:deleted', { id: 'other-worker-task' }),
      frame('task:updated', {}),
    ]) {
      expect(foreignTaskFrame(text, new Set()), text).toBe(false);
      expect(taskEventOfNoTask(text), text).toBe(true);
    }
  });

  it('is no event that carries a task, no other event, no reply and nothing unparsable', () => {
    expect(taskEventOfNoTask(frame('task:updated', { task: { id: 'so1' } }))).toBe(false);
    expect(taskEventOfNoTask(frame('session:status-changed', { sessionId: 's1' }))).toBe(false);
    expect(taskEventOfNoTask(JSON.stringify({ type: 'res', id: 'r1', ok: true, payload: {} }))).toBe(false);
    expect(taskEventOfNoTask('not json')).toBe(false);
  });

  it('keepTaskFramesTo drops them when told the page takes only its own, and passes them otherwise', async () => {
    const own = frame('task:updated', { task: { id: 'so1' } });
    const folders = frame('task:groups-changed', {});
    const status = frame('session:status-changed', { sessionId: 's1' });
    const reached = async (opts?: { onlyOurs?: boolean }): Promise<string[]> => {
      let socket: ((ws: WebSocketRoute) => void) | undefined;
      const page = { routeWebSocket: async (_url: unknown, handler: (ws: WebSocketRoute) => void) => { socket = handler; } };
      await keepTaskFramesTo(page as unknown as Page, new Set(['so1']), undefined, opts);
      const toPage: string[] = [];
      let fromServer: ((message: string) => void) | undefined;
      socket!({
        connectToServer: () => ({ send: () => {}, onMessage: (h: (message: string) => void) => { fromServer = h; } }),
        onMessage: () => {},
        send: (message: string) => { toPage.push(message); },
      } as unknown as WebSocketRoute);
      for (const text of [own, folders, frame('task:updated', { task: { id: 'other-worker-task' } }), status]) fromServer!(text);
      return toPage;
    };
    expect(await reached()).toEqual([own, folders, status]);
    expect(await reached({ onlyOurs: true })).toEqual([own, status]);
  });
});

describe('answerTaskList', () => {
  const frame = (name: string, data: unknown) => JSON.stringify({ type: 'event', name, data, seq: 1 });

  it('keeps the server\'s copy of a task it answered off the page, and passes every other frame', async () => {
    const { toPage, fromServer } = await driven('pw-task-store-sync');

    const refetch = frame('task:updated', {});
    const status = frame('session:status-changed', { sessionId: 'pw-store-sync-session' });
    fromServer(frame('task:updated', { task: { id: 'pw-task-store-sync', phase: 'NEED_ACTION' } }));
    fromServer(frame('task:updated', { task: { id: 'other-worker-task' } }));
    fromServer(refetch);
    fromServer(status);
    expect(toPage).toEqual([refetch, status]);
  });

  it('with pageSendsTaskFrames, passes the frames about the tasks it answered, the page\'s own among them', async () => {
    const { toPage, fromServer } = await driven('pw-task-threads-dense', { pageSendsTaskFrames: true });
    const own = frame('task:updated', { task: { id: 'pw-task-threads-dense', user_status: { state: 'working' } } });
    fromServer(own);
    fromServer(frame('task:updated', { task: { id: 'other-worker-task' } }));
    expect(toPage).toEqual([own]);
  });

  // 2026-12-13 (task 9bceb9f2): org-send-redraw-budget.spec.ts played the Main task's status
  // lines in the page, and a task:groups-changed from the fixture made the page read the list
  // again 2 s later; answered with the row as the spec first made it, the store took it as a
  // write of that row and drew the page's roots and the node's chat inside a counted step.
  it('with pageSendsTaskFrames, answers the list again with each row as the last frame about it carried', async () => {
    const { fromServer, ask } = await driven('pw-task-threads-dense', { pageSendsTaskFrames: true });
    const row = { id: 'pw-task-threads-dense', user_status: { state: 'working', now: 'Reading the notes' } };
    fromServer(frame('task:updated', { task: row }));
    fromServer(frame('task:updated', { task: { id: 'other-worker-task' } }));
    expect(await ask()).toEqual([row]);
    const done = { ...row, phase: 'COMPLETE' };
    fromServer(frame('task:completed', { task: done }));
    expect(await ask()).toEqual([done]);
    fromServer(frame('task:deleted', { id: 'pw-task-threads-dense', task: done }));
    expect(await ask()).toEqual([]);
  });

  it('without pageSendsTaskFrames, answers the list as the spec makes it', async () => {
    const { fromServer, ask } = await driven('pw-task-store-sync');
    fromServer(frame('task:updated', { task: { id: 'pw-task-store-sync', phase: 'NEED_ACTION' } }));
    expect(await ask()).toEqual([{ id: 'pw-task-store-sync' }]);
  });
});

/** answerTaskList on a stand-in page, its list asked for once (as the page does at boot); `ask` asks for it again. */
async function driven(id: string, opts?: { pageSendsTaskFrames?: boolean }): Promise<{ toPage: string[]; fromServer: (message: string) => void; ask: () => Promise<unknown> }> {
  let socket: ((ws: WebSocketRoute) => void) | undefined;
  let list: ((route: Route) => Promise<void>) | undefined;
  const ask = async (): Promise<unknown> => {
    let answer: unknown;
    await list!({
      request: () => ({ url: () => 'http://fixture.test/api/tasks?fields=list' }),
      fulfill: async (r: { json: { tasks: unknown } }) => { answer = r.json.tasks; },
      continue: async () => {},
    } as unknown as Route);
    return answer;
  };
  const page = {
    route: async (_url: unknown, handler: (route: Route) => Promise<void>) => { list = handler; await ask(); },
    routeWebSocket: async (_url: unknown, handler: (ws: WebSocketRoute) => void) => { socket = handler; },
  };
  await answerTaskList(page as unknown as Page, () => [{ id }], opts);
  const toPage: string[] = [];
  let fromServer: ((message: string) => void) | undefined;
  socket!({
    connectToServer: () => ({ send: () => {}, onMessage: (h: (message: string) => void) => { fromServer = h; } }),
    onMessage: () => {},
    send: (message: string) => { toPage.push(message); },
  } as unknown as WebSocketRoute);
  return { toPage, fromServer: fromServer!, ask };
}

/** A spec that answers the list and writes task frames inside the page: its frames reach the
 *  route as the server's (see answerTaskList), so every answerTaskList call of it says so, and
 *  a spec that says so writes such frames. The marks of a frame written in the page: a
 *  MessageEvent dispatched or handed to onmessage, in a file that names task:updated. */
const writesTaskFramesInPage = (src: string) =>
  src.includes("'task:updated'") && /new MessageEvent\(\s*'message'/.test(src);

describe('answerTaskList for a spec that writes its own task frames', () => {
  const files = readdirSync(DIR).filter((file) => file.endsWith('.spec.ts'))
    .map((file) => ({ file, src: readFileSync(join(DIR, file), 'utf8') }))
    .filter(({ src }) => /\banswerTaskList\(/.test(src));

  it('every call of such a spec passes pageSendsTaskFrames, and only such a spec passes it', () => {
    const wrong = files.flatMap(({ file, src }) => {
      const calls = src.match(/answerTaskList\([^\n]*/g) ?? [];
      const says = calls.filter((c) => c.includes('pageSendsTaskFrames: true')).length;
      if (writesTaskFramesInPage(src)) return says === calls.length ? [] : [`${file}: ${calls.length - says} call(s) without pageSendsTaskFrames`];
      return says === 0 ? [] : [`${file}: passes pageSendsTaskFrames but writes no task frame in the page`];
    });
    expect(wrong).toEqual([]);
  });

  it('finds the two redraw budget specs, and tells a frame written in the page from a server one', () => {
    expect(files.filter(({ src }) => writesTaskFramesInPage(src)).map(({ file }) => file).sort())
      .toEqual(['org-home-redraw-budget.spec.ts', 'org-send-redraw-budget.spec.ts']);
    expect(writesTaskFramesInPage("sock.onmessage!(new MessageEvent('message', { data })); sendEvent(page, 'task:updated', d)")).toBe(true);
    expect(writesTaskFramesInPage("await expect(page.getByText('task:updated')).toBeVisible()")).toBe(false);
  });
});
