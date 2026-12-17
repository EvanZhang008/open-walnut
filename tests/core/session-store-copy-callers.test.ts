/**
 * listSessions() copies every row of the session store (8.2k on the Mac). On 2026-12-09 its callers
 * made about 200k copies in the 31 minutes after a restart (the sessionCopiesBy note), most of them
 * for a reconnect's or the side-thread sweep's handful of rows. A reader that wants a few rows takes
 * them with listSessionsWhere, which copies only what it keeps.
 *
 * The ratchet below fails when a new listSessions() call appears in src/: take the rows with
 * listSessionsWhere (or a filtered helper) instead, or lower nothing and say why here.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-session-copy-callers'));

import {
  createSessionRecord, listSessions, listSessionsWhere, updateSessionRecord,
  _resetSessionTrackerForTesting, _sessionStoreStatsForTesting,
} from '../../src/core/session-tracker.js';
import { closeDb } from '../../src/core/session-db.js';
import { WALNUT_HOME } from '../../src/constants.js';

const SRC = path.join(__dirname, '../../src');

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...tsFiles(p));
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

beforeEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
});
afterEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => undefined);
});

describe('listSessionsWhere', () => {
  it('copies only the rows it keeps, each a copy of its own', async () => {
    for (let i = 0; i < 6; i++) await createSessionRecord(`c-${i}`, `task-${i}`, 'proj', '/tmp', { title: `t${i}` });
    await updateSessionRecord('c-2', { archived: true });
    await listSessions();
    const before = _sessionStoreStatsForTesting().clonedRows;
    const kept = await listSessionsWhere((s) => !s.archived && s.title !== 't0');
    expect(kept.map((s) => s.claudeSessionId).sort()).toEqual(['c-1', 'c-3', 'c-4', 'c-5']);
    expect(_sessionStoreStatsForTesting().clonedRows - before).toBe(4);
    kept[0].title = 'edited';
    expect((await listSessions()).find((s) => s.claudeSessionId === kept[0].claudeSessionId)?.title).not.toBe('edited');
  });
});

/**
 * Every place in src that still copies the whole session store, with how many copies and why one
 * is right there. A copy is a listSessions() call, a listSessionsWhere that keeps every row, or a
 * .map(cloneSession) (read from the syntax tree: comments and strings never count). A file not
 * listed, or a file with more copies than listed, fails: take the rows with listSessionsWhere
 * (copies only what it keeps), sessionRowsWhere or sessionStoreView (the store's own rows, read
 * only), or say here why the reader needs every row as its own. A count that falls passes; lower
 * it here when you see it. 2026-12-15: the send target lookup, search, the dtach sweep, the usage
 * pass and four boot rebuilds moved off it (52 matches of the old text count before, 37 copies after).
 */
const ALLOWED: Record<string, { calls: number; why: string }> = {
  'commands/demo-remote-stop.ts': { calls: 1, why: 'the demo CLI, once per stop' },
  'commands/demo-server.ts': { calls: 1, why: 'the demo CLI, once per stop' },
  'core/agents/fallback-engine.ts': { calls: 3, why: 'an engine fallback after a failed launch; 2 are its injected reader' },
  'core/chat-history.ts': { calls: 1, why: 'the triage entries read, on demand' },
  'core/frequent-dirs.ts': { calls: 1, why: 'the frequent folders compile, cached between rebuilds' },
  'core/leader/switch/home-session-runtime.ts': { calls: 3, why: 'a leader switch rollback, once per switch' },
  'core/leader/switch/switch-checks.ts': { calls: 1, why: 'a leader switch begin, once per switch' },
  'core/search/build.ts': { calls: 1, why: 'the search index person-words refix, once per rebuild' },
  'core/session-auto-recover.ts': { calls: 2, why: 'its injected reader, at boot' },
  'core/session-channel/host-boot.ts': { calls: 1, why: 'a host replica boot, once' },
  'core/session-channel/host-resend.ts': { calls: 1, why: 'a host replica resend family start, once per start' },
  'core/session-health-monitor.ts': { calls: 1, why: 'the old health scan, only while HEALTH_V2 is off' },
  'core/session-reaper.ts': { calls: 1, why: 'the idle reaper, once per reap interval; it deletes from what it reads' },
  'core/session-reconciler.ts': { calls: 1, why: 'the reconcile pass; it edits what it reads' },
  'core/sessions/auto-recover-env.ts': { calls: 1, why: 'the auto recover deps, at boot' },
  'core/sessions/cloud-chat-lane.ts': { calls: 1, why: 'a cloud chat lane count, on a cloud chat start' },
  'core/sessions/context-full-recovery.ts': { calls: 1, why: 'its injected reader (rebuild), wired to listSessionsWhere' },
  'core/sessions/endpoint-wait.ts': { calls: 1, why: 'its injected reader (resumeOpen), wired to listSessionsWhere' },
  'core/sessions/folder-back.ts': { calls: 1, why: 'the folder move back sweep, on demand' },
  'core/sessions/idle-compaction.ts': { calls: 2, why: 'its injected reader, wired to listNonTerminalSessions' },
  'core/sessions/safeguard-switch.ts': { calls: 1, why: 'its injected reader (rebuild), wired to listSessionsWhere' },
  'core/sessions/usage-limit-wait.ts': { calls: 1, why: 'its injected reader (resumeOpen), wired to listSessionsWhere' },
  'core/sync-reconciler.ts': { calls: 1, why: 'a sync pass snapshot, once per pass' },
  'providers/model-window-store.ts': { calls: 1, why: 'the learned model windows seed, once at boot' },
  'providers/service-set-move-checks.ts': { calls: 1, why: 'a service move check, once per move' },
  'web/routes/leader-switch.ts': { calls: 1, why: 'a leader switch stop, once per switch' },
  'web/routes/sessions.ts': { calls: 1, why: 'GET /api/sessions without a query: the whole list is the answer' },
  'web/routes/usage.ts': { calls: 2, why: 'the usage pages, on demand' },
  'web/server.ts': { calls: 1, why: 'the boot reconcile, once' },
}

/** The whole-store copies in one file's code, by the syntax tree. */
function storeCopiesIn(file: string, text: string): number {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  let n = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const e = node.expression;
      const name = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : '';
      const [first] = node.arguments;
      if (name === 'listSessions' && node.arguments.length === 0) n += 1;
      if (name === 'listSessionsWhere' && first && ts.isArrowFunction(first) && first.body.kind === ts.SyntaxKind.TrueKeyword) n += 1;
      if (name === 'map' && first && ts.isIdentifier(first) && first.text === 'cloneSession') n += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return n;
}

/**
 * The body of the method `signature` starts, by its balanced braces (its parameters' parentheses
 * first): a fixed window broke when a comment grew the body (2026-12-17).
 */
function methodBody(src: string, signature: string): string {
  const at = src.indexOf(signature);
  expect(at, `${signature} not found`).toBeGreaterThanOrEqual(0);
  let i = at + signature.length - 1;
  for (let depth = 0; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) break;
  }
  const open = src.indexOf('{', i);
  for (let depth = 0, j = open; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(open, j + 1);
  }
  throw new Error(`${signature}: its body does not close`);
}

describe('ratchet: whole copies of the session store in src', () => {
  it('copies only where the list says, and never more often', () => {
    const counts: Record<string, number> = {};
    for (const f of tsFiles(SRC)) {
      const rel = path.relative(SRC, f).split(path.sep).join('/');
      if (rel === 'core/session-tracker.ts') continue;
      const text = fs.readFileSync(f, 'utf8');
      if (!/listSessions|cloneSession/.test(text)) continue;
      const n = storeCopiesIn(f, text);
      if (n > 0) counts[rel] = n;
    }
    const unlisted = Object.keys(counts).filter((rel) => !ALLOWED[rel]);
    expect(unlisted, 'a new whole copy of the session store: read listSessionsWhere / sessionRowsWhere instead').toEqual([]);
    const over = Object.entries(counts).filter(([rel, n]) => n > ALLOWED[rel].calls).map(([rel, n]) => `${rel}: ${n} > ${ALLOWED[rel].calls}`);
    expect(over, 'more whole copies than listed').toEqual([]);
  });

  it('counts each shape of a whole copy, and never a comment', () => {
    const code = [
      '// listSessions() in a comment',
      'const a = await listSessions();',
      'const b = await deps.listSessions();',
      'const c = await listSessionsWhere(() => true);',
      'const d = await listSessionsWhere((s) => !!s.taskId);',
      'const e = view.map(cloneSession);',
      "const f = 'listSessions()';",
    ].join('\n');
    expect(storeCopiesIn('probe.ts', code)).toBe(4);
  });

  it('the reconnect recovery and the side-thread sweep take only their rows', () => {
    const conn = fs.readFileSync(path.join(SRC, 'providers/daemon-connection.ts'), 'utf8');
    const recover = methodBody(conn, 'private async recoverDisconnectedSessions(');
    expect(recover).toMatch(/listSessionsWhere\(/);
    expect(recover).not.toMatch(/\blistSessions\(\)/);
    const threads = fs.readFileSync(path.join(SRC, 'core/sessions/side-thread-manager.ts'), 'utf8');
    const body = methodBody(threads, 'private async threadRecords(');
    expect(body).toMatch(/listSessionsWhere\(/);
    expect(body).not.toMatch(/\blistSessions\(\)/);
  });
});
