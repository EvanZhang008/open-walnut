/**
 * Voice recording store — persistence, listing, recovery, pruning, id safety.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
// The store resolves its directory from TMP_DIR lazily, so mocking the constant
// is enough — no homedir() shim (the old hardcoded homedir() was the bug this
// relocation fixed: it ignored WALNUT_HOME entirely).
vi.mock('../../src/constants.js', () => ({
  get TMP_DIR() { return join(dir, 'tmp'); },
  get WALNUT_HOME() { return dir; },
  CLOUD_MODE: false,
}));

import {
  saveRecordingAudio,
  writeRecordingResult,
  listRecordings,
  readRecordingAudio,
} from '../../src/core/stt/recordings.js';

describe('stt recordings store', () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'stt-rec-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('saves audio before transcription and reads it back', async () => {
    const audio = Buffer.from('fake-webm-bytes').toString('base64');
    const { id } = await saveRecordingAudio(audio, 'webm');
    expect(id).toMatch(/^[0-9A-Za-z-]+$/);

    const stored = await readRecordingAudio(id);
    expect(stored).not.toBeNull();
    expect(stored!.format).toBe('webm');
    expect(Buffer.from(stored!.audio, 'base64').toString()).toBe('fake-webm-bytes');
  });

  it('lists recordings newest-first with results and errors', async () => {
    const a = await saveRecordingAudio(Buffer.from('a').toString('base64'), 'webm');
    await writeRecordingResult(a.id, {
      format: 'webm', language: 'auto', audioSizeBytes: 1,
      result: { text: 'hello', durationMs: 10 },
    });
    // Distinct id: saveRecordingAudio ids are timestamp-based and can collide
    // within the same ms — write the second under a manual id.
    await writeRecordingResult(`${a.id}-zzz`, {
      format: 'webm', language: 'auto', audioSizeBytes: 1,
      error: 'engine exploded',
    });

    const list = await listRecordings();
    expect(list.length).toBe(2);
    const failed = list.find(r => r.error);
    const succeeded = list.find(r => r.result);
    expect(failed?.error).toBe('engine exploded');
    expect(failed?.result).toBeUndefined();
    expect(succeeded?.result?.text).toBe('hello');
  });

  // 2026-12-29: a noise over a spoken answer is kept too, for it may have been a whisper.
  it('voice mode\'s recordings with no words never crowd out what was said, and fill the list when little was', async () => {
    const add = (n: number, text: string, error?: string, surface = 'voice-conversation') => writeRecordingResult(`2026-01-01T00-00-00-${String(n).padStart(3, '0')}Z`, {
      format: 'webm', language: 'auto', audioSizeBytes: 1, surface, ...(error ? { error } : { result: { text, durationMs: 1 } }),
    });
    for (let i = 0; i < 6; i++) await add(i, `said ${i}`);
    for (let i = 10; i < 30; i++) await add(i, ' ');
    const names = async (limit: number) => (await listRecordings(limit)).map((r) => (r.error ? 'failed' : r.result!.text.trim() || 'noise'));
    expect(await names(8)).toEqual(['noise', 'noise', 'noise', 'noise', 'said 5', 'said 4', 'said 3', 'said 2']);
    // Six with words in all: the rest of twenty is the newest noises, newest first.
    const all = await listRecordings(20);
    expect(all.map((r) => r.id.slice(-4, -1))).toEqual([...Array.from({ length: 14 }, (_, i) => `0${29 - i}`), '005', '004', '003', '002', '001', '000']);
    // One that failed is somebody's words nobody has read yet.
    await add(40, '', 'engine exploded');
    expect(await names(4)).toEqual(['failed', 'noise', 'noise', 'said 5']);
    // A dictation that came back empty is somebody who meant to speak: it counts with the words.
    await add(9, '', undefined, 'session-panel');
    expect((await listRecordings(4)).map((r) => r.id.slice(-4, -1))).toEqual(['040', '029', '028', '009']);
  });

  it('audio survives even when transcription result is never written (lost response)', async () => {
    const { id } = await saveRecordingAudio(Buffer.from('lost').toString('base64'), 'mp4');
    // No writeRecordingResult — simulates engine hang / dropped response
    const stored = await readRecordingAudio(id);
    expect(stored).not.toBeNull();
    expect(stored!.format).toBe('mp4');
  });

  it('rejects path-traversal ids', async () => {
    expect(await readRecordingAudio('../../etc/passwd')).toBeNull();
    await expect(
      writeRecordingResult('../evil', { format: 'webm', language: 'auto', audioSizeBytes: 0 }),
    ).rejects.toThrow(/Invalid recording id/);
  });

  it('prunes beyond the limit keeping newest', async () => {
    const { pruneVoiceRecordings } = await import('../../src/core/stt/voice-retention.js');
    for (let i = 0; i < 105; i++) {
      const id = `2026-01-01T00-00-00-${String(i).padStart(3, '0')}Z`;
      await writeRecordingResult(id, {
        format: 'webm', language: 'auto', audioSizeBytes: 0,
        result: { text: `t${i}`, durationMs: 1 },
      });
    }
    // Written just now: nothing is old enough to go yet.
    expect((await pruneVoiceRecordings({ maxCount: 100, maxBytes: 1 << 30 })).removed).toBe(0);
    const later = Date.now() + 2 * 60 * 60_000;
    expect((await pruneVoiceRecordings({ maxCount: 100, maxBytes: 1 << 30 }, later)).removed).toBe(5);
    const files = await readdir(join(dir, 'tmp', 'stt-recordings'));
    const jsons = files.filter(f => f.endsWith('.json'));
    expect(jsons.length).toBe(100);
    // The newest survives
    expect(jsons.some(f => f.includes('-104Z'))).toBe(true);
    // The oldest are gone
    expect(jsons.some(f => f.includes('-000Z'))).toBe(false);
  });
});
