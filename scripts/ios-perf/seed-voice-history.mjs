#!/usr/bin/env bun
/**
 * Gives a simulator's app the voice history a long-used phone holds: one saved recording per
 * recording the server lists, each already backed up. A fresh simulator has none, and what the app
 * does with hundreds of them never shows there.
 *
 *   bun scripts/ios-perf/seed-voice-history.mjs --server http://127.0.0.1:34570 --out <dir>
 *
 * `--out` is the app's `Library/Application Support/voice-recordings`. The audio is an empty
 * stand-in: nothing here is played, transcribed or uploaded.
 */
import fs from 'node:fs';
import path from 'node:path';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const server = arg('server', 'http://127.0.0.1:34570');
const out = arg('out');
const most = Number(arg('most', '600'));
if (!out) throw new Error('--out <dir> is needed');
fs.mkdirSync(out, { recursive: true });

/** Seconds since 2001-01-01, as Swift's JSONEncoder writes a Date. */
const swiftDate = (iso) => Date.parse(iso) / 1000 - 978307200;

let before = '';
let made = 0;
while (made < most) {
  const page = await (await fetch(`${server}/api/v1/stt/recordings?limit=100${before ? `&before=${encodeURIComponent(before)}` : ''}`)).json();
  for (const r of page.recordings ?? []) {
    if (made >= most) break;
    fs.writeFileSync(path.join(out, `${r.id}.json`), JSON.stringify({
      v: 3, createdAt: swiftDate(r.createdAt), reason: 'transcribed', attempts: 0, verdicts: 0,
      transcript: r.text ?? 'words', durationSeconds: r.durationSeconds ?? 1, serverID: r.id,
      archiveOrigin: server, archiveStorage: r.storage ?? 'primary', archiveState: 'saved',
      primarySaved: true, audioFormat: 'caf',
    }));
    fs.writeFileSync(path.join(out, `${r.id}.caf`), 'stand-in');
    made += 1;
  }
  if (!page.nextBefore || !page.recordings?.length) break;
  before = page.nextBefore;
}
console.log(`seeded ${made} recordings`);
