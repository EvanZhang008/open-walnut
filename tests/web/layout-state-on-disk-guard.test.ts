/**
 * Guard: what Home and Org show must survive a restart, so none of it may live only in
 * sessionStorage; and a passing overlay must never come back on its own after one.
 *
 * Until 2026-10-31 a restart of the Mac app lost this view state, because it was not kept
 * on disk. The Mac app's web view drops sessionStorage on every relaunch
 * and page-process recycle; Home's columns (with their locks), the focused task and the chat
 * slot's ask lived there. They are layout record fields now (web/src/utils/layout-record.ts),
 * mirrored to the server's ui-prefs.json.
 *
 * The class: a piece of view state kept in sessionStorage, or in a localStorage key the mirror
 * never sends to disk. This test enumerates every member from the source:
 *  1. every web/src file that touches sessionStorage is listed below with why its use is
 *     per-tab by design, and every key read or written there directly is a listed key;
 *  2. every localStorage key named in a Home or Org file is mirrored (syncable) or listed as
 *     deliberately device-local (it still survives a restart on that device).
 *  3. every passing overlay starts closed on a load (its open state is a literal `false`, read
 *     from no storage and no URL), and every path that brings the focused task back after a
 *     load focuses it without its full-screen detail (until 2026-10-31 a restart opened a
 *     task in full screen).
 * A new file or key fails here until someone decides where it belongs. Home or Org layout that
 * must survive a restart belongs in LAYOUT_FIELDS.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { syncable } from '../../web/src/utils/ui-prefs-sync';

const ROOT = join(__dirname, '../..');
const WEB_SRC = join(ROOT, 'web/src');

/** Files that touch sessionStorage, and why that is per tab by design. */
const SESSION_FILES: Record<string, string> = {
  'focus-spaces/space-keys.ts': 'drops what a deleted focus space kept in this tab; it keeps nothing itself',
  'plugins/host-api.ts': 'walnut.focus.storage("session"): a plugin\'s own per-tab state, kept apart per focus space',
  'components/routines/RoutinesView.tsx': 'which Routines row this tab has open, kept across a reload like a scroll position, never across devices',
  'api/test-run.ts': 'the ?walnut-test-run= marker is for the tab that was opened with it',
  'api/browser-pair.ts': 'a sign-in code this tab is trading (kept across one reload mid sign-in), and the one-boot "Opening Walnut..." line after it',
  'api/vault.ts': 'the Passwords unlock of this tab: a secret that must end with the tab, never be kept on disk',
  'components/common/AppErrorBoundary.tsx': 'a debug switch that crashes this tab once',
  'components/common/UnpairedNotice.tsx': 'a sign-out notice for this tab only',
  'components/common/preview-page-storage.ts': "what a page in the Files preview keeps for its tab (its sessionStorage, session cookies), ended with this window as a browser ends a tab's; what it keeps for the site goes to disk",
  'components/common/server-update-pill.ts': 'the Walnut version this tab last saw, so a restart into a new one is announced once per tab',
  'components/org/OneCardView.tsx': 'the threads he wrote on in the Card view of this tab, so words he left on one that is in the line no more are named there after a reload; the words themselves are drafts on disk',
  'components/org/card-opens.ts': 'the reply and the answers he has not seen that he had open in a Threads card, there again after a reload of this tab; a new tab starts with the cards folded',
  'components/org/thread-place-store.ts': 'the card each Threads list was read at last, kept for this tab across a reload like a scroll position; a new tab starts at the top',
  'components/sessions/reading-place.ts': 'where this tab was in each chat as it was left, so a reload of the tab goes back to its own line when another window reads the same chat elsewhere; the place every window shares is in localStorage and survives a restart',
  'components/settings/sections/cloud/OwnDeviceSignOut.tsx': 'sets the sign-out notice flag',
  'components/settings/SettingsSection.tsx': 'the settings hash target of this visit',
  'components/settings/sections/ssh-draft-store.ts': 'a new SSH host typed and not saved yet, kept for this tab so leaving Remote Hosts loses nothing; Save or Cancel clears it',
  'components/settings/sections/join-link-store.ts': 'the id and end of a join link this tab made, so Remote Hosts can still call it back after leaving the pane; the link itself is the server\'s',
  'components/board/kanban/useKanbanLayout.ts': 'done rails opened for this visit (spec 3.2)',
  'components/drawing/drawing-store.ts': "the id a tab keys its unsaved drawing edits by (the edits themselves are in localStorage); a relaunch that drops it gets a new id, and the new tab takes over the drafts of tabs whose heartbeat stopped, never a live tab's",
  'components/notes/unsaved-copies.ts': 'the id of the page this tab had before a reload, so the page that comes back takes the unsaved words of that one at once, and never those of a live tab; the words themselves are in IndexedDB',
  'hooks/useNoteGone.ts': 'the text of a note deleted under the person, kept for this tab across a reload until they save it as a new note or close it; never synced, so another device never shows words it did not type',
  'hooks/usePhoneRestore.ts': 'the scroll anchor of one reload; the strip itself is phoneColumns',
  'pages/MainPage.tsx': 'the todo list scroll offset, and the legacy single-session key it migrates',
  'popout/PopoutAppView.tsx': "where an app's own window is inside the app, kept across that window's reload; a new window opens at the app's start",
  'utils/code-block-actions.ts': "a code block's Wrap and Show all choices in this tab; a new tab starts from the defaults",
  'utils/browser-logger.ts': 'a per-tab id for log lines',
  'utils/crash-recovery.ts': 'the crash log must reset with the tab; it clears the layout record too',
  'utils/crash-report.ts': 'reads storage to report a crash',
  'utils/demo-generation.ts': 'a confirmed Demo resets this tab storage when its isolated data generation changes',
  'utils/layout-record.ts': 'adopts the pre-record sessionStorage keys once',
  'components/drawing/drawing-store.ts': "the id of this tab, so two open tabs never write over each other's unsaved drawing; the drafts themselves are in localStorage",
  'utils/scroll-debug.ts': 'a debug timer',
  'utils/stale-assets.ts': 'reload bookkeeping of one tab',
  'utils/window-report.ts': 'reads whether a load this tab made by itself failed its check, to say so to the server',
  'utils/self-move-back.ts': 'reads the row Home and the Org list stood at from the note of a load this tab made by itself',
  'utils/window-own.ts': 'what this window showed of the shared layout, for the one page that comes after a load it makes by itself; a restart reads the record as before',
  'boot-guard-inline.ts': "the reloads of this tab's start that lost a file, counted so a lossy link gets the Try again screen instead of a loop",
  'components/quickbar/useQuickReceipts.ts': 'the quick bar receipts of this tab that could still lose words (waiting, failed, held, sending), kept across a reload of this tab only; a relaunch counts them as unsaved work first (utils/unsaved-work.ts)',
  'utils/thread-stack-persist.ts': 'the question stack inside one panel, per tab by spec C69; the panel is in the layout record',
  'utils/ui-prefs-sync.ts': 'the one-boot skip flag crash recovery sets',
  'undo/TaskUndoContext.tsx': 'the Undos on screen when this tab reloads, for the seconds they had left (undo/undo-persist.ts); a relaunch rightly ends them',
};

/** sessionStorage keys read or written directly by name. */
const SESSION_KEYS: Record<string, string> = {
  'walnut:one-card-wrote': 'the threads he wrote on in the Card view of this tab (components/org/OneCardView.tsx)',
  'walnut-test-run': 'test-run marker',
  'walnut:reading-place.window.v1': 'where this tab was in each chat as it was left (components/sessions/reading-place.ts)',
  'walnut:quick-receipts': 'the quick bar receipts of this tab that could still lose words (components/quickbar/useQuickReceipts.ts)',
  'walnut-drawing-tab': 'the id of this tab for its unsaved drawing drafts (components/drawing/drawing-store.ts)',
  'walnut-unsaved-notes': 'the id of the page this tab had before a reload, for its copies of unsaved words (components/notes/unsaved-copies.ts)',
  'walnut.vault.session': 'the Passwords unlock of this tab (a secret, never on disk)',
  'open-walnut-debug-crash-once': 'debug crash switch',
  'walnut.signedOut': 'sign-out notice',
  'walnut.pendingPairCode': 'a sign-in code this tab is trading, for at most ten minutes',
  'walnut.openingAfterSignIn': 'one boot splash line after a sign-in',
  'walnut.phoneRestore': 'one reload anchor',
  'walnut-home-todo-scroll': 'todo list scroll of this tab',
  'walnut.selfMove.note': 'what was on screen as this tab loaded a newer build by itself, until it is checked (utils/self-move.ts)',
  'open-walnut-home-session-panel': 'legacy single-session key, migrated and removed',
  'walnut-log-tab': 'per-tab log id',
  'walnut-drawing-tab': 'per-tab id of unsaved drawing edits; drafts of a gone tab are adopted, so a relaunch loses none',
  'open-walnut-crash-log': 'crash log',
  'open_walnut_scroll_debug_t0': 'debug timer',
  'open-walnut-skip-prefs-merge': 'one-boot skip flag',
  'walnut.bootReloads': "the reloads of this tab's start that lost a file (boot-guard-inline.ts)",
  'walnut.bootAskedAll': "when this tab's start asked for every code file again, once for one failure (boot-guard-inline.ts)",
};

/** Files that draw Home or Org. */
const HOME_ORG = (rel: string): boolean =>
  rel === 'pages/MainPage.tsx' || rel === 'pages/OrgPage.tsx' || rel === 'components/chat/AskWalnutSlot.tsx'
  || /^pages\/home-[^/]+\.ts$/.test(rel) || rel.startsWith('components/org/');

/** localStorage keys in Home/Org files that are deliberately this device's own (they survive a restart here). */
const DEVICE_LOCAL_KEYS: Record<string, string> = {
  'walnut.org.place': "the Org page's place; a phone's place is not the Mac's (org-place.ts)",
  'walnut.org.minimized-marks': "the bar's minimized marks for what this device's Org page shows (orgTaskbarMarks.ts): another device's page never turns them into chips",
  'walnut.org.briefFolded': 'the Brief folded, per device',
  'walnut.org.briefSeen': 'when this device last read each Brief',
  'walnut.home.askSlotHasContent': "whether this device's Quick question slot last had content, so a reload draws the columns' split it had (home-panel-flags.ts)",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

const files = walk(WEB_SRC).map((p) => ({ rel: relative(WEB_SRC, p), src: readFileSync(p, 'utf8') }));
const allSrc = files.map((f) => f.src).join('\n');

/** Code only: drop line and block comments (rough, enough for identifiers). */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

/** The value of a call's first argument: a literal, or a const named in this file or exported anywhere. */
function resolveKey(arg: string, src: string): string | null {
  const lit = /^['"`]([^'"`$]+)['"`]$/.exec(arg.trim());
  if (lit) return lit[1];
  const id = arg.trim();
  if (!/^[A-Z][A-Z0-9_]*$/.test(id)) return null; // a parameter or an expression: not a fixed key
  const re = new RegExp(`const ${id}\\b[^=]*=\\s*['"\`]([^'"\`$]+)['"\`]`);
  return re.exec(src)?.[1] ?? re.exec(allSrc)?.[1] ?? `<unresolved ${id}>`;
}

function directKeys(src: string, store: 'sessionStorage' | 'localStorage'): string[] {
  const re = new RegExp(`\\b${store}\\??\\.(?:get|set|remove)Item\\(\\s*([^,)]+)`, 'g');
  const keys: string[] = [];
  for (const m of code(src).matchAll(re)) {
    const key = resolveKey(m[1], src);
    if (key !== null) keys.push(key);
  }
  return keys;
}

describe('Home and Org state is kept on disk, not only in sessionStorage', () => {
  it('every file that touches sessionStorage is listed with its reason', () => {
    const using = files.filter((f) => /\bsessionStorage\b/.test(code(f.src))).map((f) => f.rel).sort();
    const unlisted = using.filter((rel) => !(rel in SESSION_FILES));
    expect(unlisted, 'new sessionStorage use: Home/Org state that must survive a restart goes in LAYOUT_FIELDS (utils/layout-record.ts); per-tab state is listed here with why').toEqual([]);
    const stale = Object.keys(SESSION_FILES).filter((rel) => !using.includes(rel));
    expect(stale, 'listed files that no longer touch sessionStorage: remove them').toEqual([]);
  });

  it('every sessionStorage key used by name is a listed per-tab key', () => {
    const bad: string[] = [];
    for (const f of files) {
      for (const key of directKeys(f.src, 'sessionStorage')) if (!(key in SESSION_KEYS)) bad.push(`${f.rel}: ${key}`);
    }
    expect(bad).toEqual([]);
  });

  it('none of the keys the layout record replaced is written to sessionStorage again', () => {
    const retired = ['open-walnut-home-session-columns', 'open-walnut-home-focused-task', 'open-walnut-home-suppress-detail', 'walnut:ask-slot:selected', 'walnut:ask-slot:agent'];
    for (const key of retired) expect(SESSION_KEYS[key], key).toBeUndefined();
  });

  it('every localStorage key a Home or Org file names goes to disk, or is listed as device-local', () => {
    const bad: string[] = [];
    let seen = 0;
    for (const f of files.filter((x) => HOME_ORG(x.rel))) {
      for (const key of directKeys(f.src, 'localStorage')) {
        seen++;
        if (!syncable(key) && !(key in DEVICE_LOCAL_KEYS)) bad.push(`${f.rel}: ${key}`);
      }
    }
    expect(seen, 'the scan found no keys: the matcher broke').toBeGreaterThan(5);
    expect(bad).toEqual([]);
  });

  it('the scan sees the files it guards', () => {
    expect(files.some((f) => f.rel === 'pages/MainPage.tsx')).toBe(true);
    expect(files.filter((f) => HOME_ORG(f.rel)).length).toBeGreaterThan(5);
  });
});

/** Overlays that must start closed on every load: file, and the state that opens it. */
const NEVER_RESTORED: ReadonlyArray<{ file: string; state: string; closed: string; what: string; module?: true }> = [
  // The detail shows while a task is focused and not suppressed: the focus starts empty, and
  // a load brings it back only through restoreFocus (checked below), which suppresses it.
  { file: 'pages/MainPage.tsx', state: 'selectedTask', closed: 'null', what: 'the full-screen task detail' },
  { file: 'pages/MainPage.tsx', state: 'sessionSearchOpen', closed: 'false', what: 'the session finder' },
  // Full screen is one module-level state for the tab (fullscreen-owner.ts), not a useState. The
  // PLACE that is full screen is kept on disk on purpose (until 2026-11-02 the full-screen state
  // kept getting lost; it must be remembered), so a session panel the user left full
  // screen is full screen again after a restart; no sheet holds it at load until one shows that place.
  { file: 'hooks/fullscreen-owner.ts', state: 'holder', closed: 'null', what: 'the sheet holding full screen', module: true },
  { file: 'components/chat/AskWalnutSlot.tsx', state: 'drawerOpen', closed: 'false', what: "the chat slot's drawer" },
];

describe('a passing overlay never comes back on its own after a load', () => {
  const src = (rel: string): string => files.find((f) => f.rel === rel)?.src ?? '';

  it('each starts from a literal, never from storage or the URL', () => {
    for (const o of NEVER_RESTORED) {
      const decl = o.module
        ? new RegExp(`^let ${o.state}(?:: [^=]+)? = ([^;]+);`, 'm').exec(src(o.file))
        : new RegExp(`const \\[${o.state}, set\\w+\\] = useState(?:<[^>]+>)?\\(([^)]*)\\)`).exec(src(o.file));
      expect(decl, `${o.file}: ${o.state} (${o.what}) not found`).not.toBeNull();
      expect(decl![1].trim(), `${o.what} must start closed`).toBe(o.closed);
    }
  });

  it('every path that brings the focused task back after a load uses restoreFocus (focus, no detail)', () => {
    const main = code(src('pages/MainPage.tsx'));
    // The URL's pending state (a load, Back/Forward).
    const pending = main.slice(main.indexOf('if (urlSync.pending)'), main.indexOf('urlSync.clearPending();'));
    expect(pending.length, 'the URL restore block moved: update this guard').toBeGreaterThan(50);
    // The address the page loaded at goes through restoreFocus; only Back/Forward may reopen the detail.
    expect(pending).toMatch(/if \(p\.fromLoad\) restoreFocus\(/);
    expect(pending).not.toMatch(/handleFocusTask\(|setSuppressDetail\(false\)/);
    // The saved layout's focused task, wherever it is read.
    const reads = [...main.matchAll(/readString\('homeFocusedTask'\)/g)].map((m) => m.index!);
    expect(reads.length).toBeGreaterThanOrEqual(2);
    for (const at of reads) {
      const after = main.slice(at, at + 400);
      const next = /(restoreFocus|setFocusedTask|handleFocusTask)\(/.exec(after);
      expect(next?.[1], 'a saved focus must come back through restoreFocus').toBe('restoreFocus');
    }
    // restoreFocus itself keeps the detail closed.
    const body = main.slice(main.indexOf('const restoreFocus'), main.indexOf('const restoreFocus') + 200);
    expect(body).toContain('setSuppressDetail(true)');
  });
});
