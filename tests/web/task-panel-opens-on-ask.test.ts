/**
 * Guard: the Home task panel opens only when the person asks.
 *
 * 2026-12-14, the user: "when task is clciked, or compelte the side bar will always show the task
 * pannel, I don't wnat it, if I close the side bar it keep closed until I open it, or click the
 * thing like locate task right, other shouldn't auto open this". The class: any code path that
 * writes the panel's flag to shown on its own. Its members then: a task link (`openTaskHere`), the
 * next task after a completion and its Undo (both through the locate handler), a task saved from a
 * draft, a details popup for a task outside the list, a transfer's result, and an effect that wrote
 * the flag back to shown when the last column closed.
 *
 * The rule now (web/src/pages/home-panel-flags.ts TASK_PANEL_ASKS): MainPage writes the flag in two
 * places only, the toggle and `showTaskPanel(<ask>)`, and each ask is a control the person presses
 * to see something that lives in the panel. This test fails on a new writer, a new ask, a new
 * sender of the toggle event, and a locate flag outside `locateTaskOnHome`. The behaviour itself is
 * walked in tests/e2e/browser/task-panel-stays-closed.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { TASK_PANEL_ASKS, revealOpensDetail } from '../../web/src/pages/home-panel-flags';

const WEB_SRC = join(__dirname, '../../web/src');
const RULE = 'the task panel opens only when the person asks (home-panel-flags.ts TASK_PANEL_ASKS)';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}
const FILES = sourceFiles(WEB_SRC).map((p) => ({ rel: relative(WEB_SRC, p), text: readFileSync(p, 'utf8') }));
const page = FILES.find((f) => f.rel === 'pages/MainPage.tsx')!.text;

/** Each ask, with the one place that makes it. */
const ASK_SITES: Record<(typeof TASK_PANEL_ASKS)[number], string> = {
  locate: "handleLocateTaskById: a session's Locate button, a Find on Home",
  'project-settings': "onOpenProjectSettings: a project's settings pane is drawn in the panel",
  'panel-setting': 'the panels notice\'s "See your setting": the menu is in the panel',
};

/** Every sender of the panel's toggle event, with how often its file names it and the press that sends it. */
const TOGGLE_SENDERS: Record<string, { times: number; press: string }> = {
  'components/layout/Sidebar.tsx': { times: 1, press: "the rail's Task panel button" },
  'components/tasks/TodoPanel.tsx': { times: 1, press: "the panel toolbar's own Hide button, which says `visible: false`" },
  'components/tasks/TodoSearchBar.tsx': { times: 1, press: 'the task search key, pressed while the panel is hidden: the search box is in it' },
  'components/apps-page/BuiltinAppsGrid.tsx': { times: 1, press: "the Apps page's Task panel tile" },
  'keyboard/KeyboardCommandsHost.tsx': { times: 1, press: "the panel's own key (panel.tasks)" },
};

const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;
const uncommented = (text: string) => text.replace(/^\s*(\/\/|\*|\/\*\*).*$/gm, '');
/** `text` from `start` up to `end` (after `start`); fails when either marker is gone. */
function between(text: string, start: string, end: string): string {
  const from = text.indexOf(start);
  expect(from, `marker not found: ${start}`).toBeGreaterThanOrEqual(0);
  const to = text.indexOf(end, from);
  expect(to, `marker not found: ${end}`).toBeGreaterThan(from);
  return text.slice(from, to);
}

describe('the task panel opens only when the person asks', () => {
  it('MainPage writes the flag only in the toggle and in showTaskPanel', () => {
    // Every mention, so an alias or a setter handed to a child counts too: the state's own
    // declaration, the toggle and showTaskPanel.
    expect(count(page, /\bsetTodoVisible\b/g), `${RULE}: a new use of setTodoVisible is a new way for the panel to open by itself`).toBe(3);
    expect(page).toMatch(/const \[todoVisible, setTodoVisible\] = useState<boolean>\(/);
    // The toggle can turn the flag off by name (the Hide button) and can never be told `true`.
    expect(page).toMatch(/setTodoVisible\(prev => !hide && !prev\);/);
    expect(between(page, 'const showTaskPanel = ', '\n  }, [')).toContain('setTodoVisible(true)');
  });

  it('every showTaskPanel call names a listed ask, once each', () => {
    const asks = [...page.matchAll(/\bshowTaskPanel\(([^)]*)\)/g)].map((m) => m[1].trim().replace(/^'|'$/g, '')).sort();
    expect(asks, `${RULE}: a new ask is listed in TASK_PANEL_ASKS and in ASK_SITES here, with the control the person presses`)
      .toEqual([...TASK_PANEL_ASKS].sort());
    expect(Object.keys(ASK_SITES).sort()).toEqual([...TASK_PANEL_ASKS].sort());
    // No alias and no hand-off: its declaration, the three calls and two dependency lists.
    expect(count(uncommented(page), /\bshowTaskPanel\b/g), `${RULE}: showTaskPanel is called where the person pressed, never passed on`).toBe(6);
  });

  it('the locate that opens the panel is reached only from a Locate', () => {
    // Its declaration, the `locate` road of revealOnHome with its dependency list, and the
    // Locate button of the Ask Walnut slot and of every column (`onLocateTask`).
    expect(count(uncommented(page), /\bhandleLocateTaskById\b/g), `${RULE}: a new use of handleLocateTaskById opens a hidden panel; what the page does on its own calls followTaskInList`).toBe(5);
    expect(count(page, /onLocateTask=\{handleLocateTaskById\}/g)).toBe(2);
    expect(page).toMatch(/if \(locate\) handleLocateTaskById\(task\.id\); else followTaskInList\(task\.id\);/);
  });

  it('what the page does on its own follows the list, never locates', () => {
    // The advance after a completion and every Undo select through this ref.
    expect(page).toMatch(/locateTaskRef\.current = followTaskInList;/);
    expect(count(page, /locateTaskRef\.current = /g)).toBe(1);
    const opens = /showTaskPanel|setTodoVisible|handleLocateTaskById/;
    expect(between(page, 'const followTaskInList = ', '\n  }, ['), `${RULE}: followTaskInList never opens the panel`).not.toMatch(opens);
    // A task made from a draft and a dock card: the selection only, in a hidden panel.
    expect(between(page, 'const handleQuickTaskCreate = ', '\n  }, [')).not.toMatch(opens);
    expect(between(page, 'const handleDockTask = ', '\n    };')).not.toMatch(opens);
  });

  it('only locateTaskOnHome sends a locate that opens the panel', () => {
    // The event itself is spoken only in open-session.ts and MainPage (task-ref-click-guard.test.ts),
    // so its `locate` can only be set here: once, inside locateTaskOnHome.
    const util = FILES.find((f) => f.rel === 'utils/open-session.ts')!.text;
    // (`main:locate-task`, the event's own name, is not the property.)
    expect(count(uncommented(util), /(?<![:\w-])locate(?![\w-])/g), `${RULE}: a task open that is not a Locate goes through openTaskHere`).toBe(1);
    expect(between(util, 'export function locateTaskOnHome(', 'export interface OpenTaskOptions')).toMatch(/\{ taskId, locate: true,/);
  });

  it('the toggle event is sent only by the presses listed, as often as listed', () => {
    const senders = Object.fromEntries(FILES
      .filter((f) => f.rel !== 'pages/MainPage.tsx' && uncommented(f.text).includes('sidebar:toggle-todo'))
      .map((f) => [f.rel, count(uncommented(f.text), /sidebar:toggle-todo/g)]));
    const listed = Object.fromEntries(Object.entries(TOGGLE_SENDERS).map(([rel, s]) => [rel, s.times]));
    expect(senders, `${RULE}: a new sender of sidebar:toggle-todo is listed in TOGGLE_SENDERS with the press that sends it`).toEqual(listed);
    // The one sender that is not a plain toggle says "hide", never "show".
    const all = FILES.map((f) => f.text).join('\n');
    expect(count(all, /sidebar:toggle-todo['"], \{ detail: \{ visible: false \} \}/g)).toBe(1);
    expect(count(all, /sidebar:toggle-todo['"], \{/g)).toBe(1);
  });

  it('the stored flag is named only by the page that owns it and the rail that mirrors it', () => {
    const named = FILES.filter((f) => f.text.includes('open-walnut-home-todo-visible')).map((f) => f.rel).sort();
    expect(named, `${RULE}: nothing else reads or writes the flag`).toEqual(['components/layout/Sidebar.tsx', 'pages/MainPage.tsx']);
  });
});

describe('revealOpensDetail', () => {
  const base = { openDetail: false, hasSession: false, done: false, rowOnScreen: true };
  it('a task with a session opens that session, no popup, whatever the panel shows', () => {
    expect(revealOpensDetail({ ...base, hasSession: true })).toBe(false);
    expect(revealOpensDetail({ ...base, hasSession: true, rowOnScreen: false })).toBe(false);
    expect(revealOpensDetail({ ...base, hasSession: true, done: true })).toBe(false);
  });
  it('a task with no session is selected when its row is on screen', () => {
    expect(revealOpensDetail(base)).toBe(false);
  });
  it('with no session and no row to show (a hidden panel, a finished task) the popup opens', () => {
    expect(revealOpensDetail({ ...base, rowOnScreen: false })).toBe(true);
    expect(revealOpensDetail({ ...base, done: true })).toBe(true);
  });
  it('a Details asked for by name always opens', () => {
    expect(revealOpensDetail({ ...base, openDetail: true, hasSession: true })).toBe(true);
  });
});
