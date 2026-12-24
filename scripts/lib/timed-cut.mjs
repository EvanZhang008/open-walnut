#!/usr/bin/env bun
/**
 * Cuts a vitest tier into CI legs by the time each file took, not by file count.
 *
 * vitest's own --shard deals the same NUMBER of files to every leg. The e2e tier's files take
 * from 0 to 460 seconds, so its twelve legs held 343 to 1,645 seconds of tests: two were cancelled
 * at the job's 40 minutes in the main run of 2026-12-24 while another ended in 6. test-baseline.mjs
 * reads the committed times beside the tier's baseline (tests/setup/file-seconds-<tier>.json) and
 * runs each leg's files by name; a tier with no such file keeps vitest's cut.
 *
 *   bun scripts/lib/timed-cut.mjs <out.json> <run.json | dir>...
 *       writes the times from the legs' artifacts (known-failures-<tier>-<n>, each with `seconds`)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Files under this many seconds are not listed: they all weigh `otherSeconds`, their mean. */
const LISTED_FROM_SECONDS = 10;

/**
 * The files of leg `index` (from 1) of `count`: heaviest first, each to the leg with the least so
 * far (ties by name, then the lowest leg), so every machine makes the same cut.
 */
export function timedLeg(files, times, index, count) {
  const weight = (f) => times.files[f] ?? times.otherSeconds;
  const legs = Array.from({ length: count }, () => ({ seconds: 0, files: [] }));
  const byWeight = [...files].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : 1));
  for (const f of byWeight) {
    const leg = legs.reduce((least, l) => (l.seconds < least.seconds ? l : least));
    leg.seconds += weight(f);
    leg.files.push(f);
  }
  return legs[index - 1].files;
}

/** The tier's times, or null when none are recorded beside its baseline. */
export function tierTimes(baselineFile) {
  const file = path.join(path.dirname(baselineFile), path.basename(baselineFile).replace('known-failures', 'file-seconds'));
  return file !== baselineFile && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : null;
}

/** The times file's content, from the `seconds` of one run's legs. */
export function timesOf(runs) {
  const all = Object.entries(Object.assign({}, ...runs.map((r) => r.seconds ?? {})));
  const listed = all.filter(([, s]) => s >= LISTED_FROM_SECONDS).sort(([a], [b]) => (a < b ? -1 : 1));
  const rest = all.filter(([, s]) => s < LISTED_FROM_SECONDS);
  const mean = rest.reduce((sum, [, s]) => sum + s, 0) / Math.max(1, rest.length);
  return { otherSeconds: Math.max(1, Math.round(mean)), files: Object.fromEntries(listed) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [out, ...from] = process.argv.slice(2);
  const reports = from.flatMap((p) => (fs.statSync(p).isDirectory()
    ? fs.readdirSync(p, { recursive: true }).filter((f) => f.endsWith('.json')).map((f) => path.join(p, f))
    : [p]));
  if (!out || !reports.length) {
    console.error('usage: bun scripts/lib/timed-cut.mjs <out.json> <run.json | dir>...');
    process.exit(2);
  }
  const times = timesOf(reports.map((f) => JSON.parse(fs.readFileSync(f, 'utf-8'))));
  fs.writeFileSync(out, `${JSON.stringify(times, null, 2)}\n`);
  console.log(`${Object.keys(times.files).length} files of ${LISTED_FROM_SECONDS} s or more -> ${out}`);
}
