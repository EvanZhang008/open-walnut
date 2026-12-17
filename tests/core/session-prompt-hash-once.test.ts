/**
 * A row write hashes each prompt text once (src/core/session-prompts.ts promptSha256). With the
 * strip gate open (release B, as on the Mac since 2026-12-16), one write of a new 234 KB spawn
 * prompt hashed it three times: its payload stub (withPromptStubs), its prompt row (writePromptRow)
 * and the no-op check (sameSpawnPrompt), 1.5 ms each (a probe, 2026-12-16). The hashes are counted
 * at node:crypto, so a write that hashes one text twice fails here, whatever its call sites: one that
 * skips promptSha256, or a write that uses more texts than the memo keeps.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createMockConstants } from '../helpers/mock-constants.js';

/** Each sha256 digest of a text over 100 KB, by the text's first characters. */
const bigHashes: string[] = [];
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  const createHash = ((algorithm: string, ...rest: unknown[]) => {
    const h = (actual.createHash as (...a: unknown[]) => import('node:crypto').Hash)(algorithm, ...rest);
    if (algorithm !== 'sha256') return h;
    const update = h.update.bind(h);
    (h as { update: unknown }).update = (data: unknown, ...more: unknown[]) => {
      if (typeof data === 'string' && data.length > 100_000) bigHashes.push(data.slice(0, 8));
      return (update as (...a: unknown[]) => unknown)(data, ...more);
    };
    return h;
  }) as typeof actual.createHash;
  return { ...actual, default: { ...actual, createHash }, createHash };
});
vi.mock('../../src/constants.js', () => createMockConstants('walnut-prompt-hash-once'));

import { WALNUT_HOME } from '../../src/constants.js';
import Database from '../../src/lib/sqlite.js';
import { closeDb, letPromptTextsLeavePayload, SESSION_DB_PATH } from '../../src/core/session-db.js';
import { _resetPromptHashesForTesting, promptSha256 } from '../../src/core/session-prompts.js';
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js';

beforeEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  _resetPromptHashesForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  bigHashes.length = 0;
});
afterEach(() => { closeDb(); _resetSessionTrackerForTesting(); });

/** The child's Walnut API: a port nothing listens on (tests/AGENTS.md: a spawned child names its server). */
const NO_SERVER = 'http://127.0.0.1:9';
const text = (tag: string) => `${tag}:`.padEnd(8, '-') + 'spawn prompt line\n'.repeat(13_000);

describe('a row write hashes each prompt text once', () => {
  it('a new 234 KB spawn prompt, with the strip gate open: one hash for the write, one for a new row', async () => {
    await createSessionRecord('h-1', 'task-h-1', 'proj', '/tmp', { appliedAppendSystemPrompt: text('first') });
    letPromptTextsLeavePayload();
    bigHashes.length = 0;
    const next = text('second');
    await updateSessionRecord('h-1', { appliedAppendSystemPrompt: next });
    expect(bigHashes).toEqual([next.slice(0, 8)]);
    expect((await getSessionByClaudeId('h-1'))?.appliedAppendSystemPrompt).toBe(next);
    bigHashes.length = 0;
    const fresh = text('third');
    await createSessionRecord('h-2', 'task-h-2', 'proj', '/tmp', { appliedAppendSystemPrompt: fresh });
    expect(bigHashes).toEqual([fresh.slice(0, 8)]);
  });

  it('a write of a new persona and a new spawn prompt, the stored persona another text: each text hashed at most once', async () => {
    await createSessionRecord('h-3', 'task-h-3', 'proj', '/tmp', { appliedAppendSystemPrompt: text('spawn1'), profile: { systemPrompt: text('persona1') } });
    letPromptTextsLeavePayload();
    _resetPromptHashesForTesting();
    bigHashes.length = 0;
    const [persona, spawn] = [text('persona2'), text('spawn2')];
    await updateSessionRecord('h-3', { profile: { systemPrompt: persona }, appliedAppendSystemPrompt: spawn });
    expect([...bigHashes].sort()).toEqual([...new Set(bigHashes)].sort());
    expect(bigHashes).toEqual(expect.arrayContaining([persona.slice(0, 8), spawn.slice(0, 8)]));
    const read = await getSessionByClaudeId('h-3');
    expect(read?.profile?.systemPrompt).toBe(persona);
    expect(read?.appliedAppendSystemPrompt).toBe(spawn);
  });

  it('another process changes the spawn prompt between two writes: a write of the text this one hashed last is still written', async () => {
    // The memo keeps a text's hash, never a row's: whether a write is a no-op is judged on the row
    // as stored when it writes (the payload's stub, the prompt row's sha256), read in its own
    // transaction. Another process's write in between is what the next write compares with.
    await createSessionRecord('h-4', 'task-h-4', 'proj', '/tmp', { appliedAppendSystemPrompt: text('first') });
    letPromptTextsLeavePayload();
    const mine = text('mine');
    await updateSessionRecord('h-4', { appliedAppendSystemPrompt: mine });
    // Another process (its own connection and its own memo) writes another text.
    const root = path.resolve(import.meta.dirname, '../..');
    const other = spawnSync(process.execPath, ['-e', `
      const sdb = await import(${JSON.stringify(path.join(root, 'src/core/session-db.ts'))})
      const st = await import(${JSON.stringify(path.join(root, 'src/core/session-tracker.ts'))})
      sdb.letPromptTextsLeavePayload()
      const theirs = 'theirs:'.padEnd(8, '-') + 'spawn prompt line\\n'.repeat(13_000)
      await st.updateSessionRecord('h-4', { appliedAppendSystemPrompt: theirs })
      sdb.closeDb()
      process.exit(0)
    `], { env: { ...process.env, OPEN_WALNUT_HOME: WALNUT_HOME, NODE_ENV: 'test', OPEN_WALNUT_API_URL: NO_SERVER }, encoding: 'utf8', timeout: 25_000 });
    expect(other.status, other.stderr).toBe(0);
    const stored = () => {
      const db = Database(SESSION_DB_PATH, { readonly: true });
      try { return db.prepare("SELECT body FROM session_prompts WHERE claude_session_id = 'h-4' AND field = 'appliedAppendSystemPrompt'").pluck().get() as string; } finally { db.close(); }
    };
    expect(stored().startsWith('theirs:')).toBe(true);
    expect((await getSessionByClaudeId('h-4'))?.appliedAppendSystemPrompt?.startsWith('theirs:')).toBe(true);
    // This process writes again the text whose hash it keeps (a memo hit, no hash of it again): it
    // is written, not judged a no-op.
    bigHashes.length = 0;
    await updateSessionRecord('h-4', { appliedAppendSystemPrompt: mine });
    expect(bigHashes).not.toContain(mine.slice(0, 8));
    expect(stored()).toBe(mine);
    expect((await getSessionByClaudeId('h-4'))?.appliedAppendSystemPrompt).toBe(mine);
  });

  it('keeps no text over 1,048,576 characters: each call hashes it again', () => {
    const huge = 'h'.repeat(1024 * 1024 + 1);
    promptSha256(huge);
    promptSha256(huge);
    expect(bigHashes).toEqual(['hhhhhhhh', 'hhhhhhhh']);
  });

  it('a closed store keeps no text alive: closeDb forgets the kept texts', () => {
    const t = text('closed');
    promptSha256(t);
    promptSha256(t);
    expect(bigHashes).toEqual([t.slice(0, 8)]);
    closeDb();
    promptSha256(t);
    expect(bigHashes).toEqual([t.slice(0, 8), t.slice(0, 8)]);
  });

  it('answers each text its own hash, whichever was hashed last', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((t) => text(t));
    const once = [a, b, c].map((t) => promptSha256(t));
    expect(new Set(once).size).toBe(3);
    // Kept or not, in any order, and for an equal copy of a text.
    expect([c, a, b, a, c].map((t) => promptSha256(t))).toEqual([once[2], once[0], once[1], once[0], once[2]]);
    // A copy built anew from its bytes (another string object with the same contents).
    expect(promptSha256(Buffer.from(a, 'utf8').toString('utf8'))).toBe(once[0]);
    expect(promptSha256('x')).toBe('2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881');
  });
});
