/**
 * Guard: a browser spec that sends a message and mocks the session's history does not
 * give the row of that message a fixed date.
 *
 * A message just sent stays on screen as a bubble until history holds its row. The
 * match by words takes a dated row only when it is not more than 10 s older than the
 * send (BUBBLE_CLOCK_SLACK_MS, web/src/components/sessions/optimistic-dedup.ts): a
 * real row is written after delivery, so an older row with the same words is another
 * message. A spec that served the sent message's row with a fixed date (months before
 * the test's own clock) kept the bubble beside its row and failed: seven tests in
 * bubble-merged-batch.spec.ts and session-received-fold-reader.spec.ts on 2026-12-17.
 *
 * The class: every file under tests/e2e/browser that, with the local files it imports,
 * sends a message (the composer, a `session:send` answered by the spec, an injected
 * `session:message-queued`) and serves `/history`. In a member, each dated user row
 * takes its time through tests/e2e/browser/sent-row-time.ts: `sentRowTime()` for the
 * row of a message sent in the test (`sentRowTimeFrom(...)` where the spec fixes the
 * send's own time), `beforeAnySend(...)` for one that was there before. A row whose
 * words are a plain string no other line of the spec repeats cannot be a sent
 * message's row, and needs neither. Rows without a time are not read: they still
 * match by position.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SPECS = join(__dirname, '../e2e/browser');

// A send: the spec answers the send request or injects a queued message, or it
// presses Enter in a file that names the session's input box (Enter alone is also
// a find box, a draft, a form).
const SEND_EVENT = /session:send\b|session:message-queued|\benqueuedAt\b|\bsendViaUi\(/;
const ENTER = /press\(\s*['"](?:Enter|Meta\+Enter|Control\+Enter)['"]/;
const INPUT_BOX = /\bsessionComposer\(|composer-send-harness|session-composer/;
const sends = (src: string) => SEND_EVENT.test(src) || (ENTER.test(src) && INPUT_BOX.test(src));
const SERVES_HISTORY = /\/history/;
const TIMED = /\b(?:sentRowTime|sentRowTimeFrom|beforeAnySend)\(/;

/** Index just past the string, template or comment that starts at `i`, else -1. */
function skipQuoted(src: string, i: number): number {
  const c = src[i];
  if (c === '/' && src[i + 1] === '/') {
    const end = src.indexOf('\n', i);
    return end === -1 ? src.length : end;
  }
  if (c === '/' && src[i + 1] === '*') {
    const end = src.indexOf('*/', i + 2);
    return end === -1 ? src.length : end + 2;
  }
  if (c !== "'" && c !== '"' && c !== '`') return -1;
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') { j++; continue; }
    if (src[j] === c) return j + 1;
    if (c !== '`' && src[j] === '\n') return j;
    if (c === '`' && src[j] === '$' && src[j + 1] === '{') {
      let depth = 0;
      for (j += 1; j < src.length; j++) {
        const past = skipQuoted(src, j);
        if (past !== -1) { j = past - 1; continue; }
        if (src[j] === '{') depth++;
        else if (src[j] === '}' && --depth === 0) break;
      }
    }
  }
  return src.length;
}

/** Every `{ ... }` of a source as [open, close], strings and comments skipped. */
function bracePairs(src: string): [number, number][] {
  const pairs: [number, number][] = [];
  const open: number[] = [];
  for (let i = 0; i < src.length; i++) {
    const past = skipQuoted(src, i);
    if (past !== -1) { i = past - 1; continue; }
    if (src[i] === '{') open.push(i);
    else if (src[i] === '}' && open.length) pairs.push([open.pop()!, i]);
  }
  return pairs;
}

/** The properties written directly in an object literal's body, name to value text. */
function ownProps(body: string): Map<string, string> {
  const props = new Map<string, string>();
  let depth = 0;
  let start = 0;
  const take = (end: number) => {
    const part = body.slice(start, end).trim();
    const named = /^(?:(['"]?)([A-Za-z_$][\w$]*)\1)\s*:\s*([\s\S]+)$/.exec(part);
    if (named) props.set(named[2], named[3].trim());
    else if (/^[A-Za-z_$][\w$]*$/.test(part)) props.set(part, part);
    start = end + 1;
  };
  for (let i = 0; i < body.length; i++) {
    const past = skipQuoted(body, i);
    if (past !== -1) { i = past - 1; continue; }
    if ('([{'.includes(body[i])) depth++;
    else if (')]}'.includes(body[i])) depth--;
    else if (body[i] === ',' && depth === 0) take(i);
  }
  take(body.length);
  return props;
}

/** A plain string (no `${}`), as its words; anything else is undefined. */
function plainString(expr: string): string | undefined {
  const m = /^(['"`])((?:\\.|(?!\1)[^\\])*)\1$/.exec(expr);
  return m && !(m[1] === '`' && m[2].includes('${')) ? m[2] : undefined;
}

/** How many times the words stand as a whole quoted string in the sources. */
function timesQuoted(words: string, sources: string[]): number {
  let n = 0;
  for (const src of sources) for (const q of ["'", '"', '`']) n += src.split(q + words + q).length - 1;
  return n;
}

/** The local files a source imports (`from './x'`), as file names. */
function localImports(src: string, files: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/from\s+['"]\.\/([\w.-]+?)(?:\.ts)?['"]/g)) if (files.has(`${m[1]}.ts`)) out.push(`${m[1]}.ts`);
  return out;
}

/** A file and every local file it imports, directly or through another. */
function unitOf(file: string, files: ReadonlyMap<string, string>): string[] {
  const seen = new Set([file]);
  for (const f of seen) for (const dep of localImports(files.get(f)!, files)) seen.add(dep);
  return [...seen];
}

/**
 * The dated user rows that could stand for a sent message and do not say which
 * kind of time they carry, as `file:line` with the row's time as written.
 */
export function unlabelledRowTimes(files: ReadonlyMap<string, string>): string[] {
  const found = new Set<string>();
  for (const file of files.keys()) {
    const unit = unitOf(file, files);
    const sources = unit.map((f) => files.get(f)!);
    if (!sources.some(sends) || !sources.some((s) => SERVES_HISTORY.test(s))) continue;
    for (const name of unit) {
      const src = files.get(name)!;
      const pairs = bracePairs(src);
      for (const m of src.matchAll(/\brole['"]?\s*:\s*['"]user['"]/g)) {
        const at = m.index!;
        const own = pairs.filter(([o, c]) => o < at && at < c).sort((a, b) => b[0] - a[0])[0];
        if (!own) continue;
        const props = ownProps(src.slice(own[0] + 1, own[1]));
        const time = props.get('timestamp');
        // A history row carries its words in `text`: another store's entry does not.
        if (time === undefined || !props.has('text') || TIMED.test(time)) continue;
        const words = plainString(props.get('text') ?? '');
        if (words !== undefined && timesQuoted(words, sources) === 1) continue;
        found.add(`${name}:${src.slice(0, at).split('\n').length} timestamp: ${time.replace(/\s+/g, ' ').slice(0, 80)}`);
      }
    }
  }
  return [...found].sort();
}

function browserSpecs(): Map<string, string> {
  return new Map(readdirSync(SPECS).filter((f) => f.endsWith('.ts')).map((f) => [f, readFileSync(join(SPECS, f), 'utf8')]));
}

const HELP = 'a dated user row in a spec that sends a message takes its time from tests/e2e/browser/sent-row-time.ts: '
  + 'sentRowTime() for the row of a message sent in the test (sentRowTimeFrom(...) where the spec fixes the send time), beforeAnySend(...) for a row that was there before';

describe('the row of a sent message is not older than the send', () => {
  const send = `await injectEvent(page, 'session:message-queued', { sessionId, messageId: 'qm-1', message: TEXT, enqueuedAt: new Date().toISOString() });`;
  const route = "await page.route(`**/api/sessions/${SID}/history**`, (route) => route.fulfill({ json: { messages: rows() } }));";

  it('catches a sent row with a fixed date', () => {
    const spec = [send, route, "const rows = () => [{ role: 'user', text: TEXT, timestamp: '2026-01-01T03:00:00.000Z' }];"].join('\n');
    expect(unlabelledRowTimes(new Map([['fake.spec.ts', spec]]))).toEqual(["fake.spec.ts:3 timestamp: '2026-01-01T03:00:00.000Z'"]);
  });

  it('catches it through a local helper, a date built from numbers, and a plain string that is also typed', () => {
    const helper = "export const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();\nexport const row = (text: string, n: number) => ({ role: 'user', text, timestamp: at(n) });";
    const spec = ["import { row } from './fake-rows';", route, "const input = sessionComposer(page).first();", "await input.fill('ship it');", "await input.press('Enter');",
      "const rows = () => [row('ship it', 3), { role: \"user\", text: 'ship it', timestamp: new Date(Date.UTC(2026, 0, 2)).toISOString() }];"].join('\n');
    expect(unlabelledRowTimes(new Map([['fake.spec.ts', spec], ['fake-rows.ts', helper]]))).toEqual([
      'fake-rows.ts:2 timestamp: at(n)',
      'fake.spec.ts:6 timestamp: new Date(Date.UTC(2026, 0, 2)).toISOString()',
    ]);
  });

  it('passes a row timed by the helper, a row with words nothing else repeats, an undated row, a spec that sends nothing, and Enter in another box', () => {
    const rows = "const rows = () => [\n  { role: 'user', text: 'an old question', timestamp: '2026-01-01T00:00:00.000Z' },\n"
      + "  { role: 'user', text: `old ${i}`, timestamp: beforeAnySend(at(i)) },\n  { role: 'user', text: TEXT, timestamp: sentRowTime() },\n  { role: 'user', text: TEXT },\n];";
    expect(unlabelledRowTimes(new Map([['fake.spec.ts', [send, route, rows].join('\n')]]))).toEqual([]);
    const fixed = "const rows = () => [{ role: 'user', text: TEXT, timestamp: '2026-01-01T03:00:00.000Z' }];";
    expect(unlabelledRowTimes(new Map([['fake.spec.ts', [route, fixed].join('\n')]]))).toEqual([]);
    expect(unlabelledRowTimes(new Map([['fake.spec.ts', [route, "await findBox.press('Enter');", fixed].join('\n')]]))).toEqual([]);
  });

  it('reads the real specs: the two that failed are members', () => {
    const files = browserSpecs();
    for (const member of ['bubble-merged-batch.spec.ts', 'session-received-fold-reader.spec.ts']) {
      const sources = unitOf(member, files).map((f) => files.get(f)!);
      expect(sources.some(sends) && sources.some((s) => SERVES_HISTORY.test(s)), member).toBe(true);
      expect(files.get(member)!, member).toMatch(/\bsentRowTime\(/);
    }
  });

  it('no browser spec gives a sent message a row with a fixed date', () => {
    expect(unlabelledRowTimes(browserSpecs()), HELP).toEqual([]);
  });
});
