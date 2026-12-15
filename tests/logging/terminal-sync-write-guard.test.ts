/**
 * Guard: a log call in the long-running server never writes synchronously on the event loop.
 *
 * 2026-12-15: a 1,392 ms event loop hold after a wake had 75% of its CPU samples in the
 * synchronous stderr write every log line made (subsystem.ts emit -> process.stderr.write; on bun a
 * write(2) on the loop thread, stderr being a regular file launchd redirects to). The terminal copy
 * now goes through src/logging/terminal-sink.ts, queued in the server.
 *
 * The class, not the one call:
 *   1. src/logging writes synchronously (stdio, writeSync, appendFileSync, writeFileSync) only in
 *      its exit flushes, the sink's direct mode (CLI commands, tests, a server in a terminal) and
 *      the sink's writer thread (an eval string run off the loop).
 *   2. In queued mode a burst of log calls through the real logger makes no synchronous write.
 *   3. Every function in src that boots the server (calls web/server.ts startServer) turns queued
 *      mode on after its stop signals are handled and before the boot, or is listed below with why.
 *   4. The server's crash exits write the queue before their SERVER EXIT line.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The JSON file line is logger.ts's (already buffered and written asynchronously): not under test.
vi.mock('../../src/logging/logger.js', () => ({ writeLogEntry: vi.fn() }));

const ROOT = path.resolve(import.meta.dirname, '../..');
const LOGGING_DIR = path.join(ROOT, 'src/logging');

/** A synchronous write call: stdio stream writes, console, and the sync fs writers. */
const SYNC_WRITE = /\bprocess\.(?:stderr|stdout)\.write\s*\(|\bconsole\.(?:log|error|warn|info|debug)\s*\(|\b(?:writeSync|appendFileSync|writeFileSync)\s*\(/g;

/** Where src/logging may write synchronously: file -> the top-level declarations whose text may. */
const ALLOWED: Record<string, string[]> = {
  // The file log's exit flush (beforeExit / exit).
  'logger.ts': ['flushLogBufferSync'],
  // writeTerminalLine: the direct mode. writeAllSync: the loop's drain at exit, a crash or a dead
  // writer (drainSync). noteDirect: the one line saying the writer thread stopped. WRITER_WORKER:
  // the writer thread's source, which runs off the loop.
  'terminal-sink.ts': ['writeTerminalLine', 'writeAllSync', 'noteDirect', 'WRITER_WORKER'],
};

/** Boots of the server that stay direct (as they were before the queue), with why. */
const DIRECT_BOOTS: Record<string, string> = {
  'src/commands/web-ephemeral.ts:runEphemeralChild': 'an agent\'s isolated test server, gone with its test',
  'src/commands/demo-server.ts:runDemoServer': 'the Demo, an isolated server of its own, not the one that held the loop',
  'src/commands/web-trial.ts:runTrialChild': 'the restore drill\'s trial server, one boot that answers the drill',
};

/** The text of the top-level `function name` or `const name`, up to the next top-level declaration. */
function functionBody(src: string, name: string): string {
  const start = src.search(new RegExp(`^(?:export )?(?:(?:async )?function|const) ${name}\\b`, 'm'));
  if (start < 0) return '';
  // A template string (an eval worker's source) runs to its closing backtick at column 0.
  const firstLine = src.slice(start, src.indexOf('\n', start));
  if (firstLine.endsWith('`')) {
    const close = src.indexOf('\n`', start);
    return close < 0 ? src.slice(start) : src.slice(start, close + 2);
  }
  const rest = src.slice(start + 1);
  const next = rest.search(/^(?:export |async |function |const |let |\/\*\*)/m);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

/** Comments out (keeping their line breaks, so line numbers hold). */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ''))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('src/logging writes synchronously only at exit (and in direct mode)', () => {
  it('has no other synchronous write call site', () => {
    const offenders: string[] = [];
    for (const name of fs.readdirSync(LOGGING_DIR).filter((f) => f.endsWith('.ts')).sort()) {
      const src = stripComments(fs.readFileSync(path.join(LOGGING_DIR, name), 'utf8'));
      const allowed = (ALLOWED[name] ?? []).map((fn) => {
        const body = functionBody(src, fn);
        const start = body ? src.indexOf(body) : -1;
        return [start, start + body.length] as const;
      });
      for (const m of src.matchAll(SYNC_WRITE)) {
        if (allowed.some(([a, b]) => a >= 0 && m.index! >= a && m.index! < b)) continue;
        offenders.push(`src/logging/${name}:${src.slice(0, m.index!).split('\n').length} ${m[0]}`);
      }
    }
    expect(offenders, 'a synchronous write in src/logging outside the exit flushes and the direct mode').toEqual([]);
  });

  it('the allowed declarations exist (a rename must not widen the allowance)', () => {
    for (const [name, fns] of Object.entries(ALLOWED)) {
      const src = fs.readFileSync(path.join(LOGGING_DIR, name), 'utf8');
      for (const fn of fns) expect(functionBody(src, fn), `${name} ${fn}`).not.toBe('');
    }
  });

  it('the sink writes stderr from the loop only in direct mode and its one note, and the log line goes through it', () => {
    const sink = stripComments(fs.readFileSync(path.join(LOGGING_DIR, 'terminal-sink.ts'), 'utf8'));
    expect(sink.match(/process\.stderr\.write\s*\(/g)).toHaveLength(2);
    expect(functionBody(sink, 'noteDirect')).toMatch(/process\.stderr\.write\(/);
    expect(functionBody(sink, 'writeTerminalLine')).toMatch(/if \(S\.mode === 'direct'\) \{\s*process\.stderr\.write\(line\)\s*return\s*\}/);
    const subsystem = stripComments(fs.readFileSync(path.join(LOGGING_DIR, 'subsystem.ts'), 'utf8'));
    expect(functionBody(subsystem, 'emit')).toMatch(/writeTerminalLine\(/);
  });
});

describe('a burst of log calls in the server (queued mode)', () => {
  it('makes no synchronous write, and every line reaches stderr in order', async () => {
    const sink = await import('../../src/logging/terminal-sink.js');
    const { createSubsystemLogger } = await import('../../src/logging/subsystem.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-terminal-guard-'));
    const file = path.join(dir, 'stderr.log');
    const fd = fs.openSync(file, 'a');
    try {
      await sink._resetTerminalLogForTesting();
      sink.setTerminalLogMode('queued', { fd });
      expect(sink.terminalLogMode()).toBe('queued');
      const stderrSpy = vi.spyOn(process.stderr, 'write');
      const stdoutSpy = vi.spyOn(process.stdout, 'write');
      const syncSpies = [vi.spyOn(fs, 'writeSync'), vi.spyOn(fs, 'appendFileSync'), vi.spyOn(fs, 'writeFileSync')];
      const log = createSubsystemLogger('guard');
      const n = 300;
      for (let i = 0; i < n; i++) {
        if (i % 3 === 0) log.info(`burst ${i}`, { i });
        else if (i % 3 === 1) log.warn(`burst ${i}`);
        else log.error(`burst ${i}`);
      }
      expect(stderrSpy).not.toHaveBeenCalled();
      expect(stdoutSpy).not.toHaveBeenCalled();
      for (const s of syncSpies) expect(s).not.toHaveBeenCalled();
      await vi.waitFor(() => {
        expect(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)).toHaveLength(n);
      }, { timeout: 5_000, interval: 5 });
      const got = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => Number(/burst (\d+)/.exec(l)?.[1]));
      expect(got).toEqual(Array.from({ length: n }, (_, i) => i));
      expect(stderrSpy).not.toHaveBeenCalled();
      for (const s of syncSpies) expect(s).not.toHaveBeenCalled();
    } finally {
      await sink._resetTerminalLogForTesting();
      fs.closeSync(fd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Every top-level function in src that calls web/server.ts startServer: `file:function` -> its text. */
function serverBoots(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.ts') ? [path.join(d, e.name)] : []);
  for (const file of walk(path.join(ROOT, 'src'))) {
    const rel = path.relative(ROOT, file);
    if (rel === 'src/web/server.ts') continue;
    const src = stripComments(fs.readFileSync(file, 'utf8'));
    if (!/['"](?:\.\.?\/)+(?:web\/)?server\.js['"]/.test(src) || !/\bstartServer\b/.test(src)) continue;
    for (const m of src.matchAll(/(?<![.\w])startServer\s*\(/g)) {
      const before = src.slice(0, m.index!);
      if (/(?:function|async)\s+$/.test(before)) continue; // a definition, not a call
      const decl = [...before.matchAll(/^(?:export )?(?:async )?function (\w+)/gm)].at(-1);
      expect(decl, `${rel}: a startServer call outside any top-level function`).toBeDefined();
      out.set(`${rel}:${decl![1]}`, functionBody(src, decl![1]));
    }
  }
  return out;
}

describe('every server boot turns queued mode on, once its stop signals are handled', () => {
  const boots = serverBoots();

  it('finds the boots (the scan itself works)', () => {
    expect([...boots.keys()]).toEqual(expect.arrayContaining(['src/commands/web.ts:runWeb', 'src/commands/web.ts:runHostReplica']));
    for (const key of Object.keys(DIRECT_BOOTS)) expect(boots.has(key), `${key} is listed as direct but boots no server`).toBe(true);
  });

  for (const [key, body] of boots) {
    if (DIRECT_BOOTS[key]) continue;
    it(key, () => {
      const on = body.indexOf('useQueuedTerminalLogUnlessTty(');
      const boot = body.search(/(?<![.\w])startServer\s*\(/);
      expect(on, `${key} boots the server without useQueuedTerminalLogUnlessTty (or list it in DIRECT_BOOTS with why)`).toBeGreaterThan(-1);
      expect(on).toBeLessThan(boot);
      // After the stop signals are handled: a signal's default end runs no exit listener, so the ring's rest would be lost.
      const armed = body.indexOf('armGracefulSignalExit()');
      expect(armed, `${key} turns queued mode on before it handles its stop signals`).toBeGreaterThan(-1);
      expect(armed).toBeLessThan(on);
    });
  }
});

describe('a crash exit of the server writes the queue before its SERVER EXIT line', () => {
  const server = stripComments(fs.readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8'));
  const install = functionBody(server, 'installExitDiagnostics');

  it('uncaughtException', () => {
    const handler = /process\.on\('uncaughtException', \(err\) => \{([^\n]*)\}\)/.exec(install);
    expect(handler, 'the uncaughtException handler').not.toBeNull();
    expect(handler![1].trim()).toMatch(/^flushTerminalLogSync\(\);\s*exitLog\(/);
  });

  it('the self-raised stop signal (no owner armed): the queue is written before the process kills itself', () => {
    const fatal = /const fatalSignal = [\s\S]*?\n  \}\n/.exec(install);
    expect(fatal, 'fatalSignal').not.toBeNull();
    const flush = fatal![0].indexOf('flushTerminalLogSync()');
    expect(flush).toBeGreaterThan(-1);
    expect(flush).toBeLessThan(fatal![0].indexOf('process.kill(process.pid, name)'));
  });

  it('an unhandled rejection during boot', () => {
    const boot = /if \(!bootCompleted\) \{([\s\S]*?)\}/.exec(install);
    expect(boot, 'the boot-time rejection exit').not.toBeNull();
    expect(boot![1].trim()).toMatch(/^flushTerminalLogSync\(\)\s*exitLog\(/);
  });
});
