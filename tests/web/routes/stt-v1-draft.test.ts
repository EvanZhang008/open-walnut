/**
 * POST /api/v1/stt/draft: the phone's live words while a voice mode take records.
 * A preview pass on the user's own engine; never the hosted API, never kept.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants());

const transcribeAudio = vi.fn();
const prewarmSttEngines = vi.fn();
vi.mock('../../../src/core/stt/index.js', () => ({
  prewarmSttEngines: (...args: unknown[]) => prewarmSttEngines(...args),
  transcribeAudio: (...args: unknown[]) => transcribeAudio(...args),
}));

const hostedTranscribe = vi.fn();
vi.mock('../../../src/core/stt/engine-openai.js', () => ({
  createOpenAiEngine: () => ({ name: 'openai', transcribe: (...args: unknown[]) => hostedTranscribe(...args) }),
}));

const ingestAudio = vi.fn();
vi.mock('../../../src/core/stt/voice-archive.js', () => ({
  ingestAudio: (...args: unknown[]) => ingestAudio(...args),
  saveText: vi.fn(),
}));

let follower = false;
vi.mock('../../../src/core/server-role.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isFollower: () => follower,
}));

const bridgeRequest = vi.fn();
let macCaps: string[] = [];
vi.mock('../../../src/web/ws/bridge-registry.js', () => ({
  bridgeRequest: (...args: unknown[]) => bridgeRequest(...args),
  bridgeHasCapability: (_host: string, cap: string) => macCaps.includes(cap),
}));

import express from 'express';
import request from 'supertest';
import { updateConfig } from '../../../src/core/config-manager.js';
import { sttV1Router } from '../../../src/web/routes/stt-v1.js';

function makeApp() {
  const app = express();
  app.use('/api/v1/stt/draft', express.json({ limit: '6mb' }));
  app.use('/api/v1', sttV1Router);
  return app;
}

describe('POST /api/v1/stt/draft', () => {
  beforeEach(async () => {
    transcribeAudio.mockReset();
    hostedTranscribe.mockReset();
    ingestAudio.mockReset();
    bridgeRequest.mockReset();
    prewarmSttEngines.mockReset();
    follower = false;
    macCaps = [];
    await updateConfig({ stt: {} });
  });

  it('answers the words heard so far as a preview, and keeps no recording', async () => {
    transcribeAudio.mockResolvedValue({ text: 'turn on the lights', durationMs: 40 });
    const res = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', language: 'en' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ text: 'turn on the lights', durationMs: 40 });
    const [, req] = transcribeAudio.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(req).toMatchObject({ audio: 'aGVsbG8=', format: 'wav', language: 'en', preview: true });
    expect(req.signal).toBeInstanceOf(AbortSignal);
    expect(ingestAudio).not.toHaveBeenCalled();
  });

  it('hears it in the language set for dictation only when asked to (the web\'s stop word), and a language the body names wins', async () => {
    await updateConfig({ stt: { engine: 'mlx', language: 'zh' } });
    transcribeAudio.mockResolvedValue({ text: '\u505c', durationMs: 12 });
    const heardIn = async (body: Record<string, unknown>) => {
      transcribeAudio.mockClear();
      const res = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', ...body });
      expect(res.status).toBe(200);
      return (transcribeAudio.mock.calls[0] as [unknown, Record<string, unknown>])[1].language;
    };
    // The phone names its own language or none: the setting of this machine is not put on it.
    expect(await heardIn({})).toBeUndefined();
    expect(await heardIn({ configuredLanguage: true })).toBe('zh');
    expect(await heardIn({ configuredLanguage: true, language: 'en' })).toBe('en');
    expect(await heardIn({ configuredLanguage: 'yes' })).toBeUndefined();
    await updateConfig({ stt: { engine: 'mlx', language: '' } });
    expect(await heardIn({ configuredLanguage: true })).toBeUndefined();
  });

  it('forces a language only when the body asks so and names the language itself (the web\'s stop word, read once more as English)', async () => {
    await updateConfig({ stt: { engine: 'mlx', language: 'zh' } });
    transcribeAudio.mockResolvedValue({ text: 'Stop.', durationMs: 12, language: 'English' });
    const heard = async (body: Record<string, unknown>) => {
      transcribeAudio.mockClear();
      const res = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', noContext: true, ...body });
      expect(res.status).toBe(200);
      const { language, forceLanguage } = (transcribeAudio.mock.calls[0] as [unknown, Record<string, unknown>])[1];
      return 'forceLanguage' in (transcribeAudio.mock.calls[0] as [unknown, Record<string, unknown>])[1] ? { language, forceLanguage } : { language };
    };
    expect(await heard({ configuredLanguage: true, language: 'en', forceLanguage: true })).toEqual({ language: 'en', forceLanguage: true });
    // A page from before the flag, and the phone: a language named is a hint, as it was.
    expect(await heard({ configuredLanguage: true, language: 'en' })).toEqual({ language: 'en' });
    expect(await heard({ language: 'en', forceLanguage: 'yes' })).toEqual({ language: 'en' });
    expect(await heard({ language: 'en', forceLanguage: false })).toEqual({ language: 'en' });
    // The language set for dictation is never forced: it is the person's hint for their own takes.
    expect(await heard({ configuredLanguage: true, forceLanguage: true })).toEqual({ language: 'zh' });
    expect(await heard({ forceLanguage: true })).toEqual({ language: undefined });
    expect(await heard({ language: '', forceLanguage: true })).toEqual({ language: undefined });
  });

  it('answers the language the engine read in when the engine says it, and leaves it out otherwise', async () => {
    const answer = async (heard: Record<string, unknown>, body: Record<string, unknown> = {}) => {
      transcribeAudio.mockResolvedValue(heard);
      const res = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', configuredLanguage: true, noContext: true, ...body });
      expect(res.status).toBe(200);
      return res.body;
    };
    // A lone "Stop." the engine took for German (the web's stop word then asks for it again as English).
    expect(await answer({ text: 'Stadt', durationMs: 12, language: 'German' })).toEqual({ text: 'Stadt', durationMs: 12, language: 'German' });
    expect(await answer({ text: 'Stop.', durationMs: 12, language: 'English' }, { language: 'en' })).toEqual({ text: 'Stop.', durationMs: 12, language: 'English' });
    expect((transcribeAudio.mock.calls.at(-1) as [unknown, Record<string, unknown>])[1]).toMatchObject({ language: 'en' });
    // An engine that names no language: the answer is as it was before the field.
    expect(await answer({ text: 'Stop.', durationMs: 12 })).toEqual({ text: 'Stop.', durationMs: 12 });
    expect(await answer({ text: 'Stop.', durationMs: 12, language: '' })).toEqual({ text: 'Stop.', durationMs: 12 });
    // A finished take says both.
    expect(await answer({ text: 'Stop.', durationMs: 12, language: 'English' }, { final: true })).toEqual({ text: 'Stop.', durationMs: 12, language: 'English', final: true });
  });

  it('hears a clip without the vocabulary only when asked to (the web\'s stop word: one short word comes back empty with it)', async () => {
    transcribeAudio.mockResolvedValue({ text: 'Stop.', durationMs: 12 });
    const options = async (body: Record<string, unknown>) => {
      transcribeAudio.mockClear();
      const res = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', ...body });
      expect(res.status).toBe(200);
      return (transcribeAudio.mock.calls[0] as unknown[])[2];
    };
    expect(await options({})).toEqual({});
    expect(await options({ noContext: true })).toEqual({ noContext: true });
    expect(await options({ noContext: 'yes' })).toEqual({});
    expect(await options({ noContext: false })).toEqual({});
  });

  it('never bills the hosted API for a draft, even with a key the person gave', async () => {
    await updateConfig({ stt: { engine: 'mlx', openai_api_key: 'test-key' } });
    transcribeAudio.mockRejectedValue(new Error('The speech model is still loading'));
    hostedTranscribe.mockResolvedValue({ text: 'hosted words', durationMs: 7 });
    const res = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('stt_unavailable');
    expect(hostedTranscribe).not.toHaveBeenCalled();
  });

  it('hears a take whose closing pause is waited out as a finished one, and says so', async () => {
    transcribeAudio.mockResolvedValue({ text: 'turn on the lights', durationMs: 40 });
    const res = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', final: true });
    expect(res.body).toEqual({ text: 'turn on the lights', durationMs: 40, final: true });
    expect((transcribeAudio.mock.calls[0] as [unknown, Record<string, unknown>])[1]).toMatchObject({ preview: false });

    follower = true;
    macCaps = ['stt-preview-v1'];
    bridgeRequest.mockResolvedValue({ ok: true, text: 'words from the Mac', durationMs: 12 });
    const relayed = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', final: true });
    expect(relayed.body).toMatchObject({ text: 'words from the Mac', final: true });
    expect((bridgeRequest.mock.calls[0] as [string, string, Record<string, unknown>])[2]).not.toHaveProperty('preview');
  });

  it('a warm-up answers at once while the engine still loads; a companion with no engine loads none', async () => {
    prewarmSttEngines.mockReturnValue(new Promise(() => {}));
    expect((await request(makeApp()).post('/api/v1/stt/warmup').send({})).body).toEqual({ ok: true });
    expect(prewarmSttEngines).toHaveBeenCalledTimes(1);
    follower = true;
    // An earlier test's engine stays in the settings (they merge): name none.
    await updateConfig({ stt: { engine: '' as never } });
    expect((await request(makeApp()).post('/api/v1/stt/warmup').send({})).body).toEqual({ ok: true });
    expect(prewarmSttEngines).toHaveBeenCalledTimes(1);
  });

  it('rejects a missing take, an unknown format and a draft past its cap before any engine runs', async () => {
    const app = makeApp();
    expect((await request(app).post('/api/v1/stt/draft').send({ format: 'wav' })).status).toBe(400);
    expect((await request(app).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'exe' })).status).toBe(400);
    const big = await request(app).post('/api/v1/stt/draft').send({ audio: 'a'.repeat(3 * 1024 * 1024 + 4), format: 'wav' });
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe('too_large');
    expect(transcribeAudio).not.toHaveBeenCalled();
  });
  it('a primary whose engine is the hosted API answers no live words instead of billing for them', async () => {
    await updateConfig({ stt: { engine: 'openai', openai_api_key: 'test-key' } });
    const res = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav' });
    expect(res.status).toBe(503);
    expect(transcribeAudio).not.toHaveBeenCalled();
    expect(hostedTranscribe).not.toHaveBeenCalled();
  });

  it('on the companion a draft rides the relay to a Mac whose daemon carries the draft flag, as a short preview', async () => {
    follower = true;
    macCaps = ['stt-preview-v1'];
    bridgeRequest.mockResolvedValue({ ok: true, text: 'words from the Mac', durationMs: 12 });
    const res = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', language: 'en' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ text: 'words from the Mac', durationMs: 12 });
    const [host, kind, payload, timeout] = bridgeRequest.mock.calls[0] as [string, string, Record<string, unknown>, number];
    expect([host, kind]).toEqual(['__local__', 'stt']);
    expect(payload).toMatchObject({ audio: 'aGVsbG8=', format: 'wav', language: 'en', preview: true });
    expect(payload).not.toHaveProperty('noContext');
    expect(timeout).toBeLessThanOrEqual(15_000);
    expect(transcribeAudio).not.toHaveBeenCalled();
    expect(hostedTranscribe).not.toHaveBeenCalled();
  });

  it('on the companion a clip of one short word asks the Mac to hear it without the vocabulary', async () => {
    follower = true;
    macCaps = ['stt-preview-v1'];
    bridgeRequest.mockResolvedValue({ ok: true, text: 'Stop.', durationMs: 12 });
    const res = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', noContext: true });
    expect(res.body).toEqual({ text: 'Stop.', durationMs: 12 });
    expect((bridgeRequest.mock.calls[0] as [string, string, Record<string, unknown>])[2]).toMatchObject({ preview: true, noContext: true });
  });

  it('on the companion the language the Mac\'s engine read in comes back with its words; a Mac that does not say leaves it out', async () => {
    follower = true;
    macCaps = ['stt-preview-v1'];
    bridgeRequest.mockResolvedValue({ ok: true, text: 'slaap', durationMs: 12, language: 'Dutch' });
    const res = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', noContext: true });
    expect(res.body).toEqual({ text: 'slaap', durationMs: 12, language: 'Dutch' });
    // Asked again as English: the language rides the relay as any language the body names.
    bridgeRequest.mockResolvedValue({ ok: true, text: 'Stop.', durationMs: 12, language: 'English' });
    const again = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', noContext: true, language: 'en' });
    expect(again.body).toEqual({ text: 'Stop.', durationMs: 12, language: 'English' });
    expect((bridgeRequest.mock.calls.at(-1) as [string, string, Record<string, unknown>])[2]).toMatchObject({ language: 'en', noContext: true });
    expect((bridgeRequest.mock.calls.at(-1) as [string, string, Record<string, unknown>])[2]).not.toHaveProperty('forceLanguage');
    // Forced, as the page asks for that second read: the flag rides the relay too, and only then.
    await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', noContext: true, language: 'en', forceLanguage: true });
    expect((bridgeRequest.mock.calls.at(-1) as [string, string, Record<string, unknown>])[2]).toMatchObject({ language: 'en', forceLanguage: true, noContext: true });
    await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', noContext: true, configuredLanguage: true, forceLanguage: true });
    expect((bridgeRequest.mock.calls.at(-1) as [string, string, Record<string, unknown>])[2]).not.toHaveProperty('forceLanguage');
    // A Mac whose Walnut is older: no language, so the page asks for no second read.
    bridgeRequest.mockResolvedValue({ ok: true, text: 'slaap', durationMs: 12, language: 5 });
    expect((await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav', noContext: true })).body).toEqual({ text: 'slaap', durationMs: 12 });
  });

  it('on the companion a draft never rides the relay to a Mac daemon without the draft flag', async () => {
    follower = true;
    await updateConfig({ stt: { engine: 'mlx' } });
    transcribeAudio.mockResolvedValue({ text: 'companion words', durationMs: 5 });
    const res = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav' });
    expect(res.status).toBe(200);
    expect(res.body.text).toBe('companion words');
    expect(bridgeRequest).not.toHaveBeenCalled();

    // Its own engine down: no live words, and still nothing asked of the Mac.
    transcribeAudio.mockRejectedValue(new Error('The speech model is still loading'));
    const none = await request(makeApp()).post('/api/v1/stt/draft').send({ audio: 'aGVsbG8=', format: 'wav' });
    expect(none.status).toBe(503);
    expect(bridgeRequest).not.toHaveBeenCalled();
  });
});
