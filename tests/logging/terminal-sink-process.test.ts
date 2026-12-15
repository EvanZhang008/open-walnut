/**
 * src/logging/terminal-sink.ts in real bun processes whose stderr is a regular file, as a launcher
 * redirects the server's: the ends a process can take, and the lines each must leave on disk.
 *
 * The one that started this file (review r1, M1): a process logs a line, then in the next turn
 * logs "about to call the thing that hangs" and hangs; a deploy then SIGKILLs it. Direct writes
 * left both lines in the file. The queued copy must too: those are the lines that name what hung.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const SINK = path.resolve(import.meta.dirname, '../../src/logging/terminal-sink.ts');
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-terminal-proc-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function script(body: string): string {
  const file = path.join(dir, 'child.ts');
  fs.writeFileSync(file, `import * as sink from ${JSON.stringify(SINK)}\nsink.setTerminalLogMode('queued')\n${body}\n`);
  return file;
}

/** Runs `body` to its end in a bun process whose stderr is a regular file. */
function run(body: string): { stderr: string; status: number | null } {
  const out = path.join(dir, 'stderr.log');
  const errFd = fs.openSync(out, 'w');
  try {
    const r = spawnSync(process.execPath, [script(body)], { stdio: ['ignore', 'ignore', errFd], timeout: 30_000 });
    return { stderr: fs.readFileSync(out, 'utf8'), status: r.status };
  } finally {
    fs.closeSync(errFd);
  }
}

const N = 500;
const burst = `for (let i = 0; i < ${N}; i++) sink.writeTerminalLine(\`seq \${i}\\n\`)`;
const all = Array.from({ length: N }, (_, i) => `seq ${i}\n`).join('');

describe('the terminal copy of the log in a real process', () => {
  it('a hang ended by SIGKILL keeps the line logged just before the hang', async () => {
    const out = path.join(dir, 'stderr.log');
    const errFd = fs.openSync(out, 'w');
    const child = spawn(process.execPath, [script(
      "sink.writeTerminalLine('turn 1 line\\n')\n" +
      "setTimeout(() => { sink.writeTerminalLine('turn 2: about to call the thing that hangs\\n'); for (;;) {} }, 50)",
    )], { stdio: ['ignore', 'ignore', errFd] });
    fs.closeSync(errFd);
    try {
      // The child's loop is held for good from turn 2 on: only a thread that needs no loop writes now.
      const deadline = Date.now() + 5_000;
      while (!fs.readFileSync(out, 'utf8').includes('turn 2') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    } finally {
      child.kill('SIGKILL');
      await new Promise((r) => child.once('exit', r));
    }
    expect(fs.readFileSync(out, 'utf8')).toBe('turn 1 line\nturn 2: about to call the thing that hangs\n');
  });

  it('100,000 lines in one turn, stderr taking writes: every line, in order, no drop note', () => {
    const r = run(`for (let i = 0; i < 100000; i++) sink.writeTerminalLine(\`seq \${i} ${'x'.repeat(60)}\\n\`)`);
    expect(r.status).toBe(0);
    const lines = r.stderr.split('\n').filter(Boolean);
    expect(lines.filter((l) => l.startsWith('[logging]'))).toEqual([]);
    expect(lines).toHaveLength(100_000);
    expect(lines.every((l, i) => l.startsWith(`seq ${i} `))).toBe(true);
  });

  it('process.exit in the turn of a big burst: every line once, in order', () => {
    const r = run(`for (let i = 0; i < 100000; i++) sink.writeTerminalLine(\`seq \${i}\\n\`)\nprocess.exit(3)`);
    expect(r.status).toBe(3);
    expect(r.stderr).toBe(Array.from({ length: 100_000 }, (_, i) => `seq ${i}\n`).join(''));
  });

  it('an uncaught exception handled as the server does: the earlier lines, then the crash line', () => {
    // web/server.ts: flushTerminalLogSync(), then exitLog (a direct console.error and a logged line), then exit.
    const r = run(
      "process.on('uncaughtException', (err) => { sink.flushTerminalLogSync(); process.stderr.write(`SERVER EXIT: ${err.message}\\n`); sink.writeTerminalLine('logged SERVER EXIT\\n'); process.exit(1) })\n" +
      `setTimeout(() => { ${burst}; throw new Error('boom') }, 1)`,
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(`${all}SERVER EXIT: boom\nlogged SERVER EXIT\n`);
  });

  it('a natural end whose beforeExit logs: the line lands and the process ends', () => {
    const r = run(`let n = 0\nprocess.on('beforeExit', () => { n++; sink.writeTerminalLine(\`beforeExit \${n}\\n\`) })\n${burst}`);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe(`${all}beforeExit 1\n`);
  });

  it('a stderr whose reader is gone (EPIPE) ends the copy without ending the process', () => {
    const file = script(`${burst}\nsetTimeout(() => { ${burst}; process.stdout.write('alive\\n') }, 300)`);
    const out = path.join(dir, 'stdout.log');
    const status = path.join(dir, 'status');
    // stderr is a pipe whose reader (head) takes one byte and leaves; stdout goes to a file.
    const r = spawnSync('sh', ['-c', `( ${JSON.stringify(process.execPath)} ${JSON.stringify(file)} 2>&1 1>${JSON.stringify(out)}; echo $? > ${JSON.stringify(status)} ) | head -c 1 >/dev/null`], { timeout: 30_000 });
    expect(r.status).toBe(0);
    expect(fs.readFileSync(status, 'utf8').trim()).toBe('0');
    expect(fs.readFileSync(out, 'utf8')).toBe('alive\n');
  });
});
