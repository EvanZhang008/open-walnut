import { afterEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';

let child: ChildProcess | null = null;
let blocker: Server | null = null;
// The server probes a busy port over HTTP to tell "Walnut is already running"
// from "another program". The blocker never reads, so the probe's socket stays
// open after the child exits and close() would wait on it forever.
const blockerSockets = new Set<Socket>();
let testHome: string | null = null;

async function closeBlocker(): Promise<void> {
  if (!blocker) return;
  const current = blocker;
  blocker = null;
  for (const socket of blockerSockets) socket.destroy();
  blockerSockets.clear();
  await new Promise<void>((resolve) => current.close(() => resolve()));
}

afterEach(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await new Promise((resolve) => child?.once('exit', resolve));
  }
  child = null;
  await closeBlocker();
  if (testHome) await fsp.rm(testHome, { recursive: true, force: true });
  testHome = null;
});

describe('server startup failure lifecycle', () => {
  it('exits promptly and releases its data-directory lock after listen fails', async () => {
    testHome = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-startup-failure-'));
    blocker = createServer((socket) => {
      blockerSockets.add(socket);
      socket.once('close', () => blockerSockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      blocker!.once('error', reject);
      blocker!.listen(0, resolve);
    });
    const address = blocker.address();
    expect(address && typeof address === 'object').toBe(true);
    const port = typeof address === 'object' && address ? address.port : 0;

    child = spawn(
      process.execPath,
      ['src/cli.ts', 'web', '--port', String(port), '--dev'],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          HOME: testHome,
          OPEN_WALNUT_HOME: testHome,
          WALNUT_CLOUD_MODE: '1',
          WALNUT_DISABLE_SEARCH: '1',
        },
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );

    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });

    // A process that stays up after listen failed never exits: the test's own timeout fails it.
    const result = await new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolve) => {
      child!.once('exit', (code, signal) => resolve({ code, signal }));
    });

    // It exited by itself with the failure code (the kill in afterEach would be a signal), and at
    // once on the startup's own error: the exit is the uncaught-exception one, which ends the
    // process where it stands, never the shutdown's 7 s bail (a teardown that hung) or a teardown
    // that waits out what the half-started server holds.
    expect(result).toEqual({ code: 1, signal: null });
    expect(stderr).toMatch(/SERVER EXIT: uncaughtException[^\n]*in use by another program/);
    expect(stderr).not.toContain('shutdown bail');
    expect(stderr).toContain('EADDRINUSE');
    expect(stderr).toContain('in use by another program');
    expect(fs.existsSync(path.join(testHome, 'server.lock.json'))).toBe(false);
  }, 25_000);
});
