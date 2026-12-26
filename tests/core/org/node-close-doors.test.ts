/**
 * Guard: every door a thread closes through is named here, read from the source, and each door by
 * which a node closes a thread on its own word takes the one finished-close rule
 * (src/core/org/thread-node-close.ts, threads_node_closes_finished): its reason, never while his
 * decision or question waits, for any node alike, no reaction of his claimed. A new place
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

/** Code lines only, their string literals emptied: a comment or a rule's words that name a close are no door. */
const codeLines = (text: string): string[] => text.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
  .map((l) => l.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''"));

/** A close stored directly on a thread (a `closed` object written whole). */
const DIRECT = /\bclosed(?::\s*ThreadClosed)?\s*[:=]\s*\{/g;
/**
 * A write of the close field, whatever its value (a literal, a variable, a shorthand): `close: <value>`,
 * `{ close }` and `.close = <value>`, in a file that writes threads (it names updateThread, patchThread,
 * writeOwnThreads, planThreadWrites or ThreadPatch). A type (`close?: string`), a function (`close: () =>`),
 * a schema (`close: z.enum`) and a destructuring that drops it (`close: _c`) are no write.
 */
const PATCH = /\bclose:\s*(?![(]|async\b|string\b|unknown\b|boolean\b|ThreadCloseHow\b|_|z\.)[^\s,}]|\.close\s*=(?!=)|[{,]\s*close\s*[,}]/g;
const WRITER = /\b(updateThread|patchThread|writeOwnThreads|planThreadWrites|ThreadPatch)\b/;

function count(re: RegExp, only?: RegExp): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of sources('src')) {
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    if (only && !only.test(text)) continue;
    const n = codeLines(text).reduce((k, l) => k + (l.match(re)?.length ?? 0), 0);
    if (n) out[f] = n;
  }
  return out;
}

/** Each place a close is stored whole, and why it is not a node's close without his reaction (or that it applies the rule). */
const DIRECT_DOORS: Record<string, { n: number; what: string }> = {
  'src/core/org/threads-model.ts': { n: 7, what: 'normalizeThread (2, an older file read as written), his reaction close (preserveReaction), the finished close (the rule itself), the ordinary close after every reaction check, a move to another node, and the told mark' },
  'src/core/org/ask-threads.ts': { n: 1, what: 'Walnut closes the thread of a task question that ended, with how it ended, and by the task when the task ended it (open-ask-kept.ts)' },
  'src/core/human-inbox/sign-in-card.ts': { n: 2, what: 'the sign-in card: his own press on it, or nothing left to sign in to (Walnut\'s own card, no words of a node on it)' },
  'src/core/org/held-thread-model.ts': { n: 3, what: 'a held letter or choice: its mark taken off, his own answer, or the decision gone moot (Walnut\'s rule on what it held)' },
  'src/core/org/thread-acked-since.ts': { n: 1, what: 'a thread an Undo brings back, all of it acknowledged by him while it was merged: rests on his act' },
  'src/core/org/thread-ack.ts': { n: 1, what: 'placed closed after his Acknowledge: rests on his act' },
  'src/core/org/thread-ended.ts': { n: 1, what: 'Walnut\'s sweep of a thread whose words ended' },
  'src/core/org/thread-layers.ts': { n: 1, what: 'a parent that only groups: made closed (no word of anyone on it)' },
  'src/core/org/thread-merged-record.ts': { n: 2, what: 'the record a merge leaves (the subject lives on in the kept thread)' },
  'src/core/org/thread-settle.ts': { n: 1, what: 'Walnut closes a thread with nothing left for him' },
  'src/core/org/thread-supersede.ts': { n: 1, what: 'an ask a new ask replaces, nothing on its card still his (its decision lives on in the new one)' },
  'src/core/org/thread-complete-close.ts': { n: 1, what: 'Walnut closes a completed task\'s answered thread into Done with its reason (threads_complete_task_closes)' },
  'src/core/org/organize/close.action.ts': { n: 1, what: 'the Organize key closes a thread whose every reply he has seen and that waits on no one, at his press (threads_organize): closeFile asks closeStay first, and the three rules are checked on the result (organize/guards.ts)' },
  'src/core/topics/topic-post.ts': { n: 1, what: 'a topic post, not a thread' },
  'src/utils/write-gate.ts': { n: 2, what: 'a write gate, not a thread' },
};

/** Each write that asks updateThread for a close, and what it rests on. `rule`: a node's own close, which must apply the finished-close rule there. */
const PATCH_DOORS: Record<string, { n: number; what: string; rule?: RegExp }> = {
  'src/core/sessions/status-thread-line.ts': { n: 2, what: 'a reply\'s card line done, not a finished close, as on main: his Acknowledge covering it, a thread the node opened, his reaction to the answer (each held to his reaction by the seen check)' },
  'src/core/org/threads-store.ts': { n: 3, what: 'his Acknowledge of the last entry, by its box or by the names of its replies, and a place: closed after his Acknowledge (each rests on his act)' },
  'src/core/org/reply-card-decision.ts': { n: 1, what: 'his own decision on the card, quoted as user_words' },
  'src/core/org/card-line-below.ts': { n: 1, what: 'a card line on a thread another node holds closing it on his own words, quoted as user_words (any task writes any thread)' },
};

/**
 * Each close Walnut makes by itself (a close stored whole by `agent`, no op or route of a node or of
 * his asking for it), and the passes that run it: `[file, call]`, each file making that call. A new
 * automatic close fails here until it names the pass that runs it. The Organize key's close is
 * listed too: it is a close by rule written `by: 'agent'` (never his Acknowledge), run only by its
 * action at his press (closeFile, which asks closeStay first).
 */
const AUTOMATIC: Record<string, { n: number; via: ReadonlyArray<readonly [string, string]> }> = {
  'src/core/org/thread-settle.ts': { n: 1, via: [['src/core/org/thread-settle-run.ts', 'settleFile'], ['src/core/org/thread-settle-run.ts', 'doneDayFile']] },
  'src/core/org/ask-threads.ts': { n: 1, via: [['src/core/org/thread-report-ask.ts', 'closeEndedAskThreads']] },
  'src/core/human-inbox/sign-in-card.ts': { n: 1, via: [['src/core/human-inbox/letter-threads.ts', 'syncSignInCard'], ['src/core/human-inbox/sign-in-refresh.ts', 'syncSignInCard'], ['src/core/human-inbox/sign-in-renewed.ts', 'syncSignInCard']] },
  'src/core/org/held-thread-model.ts': { n: 1, via: [['src/core/org/letter-thread-model.ts', 'settleHeldThread'], ['src/core/org/choice-thread-model.ts', 'settleHeldThread'], ['src/core/org/held-his-words.ts', 'settleHeldThread']] },
  'src/core/org/thread-ended.ts': { n: 1, via: [['src/core/org/thread-answers.ts', 'closeEndedThreads']] },
  'src/core/org/thread-ack.ts': { n: 1, via: [['src/core/org/thread-ack.ts', 'ackPlace']] },
  'src/core/org/organize/close.action.ts': { n: 1, via: [['src/core/org/organize/close.action.ts', 'closeFile']] },
  'src/core/org/thread-complete-close.ts': { n: 1, via: [['src/core/org/thread-complete-close-run.ts', 'completeCloseFile'], ['src/core/org/thread-follow.ts', 'closeCompletedTaskThreads'], ['src/core/user-status-sync.ts', 'noteCompleteClosesSwitch']] },
};

/** The `{...}` that opens at `at`, braces balanced: a close object written over several lines read whole. */
function objectAt(code: string, at: number): string {
  let depth = 0;
  for (let i = at; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}' && --depth === 0) return code.slice(at, i + 1);
  }
  return code.slice(at);
}

/** How many closes stored whole in `text` (DIRECT) say `by: 'agent'` inside their object, on one line or several: also where it is Walnut's unless the task said so (`x ?? 'agent'`). */
function closesByAgent(text: string): number {
  const code = text.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
  return [...code.matchAll(DIRECT)].filter((m) => /\bby:\s*(?:\([\w?.]+ \?\? )?'agent'/.test(objectAt(code, m.index! + m[0].length - 1))).length;
}

describe('every close door is named, and a node\'s own close takes the finished-close rule', () => {
  it('no new place stores a close whole', () => {
    const found = count(DIRECT);
    const want = Object.fromEntries(Object.entries(DIRECT_DOORS).map(([f, d]) => [f, d.n]));
    expect(found, 'a new close: list it in DIRECT_DOORS with what it rests on, or close through updateThread so the rule applies').toEqual(want);
  });

  it('every close Walnut makes by itself names the passes that run it', () => {
    const found: Record<string, number> = {};
    for (const f of sources('src')) {
      // Read from the raw code: codeLines empties the literal that says who closed it.
      const n = closesByAgent(fs.readFileSync(path.join(ROOT, f), 'utf8'));
      if (n) found[f] = n;
    }
    expect(found, 'a new close by Walnut: list it in AUTOMATIC with the passes that run it').toEqual(Object.fromEntries(Object.entries(AUTOMATIC).map(([f, d]) => [f, d.n])));
    for (const [f, d] of Object.entries(AUTOMATIC)) for (const [caller, call] of d.via) expect(fs.readFileSync(path.join(ROOT, caller), 'utf8'), `${f}: ${caller} runs ${call}`).toMatch(new RegExp(`\\b${call}\\(`));
  });

  it('reads a close by Walnut written across several lines as one, and only by its own object', () => {
    expect(closesByAgent("t.closed = { how: 'acked', at, by: 'agent' };")).toBe(1);
    expect(closesByAgent("return {\n  ...t,\n  closed: {\n    how: 'acked',\n    at,\n    by: 'agent',\n  },\n};")).toBe(1);
    expect(closesByAgent("const x = { closed: { how: 'acked', at, by: 'human' }, owner: { by: 'agent' } };")).toBe(0);
    expect(closesByAgent("const x = { closed: { how: 'dropped', at, by: (its?.by ?? 'agent') as Writer } };")).toBe(1);
    expect(closesByAgent("// closed: { by: 'agent' }")).toBe(0);
  });

  it('no new write asks for a close without being named', () => {
    const found = count(PATCH, WRITER);
    const want = Object.fromEntries(Object.entries(PATCH_DOORS).map(([f, d]) => [f, d.n]));
    expect(found, 'a new close patch: list it in PATCH_DOORS, and a node\'s own close carries close_why').toEqual(want);
    for (const [f, d] of Object.entries(PATCH_DOORS)) if (d.rule) expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).toMatch(d.rule);
  });

  it('sees a close written with any value, and no type, function or schema', () => {
    const hits = (l: string) => codeLines(l).reduce((k, x) => k + (x.match(PATCH)?.length ?? 0), 0);
    for (const door of ["wrote({ close: how, reply })", "patch.close = how;", "const p = { ...rest, close };", "{ close: 'acked' }", "{ close: nodeOpened(t) ? 'dropped' : 'acked' }"]) expect(hits(door), door).toBe(1);
    for (const none of ['close?: ThreadCloseHow;', 'close: string;', 'close: () => sock.close(),', "close: z.enum(['acked']),", 'const { close: _c, ...r } = rest;', "'close: acked'", 'if (a.close === b) {}']) expect(hits(none), none).toBe(0);
  });

  it('updateThread, where every node close and the thread_update route land, applies the rule before any reaction check', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/org/threads-model.ts'), 'utf8');
    const rule = src.indexOf('finishedCloseRefusal(cur, why)');
    const reaction = src.indexOf('checkClose(file, cur, by, patch.user_words');
    expect(rule).toBeGreaterThan(0);
    expect(reaction).toBeGreaterThan(rule);
    // The route passes the field on (the op's thread_update door).
    expect(fs.readFileSync(path.join(ROOT, 'src/web/routes/org-threads-v1.ts'), 'utf8')).toMatch(/'user_words', 'close_why'/);
    // The line path writes no reason.
    for (const f of ['src/core/sessions/status-thread-line.ts', 'src/core/sessions/status-threads.ts']) expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).not.toMatch(/close_why|thread-node-close/);
  });
});
