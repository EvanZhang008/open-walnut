/**
 * The one place a recursive fs.watch is opened (tests/core/tree-watch.test.ts fails on one
 * opened anywhere else), for two things every such watch needs:
 *
 * - An 'error' listener. On Linux, Node runs a recursive fs.watch in JS: when a folder appears
 *   it reads it, and a folder gone by then (a note's `.lock` dir, a sync moving a folder) comes
 *   back as an 'error' event. One nobody listens for is an uncaught exception, and it took the
 *   whole server down (CI, 2026-10-02: `scandir '.../Nested List.md.lock'`). The watcher keeps
 *   running after it.
 * - A close a process about to exit can skip. On macOS, Bun's close of the last recursive
 *   watcher (FSEvents) waits for its event thread on the loop thread: 0.1 to 3.4 s off the CPU
 *   on the real home's memory and notes dirs (2026-12-07, Bun 1.4.4; a tiny dir and a
 *   non-recursive watch close in 0 ms). No shutdown step budget can cut a wait on the loop
 *   thread: a deploy's teardown sat 5.7 s in the notes watcher's close and the 7 s bail cut it
 *   before the HTTP close. `close({ leaveToExit: true })`, from a stop whose caller exits the
 *   process (stopServer's endsProcess), only unrefs it: the exit drops it. Its exit then usually
 *   costs about 40 ms more than none, now and then about 0.9 s, after the bail is cleared.
 *
 * After close() the listeners hear nothing, either way.
 */
import fs from 'node:fs';

export interface TreeWatch {
  close(opts?: { leaveToExit?: boolean }): void;
}

/** Watch `dir` and everything under it; `onError` hears the watcher's 'error' events. */
export function watchTree(
  dir: string,
  onEvent: (event: string, filename: string | null) => void,
  onError: (err: NodeJS.ErrnoException) => void,
): TreeWatch {
  let closed = false;
  const watcher = fs.watch(dir, { recursive: true }, (event, filename) => {
    if (!closed) onEvent(event, filename ?? null);
  });
  watcher.on('error', (err: NodeJS.ErrnoException) => { if (!closed) onError(err); });
  return {
    close(opts = {}) {
      if (closed) return;
      closed = true;
      if (opts.leaveToExit) {
        watcher.unref?.();
        return;
      }
      watcher.close();
    },
  };
}
