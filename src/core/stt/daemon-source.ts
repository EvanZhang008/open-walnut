/**
 * How the embedded Python daemons (ASR in engine-mlx.ts, cleanup in
 * cleanup-mlx.ts) receive their source: over stdin, as `python -`.
 *
 * There is deliberately no file. The first shape wrote server.py into one
 * mkdtemp dir per server lifetime and reused that path on every daemon
 * restart; a disk-cleanup pass removed the dir mid-day (2026-09-15, it looked
 * like any other leaked walnut-* temp entry) and every dictation after that
 * failed with ENOENT until the server was restarted. macOS also prunes tmp
 * entries untouched for 3 days, so any remembered path goes stale on a
 * long-lived server. A per-start file only narrows that to the spawn-to-open
 * window and adds a dir to dispose; stdin removes the dependency: nothing to
 * sweep, nothing to leak, nothing for `ps` to name that no longer exists. Both
 * scripts read only sys.argv[1..], which `-` leaves in place (argv[0] is "-").
 */

import type { ChildProcess } from 'node:child_process';

/** The argv[0] that makes python read the program from stdin. */
export const PYTHON_STDIN_SCRIPT = '-';

/**
 * Python source prologue for a program fed over stdin. CPython sets
 * `__main__.__file__` to the literal "<stdin>", and multiprocessing's spawn
 * start method (the macOS default) would hand that to runpy in every worker
 * and die on `<cwd>/<stdin>`; with no `__file__` at all it skips re-running
 * main, which is right for a server. None of the current model stack forks
 * workers, this keeps that true by construction rather than by audit.
 *
 * And what the daemon prints never fails it. python-daemon.ts closes its end of both
 * pipes once the daemon is ready, so any later print raised BrokenPipeError: it ended the
 * voice daemon's idle thread (the model then stayed in memory for good) and failed the
 * piece that woke it (2026-12-23). The first write nobody reads turns the stream to /dev/null.
 */
export const STDIN_MAIN_PROLOGUE = `
import sys
if getattr(sys.modules["__main__"], "__file__", None) == "<stdin>":
    del sys.modules["__main__"].__file__

class _Unread:
    def __init__(self, out):
        self._out = out
    def _try(self, do, *a):
        try:
            return do(*a)
        except BrokenPipeError:
            import os
            null = os.open(os.devnull, os.O_WRONLY)
            os.dup2(null, self._out.fileno())
            os.close(null)
    def write(self, s):
        self._try(self._out.write, s)
        return len(s)
    def flush(self):
        self._try(self._out.flush)
    def __getattr__(self, name):
        return getattr(self._out, name)

sys.stdout, sys.stderr = _Unread(sys.stdout), _Unread(sys.stderr)
`;

export function feedDaemonSource(proc: ChildProcess, source: string): void {
  const stdin = proc.stdin;
  if (!stdin) throw new Error('daemon spawned without a stdin pipe');
  // EPIPE here means the child died before reading; its exit is what the
  // caller reports, so the write error itself is noise.
  stdin.on('error', () => {});
  stdin.end(STDIN_MAIN_PROLOGUE + source);
}
