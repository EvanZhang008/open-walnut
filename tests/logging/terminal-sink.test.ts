/**
 * src/logging/terminal-sink.ts, queued mode, in this process: lines go into a shared ring with no
 * system call on the loop thread, a writer thread writes them to the sink's fd (a temp file or a
 * FIFO here), in order, once. The ends of a whole process are in terminal-sink-process.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  writeTerminalLine,
  setTerminalLogMode,
  terminalLogMode,
  flushTerminalLogSync,
  useQueuedTerminalLogUnlessTty,
  terminalWriterSelftest,
  TERMINAL_SINK_VERSION,
  _resetTerminalLogForTesting,
  _terminalLogStateForTesting,
  _killTerminalWriterForTesting,
} from '../../src/logging/terminal-sink.js';

let dir: string;
let file: string;
let fd: number;

beforeEach(async () => {
  await _resetTerminalLogForTesting();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-terminal-sink-'));
  file = path.join(dir, 'stderr.log');
  fd = fs.openSync(file, 'a');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await _resetTerminalLogForTesting();
  fs.closeSync(fd);
  fs.rmSync(dir, { recursive: true, force: true });
});

function written(): string {
  return fs.readFileSync(file, 'utf8');
}

function lines(n: number, tag = 'line', pad = ''): string[] {
  return Array.from({ length: n }, (_, i) => `${tag} ${i}${pad}\n`);
}

/** Spies on every way the loop thread could write synchronously. */
function syncWriteSpies() {
  return [
    vi.spyOn(process.stderr, 'write'),
    vi.spyOn(fs, 'writeSync'),
    vi.spyOn(fs, 'write'),
    vi.spyOn(fs, 'appendFileSync'),
  ];
}

describe('terminal sink, queued mode', () => {
  it('makes no write on the loop thread while lines are logged; the writer thread writes them all, in order', async () => {
    setTerminalLogMode('queued', { fd });
    const spies = syncWriteSpies();
    const all = lines(500);
    for (const l of all) writeTerminalLine(l);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(written()).toBe(all.join('')), { timeout: 5_000, interval: 5 });
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });

  it('a burst far bigger than the ring, stderr taking writes: no write on the loop, nothing dropped', async () => {
    setTerminalLogMode('queued', { fd, ringBytes: 64 * 1024 });
    const spies = syncWriteSpies();
    const all = lines(30_000, 'line', ` ${'z'.repeat(60)}`); // about 2 MB through a 64 KB ring
    for (const l of all) writeTerminalLine(l);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(written().length).toBe(all.join('').length), { timeout: 10_000, interval: 10 });
    expect(written()).toBe(all.join(''));
  });

  it('multi-byte text across many wraps of a small ring arrives byte for byte', async () => {
    setTerminalLogMode('queued', { fd, ringBytes: 64 * 1024 });
    // Test data: 2, 3 and 4 byte UTF-8 characters, so line ends fall at every offset of the ring.
    const all = Array.from({ length: 20_000 }, (_, i) => `${i} caf\u00e9 \u4e2d\u6587 \u{1F600}${'\u00e9'.repeat(i % 7)}\n`);
    // In batches the ring holds with room to spare, each after the last is written: a line that meets
    // the ring's end then goes in with the ring far from full (the path a busy, full ring never takes).
    for (let b = 0; b < all.length; b += 1_000) {
      for (const l of all.slice(b, b + 1_000)) writeTerminalLine(l);
      await vi.waitFor(() => expect(_terminalLogStateForTesting()!.ringBytes).toBe(0), { timeout: 5_000, interval: 2 });
    }
    const want = Buffer.from(all.join(''));
    await vi.waitFor(() => expect(fs.statSync(file).size).toBe(want.length), { timeout: 10_000, interval: 10 });
    expect(fs.readFileSync(file).equals(want)).toBe(true);
  });

  it('the synchronous flush returns with every line written once, in order, while the writer thread is busy', () => {
    setTerminalLogMode('queued', { fd, ringBytes: 64 * 1024 });
    const all = lines(30_000, 'line', ` ${'z'.repeat(60)}`);
    for (const l of all) writeTerminalLine(l);
    flushTerminalLogSync();
    // No wait: the flush took the ring from the writer between two of its chunks and wrote the rest.
    expect(written()).toBe(all.join(''));
    writeTerminalLine('after\n');
    flushTerminalLogSync();
    expect(written()).toBe(`${all.join('')}after\n`);
  });

  it('a stuck stderr: the loop never waits, the oldest waiting lines go, and the note says why and how many', async () => {
    const fifo = path.join(dir, 'fifo');
    execFileSync('mkfifo', [fifo]);
    const reader = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const writer = fs.openSync(fifo, fs.constants.O_WRONLY);
    try {
      setTerminalLogMode('queued', { fd: writer, ringBytes: 64 * 1024, overflowMaxBytes: 256 * 1024 });
      const spies = syncWriteSpies();
      const total = 20_000; // about 1.4 MB, the pipe takes about 64 KB and nobody reads it
      // Nobody reads the pipe yet: a write to it from the loop thread would never return, and this
      // test would end on its own timeout. The loop thread only copies bytes (the writer thread blocks).
      for (let i = 0; i < total; i++) writeTerminalLine(`${i} ${'y'.repeat(60)}\n`);
      for (const s of spies) expect(s).not.toHaveBeenCalled();
      const state = _terminalLogStateForTesting()!;
      expect(state.overflowBytes).toBeLessThanOrEqual(256 * 1024 + 200);
      // Now read the pipe: what arrives is the oldest lines the pipe and ring held, a note, then the newest, in order.
      let got = '';
      const buf = Buffer.alloc(1 << 16);
      const deadline = Date.now() + 10_000;
      while (!got.includes(`${total - 1} `) && Date.now() < deadline) {
        try {
          const n = fs.readSync(reader, buf, 0, buf.length, null);
          got += buf.subarray(0, n).toString();
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EAGAIN') throw err;
          await new Promise((r) => setTimeout(r, 5));
        }
      }
      const out = got.split('\n').filter(Boolean);
      const notes = out.filter((l) => l.startsWith('[logging]'));
      expect(notes.length).toBeGreaterThanOrEqual(1);
      let told = 0;
      for (const n of notes) {
        const m = /^\[logging\] the terminal copy of the log dropped (\d+) lines?: more than 256 KB waited for stderr, which was not taking writes$/.exec(n);
        expect(m, n).not.toBeNull();
        told += Number(m![1]);
      }
      const kept = out.filter((l) => !l.startsWith('[logging]')).map((l) => Number(l.split(' ')[0]));
      // In order, none twice, and every line is either kept or counted in a note.
      expect(kept).toEqual([...kept].sort((a, b) => a - b));
      expect(new Set(kept).size).toBe(kept.length);
      expect(kept.length + told).toBe(total);
      expect(kept.at(-1)).toBe(total - 1);
    } finally {
      await _resetTerminalLogForTesting();
      fs.closeSync(writer);
      fs.closeSync(reader);
    }
  });

  it('a stderr read in bursts while lines pour in: in order, none twice, every line kept or counted', async () => {
    const fifo = path.join(dir, 'fifo');
    execFileSync('mkfifo', [fifo]);
    const reader = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const writer = fs.openSync(fifo, fs.constants.O_WRONLY);
    const buf = Buffer.alloc(32 * 1024);
    let got = '';
    const readSome = (max: number) => {
      try {
        const n = fs.readSync(reader, buf, 0, Math.min(max, buf.length), null);
        got += buf.subarray(0, n).toString();
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EAGAIN') throw err;
      }
    };
    try {
      // A ring and a bound small enough that lines are moved in part and dropped while the reader takes some.
      setTerminalLogMode('queued', { fd: writer, ringBytes: 64 * 1024, overflowMaxBytes: 128 * 1024 });
      let next = 0;
      for (let round = 0; round < 30; round++) {
        for (let i = 0; i < 1_500; i++) writeTerminalLine(`${next++} ${'w'.repeat(i % 97)}\n`);
        await new Promise((r) => setTimeout(r, 2));
        readSome(32 * 1024);
      }
      const deadline = Date.now() + 10_000;
      while (!got.includes(`\n${next - 1} `) && Date.now() < deadline) {
        readSome(buf.length);
        await new Promise((r) => setTimeout(r, 2));
      }
      const out = got.split('\n').filter(Boolean);
      let told = 0;
      const kept: number[] = [];
      for (const l of out) {
        const m = /^\[logging\] the terminal copy of the log dropped (\d+) lines?: more than 128 KB waited for stderr, which was not taking writes$/.exec(l);
        if (m) { told += Number(m[1]); continue; }
        expect(l, 'a whole line, never one cut or glued').toMatch(/^\d+ w*$/);
        kept.push(Number(l.split(' ')[0]));
      }
      expect(kept).toEqual([...kept].sort((a, b) => a - b));
      expect(new Set(kept).size).toBe(kept.length);
      expect(kept.length + told).toBe(next);
      expect(told).toBeGreaterThan(0);
    } finally {
      await _resetTerminalLogForTesting();
      fs.closeSync(writer);
      fs.closeSync(reader);
    }
  });

  it.skipIf(!fs.existsSync('/dev/full'))('a write that fails for good (ENOSPC) counts its lines, and a failed drop note carries its count on', async () => {
    const full = fs.openSync('/dev/full', 'w');
    try {
      setTerminalLogMode('queued', { fd: full });
      for (const l of lines(100)) writeTerminalLine(l);
      await vi.waitFor(() => expect(_terminalLogStateForTesting()!.lost).toBe(100), { timeout: 5_000, interval: 5 });
      // The next line takes the count into a note; that write fails too: 100 plus the one line.
      writeTerminalLine('one more\n');
      expect(_terminalLogStateForTesting()!.lost).toBe(0);
      await vi.waitFor(() => expect(_terminalLogStateForTesting()!.lost).toBe(101), { timeout: 5_000, interval: 5 });
    } finally {
      await _resetTerminalLogForTesting();
      fs.closeSync(full);
    }
  });

  it('a writer thread that does not start: direct writes, said once', () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    setTerminalLogMode('queued', { fd, startWorker: () => { throw new Error('no threads here'); } });
    expect(terminalLogMode()).toBe('direct');
    writeTerminalLine('a\n');
    expect(stderrSpy.mock.calls.map((c) => String(c[0]))).toEqual([
      '[logging] the terminal log writer thread did not start (no threads here); log lines are written directly\n',
      'a\n',
    ]);
  });

  it('a writer thread that dies: what it left is written, later lines go direct, said once', async () => {
    setTerminalLogMode('queued', { fd, workerSource: "throw new Error('writer broke')" });
    const before = lines(50, 'before');
    for (const l of before) writeTerminalLine(l);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await vi.waitFor(() => expect(terminalLogMode()).toBe('direct'), { timeout: 5_000, interval: 5 });
    expect(written()).toBe(before.join(''));
    writeTerminalLine('after\n');
    const said = stderrSpy.mock.calls.map((c) => String(c[0]));
    expect(said).toHaveLength(2);
    expect(said[0]).toMatch(/^\[logging\] the terminal log writer thread stopped \((error: writer broke|exit 1)\); log lines are written directly from here\n$/);
    expect(said[1]).toBe('after\n');
  });

  it('a writer thread killed while running: same, nothing lost', async () => {
    setTerminalLogMode('queued', { fd });
    const before = lines(200, 'before');
    for (const l of before) writeTerminalLine(l);
    await vi.waitFor(() => expect(written()).toBe(before.join('')), { timeout: 5_000, interval: 5 });
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await _killTerminalWriterForTesting();
    await vi.waitFor(() => expect(terminalLogMode()).toBe('direct'), { timeout: 5_000, interval: 5 });
    writeTerminalLine('after\n');
    expect(written()).toBe(before.join(''));
    expect(stderrSpy.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.stringMatching(/^\[logging\] the terminal log writer thread stopped \(exit \d+\)/),
      'after\n',
    ]);
  });

  it('the exit listener writes what is left and turns direct', () => {
    setTerminalLogMode('queued', { fd, ringBytes: 64 * 1024 });
    const all = lines(20_000);
    for (const l of all) writeTerminalLine(l);
    const onExit = process.listeners('exit').find((fn) => fn.name === 'onExit');
    expect(onExit).toBeDefined();
    (onExit as () => void)();
    expect(written()).toBe(all.join(''));
    expect(terminalLogMode()).toBe('direct');
  });

  it('a second copy of the module (a plugin bundle) shares the one ring', async () => {
    setTerminalLogMode('queued', { fd });
    vi.resetModules();
    const copy = await import('../../src/logging/terminal-sink.js');
    expect(copy.writeTerminalLine).not.toBe(writeTerminalLine);
    expect(copy.terminalLogMode()).toBe('queued');
    const stderrSpy = vi.spyOn(process.stderr, 'write');
    for (let i = 0; i < 10; i++) (i % 2 ? copy.writeTerminalLine : writeTerminalLine)(`line ${i}\n`);
    expect(stderrSpy).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(written()).toBe(lines(10).join('')), { timeout: 5_000, interval: 5 });
  });

  it('a copy that finds a sink of another version stays direct and leaves it alone', async () => {
    const key = Symbol.for('open-walnut.terminalLogSink');
    const g = globalThis as Record<symbol, unknown>;
    const ours = g[key];
    const old = { version: TERMINAL_SINK_VERSION - 1, mode: 'queued', queue: [] };
    g[key] = old;
    try {
      vi.resetModules();
      const copy = await import('../../src/logging/terminal-sink.js');
      expect(copy.terminalLogMode()).toBe('direct');
      copy.setTerminalLogMode('queued', { fd });
      expect(copy.terminalLogMode()).toBe('direct');
      const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      copy.writeTerminalLine('direct\n');
      expect(stderrSpy).toHaveBeenCalledWith('direct\n');
      expect(g[key]).toBe(old);
    } finally {
      g[key] = ours;
    }
  });
});

describe('terminal sink, direct mode and the server switch', () => {
  it('direct mode (the default) writes each line to process.stderr at once', () => {
    expect(terminalLogMode()).toBe('direct');
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    writeTerminalLine('now\n');
    expect(stderrSpy).toHaveBeenCalledWith('now\n');
  });

  it('a server whose stderr is a terminal stays direct; otherwise it queues', () => {
    expect(useQueuedTerminalLogUnlessTty(true)).toBe('direct');
    expect(useQueuedTerminalLogUnlessTty(false)).toBe('queued');
  });

  it('going back to direct writes what is left first', () => {
    setTerminalLogMode('queued', { fd });
    writeTerminalLine('q\n');
    setTerminalLogMode('direct');
    expect(written()).toBe('q\n');
  });

  it('the selftest of the compiled binary passes here too', async () => {
    await expect(terminalWriterSelftest(2_000)).resolves.toBe('2000 lines through a writer thread');
  });
});
