/**
 * Guard: every door a thread closes through is named here, read from the source, and each door by
 * which a node closes a thread on its own word takes the one finished-close rule
 * (src/core/org/thread-node-close.ts, threads_node_closes_finished): its reason, never while his
 * decision or question waits, never another node's thread, no reaction of his claimed. A new place
 * that writes a close (a `closed: {...}` stored directly, or a patch with `close`) fails here until it
 * is listed with what it is: a node's close (and then it must apply the rule), or a close that rests
 * on his own act or is Walnut's own rule, never a node's close without his reaction.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(rel));
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(rel);
  }
  return out;
}

/** Code lines only: a comment that names a close is no door. */
const codeLines = (text: string): string[] => text.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l));

/** A close stored directly on a thread (a `closed` object written whole). */
const DIRECT = /\bclosed(?::\s*ThreadClosed)?\s*[:=]\s*\{/g;
/** A write that asks updateThread to close (a patch's close). */
const PATCH = /\bclose: (?:'(?:acked|dropped)'|nodeOpened)|\.close = '(?:acked|dropped)'/g;

function count(re: RegExp): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of sources('src')) {
    const n = codeLines(fs.readFileSync(path.join(ROOT, f), 'utf8')).reduce((k, l) => k + (l.match(re)?.length ?? 0), 0);
    if (n) out[f] = n;
  }
  return out;
}

/** Each place a close is stored whole, and why it is not a node's close without his reaction (or that it applies the rule). */
const DIRECT_DOORS: Record<string, { n: number; what: string }> = {
  'src/core/org/threads-model.ts': { n: 7, what: 'normalizeThread (2, an older file read as written), his reaction close (preserveReaction), the finished close (the rule itself), the ordinary close after every reaction check, a move to another node, and the told mark' },
  'src/core/org/ask-threads.ts': { n: 1, what: 'Walnut closes the thread of a task question its report ended' },
  'src/core/org/held-thread-model.ts': { n: 3, what: 'a held letter or choice: its mark taken off, his own answer, or the decision gone moot (Walnut\'s rule on what it held)' },
  'src/core/org/thread-ack.ts': { n: 1, what: 'placed closed after his Acknowledge: rests on his act' },
  'src/core/org/thread-ended.ts': { n: 1, what: 'Walnut\'s sweep of a thread whose words ended' },
  'src/core/org/thread-merged-record.ts': { n: 2, what: 'the record a merge leaves (the subject lives on in the kept thread)' },
  'src/core/org/thread-settle.ts': { n: 1, what: 'Walnut closes a thread with nothing left for him (threads_close_settled)' },
  'src/core/org/thread-supersede.ts': { n: 2, what: 'an ask a new ask replaces steps aside (its decision lives on in the new one)' },
  'src/core/topics/topic-post.ts': { n: 1, what: 'a topic post, not a thread' },
  'src/utils/write-gate.ts': { n: 2, what: 'a write gate, not a thread' },
};

/** Each write that asks updateThread for a close, and what it rests on. `rule`: a node's own close, which must apply the finished-close rule there. */
const PATCH_DOORS: Record<string, { n: number; what: string; rule?: RegExp }> = {
  'src/core/sessions/status-thread-line.ts': { n: 3, what: 'a reply\'s card line done, not a finished close, as on main: his Acknowledge covering it, a thread the node opened, his reaction to the answer (each held to his reaction by the seen check)' },
  'src/core/org/threads-store.ts': { n: 2, what: 'his Acknowledge of the last entry, and a place: closed after his Acknowledge (both rest on his act)' },
  'src/core/org/reply-card-decision.ts': { n: 1, what: 'his own decision on the card, quoted as user_words' },
};

describe('every close door is named, and a node\'s own close takes the finished-close rule', () => {
  it('no new place stores a close whole', () => {
    const found = count(DIRECT);
    const want = Object.fromEntries(Object.entries(DIRECT_DOORS).map(([f, d]) => [f, d.n]));
    expect(found, 'a new close: list it in DIRECT_DOORS with what it rests on, or close through updateThread so the rule applies').toEqual(want);
  });

  it('no new write asks for a close without being named', () => {
    const found = count(PATCH);
    const want = Object.fromEntries(Object.entries(PATCH_DOORS).map(([f, d]) => [f, d.n]));
    expect(found, 'a new close patch: list it in PATCH_DOORS, and a node\'s own close carries close_why').toEqual(want);
    for (const [f, d] of Object.entries(PATCH_DOORS)) if (d.rule) expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).toMatch(d.rule);
  });

  it('updateThread, where every node close and the thread_update route land, applies the rule before any reaction check', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/org/threads-model.ts'), 'utf8');
    const rule = src.indexOf('finishedCloseRefusal(file, cur, by)');
    const reaction = src.indexOf('checkClose(file, cur, by, patch.user_words');
    expect(rule).toBeGreaterThan(0);
    expect(reaction).toBeGreaterThan(rule);
    // The route passes the field on (the op's thread_update door).
    expect(fs.readFileSync(path.join(ROOT, 'src/web/routes/org-threads-v1.ts'), 'utf8')).toMatch(/'user_words', 'close_why'/);
    // Such a close asks no model whether he reacted.
    expect(fs.readFileSync(path.join(ROOT, 'src/core/org/threads-store.ts'), 'utf8')).toMatch(/!placing && !finishedClose &&/);
    // A reply's card line done is read as on main: every done line is a claim the seen check reads, and the line path writes no reason.
    expect(fs.readFileSync(path.join(ROOT, 'src/core/sessions/status-threads.ts'), 'utf8')).toMatch(/\.\.\.lines\.filter\(\(l\) => l\.state === 'done'\)\.map/);
    for (const f of ['src/core/sessions/status-thread-line.ts', 'src/core/sessions/status-threads.ts']) expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).not.toMatch(/close_why|thread-node-close/);
  });
});
