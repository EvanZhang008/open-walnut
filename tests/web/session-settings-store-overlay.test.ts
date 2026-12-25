/**
 * One browser, one session-settings truth — the store half.
 *
 * Regression guarded: the session composer's mode pill wrote
 * `setSession({ ...session, mode })` into its OWN state, which was dead code
 * (resolveSessionRecordStatus overwrites `mode` from this store on every read),
 * so the pill sat still until the PATCH round-trip — which also reaches the live
 * CLI — came back. Meanwhile the chat lane composer flipped instantly from its
 * private copy and the task detail rows never learned at all.
 *
 * The overlay's LIFETIME rules are what make it safe, and they are what this
 * file pins:
 *  - a newer ACCEPTED snapshot is the server's own answer and retires `mode`;
 *  - an equal or older snapshot must NOT clobber a pending pick;
 *  - a failed write reverts to the stored value on every surface at once;
 *  - settings no snapshot carries (model / effort / output_mode / ACP model)
 *    retire when a fetched record CONFIRMS them, and a stale record cannot.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  applySessionSettings,
  clearSessionSettings,
  resolveSessionRecordStatus,
  sessionStatusStore,
} from '../../web/src/stores/session-status-store';

const SID = '00000000-0000-4000-8000-0000000000aa';

const snapshot = (mode: string, rev: number, extra: Record<string, unknown> = {}) => ({
  sessionId: SID,
  taskId: 'task-1',
  process_status: 'running',
  activity: null,
  mode,
  planCompleted: false,
  archived: false,
  errorMessage: null,
  provider: 'cli',
  engine: 'claude',
  statusRevision: rev,
  statusUpdatedAt: '2026-09-03T00:00:00.000Z',
  ...extra,
});

const record = (overrides: Record<string, unknown> = {}) => ({
  claudeSessionId: SID,
  taskId: 'task-1',
  project: '',
  process_status: 'running',
  mode: 'bypass',
  startedAt: 'x',
  lastActiveAt: 'x',
  messageCount: 0,
  ...overrides,
}) as never;

const resolvedMode = () => resolveSessionRecordStatus(record()).mode;

beforeEach(() => {
  sessionStatusStore.clearForTesting();
});

describe('pending mode overlay', () => {
  it('shows a pending mode on every reader before the server has answered', () => {
    sessionStatusStore.applyVersioned(snapshot('bypass', 4), 'ws');
    expect(sessionStatusStore.getStatus(SID)?.mode).toBe('bypass');

    applySessionSettings(SID, { mode: 'plan' });

    // The status readers (session pill, detail rows) and the record resolver
    // (session panel, lane composer) must agree in the same frame.
    expect(sessionStatusStore.getStatus(SID)?.mode).toBe('plan');
    expect(resolvedMode()).toBe('plan');
  });

  it('keeps the snapshot object identity stable while nothing changes', () => {
    sessionStatusStore.applyVersioned(snapshot('bypass', 4), 'ws');
    applySessionSettings(SID, { mode: 'plan' });
    // useSyncExternalStore re-renders forever on a fresh object per read.
    expect(sessionStatusStore.getStatus(SID)).toBe(sessionStatusStore.getStatus(SID));
  });

  it('retires on the first accepted snapshot newer than the mark', () => {
    sessionStatusStore.applyVersioned(snapshot('bypass', 4), 'ws');
    applySessionSettings(SID, { mode: 'plan' });

    expect(sessionStatusStore.applyVersioned(snapshot('plan', 5), 'rest:session')).toBe('accepted');
    expect(sessionStatusStore.getSettings(SID)).toBeNull();
    expect(resolvedMode()).toBe('plan');
  });

  it('lets a newer snapshot that DISAGREES win — the server is the authority', () => {
    sessionStatusStore.applyVersioned(snapshot('bypass', 4), 'ws');
    applySessionSettings(SID, { mode: 'plan' });

    // Out-of-band change (another surface, the CLI's own switch).
    sessionStatusStore.applyVersioned(snapshot('auto', 5), 'ws');
    expect(resolvedMode()).toBe('auto');
  });

  it('survives an EQUAL-revision snapshot (the pill must not snap back)', () => {
    sessionStatusStore.applyVersioned(snapshot('bypass', 4), 'ws');
    applySessionSettings(SID, { mode: 'plan' });

    // A duplicate re-seed (task-list poll, status hydration) is not an answer.
    expect(sessionStatusStore.applyVersioned(snapshot('bypass', 4), 'rest:task-list'))
      .toBe('duplicate');
    expect(resolvedMode()).toBe('plan');
  });

  it('survives an OLDER snapshot', () => {
    sessionStatusStore.applyVersioned(snapshot('bypass', 7), 'ws');
    applySessionSettings(SID, { mode: 'plan' });

    expect(sessionStatusStore.applyVersioned(snapshot('bypass', 6), 'rest:session-list'))
      .toBe('rejected-stale');
    expect(resolvedMode()).toBe('plan');
  });

  it('survives a legacy (unversioned) re-seed', () => {
    sessionStatusStore.applyLegacy(SID, { mode: 'bypass', process_status: 'idle' }, 'rest:task');
    applySessionSettings(SID, { mode: 'plan' });

    sessionStatusStore.applyLegacy(SID, { mode: 'bypass' }, 'rest:task-list');
    expect(resolvedMode()).toBe('plan');
  });

  it('retires a mark made before any versioned snapshot existed', () => {
    sessionStatusStore.applyLegacy(SID, { mode: 'bypass', process_status: 'idle' }, 'rest:task');
    applySessionSettings(SID, { mode: 'plan' });

    expect(sessionStatusStore.applyVersioned(snapshot('plan', 1), 'rest:session')).toBe('accepted');
    expect(sessionStatusStore.getSettings(SID)).toBeNull();
  });

  it('reverts to the stored mode when the write failed', () => {
    sessionStatusStore.applyVersioned(snapshot('bypass', 4), 'ws');
    applySessionSettings(SID, { mode: 'plan' });

    clearSessionSettings(SID, ['mode']);
    expect(sessionStatusStore.getStatus(SID)?.mode).toBe('bypass');
    expect(resolvedMode()).toBe('bypass');
  });

  it('notifies subscribers on apply and on revert', () => {
    let notifications = 0;
    const unsubscribe = sessionStatusStore.subscribe(() => { notifications++; });
    try {
      sessionStatusStore.applyVersioned(snapshot('bypass', 4), 'ws');
      const afterSnapshot = notifications;
      applySessionSettings(SID, { mode: 'plan' });
      expect(notifications).toBe(afterSnapshot + 1);
      clearSessionSettings(SID, ['mode']);
      expect(notifications).toBe(afterSnapshot + 2);
      // A no-op write must not emit — an emit per render is a render loop.
      applySessionSettings(SID, { mode: 'bypass' });
      applySessionSettings(SID, { mode: 'bypass' });
      expect(notifications).toBe(afterSnapshot + 3);
    } finally {
      unsubscribe();
    }
  });
});

describe('settings no status snapshot carries', () => {
  it('overlays model / effort / output_mode / ACP model onto a fetched record', () => {
    applySessionSettings(SID, {
      model: 'opus-1m',
      effort: 'max',
      output_mode: 'rich',
      acpModel: 'gpt-5.6',
    });
    const resolved = resolveSessionRecordStatus(record({
      model: 'sonnet', effort: 'high', output_mode: 'markdown', acpModel: 'gpt-5.1',
    }));
    expect(resolved.model).toBe('opus-1m');
    expect(resolved.effort).toBe('max');
    expect(resolved.output_mode).toBe('rich');
    expect(resolved.acpModel).toBe('gpt-5.6');
  });

  it('treats an explicitly undefined value as "clear this field"', () => {
    // The advertised name describes the OLD model, so switching the id must drop
    // it — key PRESENCE decides, not truthiness.
    applySessionSettings(SID, { acpModel: 'gpt-5.6', acpModelName: undefined });
    const resolved = resolveSessionRecordStatus(record({
      acpModel: 'gpt-5.1', acpModelName: 'OpenAI GPT-5.1',
    }));
    expect(resolved.acpModel).toBe('gpt-5.6');
    expect(resolved.acpModelName).toBeUndefined();
  });

  it('retires a value a fetched record confirms', () => {
    applySessionSettings(SID, { model: 'opus-1m' });
    sessionStatusStore.seedSessionRecord(record({ model: 'opus-1m', statusRevision: 2, statusUpdatedAt: '2026-09-03T00:01:00.000Z' }));
    expect(sessionStatusStore.getSettings(SID)).toBeNull();
  });

  it('is NOT retired by a stale record that predates the write', () => {
    applySessionSettings(SID, { model: 'opus-1m' });
    sessionStatusStore.seedSessionRecord(record({ model: 'sonnet', statusRevision: 2, statusUpdatedAt: '2026-09-03T00:01:00.000Z' }));
    expect(sessionStatusStore.getSettings(SID)?.model).toBe('opus-1m');
    expect(resolveSessionRecordStatus(record({ model: 'sonnet' })).model).toBe('opus-1m');
  });

  it('drops only the confirmed keys', () => {
    applySessionSettings(SID, { model: 'opus-1m', effort: 'max' });
    sessionStatusStore.seedSessionRecord(record({ model: 'opus-1m', effort: 'high', statusRevision: 2, statusUpdatedAt: '2026-09-03T00:01:00.000Z' }));
    expect(sessionStatusStore.getSettings(SID)).toEqual({ effort: 'max' });
  });

  it('leaves a record untouched when the store knows nothing', () => {
    const base = record({ model: 'sonnet' });
    expect(resolveSessionRecordStatus(base)).toBe(base);
  });
});

/**
 * 2026-12-25: the side chat drawer's mode pill kept the pick in a ledger of its own, which nothing
 * retired. A pick the thread's CLI did not take was put back on the server and the pill went on
 * showing it, for a thread that ran in another mode. Every surface that changes a session's mode
 * shows the pick through this store (its pending mode gives way to the server's next word) and reads
 * it back from the store.
 */
describe('every surface that changes a session\'s mode goes through the store (ratchet)', () => {
  const WEB = path.resolve(__dirname, '../../web/src');
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out);
      else if (/\.tsx?$/.test(e.name)) out.push(p);
    }
    return out;
  };
  // A call, never the function's own declaration (its parameter type names `mode` too).
  const CHANGES_MODE = /(?<!function )\bupdateSession\([^)]*\{[^}]*\bmode\b/;
  const changers = walk(WEB).filter((f) => CHANGES_MODE.test(fs.readFileSync(f, 'utf8')));

  it('finds the surfaces (the detector itself)', () => {
    const names = changers.map((f) => path.relative(WEB, f).split(path.sep).join('/')).sort();
    // One changer, called by every surface with a mode pill (the last test here): a change the
    // server refused is taken back and said the same way on each.
    expect(names).toEqual(['components/sessions/session-mode-change.ts']);
    expect(CHANGES_MODE.test("updateSession(sid, { mode: next }).catch(() => {})")).toBe(true);
    expect(CHANGES_MODE.test("updateSession(sid, { title })")).toBe(false);
  });

  for (const f of changers) {
    it(`${path.relative(WEB, f)}: the pick is shown through the store and taken back there when the write fails`, () => {
      const src = fs.readFileSync(f, 'utf8');
      expect(src).toMatch(/\bapplySessionSettings\(\w+, \{ mode: \w+ \}\)/);
      expect(src).toMatch(/\bclearSessionSettings\(\w+, \['mode'\]\)/);
      // No private copy of the pick: `patchThreadRecord({ mode })`, `setSession({ ...s, mode })`.
      expect(src).not.toMatch(/\bpatchThreadRecord\(\{\s*mode\b/);
      expect(src).not.toMatch(/\bsetSession\(\s*\{[^}]*\bmode:/);
    });
  }

  // 2026-12-25: a change the server refused was only logged by each surface, and its pill went back
  // without a word (tests/web/session-mode-change.test.ts is the behaviour).
  it('each surface with a mode pill changes the mode through the one changer, which says a refused change', () => {
    for (const name of ['SessionPanel.tsx', 'SideQuestionDrawer.tsx']) {
      const src = fs.readFileSync(path.join(WEB, 'components/sessions', name), 'utf8');
      expect(src, name).toMatch(/\bchangeSessionMode\(\w+, \w+, notify, '[\w-]+'\)/);
    }
    const changer = fs.readFileSync(path.join(WEB, 'components/sessions/session-mode-change.ts'), 'utf8');
    expect(changer).toMatch(/\bnotify\(\{[^}]*toastReason: 'failure'[^}]*body: message/);
  });

  it('the drawer\'s pill reads the thread\'s live mode, before its own copy of the record', () => {
    const src = fs.readFileSync(path.join(WEB, 'components/sessions/SideQuestionDrawer.tsx'), 'utf8');
    expect(src).toMatch(/const threadMode = activeThreadStatus\?\.mode \?\? threadSettings\?\.mode \?\? threadRecord\?\.mode/);
  });
});
