/**
 * A take's audio decoded as it arrives, so its stop decodes only the last bytes.
 *
 * 2026-11-30, measured on the user's own takes: the stop of a long take waited
 * for ffmpeg to decode the whole clip again (3.3 s for a 13.7 minute take, on
 * top of hearing its tail), and that wait grew with every minute recorded. One
 * ffmpeg per take reads the appended bytes from a pipe instead; what it has
 * written never changes as more arrives, and once the rest is sent and the pipe
 * closed it is byte for byte the whole file's decode (20 ms for the same take).
 *
 * Only formats ffmpeg reads from a growing pipe are streamed (a recorder's
 * WebM); any failure leaves the take to decode its file whole, as before.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { sttSpawnEnv } from './spawn-env.js';
import { SAMPLE_RATE } from './wav-segment.js';

/** Formats a recorder writes front to back, which ffmpeg decodes from a pipe as they grow. */
const STREAMABLE = new Set(['webm']);

export function canStream(format: string): boolean {
  return STREAMABLE.has(format);
}

export class StreamDecoder {
  private readonly child: ChildProcess;
  private pcm = Buffer.alloc(0);
  private bytes = 0;
  private stderr = '';
  private readonly exited: Promise<number | null>;
  /** Set once the last bytes were sent: only then may ffmpeg end. */
  private ending = false;
  /** Why this decoder can no longer be trusted; null while it works. */
  failed: string | null = null;

  /** `onChange` is told each time more samples are decoded, and once when the decoder fails. */
  constructor(format: string, private readonly onChange?: () => void) {
    this.child = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-f', format, '-i', 'pipe:0',
      // The same output as audio-convert.ts writes: 16 kHz mono 16-bit.
      '-ar', String(SAMPLE_RATE), '-ac', '1', '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1',
    ], { stdio: ['pipe', 'pipe', 'pipe'], env: sttSpawnEnv() });
    this.exited = new Promise((resolve) => {
      this.child.on('error', (err) => { this.fail(err.message); resolve(null); });
      this.child.once('close', (code) => {
        // An ffmpeg that ends before the take did (killed, crashed, or gave up on the pipe) decoded
        // only part of it: what it wrote must not stand for the whole clip.
        if (!this.ending) this.fail(`ffmpeg ended (${code}) before the take did${this.stderr ? `: ${this.stderr.trim()}` : ''}`);
        resolve(code);
      });
    });
    this.child.stdout!.on('data', (chunk: Buffer) => this.keep(chunk));
    this.child.stderr!.on('data', (chunk: Buffer) => { this.stderr = (this.stderr + chunk.toString()).slice(-2000); });
    // A broken pipe (ffmpeg gone) is a failure of this decoder, never of the server.
    for (const stream of [this.child.stdin!, this.child.stdout!, this.child.stderr!]) stream.on('error', (err) => this.fail(err.message));
  }

  /** Feeds the next bytes of the file. Never waits: Node holds what ffmpeg has not read yet. */
  write(bytes: Buffer): void {
    if (this.failed || !bytes.length) return;
    this.child.stdin!.write(bytes);
  }

  /** Samples decoded so far. They never change as more bytes arrive. */
  get samples(): number {
    return Math.floor(this.bytes / 2);
  }

  /** A copy of the samples decoded so far, from sample `from` on. */
  pcmFrom(from = 0): Int16Array {
    const start = Math.min(this.samples, Math.max(0, Math.floor(from))) * 2;
    // A copy, not pooled, so the samples start 2-byte aligned and later growth cannot move them.
    const out = Buffer.alloc(this.samples * 2 - start);
    this.pcm.copy(out, 0, start, this.samples * 2);
    return new Int16Array(out.buffer, out.byteOffset, out.length / 2);
  }

  /**
   * Sends the file's last bytes, closes the pipe and returns its whole decode,
   * or null when ffmpeg failed or took longer than `timeoutMs`.
   */
  async finish(rest: Buffer, timeoutMs: number): Promise<Int16Array | null> {
    if (this.failed) return null;
    this.ending = true;
    if (rest.length) this.child.stdin!.write(rest);
    this.child.stdin!.end();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const code = await Promise.race([
      this.exited,
      new Promise<'late'>((r) => { timer = setTimeout(() => r('late'), timeoutMs); timer.unref?.(); }),
    ]).finally(() => clearTimeout(timer));
    if (code === 'late') { this.fail(`no end after ${timeoutMs} ms`); return null; }
    if (code !== 0) { this.fail(`ffmpeg exited ${code}${this.stderr ? `: ${this.stderr.trim()}` : ''}`); return null; }
    if (this.failed) return null;
    // Done: no more growth can move these bytes, so the whole decode is handed out without a copy.
    return new Int16Array(this.pcm.buffer, this.pcm.byteOffset, this.samples);
  }

  /** Its ffmpeg's process id, while it runs (tests check that a dropped take leaves none). */
  get pid(): number | undefined {
    return this.child.exitCode === null && this.child.signalCode === null ? this.child.pid : undefined;
  }

  /** Resolves once its ffmpeg has exited. */
  ended(): Promise<unknown> {
    return this.exited;
  }

  /** Ends the decoder now; nothing it decoded is used afterwards. */
  stop(): void {
    this.fail('stopped');
  }

  private fail(why: string): void {
    if (this.failed) return;
    this.failed = why;
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL');
    this.onChange?.();
  }

  private keep(chunk: Buffer): void {
    if (this.bytes + chunk.length > this.pcm.length) {
      // Not zeroed: every byte read was written (pcmFrom stops at this.bytes).
      const grown = Buffer.allocUnsafeSlow(Math.max(this.bytes + chunk.length, this.pcm.length * 2, 1 << 20));
      this.pcm.copy(grown, 0, 0, this.bytes);
      this.pcm = grown;
    }
    chunk.copy(this.pcm, this.bytes);
    this.bytes += chunk.length;
    if (!this.failed) this.onChange?.();
  }
}
