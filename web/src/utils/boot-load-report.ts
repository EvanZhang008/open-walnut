/**
 * One log line per page load, after the console's first commit: what the start loaded before
 * it and how long each part took, so a slow start says where its time went.
 *
 * 2026-12-12: the Mac app took 34 s to show the console after a wake. The server log has no lines
 * for static files, so whether the 25 s before the first API request was index.html and the
 * chunks waiting on a stalled server, or WebKit itself on a loaded machine, could not be told.
 * This line tells it: the document's own wait, how many files came from the cache, the slowest
 * few, and when the first API request left.
 */
import { log } from './log';

/** A file the browser had in its cache sent no bytes (transferSize 0) but has a body. */
function fromCache(e: PerformanceResourceTiming): boolean {
  return e.transferSize === 0 && e.decodedBodySize > 0;
}

function path(name: string): string {
  try { return new URL(name).pathname; } catch { return name; }
}

/** The report's fields, from the page's own timing entries (exported for the unit test). */
export function bootLoadFields(mountAt: number, nav: PerformanceNavigationTiming | undefined, resources: readonly PerformanceResourceTiming[]): Record<string, unknown> {
  const before = resources.filter((e) => e.startTime < mountAt);
  const files = before.filter((e) => !path(e.name).startsWith('/api/'));
  const api = before.filter((e) => path(e.name).startsWith('/api/'));
  const slowest = [...files].sort((a, b) => b.duration - a.duration).slice(0, 5)
    .map((e) => ({ name: path(e.name), ms: Math.round(e.duration), startMs: Math.round(e.startTime), cached: fromCache(e) }));
  return {
    mountAtMs: Math.round(mountAt),
    // The document (index.html): when its request left, how long the server took to start answering.
    documentRequestMs: nav ? Math.round(nav.requestStart) : null,
    documentWaitMs: nav ? Math.round(nav.responseStart - nav.requestStart) : null,
    documentDoneMs: nav ? Math.round(nav.responseEnd) : null,
    documentBytes: nav ? nav.transferSize : null,
    files: files.length,
    filesFromCache: files.filter(fromCache).length,
    filesKB: Math.round(files.reduce((n, e) => n + e.decodedBodySize, 0) / 1024),
    lastFileDoneMs: files.length ? Math.round(Math.max(...files.map((e) => e.responseEnd))) : null,
    slowest,
    firstApiMs: api.length ? Math.round(Math.min(...api.map((e) => e.startTime))) : null,
    apiBeforeMount: api.length,
  };
}

let reported = false;

/**
 * Room for every file of a start: the browser keeps 250 resource entries by default and a cold
 * start of the console loads over 200 before its mount. Called first thing in main.tsx.
 */
export function keepBootTimings(): void {
  try { performance.setResourceTimingBufferSize?.(1_500); } catch { /* no resource timing */ }
}

/** Called at the console's first commit (main.tsx MountCommitted); logs once, off the commit. */
export function reportBootLoad(mountAt: number): void {
  if (reported || typeof performance === 'undefined') return;
  reported = true;
  setTimeout(() => {
    try {
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      log.info('boot', 'what the start loaded before the console mounted', bootLoadFields(mountAt, nav, resources));
    } catch { /* no timing entries: nothing to say */ }
  }, 0);
}
