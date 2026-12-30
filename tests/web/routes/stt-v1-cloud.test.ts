/**
 * /api/v1/stt/transcribe on the CLOUD companion — the bridge-relay ladder.
 *
 * A separate file from `stt-v1.test.ts` because `CLOUD_MODE` is a module
 * constant: one `vi.mock` per file, and the primary-box tests need it false.
 * Without this file the whole cloud half of the route was untested, which is how
 * a sentence that claimed "your Mac is offline" after the Mac had answered and
 * declined survived review.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () =>
  createMockConstants('walnut-test-stt-cloud', { CLOUD_MODE: true }));

vi.mock('../../../src/core/stt/voice-archive-replication.js', () => ({
  deferVoiceReplication: vi.fn(), startVoiceArchiveReplication: vi.fn().mockResolvedValue(undefined),
}));
const bridgeRequest = vi.fn();
/** When the Mac's bridge last brought anything (null: this box cannot tell, so the Mac is asked). */
const mac = vi.hoisted(() => ({ heardAt: null as number | null }));
vi.mock('../../../src/web/ws/bridge-registry.js', () => ({
  bridgeRequest: (...args: unknown[]) => bridgeRequest(...args),
  bridgeForHost: () => { if (mac.heardAt === null) throw new Error('not told'); return { connected: true }; },
  bridgeLastInbound: () => mac.heardAt,
}));

// An engine set up on the companion itself, and the hosted API: both stand-ins.
const transcribeAudio = vi.fn();
vi.mock('../../../src/core/stt/index.js', () => ({
  transcribeAudio: (...args: unknown[]) => transcribeAudio(...args),
}));
const hostedTranscribe = vi.fn();
vi.mock('../../../src/core/stt/engine-openai.js', () => ({
  createOpenAiEngine: () => ({ name: 'openai', transcribe: (...args: unknown[]) => hostedTranscribe(...args) }),
}));

// The companion's own voice model install: idle unless a test says otherwise.
const setupStatus = vi.fn(() => ({ state: 'idle' }));
vi.mock('../../../src/core/stt/auto-setup.js', () => ({
  getQwenSetupStatus: () => setupStatus(),
}));

import express from 'express';
import request from 'supertest';
import { sttV1Router } from '../../../src/web/routes/stt-v1.js';
import { updateConfig } from '../../../src/core/config-manager.js';
import { _resetMacHeardForTesting } from '../../../src/core/leader/mac-heard.js';

function makeApp() {
  const app = express();
  app.use(express.json({ limit: '35mb' }));
  app.use('/api/v1', sttV1Router);
  return app;
}

function post(body: Record<string, unknown>) {
  return request(makeApp()).post('/api/v1/stt/transcribe').send(body);
}

describe('POST /api/v1/stt/transcribe (cloud companion)', () => {
  beforeEach(async () => {
    bridgeRequest.mockReset();
    transcribeAudio.mockReset();
    hostedTranscribe.mockReset();
    // A section write merges (core/config-section-write.ts): clear what the cases set.
    await updateConfig({ stt: { engine: undefined, openai_api_key: undefined } });
    // The fallback leg must be reached deterministically. A real key in the
    // developer's environment would silently turn every no-key assertion below
    // into a live OpenAI call.
    vi.stubEnv('OPENAI_API_KEY', '');
    setupStatus.mockReset();
    setupStatus.mockReturnValue({ state: 'idle' });
    mac.heardAt = null;
    _resetMacHeardForTesting(30);
  });

  // A Mac that just fell asleep still looks connected, and its relay waits 100 s.
  it('hears a take itself, at once, while the Mac leaves a ping unanswered', async () => {
    await updateConfig({ stt: { engine: 'qwen' } });
    mac.heardAt = Date.now() - 10_000;
    bridgeRequest.mockImplementation(async (_h: string, cmd: string) => { if (cmd === 'ping') throw new Error('timed out'); return new Promise(() => {}); });
    transcribeAudio.mockResolvedValue({ text: 'heard here', durationMs: 80 });
    const res = await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ text: 'heard here', via: 'local' });
    // The next one asks no ping of its own.
    await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(bridgeRequest.mock.calls.map((c) => c[1])).toEqual(['ping']);
    // Heard again: the Mac's engine is asked first, as before.
    mac.heardAt = Date.now();
    bridgeRequest.mockResolvedValue({ ok: true, text: 'the Mac heard', durationMs: 60 });
    expect((await post({ audio: 'aGVsbG8=', format: 'm4a' })).body).toMatchObject({ via: 'bridge' });
  });

  it('hears a take itself when the Mac falls asleep with it: heard a moment before, so handed the take', async () => {
    await updateConfig({ stt: { engine: 'qwen' } });
    mac.heardAt = Date.now();
    bridgeRequest.mockImplementation(async (_h: string, cmd: string) => { if (cmd === 'ping') throw new Error('timed out'); return new Promise(() => {}); });
    transcribeAudio.mockResolvedValue({ text: 'heard here', durationMs: 80 });
    expect((await post({ audio: 'aGVsbG8=', format: 'm4a' })).body).toMatchObject({ text: 'heard here', via: 'local' });
    expect(bridgeRequest.mock.calls.map((c) => c[1])).toEqual(['stt', 'ping']);
  }, 15_000);

  it('waits for a Mac that is only slow: it answers the ping', async () => {
    await updateConfig({ stt: { engine: 'qwen' } });
    mac.heardAt = Date.now() - 1_400;
    const asked = mac.heardAt;
    bridgeRequest.mockImplementation(async (_h: string, cmd: string) => {
      if (cmd === 'ping') { mac.heardAt = Date.now(); return { ok: true }; }
      await vi.waitFor(() => expect(mac.heardAt).not.toBe(asked), 10_000);
      return { ok: true, text: 'the Mac heard', durationMs: 60 };
    });
    expect((await post({ audio: 'aGVsbG8=', format: 'm4a' })).body).toMatchObject({ text: 'the Mac heard', via: 'bridge' });
    expect(transcribeAudio).not.toHaveBeenCalled();
  }, 15_000);

  it('with no engine of its own, a silent Mac is still asked: nothing else could hear it', async () => {
    mac.heardAt = Date.now() - 10_000;
    bridgeRequest.mockResolvedValue({ ok: true, text: 'late words', durationMs: 60 });
    expect((await post({ audio: 'aGVsbG8=', format: 'm4a' })).body).toMatchObject({ via: 'bridge' });
    expect(bridgeRequest.mock.calls.map((c) => c[1])).toEqual(['stt']);
  });

  // Voice stays on the user's own machines: a key in the process env (the old
  // SSM-fed fallback) is never used, only one the person put in config.
  it('never sends audio to the hosted API on a key from the environment', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-from-env');
    bridgeRequest.mockRejectedValue(new Error('bridge offline'));
    hostedTranscribe.mockResolvedValue({ text: 'hosted words', durationMs: 90 });
    const res = await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(res.status).toBe(503);
    expect(hostedTranscribe).not.toHaveBeenCalled();
  });

  it('says the voice model is installing while the companion sets it up', async () => {
    setupStatus.mockReturnValue({ state: 'installing', percent: 40 });
    bridgeRequest.mockRejectedValue(new Error('bridge offline'));
    const res = await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('stt_unavailable');
    expect(res.body.error.message).toContain('still being installed');
    expect(transcribeAudio).not.toHaveBeenCalled();
  });

  it('serves a relayed transcription as via=bridge', async () => {
    bridgeRequest.mockResolvedValue({ ok: true, text: 'relayed words', durationMs: 120 });
    const res = await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ text: 'relayed words', via: 'bridge' });
  });

  // THE LEG THIS FILE EXISTS FOR. The Mac was reached, its engine inspected the
  // file and called it undecodable. That is a verdict about the audio, and it has
  // to reach the phone AS one (4xx) — relaying it as a 503 would tell the phone
  // "transport problem, keep retrying" about a file the Mac has already read.
  it('forwards the Mac verdict on a damaged recording as 422 bad_audio', async () => {
    bridgeRequest.mockResolvedValue({
      ok: false,
      error: '[mov,mp4,m4a,3gp,3g2,mj2 @ 0x9c08] moov atom not found',
    });
    const res = await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('bad_audio');
    expect(res.body.error.message).toContain('damaged');
    expect(res.body.error.message).not.toContain('moov');
    expect(bridgeRequest).toHaveBeenCalledTimes(1);
  });

  it('does not blame the connection when the Mac answered and declined', async () => {
    bridgeRequest.mockResolvedValue({ ok: false, error: 'No STT engine configured' });
    const res = await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('stt_unavailable');
    expect(res.body.error.message).not.toContain('offline');
    expect(res.body.error.message).toContain('try again');
  });

  it('says offline only when the bridge really could not reach the Mac', async () => {
    bridgeRequest.mockRejectedValue(new Error('bridge offline: no live connection for __local__'));
    const res = await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(res.status).toBe(503);
    expect(res.body.error.message).toContain('offline');
  });

  // Skipped by SIZE, not by connectivity, so the notice must claim nothing about
  // the Mac at all — and the relay must not even be attempted.
  it('skips the relay for audio too big for one bridge frame', async () => {
    const audio = 'A'.repeat(4 * 1024 * 1024);
    const res = await post({ audio, format: 'm4a' });
    expect(res.status).toBe(503);
    expect(res.body.error.message).toContain('too long');
    expect(res.body.error.message).not.toContain('offline');
    expect(bridgeRequest).not.toHaveBeenCalled();
  }, 30_000);

  it('with the Mac away, an engine set up on the companion answers as via=local', async () => {
    await updateConfig({ stt: { engine: 'whisper-cpp', openai_api_key: undefined } });
    bridgeRequest.mockRejectedValue(new Error('bridge offline: no live connection for __local__'));
    transcribeAudio.mockResolvedValue({ text: 'local words', durationMs: 80 });
    const res = await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ text: 'local words', via: 'local' });
    expect(hostedTranscribe).not.toHaveBeenCalled();
  });

  it('the Mac first: a companion engine is not used while the Mac answers', async () => {
    await updateConfig({ stt: { engine: 'whisper-cpp', openai_api_key: undefined } });
    bridgeRequest.mockResolvedValue({ ok: true, text: 'mac words', durationMs: 50 });
    const res = await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(res.body).toMatchObject({ text: 'mac words', via: 'bridge' });
    expect(transcribeAudio).not.toHaveBeenCalled();
  });

  it('a companion engine that fails sends the audio nowhere on its own; the hosted API hears it only as the chosen engine', async () => {
    await updateConfig({ stt: { engine: 'whisper-cpp', openai_api_key: 'test-key' } });
    bridgeRequest.mockRejectedValue(new Error('bridge offline'));
    transcribeAudio.mockRejectedValue(new Error('whisper-cli not found'));
    const kept = await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(kept.status).toBe(503);
    expect(kept.body.error.message).toMatch(/choose it in the cloud server's own Settings, Voice$/);
    expect(hostedTranscribe).not.toHaveBeenCalled();

    await updateConfig({ stt: { engine: 'openai', openai_api_key: 'test-key' } });
    bridgeRequest.mockRejectedValue(new Error('bridge offline'));
    transcribeAudio.mockRejectedValue(new Error('whisper-cli not found'));
    hostedTranscribe.mockResolvedValue({ text: 'hosted words', durationMs: 90 });
    const res = await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ text: 'hosted words', via: 'openai' });
  });

  it('a companion engine that calls the audio damaged is the verdict: nothing else is tried', async () => {
    await updateConfig({ stt: { engine: 'whisper-cpp', openai_api_key: 'test-key' } });
    bridgeRequest.mockRejectedValue(new Error('bridge offline'));
    transcribeAudio.mockRejectedValue(new Error('[mov,mp4 @ 0x1] moov atom not found'));
    const res = await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('bad_audio');
    expect(hostedTranscribe).not.toHaveBeenCalled();
  });

  it('a companion engine that failed, with no key, says what failed rather than blaming the Mac', async () => {
    await updateConfig({ stt: { engine: 'whisper-cpp', openai_api_key: undefined } });
    bridgeRequest.mockRejectedValue(new Error('bridge offline'));
    transcribeAudio.mockRejectedValue(new Error('The speech model is still loading'));
    const res = await post({ audio: 'aGVsbG8=', format: 'm4a' });
    expect(res.status).toBe(503);
    expect(res.body.error.message).toBe('The speech model is still loading');
  });
});
