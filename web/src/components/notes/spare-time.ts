/** Of our own choice: shorter than a key takes to show, so typing on is not held up. */
const AHEAD_MS = 4, BETWEEN_MS = 20;

/** Do `work`, which stops after each small step, in small pieces between everything else, until it is done or `over`. */
export function inSpareTime(work: Iterator<void>, over: () => boolean): void {
  const some = (): void => {
    if (over()) return;
    let done: boolean | undefined;
    for (const until = performance.now() + AHEAD_MS; !done && performance.now() < until;) done = work.next().done;
    if (!done) setTimeout(some, BETWEEN_MS);
  };
  setTimeout(some, BETWEEN_MS);
}
