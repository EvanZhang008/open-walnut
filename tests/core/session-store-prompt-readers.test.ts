/**
 * The session store cache never holds a session's two prompt texts, whatever its status
 * (prompt split, design section 5 test 8; this file replaces session-store-heavy-fields and
 * session-store-scan-bytes). The spawn prompt (`appliedAppendSystemPrompt`, about 22 KB) and a
 * lane's persona (`profile.systemPrompt`, up to 57 KB) were 59 of the Mac's 76 MB of payload
 * (2026-11-25, 7.7k rows): each full scan made hundreds of MB of row text only to drop them again.
 * A cached row carries their stubs (size, blank, and a hash when read from the row); a single-row
 * read has the texts; a list reader that needs one goes through withPromptFields.
 *
 * Ratchets below: (a) only session-db.ts names the prompt table; (b) every file that reads a
 * text says where its text comes from; (c) the allowed callers of the table's readers; (d) one
 * writer of the sessions table; and the whole-table `SELECT *` reads.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants());

import {
  createSessionRecord, getSessionByClaudeId, listSessions, updateSessionRecord, withPromptFields,
  _dropSessionStoreCacheForTesting, _resetSessionTrackerForTesting, _sessionStoreStatsForTesting,
} from '../../src/core/session-tracker.js';
import { closeDb, decodeSessionRow, getDb } from '../../src/core/session-db.js';
import { WALNUT_HOME } from '../../src/constants.js';
import type { SessionRecord } from '../../src/core/types.js';

// Non-ASCII on purpose (as escapes): SQLite's rewrite of the payload keeps it, and sizes are bytes.
const PROMPT = 'spawn prompt \u4e2d\u6587 '.repeat(600);
const PERSONA = 'persona text '.repeat(900);
const STATUSES = ['running', 'idle', 'stopped', 'error'] as const;

beforeEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
});
afterEach(async () => {
  vi.restoreAllMocks();
  closeDb();
  _resetSessionTrackerForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

async function seed(id: string, status: SessionRecord['process_status']): Promise<void> {
  await createSessionRecord(id, `task-${id}`, 'demo');
  await updateSessionRecord(id, {
    process_status: status, appliedAppendSystemPrompt: PROMPT, title: `title ${id}`,
    profile: { systemPrompt: PERSONA, label: 'lane' } as never,
  });
}

/** Payload text and prompt-table reads that statements hand to JS while `fn` runs. */
async function readsBy(fn: () => Promise<unknown>): Promise<{ payloadChars: number; promptReads: number }> {
  const db = getDb()!;
  // Every statement of the wrapper shares one prototype, so a statement compiled earlier (and kept
  // by the per-connection statement cache) is counted too.
  const proto = Object.getPrototypeOf(db.prepare('SELECT 1')) as Record<'all' | 'get', (...p: unknown[]) => unknown>;
  const seen = { payloadChars: 0, promptReads: 0 };
  for (const verb of ['all', 'get'] as const) {
    const real = proto[verb];
    vi.spyOn(proto, verb).mockImplementation(function (this: { source?: string }, ...params: unknown[]) {
      const out = real.apply(this, params);
      const source = this.source ?? '';
      if (/\bsession_prompts\b/.test(source)) seen.promptReads += 1;
      if (/\bFROM sessions\b/.test(source)) {
        for (const r of (verb === 'all' ? out : [out]) as Array<Record<string, unknown> | undefined>) {
          // The spaces a stored payload has around it hold its place on disk (session-payload-layout.ts): no text.
          if (typeof r?.payload === 'string') seen.payloadChars += r.payload.trim().length;
        }
      }
      return out;
    });
  }
  try { await fn(); } finally { vi.restoreAllMocks(); }
  return seen;
}

function withoutSha(record: SessionRecord): SessionRecord {
  const out = structuredClone(record);
  if (out.appliedAppendSystemPromptRef) delete out.appliedAppendSystemPromptRef.sha256;
  if (out.profile?.systemPromptRef) delete out.profile.systemPromptRef.sha256;
  return out;
}

describe('session store cache: no cached row holds a prompt text', () => {
  it('a row of every status is listed with stubs only, read whole by id, and filled by withPromptFields', async () => {
    for (const status of STATUSES) await seed(`s-${status}`, status);
    const listed = new Map((await listSessions()).map((s) => [s.claudeSessionId, s]));
    for (const status of STATUSES) {
      const row = listed.get(`s-${status}`)!;
      expect(row.appliedAppendSystemPrompt, status).toBeUndefined();
      expect(row.profile?.systemPrompt, status).toBeUndefined();
      expect(row.appliedAppendSystemPromptRef?.bytes).toBe(Buffer.byteLength(PROMPT));
      expect(row.profile?.systemPromptRef).toMatchObject({ bytes: Buffer.byteLength(PERSONA), blank: false });
      expect((row.profile as { label?: string } | undefined)?.label).toBe('lane');
      const whole = await getSessionByClaudeId(row.claudeSessionId);
      expect([whole?.appliedAppendSystemPrompt, whole?.profile?.systemPrompt]).toEqual([PROMPT, PERSONA]);
      expect(whole?.appliedAppendSystemPromptRef).toBeUndefined();
      const filled = withPromptFields(row);
      expect([filled.appliedAppendSystemPrompt, filled.profile?.systemPrompt]).toEqual([PROMPT, PERSONA]);
    }
  });

  it('a record with no prompt goes through withPromptFields as itself', async () => {
    await createSessionRecord('bare', '', 'demo');
    const row = (await listSessions()).find((s) => s.claudeSessionId === 'bare')!;
    expect(withPromptFields(row)).toBe(row);
  });

  it('a write to any status never erases them, and a session that comes back still lists stubs only', async () => {
    await seed('s1', 'stopped');
    await listSessions();
    await updateSessionRecord('s1', { title: 'renamed' });
    await updateSessionRecord('s1', { process_status: 'running' });
    await updateSessionRecord('s1', { process_status: 'idle', activity: 'processing' });
    const whole = await getSessionByClaudeId('s1');
    expect([whole?.appliedAppendSystemPrompt, whole?.profile?.systemPrompt]).toEqual([PROMPT, PERSONA]);
    const back = (await listSessions()).find((s) => s.claudeSessionId === 's1');
    expect(back?.appliedAppendSystemPrompt).toBeUndefined();
    expect(back?.appliedAppendSystemPromptRef?.bytes).toBe(Buffer.byteLength(PROMPT));
  });
});

describe('session store scan: the prompt texts stay in SQLite', () => {
  it('a full scan reads none of them and lists the stub records a whole read decodes to', async () => {
    for (let i = 0; i < 12; i++) await seed(`s-${i}`, STATUSES[i % STATUSES.length]!);
    _dropSessionStoreCacheForTesting();
    const scansBefore = _sessionStoreStatsForTesting().fullScans;
    let listed: SessionRecord[] = [];
    const seen = await readsBy(async () => { listed = await listSessions(); });
    expect(_sessionStoreStatsForTesting().fullScans).toBe(scansBefore + 1);
    // Old code: every live row's prompt and persona (about 6 times this bound); the code before
    // that, every row's.
    expect(seen.payloadChars).toBeLessThan(PROMPT.length);
    expect(seen.promptReads).toBe(0);

    // The same records decodeSessionRow makes of a whole row, less the hash a scan does not compute.
    const whole = (getDb()!.prepare('SELECT * FROM sessions WHERE claude_session_id LIKE ?').all('s-%') as Array<Record<string, unknown>>)
      .map((r) => withoutSha(decodeSessionRow(r)));
    const byId = (rows: SessionRecord[]) => new Map(rows.filter((r) => r.claudeSessionId.startsWith('s-')).map((r) => [r.claudeSessionId, r]));
    expect(byId(listed)).toEqual(byId(whole));
  });

  it('a row whose payload is not JSON reads as before', async () => {
    await seed('s-bad', 'stopped');
    await seed('s-good', 'running');
    getDb()!.prepare('UPDATE sessions SET payload = ? WHERE claude_session_id = ?').run('{"systemPrompt": not json', 's-bad');
    _dropSessionStoreCacheForTesting();
    const listed = new Map((await listSessions()).map((r) => [r.claudeSessionId, r]));
    expect(listed.get('s-bad')?.title).toBe('title s-bad');
    expect(listed.get('s-good')?.appliedAppendSystemPrompt).toBeUndefined();
    expect((listed.get('s-good')?.profile as { label?: string } | undefined)?.label).toBe('lane');
  });

  it('the write-through patch reads no prompt row, and caches a row of any status without its texts', async () => {
    for (const status of STATUSES) await seed(`p-${status}`, status);
    await listSessions();
    for (const status of STATUSES) {
      const seen = await readsBy(() => updateSessionRecord(`p-${status}`, { title: `renamed ${status}` }));
      expect(seen.promptReads, status).toBe(0);
      // The writer's own read (its transaction) and the patch's read of the row it wrote: each
      // reads the payload once (release A's payload still holds both texts for an older build).
      expect(seen.payloadChars, status).toBeLessThan(2 * (PROMPT.length + PERSONA.length) + 4000);
    }
    const listed = new Map((await listSessions()).map((r) => [r.claudeSessionId, r]));
    for (const status of STATUSES) {
      expect(listed.get(`p-${status}`)?.title).toBe(`renamed ${status}`);
      expect(listed.get(`p-${status}`)?.appliedAppendSystemPrompt).toBeUndefined();
    }
    // The patch reads its rows whole and decodes them in JS: the records are the full scan's.
    _dropSessionStoreCacheForTesting();
    const scanned = new Map((await listSessions()).map((r) => [r.claudeSessionId, r]));
    expect(scanned).toEqual(listed);
  });
});

// ── Ratchets over src/ ──

const ROOT = path.resolve(__dirname, '../..');
function sources(): Array<{ rel: string; text: string }> {
  const out: Array<{ rel: string; text: string }> = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.tsx?$/.test(e.name) || /\.test\./.test(e.name)) continue;
      out.push({ rel: path.relative(ROOT, p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8') });
    }
  };
  walk(path.join(ROOT, 'src'));
  return out;
}

/** The top-level functions of a file, each with its text up to the next one. */
function functionsOf(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const heads = [...text.matchAll(/^(?:export )?(?:async )?function\*? ?(\w+)/gm)];
  heads.forEach((m, i) => out.set(m[1]!, text.slice(m.index!, heads[i + 1]?.index ?? text.length)));
  return out;
}

/** `file:function` for each top-level function whose text calls `name(`, its own definition left out. */
function callersOf(name: string): string[] {
  const found: string[] = [];
  const call = new RegExp(`\\b${name}\\(`);
  for (const { rel, text } of sources()) {
    if (!call.test(text)) continue;
    for (const [fn, body] of functionsOf(text)) {
      if (fn !== name && call.test(body)) found.push(`${rel}:${fn}`);
    }
    // A call outside every top-level function (a const arrow, a class method).
    const outside = [...functionsOf(text).values()].reduce((rest, body) => rest.replace(body, ''), text);
    if (call.test(outside)) found.push(`${rel}:<outside a top-level function>`);
  }
  return found.sort();
}

describe('ratchet (a): the prompt table is named in one file', () => {
  it('only src/core/session-db.ts names session_prompts', () => {
    expect(sources().filter((s) => /\bsession_prompts\b/.test(s.text)).map((s) => s.rel)).toEqual(['src/core/session-db.ts']);
  });
});

/**
 * Every file that reads the two texts, and where each takes its text from (re-checked for the
 * prompt split, 2026-11-26). "single-row" = getSessionByClaudeId, getSessionByLane or another
 * one-row read, which returns the record whole; "built" = it makes the value itself; "stub" = it
 * reads only a stub (size, blank, hash), which a cached row has; "withPromptFields" = a list row
 * filled whole. A NEW reader fails here: check where its record comes from (a listed row has no
 * text) and add it with its source.
 */
const AUDITED_READERS: Readonly<Record<string, string>> = {
  'src/core/offline-merge/apply-session.ts': 'built: writes both on a new record from the handover item',
  'src/core/replication/kinds/personas.ts': 'built: buildLaneProfile, never a session row',
  'src/core/replication/kinds/sessions.ts': 'names both (and the spawn stub) in PROCESS_FIELDS, which a copy leaves out',
  'src/core/router/session-policy.ts': 'stub: isRouterAreaSession asks hasPersona, true on a stub or a text',
  'src/core/router/simplify-migration.ts': 'withPromptFields: its backup reads each listed row whole',
  'src/core/sessions/session-context-layers.ts': 'single-row: the layers route (context-inspector.ts) reads getSessionByClaudeId',
  'src/core/session-db.ts': 'the codec: names the fields in the scan SQL, the stubs and the table',
  'src/core/session-prompts.ts': 'the codec helpers: stubs, changes and shapes; reads no record',
  'src/core/session-tracker.ts': 'single-row reads and writers in their transaction; withPromptFields',
  'src/core/sessions/ask-profile-prefix.ts': 'built: the profile buildLaneProfile made',
  'src/core/sessions/cli-prompt-record.ts': 'single-row: the record its callers read by getSessionByClaudeId (resume, reinitialize, compaction)',
  'src/core/sessions/cloud-chat-lane.ts': 'built: the profile it builds; single-row: getSessionByClaudeId for the seed check',
  'src/core/sessions/instruction-notice.ts': 'single-row (open-items, the writer transaction); withPromptFields (host-slice)',
  'src/core/sessions/instruction-held.ts': 'the record dueFor hands it (instruction-notice.ts: single-row reads; withPromptFields in host-slice)',
  'src/core/sessions/lane-turn-catch-up.ts': 'single-row: lane-turn reads getSessionByClaudeId',
  'src/core/sessions/leader-prompt.ts': 'on the leader: the text the host sent over the row (answerLeaderPrompt); on a host: its own single-row read, which its callers hand it',
  'src/core/sessions/own-readback.ts': 'single-row: open-items reads getSessionByClaudeId',
  'src/core/sessions/personal-ai-lane.ts': 'built: the lane profile; single-row: the context checks read getSessionByClaudeId',
  'src/core/sessions/place-notice.ts': 'single-row: open-items and the writer transaction',
  'src/core/sessions/running-prompt.ts': 'single-row: open-items (resolveCaller) and host-lifecycle read getSessionByClaudeId',
  'src/core/sessions/prompt-blocks.ts': 'built: the profile a start carries (acpPersonaProfile)',
  'src/core/sessions/prompt-refresh-respawn.ts': 'single-row: deps.getSession is getSessionByClaudeId',
  'src/core/sessions/prompt-refresh.ts': 'single-row text; promptOwedOnResume also answers on the stub bytes',
  'src/core/sessions/side-thread-fork.ts': 'built: writes the fork prefix it made',
  'src/core/sessions/quick-start.ts': 'built: the profile buildLaneProfile made, for a log line',
  'src/core/sessions/session-row-owner.ts': 'names the fields in its owner table; reads no record',
  'src/core/sessions/spawn-prefix.ts': 'single-row: the session and its parent read by getSessionByClaudeId',
  'src/core/sessions/takeover-settings.ts': 'names every field in its takeover table; the texts are never copied',
  'src/core/types.ts': 'the type',
  'src/providers/claude-code-session.ts': 'built: the profile passed to the spawn, or a single-row read at resume',
  'src/web/routes/context-inspector.ts': 'single-row: getSessionByClaudeId or getSessionByLane',
  'src/web/routes/sessions.ts': 'the list strips both (withoutPrompts); one session reads single-row',
  'src/providers/acp-session.ts': 'single-row: withPersona gets the row getSessionByClaudeId read',
};

describe('ratchet (b): readers of the prompt texts are audited', () => {
  it('names every file that reads them, each with its source, and no file that no longer does', () => {
    const found = sources()
      .filter((s) => s.rel !== 'src/providers/daemon-standalone.ts')
      .filter((s) => /appliedAppendSystemPrompt|profile\??\.systemPrompt/.test(s.text)).map((s) => s.rel);
    const audited = Object.keys(AUDITED_READERS);
    expect(found.filter((f) => !audited.includes(f)), 'new readers: check their record source').toEqual([]);
    expect(audited.filter((f) => !found.includes(f)), 'stale entries').toEqual([]);
  });
});

describe('ratchet (c): only named callers read the prompt table', () => {
  it('the table body is read only by the codec, and the codec\'s readers only by their named callers', () => {
    const db = functionsOf(fs.readFileSync(path.join(ROOT, 'src/core/session-db.ts'), 'utf8'));
    const bodyReaders = [...db].filter(([, body]) => /SELECT[^;]*\bbody\b[^;]*FROM session_prompts/.test(body)).map(([fn]) => fn).sort();
    // refreshPromptStubsIn: an offline home's stub refresh after the leader switch moved a path in a text.
    // decodePrompts: the whole read of a row, which takes unchanged texts by their hash (its cache).
    // orphanPromptSessionIdsOffLoop: the length of the texts of deleted sessions only, on a worker, so
    // the sweep's DELETE finds their pages in the OS cache; no text reaches JS.
    expect(bodyReaders).toEqual(['decodePrompts', 'orphanPromptSessionIdsOffLoop', 'refreshPromptStubsIn', 'shadowCheck', 'tablePrompts']);
    expect(callersOf('decodePrompts')).toEqual(['src/core/session-db.ts:wholeRecordOf']);
    // The stored state a writer compares, and the unsplit.
    expect(callersOf('tablePrompts')).toEqual([
      'src/core/session-db.ts:putSessionRow', 'src/core/session-db.ts:readSessionPrompts',
    ]);
    expect(callersOf('wholeRecordOf')).toEqual(['src/core/session-db.ts:rowToSession', 'src/core/session-db.ts:rowToSessionIn']);
    // The host channel's cut check on a stripped row, once per stored text (its hash) per process.
    expect(callersOf('readSessionPrompts')).toEqual(['src/core/session-db.ts:promptBatch', 'src/core/session-tracker.ts:storedSpawnPromptCut']);
    // The stub decoder reads no table: the cache scan, the patch and the list stay off it.
    for (const fn of ['decodeSessionRow', 'scanStubsOf', 'sessionCacheRowsSql', 'sessionCacheRows']) {
      expect(db.get(fn), fn).toBeDefined();
      expect(db.get(fn)!, fn).not.toMatch(/tablePrompts\(|wholeRecordOf\(|readSessionPrompts\(|rowToSession(In)?\(/);
    }
  });

  it('withPromptFields (a single-row read per stub row) is called only where a list row needs its text', () => {
    // host-boot: the own rows the host channel announces whole; host-slice: the routing notice of
    // a host's copy; simplify-migration: its backup of router profiles.
    // Named, not only called: two pass it on (`.map(withPromptFields)`, `heavyOf(s, withPromptFields)`).
    const naming = sources().filter((s) => /\bwithPromptFields\b/.test(s.text)).map((s) => s.rel).sort();
    expect(naming).toEqual([
      'src/core/host-slice.ts', 'src/core/router/simplify-migration.ts', 'src/core/session-channel/host-boot.ts', 'src/core/session-tracker.ts',
    ]);
    // The tracker only defines it.
    const tracker = sources().find((s) => s.rel === 'src/core/session-tracker.ts')!.text;
    expect(tracker.match(/\bwithPromptFields\b/g)).toHaveLength(2);
  });
});

describe('ratchet (d): one writer of the sessions table', () => {
  it('every INSERT into sessions is in putSessionRow', () => {
    const found: string[] = [];
    for (const { rel, text } of sources()) {
      for (const [fn, body] of functionsOf(text)) {
        const n = body.match(/INSERT (?:OR \w+ )?INTO sessions[\s(]/g)?.length ?? 0;
        if (n > 0) found.push(`${rel}:${fn}:${n}`);
      }
    }
    expect(found).toEqual(['src/core/session-db.ts:putSessionRow:2']);
  });

  // Where a payload's prompt text goes is decided in putSessionRow alone (session-db.ts
  // payloadKeepsText; 2026-11-27: every restart's first two minutes put stripped texts back). An
  // UPDATE that sets `payload` is a second writer of it: each one is named here, and none adds a text
  // (the strip and unsplit passes, a stub's hash refreshed in place, a pid taken out).
  it('every UPDATE that sets a session payload is named', () => {
    const found: string[] = [];
    // Spread over lines too, and found outside a function as well (a const statement, a class).
    const sets = /UPDATE\s+sessions\s+SET\s[^'`"]*\bpayload\s*=/g;
    for (const { rel, text } of sources()) {
      let inFunctions = 0;
      for (const [fn, body] of functionsOf(text)) {
        const n = body.match(sets)?.length ?? 0;
        inFunctions += n;
        if (n > 0) found.push(`${rel}:${fn}:${n}`);
      }
      const outside = (text.match(sets)?.length ?? 0) - inFunctions;
      if (outside > 0) found.push(`${rel}:(outside a function):${outside}`);
    }
    expect(found.sort()).toEqual([
      'src/core/session-db.ts:promptBatch:2',
      'src/core/session-db.ts:refreshPromptStubsIn:1',
      'src/core/session-tracker.ts:scrubInheritedSessionPids:1',
    ]);
    // An UPDATE that names its columns at run time may set the payload too, and the pattern above
    // cannot see it. Each is listed: putSessionRow's (the row's writer, which decides the payload it
    // binds), the stubs column's fill, and the stub refresh named above.
    const atRunTime: string[] = [];
    for (const { rel, text } of sources()) {
      for (const [fn, body] of functionsOf(text)) {
        if (/UPDATE\s+sessions\s+SET\s+\$\{/.test(body)) atRunTime.push(`${rel}:${fn}`);
      }
    }
    expect(atRunTime.sort()).toEqual([
      'src/core/session-db.ts:fillTextRefsBatch',
      'src/core/session-db.ts:putSessionRow',
      'src/core/session-db.ts:refreshPromptStubsIn',
    ]);
  });
});

/**
 * Every whole-table `SELECT *` of the sessions table in src/. The cache's scan goes through
 * sessionCacheRowsSql; the one left is the uncached path (WALNUT_STORE_CACHE=0), which decodes
 * stubs too. A new one reads every row's payload, texts and all, into JS on each call: read
 * through the cache (listSessions, readStoreView) or select only the columns it needs.
 */
describe('ratchet: whole-table reads of the sessions table', () => {
  it('names each one', () => {
    const found = sources()
      .map(({ rel, text }) => [rel, text.match(/SELECT \* FROM sessions\s*['"`]/g)?.length ?? 0] as const)
      .filter(([, n]) => n > 0).map(([rel, n]) => `${rel}:${n}`);
    expect(found.sort()).toEqual(['src/core/session-tracker.ts:1']);
  });
});
