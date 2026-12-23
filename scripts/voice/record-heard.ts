/**
 * bun scripts/voice/record-heard.ts <runs.json>...     keeps the silent self-test of what voice mode hears
 *
 * Each file holds `{ runs, notTested }` (hear-check.ts writes one; a run made another silent way is
 * written in the same form). A file may also hold `tested`: lines that its runs do reach, which
 * are taken out of what the other files list as not tested. The runs are kept in scripts/voice/heard.json with the rules as this
 * checkout has them. It refuses runs that are no self-test: made with the person's microphone,
 * speaker or time, with no control, or with a control in which the answer stopped.
 * Steps: scripts/voice/README.md, "What voice mode hears".
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { hearingRules, notASelfTest, type HeardRecord, type HeardRun } from './hearing-rules.js';

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: record-heard.ts <runs.json>...');
  process.exit(2);
}
const runs: HeardRun[] = [];
let notTested: string[] = [];
const tested: string[] = [];
let listed = true;
for (const file of files) {
  const part = JSON.parse(readFileSync(file, 'utf8')) as Partial<HeardRecord> & { tested?: string[] };
  runs.push(...(part.runs ?? []));
  if (!Array.isArray(part.notTested)) listed = false;
  else for (const line of part.notTested) if (!notTested.includes(line)) notTested.push(line);
  tested.push(...(part.tested ?? []));
}
notTested = notTested.filter((line) => !tested.includes(line));
const wrong = notASelfTest(runs, listed ? notTested : undefined);
if (wrong.length > 0) {
  console.error(`not kept:\n  ${wrong.join('\n  ')}`);
  process.exit(1);
}
const record: HeardRecord = { rules: hearingRules(), runs, notTested };
const kept = new URL('./heard.json', import.meta.url);
writeFileSync(kept, `${JSON.stringify(record, null, 2)}\n`);
console.log(`kept in ${kept.pathname}`);
