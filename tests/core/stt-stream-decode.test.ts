/**
 * A take decoded as it arrives (src/core/stt/stream-decode.ts): what it has
 * decoded never changes as bytes arrive, and once closed it is exactly the
 * whole file's decode, so the stop of a long take decodes only its last bytes.
 * Real ffmpeg on a real WebM/Opus file; nothing is played.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { StreamDecoder, canStream } from '../../src/core/stt/stream-decode.js';
import { decodeToPcm } from '../../src/core/stt/audio-convert.js';
import { speechPcm, RATE } from '../helpers/speech-pcm.js';

const hasOpus = (() => {
  const run = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  return run.status === 0 && /libopus/.test(run.stdout);
})();

/** `pcm` as a streaming WebM/Opus file, the kind a browser recorder writes. */
function webmOpus(pcm: Int16Array): Buffer {
  return execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0',
    '-c:a', 'libopus', '-b:a', '32k', '-f', 'webm', 'pipe:1',
  ], { input: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), maxBuffer: 64 * 1024 * 1024 });
}

const bytesOf = (pcm: Int16Array) => Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);

describe('which formats are decoded as they arrive', () => {
  it('only a recorder WebM: a file whose index sits at its end (mp4) or that needs no ffmpeg (wav, caf) is decoded whole', () => {
    expect(canStream('webm')).toBe(true);
    for (const f of ['mp4', 'm4a', 'wav', 'caf', 'ogg', 'mp3']) expect(canStream(f)).toBe(false);
  });
});

describe.skipIf(!hasOpus)('a WebM decoded as it arrives', () => {
  it('ends exactly as the whole file decodes, and what it decoded on the way never changes', async () => {
    const file = webmOpus(speechPcm(90, 7));
    const whole = await decodeToPcm(file, 'webm');
    const d = new StreamDecoder('webm');
    const step = Math.ceil(file.length / 12);
    const seen: Int16Array[] = [];
    let sent = 0;
    while (sent < file.length - step) {
      d.write(file.subarray(sent, sent + step));
      sent += step;
      await new Promise((r) => setTimeout(r, 30));
      seen.push(d.pcmFrom(0));
    }
    await expect.poll(() => d.samples, { timeout: 10_000 }).toBeGreaterThan(30 * RATE);
    const before = d.pcmFrom(0);
    const out = await d.finish(file.subarray(sent), 30_000);
    expect(out).not.toBeNull();
    expect(bytesOf(out!).equals(bytesOf(whole))).toBe(true);
    for (const s of [...seen, before]) expect(bytesOf(s).equals(bytesOf(whole.subarray(0, s.length)))).toBe(true);
    // Read from a later sample, the same samples.
    const later = d.pcmFrom(20 * RATE);
    expect(bytesOf(later).equals(bytesOf(whole.subarray(20 * RATE)))).toBe(true);
  }, 60_000);

  it('a file that is not WebM fails, and says so, so the take decodes its file whole', async () => {
    const d = new StreamDecoder('webm');
    d.write(Buffer.from('not audio at all '.repeat(4000)));
    expect(await d.finish(Buffer.alloc(0), 20_000)).toBeNull();
    expect(d.failed).toBeTruthy();
  }, 30_000);

  it('stopped, its ffmpeg is gone and nothing it decoded is handed out', async () => {
    const file = webmOpus(speechPcm(20, 8));
    const d = new StreamDecoder('webm');
    d.write(file.subarray(0, file.length >> 1));
    expect(d.pid).toBeGreaterThan(1);
    d.stop();
    await d.ended();
    expect(d.pid).toBeUndefined();
    expect(await d.finish(file.subarray(file.length >> 1), 5000)).toBeNull();
    // Writing after the stop is a no-op, never a crash on a closed pipe.
    d.write(file.subarray(0, 100));
  }, 30_000);
});
