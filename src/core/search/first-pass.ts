/**
 * Whether the search index's wiring started in this process and its first pass over the index has
 * not run yet (wiring.ts startSearchV2Wiring: a build of an empty index, which takes every file
 * with the tasks and sessions, else a sweep of the files).
 *
 * A leaf, so that the notes indexer reads it without loading the wiring. Why it exists
 * (2026-12-10): a rebuild of the notes index ends with a sweep of every file into the search index.
 * On a server that builds both from empty (a new install, a server on a copy of the data) a
 * rebuild that ended before that first pass wrote every note into the empty search index, each in
 * a transaction of its own: 14 times the index's size in WAL where the build writes 1.3
 * (tests/lib/hybrid-search-build-writes.test.ts), and the first pass then found an index that was
 * no longer empty and built nothing. The rebuild leaves the files to the first pass instead.
 */
let pending = false;

export function setSearchFirstPassPending(value: boolean): void {
  pending = value;
}

export function searchFirstPassPending(): boolean {
  return pending;
}
