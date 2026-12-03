/**
 * Compaction crash recovery runs in the SERVER at boot, so it must never block
 * the event loop. 2026-10-27/28: the synchronous version (execSync) froze the
 * loop for 30s at three boots while a git step ran to its timeout beside a held
 * index.lock, and every route waited.
 *
 * These run the real recovery against a real repo with a slow fake `git` first
 * on PATH (it sleeps, then runs the real git), and watch a timer tick while it
 * works. A synchronous git call shows up as a gap as long as the sleep.
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recoverFromCrashedCompaction } from '../../src/integrations/git-compaction.js';
import { compactionInProgress, setCompactionInProgress } from '../../src/integrations/git-sync.js';

const REAL_GIT = execSync('command -v git', { encoding: 'utf-8', shell: '/bin/sh' }).trim();

let repoDir: string;
let binDir: string;
let savedPath: string | undefined;

function sh(cmd: string): string {
  return execSync(cmd, { cwd: repoDir, encoding: 'utf-8', stdio: 'pipe' }).trim();
}

/** A `git` that sleeps `seconds` before each call (or only for `onlyFor` subcommands), then runs the real one. */
function installSlowGit(seconds: number, onlyFor?: string): void {
  const match = onlyFor ? `case "$1" in ${onlyFor}) sleep ${seconds} ;; esac` : `sleep ${seconds}`;
  fs.writeFileSync(path.join(binDir, 'git'), `#!/bin/sh\n${match}\nexec "${REAL_GIT}" "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${binDir}${path.delimiter}${savedPath ?? ''}`;
}

/** Simulate a worker killed after the local swap, before the hub took the rewrite. */
function crashAfterSwap(): { original: string } {
  fs.writeFileSync(path.join(repoDir, 'data.txt'), 'two\n');
  sh('git add -A && git commit -qm two');
  const original = sh('git rev-parse main');
  sh('git branch backup-20261028 main');
  const rewritten = sh('git commit-tree main^{tree} -m compacted');
  sh(`git update-ref refs/heads/main ${rewritten}`);
  fs.writeFileSync(
    path.join(repoDir, '.git', 'compaction-state.json'),
    JSON.stringify({ phase: 'swapped', backup: 'backup-20261028', startedAt: new Date().toISOString() }),
  );
  return { original };
}

/**
 * Ticks of a 10ms timer while `work` runs. A fully synchronous `work` lets the timer fire zero
 * times, however loaded the machine is.
 */
async function loopDuring(work: () => Promise<void>): Promise<{ ticks: number }> {
  let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 10);
  try {
    await work();
  } finally {
    clearInterval(timer);
  }
  return { ticks };
}

/**
 * A `git` that waits, before each call, until this process's event loop answers it: it leaves
 * `wait.<pid>` in binDir and goes on once `go.<pid>` is there, and only a timer in this process
 * writes that. A synchronous git call holds the loop while git waits, so it is never answered
 * and recovery never finishes (the test fails on its own timeout), however fast or slow the
 * machine; one that keeps the loop free is answered within a tick.
 */
function installLoopAnsweredGit(): { answered: () => number; stop: () => void } {
  fs.writeFileSync(path.join(binDir, 'git'), [
    '#!/bin/sh',
    `touch "${binDir}/wait.$$"`,
    `while [ ! -e "${binDir}/go.$$" ]; do sleep 0.02; done`,
    `exec "${REAL_GIT}" "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  process.env.PATH = `${binDir}${path.delimiter}${savedPath ?? ''}`;
  let answered = 0;
  const timer = setInterval(() => {
    for (const name of fs.readdirSync(binDir)) {
      const pid = /^wait\.(\d+)$/.exec(name)?.[1];
      if (!pid || fs.existsSync(path.join(binDir, `go.${pid}`))) continue;
      fs.writeFileSync(path.join(binDir, `go.${pid}`), '');
      answered++;
    }
  }, 10);
  return { answered: () => answered, stop: () => clearInterval(timer) };
}

beforeEach(() => {
  repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-compact-recover-'));
  binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-compact-slowgit-'));
  sh('git init -q && git checkout -qb main');
  sh('git config user.email test@test.com && git config user.name Test');
  fs.writeFileSync(path.join(repoDir, 'data.txt'), 'one\n');
  sh('git add -A && git commit -qm one');
  savedPath = process.env.PATH;
  setCompactionInProgress(false);
});

afterEach(() => {
  process.env.PATH = savedPath;
  setCompactionInProgress(false);
  fs.rmSync(repoDir, { recursive: true, force: true });
  fs.rmSync(binDir, { recursive: true, force: true });
});

describe('compaction crash recovery stays off the event loop', () => {
  it('keeps the loop ticking while a slow git runs, and still puts main back', async () => {
    const { original } = crashAfterSwap();
    // Each git step goes on only once the loop answers it: a synchronous step would wait forever.
    const git = installLoopAnsweredGit();

    let flagSeenDuringRecovery = false;
    const probe = setInterval(() => { if (compactionInProgress) flagSeenDuringRecovery = true; }, 20);
    try {
      await recoverFromCrashedCompaction(repoDir);
    } finally {
      clearInterval(probe);
      git.stop();
    }

    // Every one of its git steps (7) ran while the loop was free to answer it.
    expect(git.answered()).toBeGreaterThanOrEqual(5);
    process.env.PATH = savedPath;
    expect(sh('git rev-parse main')).toBe(original);
    expect(fs.existsSync(path.join(repoDir, '.git', 'compaction-state.json'))).toBe(false);
    // It held the compaction flag (git-sync stands aside) and released it.
    expect(flagSeenDuringRecovery).toBe(true);
    expect(compactionInProgress).toBe(false);
  }, 60_000);

  it('a git step that hangs is cut at its deadline, and recovery goes on', async () => {
    const { original } = crashAfterSwap();
    // Only `checkout` hangs, for ten minutes, longer than the test may run: only the step's 6s
    // deadline can cut it (the old execSync waited out its own 30s here, loop frozen, then failed).
    installSlowGit(600, 'checkout');

    const loop = await loopDuring(() => recoverFromCrashedCompaction(repoDir, { timeoutMs: 6_000 }));

    expect(loop.ticks).toBeGreaterThanOrEqual(5);
    process.env.PATH = savedPath;
    expect(sh('git rev-parse main')).toBe(original);
    expect(fs.existsSync(path.join(repoDir, '.git', 'compaction-state.json'))).toBe(false);
  }, 60_000);

  // A killed step settles only when its pipes close; a child that left the
  // process group still holds them. Recovery must not wait for it, or git-sync
  // (which starts after recovery) never starts and backups stop.
  it('a step whose escaped child keeps its pipes open still settles on its deadline', async () => {
    const { original } = crashAfterSwap();
    const pidFile = path.join(binDir, 'escaped.pid');
    // `checkout` leaves a grandchild in its own session holding stdout/stderr for ten minutes (longer
    // than the test may run, so only the step's deadline can settle it), then exits.
    fs.writeFileSync(path.join(binDir, 'git'), [
      '#!/bin/sh',
      `case "$1" in checkout) perl -e 'use POSIX; exit if fork; POSIX::setsid(); open(my $f, ">", $ARGV[0]); print $f $$; close $f; sleep 600' "${pidFile}"; exit 0 ;; esac`,
      `exec "${REAL_GIT}" "$@"`,
      '',
    ].join('\n'), { mode: 0o755 });
    process.env.PATH = `${binDir}${path.delimiter}${savedPath ?? ''}`;

    try {
      // Settles at the step's deadline plus grace (3s + 5s), never at the child's end.
      await recoverFromCrashedCompaction(repoDir, { timeoutMs: 3_000 });
      process.env.PATH = savedPath;
      expect(sh('git rev-parse main')).toBe(original);
      expect(compactionInProgress).toBe(false);
    } finally {
      try { process.kill(Number(fs.readFileSync(pidFile, 'utf-8')), 'SIGKILL'); } catch { /* gone */ }
    }
  }, 60_000);

  it('a held index.lock does not stop main going back or hang recovery', async () => {
    const { original } = crashAfterSwap();
    fs.writeFileSync(path.join(repoDir, '.git', 'index.lock'), '');

    await recoverFromCrashedCompaction(repoDir, { timeoutMs: 2_000 });

    expect(sh('git rev-parse main')).toBe(original);
    expect(fs.readFileSync(path.join(repoDir, 'data.txt'), 'utf-8')).toBe('two\n');
    expect(fs.existsSync(path.join(repoDir, '.git', 'compaction-state.json'))).toBe(false);
  }, 30_000);

  it('never clears a compaction flag another holder (git maintenance) took', async () => {
    crashAfterSwap();
    setCompactionInProgress(true);

    await recoverFromCrashedCompaction(repoDir);

    expect(compactionInProgress).toBe(true);
  }, 30_000);
});
