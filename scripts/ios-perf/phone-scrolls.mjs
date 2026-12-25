#!/usr/bin/env bun
/**
 * How the Threads list scrolled on a phone, by build: reads the line of numbers the app logs for each
 * scroll (`OrgScrollRecord.swift`). Run it on the box the phone talks to, where its logs are.
 *
 *   bun scripts/ios-perf/phone-scrolls.mjs [--each] [<log file or folder> ...]
 *
 * `--each` prints every scroll too. Reads files alone and sends nothing.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const each = args.includes('--each');
const given = args.filter((a) => !a.startsWith('--'));
const state = process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state');
const places = given.length ? given : [path.join(state, 'open-walnut/logs/ios-client')];
const files = places.flatMap((p) => fs.statSync(p).isDirectory()
  ? fs.readdirSync(p).filter((f) => f.endsWith('.log')).sort().map((f) => path.join(p, f)) : [p]);

const builds = new Map();
for (const file of files) {
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"threads scroll"')) continue;
    let l;
    try { l = JSON.parse(line); } catch { continue; }
    if (l.subsystem !== 'org' || l.message !== 'threads scroll') continue;
    // The app writes each field of a line as `m_<name>`.
    const n = Object.fromEntries(Object.entries(l).filter(([k]) => k.startsWith('m_')).map(([k, v]) => [k.slice(2), Number(v)]));
    const build = l.appVersion || 'unknown';
    if (!builds.has(build)) builds.set(build, []);
    builds.get(build).push(n);
    if (each) console.log(l.ts, build, Object.entries(n).map(([k, v]) => `${k}=${v}`).join(' '));
  }
}
if (!builds.size) console.log('no scroll of the Threads list in these logs');
const sum = (rows, k) => rows.reduce((t, r) => t + (r[k] || 0), 0);
const at = (rows, k, q) => rows.map((r) => r[k] || 0).sort((a, b) => a - b)[Math.max(0, Math.ceil(q * rows.length) - 1)];
for (const [build, rows] of builds) {
  const frames = sum(rows, 'frames');
  console.log(`${build}: ${rows.length} scrolls, ${frames} frames, ${(100 * sum(rows, 'late') / frames).toFixed(1)}% late; `
    + `longest frame of a scroll: half under ${at(rows, 'worstMs', 0.5)} ms, nine in ten under ${at(rows, 'worstMs', 0.9)} ms, worst ${at(rows, 'worstMs', 1)} ms; `
    + `over 100 ms: ${sum(rows, 'over100')}, over 250 ms: ${sum(rows, 'over250')}; `
    + (rows.some((r) => 'drawnMs' in r) ? `of ${Math.round(sum(rows, 'lateMs'))} ms late: ${Math.round(sum(rows, 'drawnMs'))} as the list was drawn anew, ${Math.round(sum(rows, 'builtMs'))} as cards were built; ` : '')
    + `empty cards in ${rows.filter((r) => r.empty > 0).length} scrolls, ${at(rows, 'worstEmptyMs', 1)} ms at most; `
    + `lists of ${at(rows, 'cards', 0)} to ${at(rows, 'cards', 1)} cards`);
}
