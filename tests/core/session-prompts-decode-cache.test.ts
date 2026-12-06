/**
 * A record decode of a stripped row takes its prompt texts by their hashes (session-db.ts
 * decodePrompts): an unchanged text is handed back as the string read before, with no read of its
 * body, and a changed one (a new hash) is read again.
 *
 * 2026-12-06: the Mac server read 354 MB of prompt texts in ten minutes, 14,041 reads of about
 * 25 KB each (the memory ledger's wire meter), most of them the same texts for the same sessions on
 * every lookup, each a new string for the collector.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-prompt-decode-cache'));

import { WALNUT_HOME } from '../../src/constants.js';
import { _resetPromptTextCacheForTesting, closeDb, getDb, promptTextCacheStats } from '../../src/core/session-db.js';
import { runPromptPass } from '../../src/core/session-prompt-jobs.js';
import {
  _dropSessionStoreCacheForTesting, _resetSessionTrackerForTesting, createSessionRecord, getSessionByClaudeId, updateSessionRecord,
} from '../../src/core/session-tracker.js';

const PROMPT = 'spawn prompt '.repeat(700);
const PERSONA = 'persona text '.repeat(500);

beforeEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  _resetPromptTextCacheForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
});
afterEach(() => { closeDb(); _resetSessionTrackerForTesting(); _resetPromptTextCacheForTesting(); });

async function decode(sid: string) {
  _dropSessionStoreCacheForTesting();
  return (await getSessionByClaudeId(sid))!;
}

async function seedStripped(sid: string, prompt = PROMPT): Promise<void> {
  await createSessionRecord(sid, '', 'demo', '/w', {
    appliedAppendSystemPrompt: prompt, profile: { systemPrompt: PERSONA, allowedTools: ['Read'] }, initialProcessStatus: 'running',
  });
  await runPromptPass('strip');
  const payload = JSON.parse((getDb()!.prepare('SELECT payload FROM sessions WHERE claude_session_id = ?').get(sid) as { payload: string }).payload);
  expect(payload.appliedAppendSystemPrompt).toBeUndefined();
}

describe('prompt texts a record decode reads', () => {
  it('an unchanged text is the string read before, its body read once', async () => {
    await seedStripped('s1');
    const first = await decode('s1');
    expect(first.appliedAppendSystemPrompt).toBe(PROMPT);
    expect(first.profile?.systemPrompt).toBe(PERSONA);
    const readsAfterFirst = promptTextCacheStats().reads;
    for (let i = 0; i < 5; i++) {
      const again = await decode('s1');
      expect(again.appliedAppendSystemPrompt).toBe(PROMPT);
      expect(again.profile?.systemPrompt).toBe(PERSONA);
    }
    const s = promptTextCacheStats();
    expect(s.reads).toBe(readsAfterFirst);
    expect(s.hits).toBeGreaterThanOrEqual(5);
    expect(s.chars).toBe(PROMPT.length + PERSONA.length);
  });

  it('a changed text is read again, never an old one handed back', async () => {
    await seedStripped('s1');
    expect((await decode('s1')).appliedAppendSystemPrompt).toBe(PROMPT);
    const next = 'another prompt '.repeat(600);
    await updateSessionRecord('s1', { appliedAppendSystemPrompt: next });
    await runPromptPass('strip');
    const before = promptTextCacheStats().reads;
    expect((await decode('s1')).appliedAppendSystemPrompt).toBe(next);
    expect(promptTextCacheStats().reads).toBe(before + 1);
    expect((await decode('s1')).profile?.systemPrompt).toBe(PERSONA);
  });

  it('a row whose hash column is stale is never kept under it', async () => {
    await seedStripped('s1');
    getDb()!.prepare("UPDATE session_prompts SET sha256 = 'stale' WHERE claude_session_id = ? AND field = 'appliedAppendSystemPrompt'").run('s1');
    for (let i = 0; i < 3; i++) expect((await decode('s1')).appliedAppendSystemPrompt).toBe(PROMPT);
    // Every decode read the bodies again (the stale hash is no key), and only the persona was kept.
    expect(promptTextCacheStats().chars).toBe(PERSONA.length);
    expect(promptTextCacheStats().hits).toBe(0);
  });

  it('two sessions with the same text share it, and each has its own when they differ', async () => {
    await seedStripped('a1');
    await seedStripped('b1');
    await seedStripped('c1', 'third prompt '.repeat(650));
    expect((await decode('a1')).appliedAppendSystemPrompt).toBe(PROMPT);
    expect((await decode('b1')).appliedAppendSystemPrompt).toBe(PROMPT);
    expect((await decode('c1')).appliedAppendSystemPrompt).toBe('third prompt '.repeat(650));
    expect(promptTextCacheStats().chars).toBe(PROMPT.length + PERSONA.length + 'third prompt '.repeat(650).length);
  });
});
