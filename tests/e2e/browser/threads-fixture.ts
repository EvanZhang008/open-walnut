/**
 * Question stack + tree drawer fixtures (slice 1). PURE: builds transcripts,
 * records and tasks as data; test-server.ts writes them, and the unit tests
 * (tests/web/thread-meta.test.ts) read the SAME data, so the counts a unit test
 * pins are exactly the counts the browser specs see (C72).
 *
 * Sessions:
 *  - pw-threads-dense-session: 30 questions over 5 levels, 10 pins, long
 *    answers, a meta mix (open / resolved / suggested / hidden) plus 5 older
 *    questions without meta, and one answer that opens with a preamble.
 *  - pw-threads-ai-session: plain root conversation that can SEND (the server's
 *    AI naming stub is keyed on the `pw-threads-ai-` prefix).
 *  - pw-threads-ai-comments-session: the same conversation, for the passage
 *    comment spec alone.
 *  - pw-threads-failed-session: one question whose turn ended in an API error,
 *    and one parked follow-up (queue row), no answer text after either.
 *  - pw-threads-rewritten-session: a question whose parent answer no longer
 *    holds its quoted passage.
 *  - pw-threads-map-session: the question map's realistic density (8 questions,
 *    3 levels, CJK titles, 2 pins, a table and a code block).
 *  - pw-threads-pins-only-session: 2 pins and no question (the map stays away).
 *  - pw-threads-tagged-session: replies that carry the `[Qn]` question tag,
 *    including two turns the anchors file wrongly or not at all (a lost uuid,
 *    a merged send) that the tag has to put right.
 *  - pw-threads-queued-session: a question the CLI took MID-TURN (no user line,
 *    only a queued_command attachment holding the sent uuid) whose reply was the
 *    tag and tool calls, beside an archived question 1.
 * All text is invented, neutral filler.
 */

import { buildReviewFollowSession, buildReviewMixedSession, buildReviewOldSession, buildReviewSession } from './threads-review-fixture';
import { renderHintBlock } from '../../../src/core/hints/hint-format';
import { askHintText } from '../../../src/core/sessions/ask-thread';

export const DENSE_SESSION = 'pw-threads-dense-session';
export const AI_SESSION = 'pw-threads-ai-session';
/** The AI session's twin for the passage comment spec, which writes the record's
 *  comments while other specs reset AI_SESSION's in parallel. */
export const COMMENTS_SESSION = 'pw-threads-ai-comments-session';
/** Its own copy for the doc comments (session-doc-comments.spec.ts), which writes its composer's list. */
export const DOC_COMMENTS_SESSION = 'pw-threads-doc-comments-session';
export const FAILED_SESSION = 'pw-threads-failed-session';
export const REWRITTEN_SESSION = 'pw-threads-rewritten-session';
/** Sends, and its mock CLI turns are written into its transcript (the only
 *  fixture session that grows): a question asked here survives a reload (N37). */
export const RELOAD_SESSION = 'pw-threads-reload-session';
/** Prefix the server's thread AI stub answers for (P2 reads the env var). */
export const THREAD_AI_STUB_PREFIX = 'pw-threads-ai-';
/** An existing fixture session with no thread anchors at all. */
export const NO_THREAD_SESSION = 'pw-outline-window-session';

export interface FixtureAnchor { msgId: string; parent: string; quote?: { exact: string; prefix?: string; suffix?: string }; source: 'selection' | 'sticky' | 'manual'; at: string }
export interface FixtureMeta { headId: string; status: 'open' | 'suggested' | 'resolved' | 'older'; title?: string; titleSource?: 'ai' | 'user'; titleState?: 'pending' | 'done' | 'failed' | 'unavailable'; question?: string; takeaway?: string; takeawaySource?: 'fallback' | 'user' | 'ai'; takeawayState?: 'pending' | 'done' | 'failed'; hidden?: boolean; suggestDismissed?: boolean; seq?: number; thread?: string; updatedAt: string }
export interface FixturePin { msgId: string; label: string; role: 'user' | 'assistant' | 'system'; pinnedAt: string; timestamp?: string; id?: string; quote?: { exact: string } }
export interface FixtureRow {
  role: 'user' | 'assistant'; uuid: string; text: string; isApiError?: boolean;
  /** The line's content blocks as the CLI writes them (thinking, tool_use, a
   *  tool_result line), when it is more than one text block. */
  content?: unknown[];
  /** A user line sent while a turn ran: the CLI writes no user line for it, only
   *  `queue-operation` enqueue / remove and a `queued_command` attachment (whose
   *  uuid is `uuid`) carrying the uuid it was sent under (`source_uuid`). */
  queuedAs?: string;
}

export interface ThreadsFixtureSession {
  sessionId: string;
  taskId: string;
  title: string;
  rows: FixtureRow[];
  threadAnchors: FixtureAnchor[];
  threadMeta: FixtureMeta[];
  pinnedMessages: FixturePin[];
  /** Parked queue rows for this session (session-message-queue.json). */
  parked: Array<{ id: string; message: string; userUuid: string }>;
}

// ── Deterministic neutral text ──

const WORDS = [
  'the', 'index', 'keeps', 'a', 'small', 'buffer', 'of', 'recent', 'entries', 'so', 'reads', 'stay', 'cheap',
  'while', 'writes', 'batch', 'into', 'larger', 'pages', 'each', 'page', 'carries', 'its', 'own', 'checksum',
  'and', 'a', 'version', 'number', 'that', 'lets', 'the', 'reader', 'skip', 'stale', 'copies', 'when', 'two',
  'workers', 'race', 'on', 'one', 'slot', 'order', 'matters', 'more', 'than', 'speed', 'here', 'because',
  'a', 'late', 'flush', 'can', 'hide', 'an', 'earlier', 'update', 'garden', 'river', 'lantern', 'marina',
  'meadow', 'pebble', 'orchard', 'window', 'ladder', 'kettle', 'compass', 'canvas', 'marble',
];

/** Tiny LCG so every run builds byte-identical text. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x100000000; };
}

function sentence(next: () => number, n = 14): string {
  const w: string[] = [];
  for (let i = 0; i < n; i++) w.push(WORDS[Math.floor(next() * WORDS.length)]);
  const s = w.join(' ');
  return `${s[0].toUpperCase()}${s.slice(1)}.`;
}

/** About `words` words of prose in paragraphs of 5 sentences. */
export function filler(seed: number, words: number): string {
  const next = rng(seed);
  const paras: string[] = [];
  let count = 0;
  while (count < words) {
    const ss: string[] = [];
    for (let i = 0; i < 5 && count < words; i++) { ss.push(sentence(next)); count += 14; }
    paras.push(ss.join(' '));
  }
  return paras.join('\n\n');
}

/** A transcript uuid: `<prefix><nn>-<kind>-4aaa-8bbb-<12 digits>`. */
export function fxUuid(prefix: string, n: number, kind: 'u' | 'a'): string {
  const hex = n.toString(16).padStart(2, '0').slice(-2);
  return `${prefix}${hex}-${kind === 'u' ? '1111' : '2222'}-4aaa-8bbb-${String(n).padStart(12, '0')}`;
}

// ── Dense session: 30 questions, 5 levels ──

const NOUNS = ['lantern', 'orchard', 'kettle', 'compass', 'ladder', 'meadow', 'pebble', 'canvas', 'marble', 'river',
  'window', 'garden', 'buffer', 'ledger', 'anchor', 'beacon', 'candle', 'cellar', 'chisel', 'harvest',
  'island', 'jigsaw', 'kernel', 'lattice', 'mosaic', 'needle', 'paddle', 'quarry', 'saddle', 'tunnel'];

/** [question, parent] where parent is a root turn `R<n>` or another question. */
const DENSE_TREE: ReadonlyArray<readonly [string, string]> = [
  ['Q1', 'R0'], ['Q11', 'Q1'], ['Q21', 'Q11'], ['Q26', 'Q21'], ['Q29', 'Q26'], ['Q22', 'Q11'], ['Q12', 'Q1'],
  ['Q2', 'R0'], ['Q13', 'Q2'],
  ['Q3', 'R1'], ['Q14', 'Q3'], ['Q4', 'R1'],
  ['Q5', 'R2'], ['Q15', 'Q5'], ['Q23', 'Q15'], ['Q27', 'Q23'], ['Q30', 'Q27'], ['Q16', 'Q5'],
  ['Q6', 'R3'], ['Q17', 'Q6'], ['Q24', 'Q17'], ['Q28', 'Q24'], ['Q7', 'R3'],
  ['Q8', 'R4'], ['Q18', 'Q8'],
  ['Q9', 'R5'], ['Q19', 'Q9'], ['Q25', 'Q19'], ['Q10', 'R5'], ['Q20', 'Q10'],
];
const ROOT_TURNS = 6;
/** Questions with a second (sticky follow-up) turn right after their first answer. */
const FOLLOW_UPS = new Set(['Q1', 'Q5']);
const OLDER = new Set(['Q4', 'Q7', 'Q13', 'Q16', 'Q20']);
const RESOLVED = new Set(['Q2', 'Q3', 'Q10', 'Q12', 'Q14', 'Q18', 'Q25']);
const SUGGESTED = new Set(['Q6', 'Q9', 'Q15', 'Q28']);
const HIDDEN_HEADS = new Set(['Q8', 'Q23', 'Q29']);
const AI_TITLES: Record<string, string> = {
  Q1: 'Buffer flush order', Q2: 'Checksum per page', Q6: 'Late flush risk', Q9: 'Version skip rule',
  Q10: 'Batching writes', Q12: 'Slot race outcome', Q15: 'Stale copy detection', Q17: 'Reader skip cost',
};
/** The preamble answer: a paragraph opening with `Good question.`, then the one it closes with. */
export const DENSE_PREAMBLE_QUESTION = 'Q22';
export const DENSE_PREAMBLE_TAKEAWAY = 'The reader compares the page version with the index before it trusts any cached copy of the entry.';

/** Expected counts on the dense fixture (spec 7.3), pinned by unit + browser tests. Four of the
 *  open ones are stored `suggested`, as an older version's model left them: they read as open. */
export const DENSE_EXPECTED_COUNTS = { open: 13, done: 6, older: 5, all: 24, pinned: 8 } as const;

export function densePassage(q: string): string {
  const i = Number(q.slice(1)) - 1;
  return `Point ${i + 1}: the ${NOUNS[i]} pass reads the ${NOUNS[(i + 7) % NOUNS.length]} before it writes.`;
}

/** Insert each child's passage as its own sentence inside the parent answer. */
function answerWith(seed: number, words: number, passages: string[]): string {
  const paras = filler(seed, words).split('\n\n');
  passages.forEach((p, k) => {
    const at = Math.min(paras.length - 1, 1 + k * 2);
    paras[at] = `${p} ${paras[at]}`;
  });
  return paras.join('\n\n');
}

export interface DenseIds {
  /** Question id (`Q7`) to its head user row uuid. */
  head: Record<string, string>;
  /** Question id (or `R<n>`) to the uuid of its FIRST answer row. */
  answer: Record<string, string>;
}

/** Build the dense session. Deterministic for a given `nowMs`. */
export function buildDenseSession(nowMs: number): ThreadsFixtureSession & { ids: DenseIds } {
  const P = '0199f1';
  const iso = (k: number) => new Date(nowMs - 3_600_000 + k * 1000).toISOString();
  const rows: FixtureRow[] = [];
  const anchors: FixtureAnchor[] = [];
  const ids: DenseIds = { head: {}, answer: {} };
  let n = 0;
  const childrenOf = (p: string) => DENSE_TREE.filter(([, parent]) => parent === p).map(([q]) => q);
  const turn = (userText: string, answerText: string): { u: string; a: string } => {
    n += 1;
    const u = fxUuid(P, n, 'u');
    const a = fxUuid(P, n, 'a');
    rows.push({ role: 'user', uuid: u, text: userText }, { role: 'assistant', uuid: a, text: answerText });
    return { u, a };
  };
  const answerFor = (id: string, seed: number, words: number) => answerWith(seed, words, childrenOf(id).map(densePassage));

  const emitQuestion = (q: string, parent: string) => {
    const passage = densePassage(q);
    const i = Number(q.slice(1));
    const question = `What does point ${i} change for the reader?`;
    const words = i <= 10 ? 1500 : 300;
    const answer = q === DENSE_PREAMBLE_QUESTION
      ? `Good question. ${filler(900 + i, 60).replace(/\n\n/g, ' ')}\n\n${DENSE_PREAMBLE_TAKEAWAY}`
      : answerFor(q, 100 + i, words);
    const t = turn(`> ${passage}\n\n${question}`, answer);
    ids.head[q] = t.u;
    ids.answer[q] = t.a;
    anchors.push({ msgId: t.u, parent: ids.answer[parent], quote: { exact: passage }, source: 'selection', at: iso(n) });
    if (FOLLOW_UPS.has(q)) {
      const f = turn(`And how does that interact with the ${NOUNS[i % NOUNS.length]} step?`, filler(500 + i, 300));
      anchors.push({ msgId: f.u, parent: ids.answer[parent], quote: { exact: passage }, source: 'sticky', at: iso(n) });
    }
    for (const c of childrenOf(q)) emitQuestion(c, q);
  };

  for (let r = 0; r < ROOT_TURNS; r++) {
    const t = turn(`Walk me through part ${r + 1} of the storage notes.`, answerFor(`R${r}`, 10 + r, 1500));
    ids.answer[`R${r}`] = t.a;
    for (const c of childrenOf(`R${r}`)) emitQuestion(c, `R${r}`);
  }

  const threadMeta: FixtureMeta[] = [];
  for (const [q] of DENSE_TREE) {
    if (OLDER.has(q)) continue;
    const status = RESOLVED.has(q) ? 'resolved' : SUGGESTED.has(q) ? 'suggested' : 'open';
    const m: FixtureMeta = { headId: ids.head[q], status, updatedAt: iso(200) };
    if (AI_TITLES[q]) Object.assign(m, { title: AI_TITLES[q], titleSource: 'ai', titleState: 'done' });
    else if (q === 'Q3') Object.assign(m, { title: 'My note on versions', titleSource: 'user', titleState: 'done' });
    else m.titleState = 'failed';
    m.question = `What does point ${q.slice(1)} change for the reader?`;
    if (status === 'resolved') Object.assign(m, { takeaway: `Point ${q.slice(1)} keeps reads ordered before writes land.`, takeawaySource: q === 'Q14' ? 'user' : 'ai', takeawayState: 'done' });
    if (HIDDEN_HEADS.has(q)) m.hidden = true;
    threadMeta.push(m);
  }

  const pin = (key: string, quote?: string): FixturePin => ({
    msgId: ids.answer[key], label: quote ?? `Answer ${key}`, role: 'assistant', pinnedAt: iso(300),
    id: `pin-${key.toLowerCase()}${quote ? '-q' : ''}`, ...(quote ? { quote: { exact: quote } } : {}),
  });
  const pinnedMessages: FixturePin[] = [
    pin('R0'), pin('R2', densePassage('Q5')), pin('Q1', densePassage('Q11')), pin('Q5'),
    pin('Q11', densePassage('Q21')), pin('Q14'), pin('Q21', densePassage('Q26')), pin('Q9'),
    pin('Q18'), pin('Q27', densePassage('Q30')),
  ];
  return {
    sessionId: DENSE_SESSION, taskId: 'pw-task-threads-dense', title: 'Threads dense fixture session',
    rows, threadAnchors: anchors, threadMeta, pinnedMessages, parked: [], ids,
  };
}

// ── Small sessions ──

function simpleTurns(prefix: string, turns: Array<[string, string]>): FixtureRow[] {
  return turns.flatMap(([q, a], k) => [
    { role: 'user' as const, uuid: fxUuid(prefix, k + 1, 'u'), text: q },
    { role: 'assistant' as const, uuid: fxUuid(prefix, k + 1, 'a'), text: a },
  ]);
}

export const AI_PASSAGE = 'The compaction step merges small pages into one larger page once a minute.';

export function buildAiSession(): ThreadsFixtureSession {
  const rows = simpleTurns('0199f2', [
    ['Explain how the storage layer batches writes.', `${filler(41, 200)}\n\n${AI_PASSAGE} ${filler(42, 120)}`],
    ['What happens when two workers race on one slot?', filler(43, 260)],
    ['How should the reader treat stale copies?', filler(44, 240)],
  ]);
  return {
    sessionId: AI_SESSION, taskId: 'pw-task-threads-ai', title: 'Threads AI fixture session',
    rows, threadAnchors: [], threadMeta: [], pinnedMessages: [], parked: [],
  };
}

export function buildCommentsSession(): ThreadsFixtureSession {
  const ai = buildAiSession();
  return {
    ...ai, sessionId: COMMENTS_SESSION, taskId: 'pw-task-threads-comments', title: 'Threads comments fixture session',
    rows: ai.rows.map((r) => ({ ...r, uuid: r.uuid.replace(/^0199f2/, '0199fc') })),
  };
}

export function buildDocCommentsSession(): ThreadsFixtureSession {
  const ai = buildAiSession();
  return {
    ...ai, sessionId: DOC_COMMENTS_SESSION, taskId: 'pw-task-threads-doc-comments', title: 'Threads doc comments fixture session',
    rows: ai.rows.map((r) => ({ ...r, uuid: r.uuid.replace(/^0199f2/, '0199fd') })),
  };
}

export const RELOAD_PASSAGE = 'The flush worker drains the queue before it rotates the log file.';

export function buildReloadSession(): ThreadsFixtureSession {
  const rows = simpleTurns('0199f7', [
    ['Explain when the log rotates.', `${filler(61, 180)}\n\n${RELOAD_PASSAGE} ${filler(62, 120)}`],
    ['What does the reader do after a rotation?', filler(63, 220)],
  ]);
  return {
    sessionId: RELOAD_SESSION, taskId: 'pw-task-threads-reload', title: 'Threads reload fixture session',
    rows, threadAnchors: [], threadMeta: [], pinnedMessages: [], parked: [],
  };
}

export const FAILED_PASSAGES = [
  'The retry loop doubles its wait after every failed flush.',
  'The ledger keeps one line per committed batch.',
] as const;
export const FAILED_ERROR_TEXT = 'API Error: 529 Overloaded. The service is busy, try again later.';
export const PARKED_FOLLOW_UP = 'Can you expand on the second half of that?';

export function buildFailedSession(nowMs: number): ThreadsFixtureSession {
  const P = '0199f3';
  const at = new Date(nowMs - 600_000).toISOString();
  const rootAnswer = `${filler(51, 160)}\n\n${FAILED_PASSAGES[0]} ${filler(52, 80)}\n\n${FAILED_PASSAGES[1]} ${filler(53, 80)}`;
  const rows: FixtureRow[] = [
    { role: 'user', uuid: fxUuid(P, 1, 'u'), text: 'Summarize the retry notes.' },
    { role: 'assistant', uuid: fxUuid(P, 1, 'a'), text: rootAnswer },
    { role: 'user', uuid: fxUuid(P, 2, 'u'), text: `> ${FAILED_PASSAGES[0]}\n\nWhy does the wait double?` },
    { role: 'assistant', uuid: fxUuid(P, 2, 'a'), text: FAILED_ERROR_TEXT, isApiError: true },
    { role: 'user', uuid: fxUuid(P, 3, 'u'), text: `> ${FAILED_PASSAGES[1]}\n\nWhat goes on each line?` },
    { role: 'assistant', uuid: fxUuid(P, 3, 'a'), text: filler(54, 120) },
  ];
  const parent = fxUuid(P, 1, 'a');
  const parkedUuid = fxUuid(P, 4, 'u');
  return {
    sessionId: FAILED_SESSION, taskId: 'pw-task-threads-failed', title: 'Threads failed fixture session',
    rows,
    threadAnchors: [
      { msgId: fxUuid(P, 2, 'u'), parent, quote: { exact: FAILED_PASSAGES[0] }, source: 'selection', at },
      { msgId: fxUuid(P, 3, 'u'), parent, quote: { exact: FAILED_PASSAGES[1] }, source: 'selection', at },
      { msgId: parkedUuid, parent, quote: { exact: FAILED_PASSAGES[1] }, source: 'sticky', at },
    ],
    threadMeta: [
      { headId: fxUuid(P, 2, 'u'), status: 'open', titleState: 'failed', question: 'Why does the wait double?', updatedAt: at },
      { headId: fxUuid(P, 3, 'u'), status: 'open', titleState: 'failed', question: 'What goes on each line?', updatedAt: at },
    ],
    pinnedMessages: [],
    parked: [{ id: 'pw-threads-failed-parked-1', message: PARKED_FOLLOW_UP, userUuid: parkedUuid }],
  };
}

export const REWRITTEN_LOST_PASSAGE = 'The original wording of this answer said the cache never expires.';

export function buildRewrittenSession(nowMs: number): ThreadsFixtureSession {
  const P = '0199f4';
  const at = new Date(nowMs - 600_000).toISOString();
  // The root answer must be taller than the panel: the landing spec brings it
  // to the header's edge, which a root that fits on one screen cannot scroll to.
  const rows = simpleTurns(P, [
    ['Describe the cache expiry rules.', filler(61, 420)],
    [`> ${REWRITTEN_LOST_PASSAGE}\n\nIs that still true?`, filler(62, 140)],
  ]);
  return {
    sessionId: REWRITTEN_SESSION, taskId: 'pw-task-threads-rewritten', title: 'Threads rewritten fixture session',
    rows,
    threadAnchors: [{ msgId: fxUuid(P, 2, 'u'), parent: fxUuid(P, 1, 'a'), quote: { exact: REWRITTEN_LOST_PASSAGE }, source: 'selection', at }],
    threadMeta: [{ headId: fxUuid(P, 2, 'u'), status: 'open', title: 'Cache expiry claim', titleSource: 'ai', titleState: 'done', question: 'Is that still true?', updatedAt: at }],
    pinnedMessages: [],
    parked: [],
  };
}

// ── Map session: a realistic density for the question map (slice 1b) ──

/** Real sessions hold up to ~8 questions and a couple of pins, with AI titles
 *  in the user's language: this one has 8 questions over 3 levels (one hidden,
 *  one done, one looking answered), a long user title, two titles with CJK text,
 *  two pins, and root answers carrying a table and a code block (the widest
 *  things a column holds, so a map gutter that overlaps text shows up). */
export const MAP_SESSION = 'pw-threads-map-session';
export const MAP_PASSAGES = {
  Q1: 'The flush worker writes pages in the order the index lists them.',
  Q1a: 'A late flush can hide an earlier update to the same slot.',
  Q1b: 'The reader trusts the newest version number it sees.',
  Q2: 'Transient errors are retried three times before the batch fails.',
  Q3: 'Every page carries its own checksum.',
  Q4: 'The reader skips a copy whose version is older than the index.',
  Q4a: 'Orphaned ledger rows stay until the next compaction.',
  Q5: 'The cache is warmed from the last snapshot on start.',
} as const;
/** Title shown for each question (Q5 is hidden and never shown). */
export const MAP_TITLES = {
  Q1: 'Flush order across workers',
  Q1a: 'Why a late flush hides an update',
  Q1b: 'What happens to the reader when two flushes land in the same slot within one tick of each other',
  // "Transient error classes missed" in Chinese: real titles come in the user's language.
  Q2: '\u4e34\u65f6\u9519\u8bef\u5206\u7c7b\u9057\u6f0f',
  Q3: 'Checksum per page',
  Q4: 'Version skip rule',
  // "Marina orphan ledger rows": CJK between Latin words.
  Q4a: 'Marina \u5b64\u513f ledger rows',
  Q5: 'Snapshot warm start',
} as const;
export const MAP_PIN_ROOT = 'pin-map-root';
export const MAP_PIN_QUOTE = 'pin-map-q1a-q';
export const MAP_PIN_QUOTE_TEXT = 'The second flush wins only when its version is higher.';

export function buildMapSession(nowMs: number): ThreadsFixtureSession & { ids: Record<string, { u: string; a: string }> } {
  const P = '0199f8';
  const at = (k: number) => new Date(nowMs - 1_800_000 + k * 1000).toISOString();
  const table = [
    '| Step | Who writes | What the reader sees |',
    '| --- | --- | --- |',
    '| Buffer | the flush worker, once per tick | nothing until the page lands |',
    '| Page | one worker per slot | the newest version it can prove |',
    '| Index | the compactor, every minute | a pointer to the page it trusts |',
    // A long word beside long prose: the shape a narrow pane squeezed into one letter per line.
    '| FLUSH_CONCURRENCY | at most six workers at once, one per slot, never two for the same slot, each holding the slot lock for one tick | the slot lock decides; a second worker waits for the next tick and then reads the newest version |',
  ].join('\n');
  const code = '```ts\nfunction flush(page: Page, index: Index): void {\n  if (page.version <= index.versionOf(page.slot)) return; // an older copy never wins\n  index.write(page.slot, page.version, checksum(page.bytes));\n}\n```';
  const turns: Array<[string, string, string]> = [
    ['R0', 'Walk me through how the flush worker orders its writes.',
      `${filler(71, 160)}\n\n${MAP_PASSAGES.Q1} ${filler(72, 60)}\n\n${table}\n\n${MAP_PASSAGES.Q2} ${filler(73, 120)}\n\n${code}\n\n${filler(74, 140)}`],
    ['Q1', `> ${MAP_PASSAGES.Q1}\n\nDoes the order hold across workers?`,
      `${filler(75, 120)}\n\n${MAP_PASSAGES.Q1a} ${filler(76, 80)}\n\n${MAP_PASSAGES.Q1b} ${filler(77, 60)}`],
    ['Q1a', `> ${MAP_PASSAGES.Q1a}\n\nWhy would a late flush hide it?`,
      `${filler(78, 90)}\n\n${MAP_PIN_QUOTE_TEXT} ${filler(79, 70)}`],
    ['Q1b', `> ${MAP_PASSAGES.Q1b}\n\nWhat if two flushes land in one tick?`, filler(80, 160)],
    ['Q2', `> ${MAP_PASSAGES.Q2}\n\nWhich errors count as transient?`, filler(81, 180)],
    ['R1', 'How does the reader decide which copy to trust?',
      `${filler(82, 150)}\n\n${MAP_PASSAGES.Q3} ${filler(83, 90)}\n\n${MAP_PASSAGES.Q4} ${filler(84, 110)}`],
    ['Q3', `> ${MAP_PASSAGES.Q3}\n\nIs a checksum per page enough?`, filler(85, 120)],
    ['Q4', `> ${MAP_PASSAGES.Q4}\n\nWhat does it skip exactly?`, `${filler(86, 90)}\n\n${MAP_PASSAGES.Q4a} ${filler(87, 80)}`],
    ['Q4a', `> ${MAP_PASSAGES.Q4a}\n\nWhen do those rows go away?`, filler(88, 110)],
    ['R2', 'And what happens on start?', `${filler(89, 140)}\n\n${MAP_PASSAGES.Q5} ${filler(90, 100)}`],
    ['Q5', `> ${MAP_PASSAGES.Q5}\n\nHow fresh is that snapshot?`, filler(91, 100)],
    ['R3', 'Summarize the open risks.', filler(92, 220)],
  ];
  const ids: Record<string, { u: string; a: string }> = {};
  const rows: FixtureRow[] = [];
  turns.forEach(([id, q, a], k) => {
    const u = fxUuid(P, k + 1, 'u');
    const aId = fxUuid(P, k + 1, 'a');
    ids[id] = { u, a: aId };
    rows.push({ role: 'user', uuid: u, text: q }, { role: 'assistant', uuid: aId, text: a });
  });
  const parentOf: Record<string, string> = { Q1: 'R0', Q1a: 'Q1', Q1b: 'Q1', Q2: 'R0', Q3: 'R1', Q4: 'R1', Q4a: 'Q4', Q5: 'R2' };
  const threadAnchors: FixtureAnchor[] = Object.entries(parentOf).map(([q, parent], k) => ({
    msgId: ids[q].u, parent: ids[parent].a, quote: { exact: MAP_PASSAGES[q as keyof typeof MAP_PASSAGES] }, source: 'selection', at: at(k),
  }));
  const meta = (q: keyof typeof MAP_TITLES, over: Partial<FixtureMeta> = {}): FixtureMeta => ({
    headId: ids[q].u, status: 'open', title: MAP_TITLES[q], titleSource: 'ai', titleState: 'done', updatedAt: at(100), ...over,
  });
  const threadMeta: FixtureMeta[] = [
    meta('Q1'), meta('Q1a'), meta('Q1b', { titleSource: 'user' }), meta('Q2', { status: 'suggested' }),
    meta('Q3', { status: 'resolved', takeaway: 'A checksum per page catches torn writes; it does not order them.', takeawaySource: 'ai', takeawayState: 'done' }),
    meta('Q4'), meta('Q4a'), meta('Q5', { hidden: true }),
  ];
  const pinnedMessages: FixturePin[] = [
    { msgId: ids.R1.a, label: 'Which copy to trust', role: 'assistant', pinnedAt: at(200), id: MAP_PIN_ROOT },
    { msgId: ids.Q1a.a, label: MAP_PIN_QUOTE_TEXT, role: 'assistant', pinnedAt: at(201), id: MAP_PIN_QUOTE, quote: { exact: MAP_PIN_QUOTE_TEXT } },
  ];
  return {
    sessionId: MAP_SESSION, taskId: 'pw-task-threads-map', title: 'Threads map fixture session',
    rows, threadAnchors, threadMeta, pinnedMessages, parked: [], ids,
  };
}

/** Pins and no question: the map stays away, the outline rail shows (C10). */
export const PINS_ONLY_SESSION = 'pw-threads-pins-only-session';
export const PINS_ONLY_TASK = 'pw-task-threads-pins-only';
export const PINS_ONLY_READY = 'Explain how the index warms up.';

export function buildPinsOnlySession(nowMs: number): ThreadsFixtureSession {
  const rows = simpleTurns('0199f9', [
    [PINS_ONLY_READY, filler(101, 220)],
    ['What does a cold read cost?', filler(102, 240)],
    ['And after the warm-up?', filler(103, 200)],
  ]);
  const at = (k: number) => new Date(nowMs - 3_000_000 + k * 1000).toISOString();
  return {
    sessionId: PINS_ONLY_SESSION, taskId: PINS_ONLY_TASK, title: 'Threads pins-only fixture session',
    rows, threadAnchors: [], threadMeta: [], parked: [],
    pinnedMessages: [
      { msgId: rows[1].uuid, label: 'How the index warms up', role: 'assistant', pinnedAt: at(1), id: 'pin-pins-only-1' },
      { msgId: rows[3].uuid, label: 'Cold read cost', role: 'assistant', pinnedAt: at(2), id: 'pin-pins-only-2' },
    ],
  };
}

export const TAGGED_SESSION = 'pw-threads-tagged-session';
export const TAGGED_TASK = 'pw-task-threads-tagged';
export const TAGGED_READY = 'Explain how the flush order is decided.';
export const TAGGED_PASSAGE = 'The oldest dirty page goes first unless a newer one holds the same slot.';
export const TAGGED_TITLES = { Q1: 'Flush order', Q2: 'Slot ownership' } as const;
/** Each turn's text opens with a distinct phrase a spec can find rows by. */
export const TAGGED_TEXT = {
  q1: 'Why does the oldest page go first?',
  a1: 'Because age is the only order every worker agrees on.',
  lost: 'And when two pages are the same age?',
  aLost: 'Then the lower slot number wins the tie.',
  root: 'Back on the main line: what does the reader do meanwhile?',
  aRoot: 'The reader keeps serving the last checksummed copy.',
  q2: 'Who owns a slot while it is being flushed?',
  a2: 'The flusher owns it until the checksum is written.',
  merged: 'Does the tie rule also cover a page from another worker?',
  aMerged: 'Yes: the tie rule looks only at slot numbers, never at workers.',
  /** Question 2's turn thinks and takes a step before its answer (a2). */
  think2: 'The owner field is set by whoever starts the flush.',
  step2: 'Let me read the flusher first.',
  tool2: 'flusher-source-of-truth.ts',
} as const;

/**
 * Replies carry the `[Q<n>]` tag. Two turns are filed wrongly by the anchors
 * alone: `lost` has no anchor (its pre-assigned uuid did not survive a resume
 * fallback), and `merged` is anchored to question 2 by Walnut's send-order
 * guess while its reply says `[Q1]`. Both belong to question 1.
 */
export function buildTaggedSession(nowMs: number): ThreadsFixtureSession & { ids: Record<string, { u: string; a: string }> } {
  const P = 'a1b2c3';
  const t = (k: number) => ({ u: fxUuid(P, k, 'u'), a: fxUuid(P, k, 'a') });
  const ids = { R1: t(1), Q1: t(2), LOST: t(3), ROOT: t(4), Q2: t(5), MERGED: t(6) };
  const STEP2 = t(50);
  const T = TAGGED_TEXT;
  // The number each send went out with (the old banner; a hint today): the lost
  // follow-up was typed in question 1, the merged one while the composer still
  // sat on question 2. A line with no number (the main conversation) never
  // follows a tag (question-tag.ts withTagAnchors, 2026-10-31).
  const banner = (n: number) => `[Question Q${n}]\nThis message is question ${n} of this conversation. Begin your reply with the line "[Q${n}]" (nothing else on that line) so the reply is filed under question ${n}.\n[/Question Q${n}]`;
  const rows: FixtureRow[] = [
    { role: 'user', uuid: ids.R1.u, text: TAGGED_READY },
    { role: 'assistant', uuid: ids.R1.a, text: `${filler(201, 60)}\n\n${TAGGED_PASSAGE} ${filler(202, 60)}` },
    { role: 'user', uuid: ids.Q1.u, text: `> ${TAGGED_PASSAGE}\n\n${T.q1}` },
    { role: 'assistant', uuid: ids.Q1.a, text: `[Q1]\n${T.a1} ${filler(203, 40)}` },
    { role: 'user', uuid: ids.LOST.u, text: `${banner(1)}\n\n${T.lost}` },
    { role: 'assistant', uuid: ids.LOST.a, text: `[Q1]\n${T.aLost} ${filler(204, 40)}` },
    { role: 'user', uuid: ids.ROOT.u, text: T.root },
    { role: 'assistant', uuid: ids.ROOT.a, text: `${T.aRoot} ${filler(205, 40)}` },
    { role: 'user', uuid: ids.Q2.u, text: T.q2 },
    // The tag opens the turn's first text, the way a model writes it; the
    // answer is the turn's last text, after a thought and a tool call.
    {
      role: 'assistant', uuid: STEP2.a, text: `**[Q2]**\n\n${T.step2}`, content: [
        { type: 'thinking', thinking: T.think2, signature: 'fx' },
        { type: 'text', text: `**[Q2]**\n\n${T.step2}` },
        { type: 'tool_use', id: 'toolu_fx_tagged_q2', name: 'Read', input: { file_path: `/repo/${T.tool2}` } },
      ],
    },
    { role: 'user', uuid: STEP2.u, text: '', content: [{ type: 'tool_result', tool_use_id: 'toolu_fx_tagged_q2', content: 'export const owner = null' }] },
    { role: 'assistant', uuid: ids.Q2.a, text: `${T.a2} ${filler(206, 40)}` },
    { role: 'user', uuid: ids.MERGED.u, text: `${banner(2)}\n\n${T.merged}` },
    { role: 'assistant', uuid: ids.MERGED.a, text: `[Q1]\n${T.aMerged} ${filler(207, 40)}` },
  ];
  const at = (k: number) => new Date(nowMs - 2_000_000 + k * 1000).toISOString();
  return {
    sessionId: TAGGED_SESSION, taskId: TAGGED_TASK, title: 'Threads tagged fixture session',
    rows, parked: [], pinnedMessages: [], ids,
    threadAnchors: [
      { msgId: ids.Q1.u, parent: ids.R1.a, quote: { exact: TAGGED_PASSAGE }, source: 'selection', at: at(1) },
      { msgId: ids.Q2.u, parent: ids.R1.a, source: 'selection', at: at(2) },
      // Walnut's guess: the send after question 2 was a follow-up on it.
      { msgId: ids.MERGED.u, parent: ids.R1.a, source: 'sticky', at: at(3) },
    ],
    threadMeta: [
      { headId: ids.Q1.u, status: 'open', title: TAGGED_TITLES.Q1, titleSource: 'ai', titleState: 'done', seq: 1, updatedAt: at(1) },
      { headId: ids.Q2.u, status: 'open', title: TAGGED_TITLES.Q2, titleSource: 'ai', titleState: 'done', seq: 2, updatedAt: at(2) },
    ],
  };
}

// ── Output shapes test-server.ts writes ──

export const QUEUED_SESSION = 'pw-threads-queued-session';
export const QUEUED_TASK = 'pw-task-threads-queued';
export const QUEUED_READY = 'Walk me through the retry budget.';
export const QUEUED_PASSAGES = {
  Q1: 'Each worker gets its own budget of five retries per minute.',
  Q2: 'The cap stays at fifty retries for the whole pool.',
} as const;
export const QUEUED_TITLES = { Q1: 'Budget scope', Q2: 'Cap after change' } as const;
export const QUEUED_QUESTION = 'Is the cap still right after this change?';

/**
 * The 2026-10-08 incident, neutral text. Question 1 is archived. Question 2 was
 * asked while a turn ran: its transcript row is a synthetic `queue-<ts>` one,
 * the uuid its anchor and meta are keyed by lives only on the attachment, and
 * the reply was `[Q2]` and tool calls, no words. Before the fix the question
 * read as number 1 (question 1's), its follow-up went out as `[Question Q1]`
 * and the answer was filed under the archived question 1.
 */
export function buildQueuedSession(): ThreadsFixtureSession & { ids: Record<string, { u: string; a: string }>; sentUuid: string } {
  const P = 'c4d5e6';
  const t = (k: number) => ({ u: fxUuid(P, k, 'u'), a: fxUuid(P, k, 'a') });
  const ids = { R1: t(1), Q1: t(2), ROOT: t(3), STEP: t(4), Q2: t(5), ROOT2: t(6) };
  const sentUuid = fxUuid(P, 9, 'u');
  const P1 = QUEUED_PASSAGES.Q1;
  const P2 = QUEUED_PASSAGES.Q2;
  // The banner question-tag.ts puts on a question's send (questionBanner(2)).
  const banner2 = '[Question Q2]\nThis message is question 2 of this conversation. Begin your reply with the line "[Q2]" (nothing else on that line) so the reply is filed under question 2.\n[/Question Q2]';
  const rows: FixtureRow[] = [
    { role: 'user', uuid: ids.R1.u, text: QUEUED_READY },
    { role: 'assistant', uuid: ids.R1.a, text: `${filler(301, 50)}\n\n${P1} ${filler(302, 40)}\n\n${P2} ${filler(303, 40)}` },
    { role: 'user', uuid: ids.Q1.u, text: `> ${P1}\n\nIs the budget per worker?` },
    { role: 'assistant', uuid: ids.Q1.a, text: `[Q1]\nYes, each worker counts its own retries. ${filler(304, 30)}` },
    { role: 'user', uuid: ids.ROOT.u, text: 'Now update the design note to match.' },
    {
      role: 'assistant', uuid: ids.STEP.a, text: 'Updating the note.', content: [
        { type: 'text', text: 'Updating the note.' },
        { type: 'tool_use', id: 'toolu_fx_queued_1', name: 'Edit', input: { file_path: '/repo/design-note.md' } },
      ],
    },
    // Sent mid-turn: the CLI keeps it only as an attachment with the sent uuid.
    { role: 'user', uuid: ids.Q2.u, text: `${banner2}\n\n> ${P2}\n\n${QUEUED_QUESTION}`, queuedAs: sentUuid },
    { role: 'user', uuid: ids.STEP.u, text: '', content: [{ type: 'tool_result', tool_use_id: 'toolu_fx_queued_1', content: 'ok' }] },
    {
      role: 'assistant', uuid: ids.Q2.a, text: '[Q2]', content: [
        { type: 'text', text: '[Q2]' },
        { type: 'tool_use', id: 'toolu_fx_queued_2', name: 'Edit', input: { file_path: '/repo/design-note.md' } },
      ],
    },
    { role: 'user', uuid: fxUuid(P, 10, 'u'), text: '', content: [{ type: 'tool_result', tool_use_id: 'toolu_fx_queued_2', content: 'ok' }] },
    { role: 'user', uuid: ids.ROOT2.u, text: 'Thanks, that is all for now.' },
    { role: 'assistant', uuid: ids.ROOT2.a, text: 'Glad it helped.' },
  ];
  const at = '2026-10-07T01:27:00.000Z';
  return {
    sessionId: QUEUED_SESSION, taskId: QUEUED_TASK, title: 'Threads queued fixture session',
    rows, parked: [], pinnedMessages: [], ids, sentUuid,
    threadAnchors: [
      { msgId: ids.Q1.u, parent: ids.R1.a, quote: { exact: P1 }, source: 'selection', at },
      { msgId: sentUuid, parent: ids.R1.a, quote: { exact: P2 }, source: 'selection', at },
    ],
    threadMeta: [
      { headId: ids.Q1.u, status: 'resolved', title: QUEUED_TITLES.Q1, titleSource: 'ai', titleState: 'done', seq: 1, updatedAt: at },
      { headId: sentUuid, status: 'open', title: QUEUED_TITLES.Q2, titleSource: 'ai', titleState: 'done', question: QUEUED_QUESTION, seq: 2, updatedAt: at },
    ],
  };
}

export const MERGED_SESSION = 'pw-threads-merged-session';
export const MERGED_TASK = 'pw-task-threads-merged';
export const MERGED_READY = 'Sketch the release checklist.';
export const MERGED_PASSAGES = {
  Q1: 'Freeze the branch two days before the cut.',
  Q2: 'Tag the build only after the smoke run passes.',
} as const;
export const MERGED_TITLES = { Q1: 'Freeze timing', Q2: 'Tag gate' } as const;
export const MERGED_ANSWERS = {
  ROOT: 'ROOT-DONE: the checklist is in place.',
  Q1: 'Two days gives reviewers one full working day after the last merge.',
  Q2: 'A tag before the smoke run would point at a build nobody checked.',
} as const;

/**
 * The 2026-10-29 real-CLI acceptance run, neutral text: two questions sent while a
 * turn ran a command reach the model mid-turn, and the turn's one final reply
 * answers the turn and both questions, each under its `[Qn]` line. Before the
 * split the whole reply was filed under question 2: question 1 read No answer and
 * the main conversation lost its own reply.
 */
export function buildMergedSession(): ThreadsFixtureSession & { ids: Record<string, { u: string; a: string }>; sent: { Q1: string; Q2: string } } {
  const P = 'd7e8f9';
  const t = (k: number) => ({ u: fxUuid(P, k, 'u'), a: fxUuid(P, k, 'a') });
  const ids = { R1: t(1), ROOT: t(2), Q1: t(3), Q2: t(4), DONE: t(5) };
  const sent = { Q1: fxUuid(P, 8, 'u'), Q2: fxUuid(P, 9, 'u') };
  const P1 = MERGED_PASSAGES.Q1;
  const P2 = MERGED_PASSAGES.Q2;
  const banner = (n: number) => `[Question Q${n}]\nThis message is question ${n} of this conversation. Begin your reply with the line "[Q${n}]" (nothing else on that line) so the reply is filed under question ${n}.\n[/Question Q${n}]`;
  const rows: FixtureRow[] = [
    { role: 'user', uuid: ids.R1.u, text: MERGED_READY },
    { role: 'assistant', uuid: ids.R1.a, text: `${filler(401, 40)}\n\n${P1} ${filler(402, 30)}\n\n${P2} ${filler(403, 30)}` },
    { role: 'user', uuid: ids.ROOT.u, text: 'Run the checklist script, then reply ROOT-DONE.' },
    {
      role: 'assistant', uuid: ids.ROOT.a, text: '', content: [
        { type: 'tool_use', id: 'toolu_fx_merged_1', name: 'Bash', input: { command: 'sleep 30' } },
      ],
    },
    { role: 'user', uuid: ids.Q1.u, text: `${banner(1)}\n\n> ${P1}\n\nWhy two days?`, queuedAs: sent.Q1 },
    { role: 'user', uuid: ids.Q2.u, text: `${banner(2)}\n\n> ${P2}\n\nWhy wait for the smoke run?`, queuedAs: sent.Q2 },
    { role: 'user', uuid: ids.DONE.u, text: '', content: [{ type: 'tool_result', tool_use_id: 'toolu_fx_merged_1', content: '' }] },
    { role: 'assistant', uuid: ids.DONE.a, text: `${MERGED_ANSWERS.ROOT}\n\n[Q1]\n${MERGED_ANSWERS.Q1}\n\n[Q2]\n${MERGED_ANSWERS.Q2}` },
  ];
  const at = '2026-10-29T00:20:00.000Z';
  return {
    sessionId: MERGED_SESSION, taskId: MERGED_TASK, title: 'Threads merged fixture session',
    rows, parked: [], pinnedMessages: [], ids, sent,
    threadAnchors: [
      { msgId: sent.Q1, parent: ids.R1.a, quote: { exact: P1 }, source: 'selection', at },
      { msgId: sent.Q2, parent: ids.R1.a, quote: { exact: P2 }, source: 'selection', at },
    ],
    threadMeta: [
      { headId: sent.Q1, status: 'open', title: MERGED_TITLES.Q1, titleSource: 'ai', titleState: 'done', question: 'Why two days?', seq: 1, updatedAt: at },
      { headId: sent.Q2, status: 'open', title: MERGED_TITLES.Q2, titleSource: 'ai', titleState: 'done', question: 'Why wait for the smoke run?', seq: 2, updatedAt: at },
    ],
  };
}

/** Sends, and its mock CLI turns (lines taken mid-turn included) are written into
 *  its transcript, so a reload reads what the live turn showed. */
export const MIDTURN_SESSION = 'pw-threads-midturn-session';
export const MIDTURN_TASK = 'pw-task-threads-midturn';
export const MIDTURN_READY = 'Draft the namespace guide.';
export const MIDTURN_PASSAGES = {
  Q1: 'Every namespace keeps its own list of service accounts.',
  ASK: 'A pod names one service account when it is created.',
  ASK2: 'The admission check runs before the pod is stored.',
} as const;
export const MIDTURN_TITLES = { Q1: 'Account lists' } as const;

/**
 * The 2026-11-03 report, neutral text: a question asked while the main
 * conversation's turn ran, which the CLI took mid-turn. The turn went on with its
 * own work, and its reply (no tag) showed in the question's card as its answer.
 * Question 1 is an answered question asked while idle, so the session opens in
 * Conversation Mode; the specs ask the new questions live.
 */
export function buildMidTurnSession(): ThreadsFixtureSession {
  const P = 'e1f2a3';
  const t = (k: number) => ({ u: fxUuid(P, k, 'u'), a: fxUuid(P, k, 'a') });
  const ids = { R1: t(1), Q1: t(2) };
  const banner1 = '[Question Q1]\nThis message is question 1 of this conversation. Begin your reply with the line "[Q1]" (nothing else on that line) so the reply is filed under question 1.\n[/Question Q1]';
  const rows: FixtureRow[] = [
    { role: 'user', uuid: ids.R1.u, text: MIDTURN_READY },
    {
      role: 'assistant', uuid: ids.R1.a,
      text: `${filler(501, 40)}\n\n${MIDTURN_PASSAGES.Q1} ${filler(502, 30)}\n\n${MIDTURN_PASSAGES.ASK} ${filler(503, 30)}\n\n${MIDTURN_PASSAGES.ASK2} ${filler(504, 30)}`,
    },
    { role: 'user', uuid: ids.Q1.u, text: `${banner1}\n\n> ${MIDTURN_PASSAGES.Q1}\n\nIs the list shared across clusters?` },
    { role: 'assistant', uuid: ids.Q1.a, text: `[Q1]\nNo, each cluster keeps its own. ${filler(505, 20)}` },
  ];
  const at = '2026-11-03T01:00:00.000Z';
  return {
    sessionId: MIDTURN_SESSION, taskId: MIDTURN_TASK, title: 'Threads mid-turn fixture session',
    rows, parked: [], pinnedMessages: [],
    threadAnchors: [{ msgId: ids.Q1.u, parent: ids.R1.a, quote: { exact: MIDTURN_PASSAGES.Q1 }, source: 'selection', at }],
    threadMeta: [
      { headId: ids.Q1.u, status: 'open', title: MIDTURN_TITLES.Q1, titleSource: 'ai', titleState: 'done', question: 'Is the list shared across clusters?', seq: 1, updatedAt: at },
    ],
  };
}

/** Its own session for the strict Ask here spec (session-ask-strict-tag.spec.ts):
 *  its sends are written into its transcript, and nothing another spec asks lands
 *  in it. Same text as the mid-turn session; question 1 is a strict one, its send
 *  carrying the hint the server writes (src/core/sessions/ask-thread.ts) and its
 *  answer inside its tag. */
export const STRICT_SESSION = 'pw-threads-strict-session';
export const STRICT_TASK = 'pw-task-threads-strict';

export function buildStrictSession(): ThreadsFixtureSession {
  const P = 'f1a2b3';
  const t = (k: number) => ({ u: fxUuid(P, k, 'u'), a: fxUuid(P, k, 'a') });
  const ids = { R1: t(1), Q1: t(2) };
  const name = MIDTURN_TITLES.Q1;
  const attrs = `thread="1" name="${name}"`;
  // The block the server writes (renderHintBlock + askHintText), so the history reader takes it off as the row's `question` hint.
  const hint = renderHintBlock('question', askHintText('1', name), '1');
  const rows: FixtureRow[] = [
    { role: 'user', uuid: ids.R1.u, text: MIDTURN_READY },
    {
      role: 'assistant', uuid: ids.R1.a,
      text: `${filler(501, 40)}\n\n${MIDTURN_PASSAGES.Q1} ${filler(502, 30)}\n\n${MIDTURN_PASSAGES.ASK} ${filler(503, 30)}\n\n${MIDTURN_PASSAGES.ASK2} ${filler(504, 30)}`,
    },
    { role: 'user', uuid: ids.Q1.u, text: `${hint}\n\n> ${MIDTURN_PASSAGES.Q1}\n\nIs the list shared across clusters?` },
    { role: 'assistant', uuid: ids.Q1.a, text: `Looking at the cluster setup first.\n<walnut-ask-answer ${attrs}>\nNo, each cluster keeps its own. ${filler(505, 20)}\n</walnut-ask-answer>` },
  ];
  const at = '2026-11-03T01:00:00.000Z';
  return {
    sessionId: STRICT_SESSION, taskId: STRICT_TASK, title: 'Threads strict tag fixture session',
    rows, parked: [], pinnedMessages: [],
    threadAnchors: [{ msgId: ids.Q1.u, parent: ids.R1.a, quote: { exact: MIDTURN_PASSAGES.Q1 }, source: 'selection', at }],
    threadMeta: [
      { headId: ids.Q1.u, status: 'open', title: name, titleSource: 'ai', titleState: 'done', question: 'Is the list shared across clusters?', seq: 1, thread: '1', updatedAt: at },
    ],
  };
}

/** Its own session for Tree Mode's split screen (session-tree-split.spec.ts): three
 *  levels below the main conversation (1 > 1.1 > 1.1.1) with a sibling at each
 *  level (2, 1.2), and a passage on every page to ask a new question from. Its
 *  sends are written into its transcript (MOCK_CLAUDE_PERSIST_SESSIONS). */
export const SPLIT_SESSION = 'pw-threads-split-session';
export const SPLIT_TASK = 'pw-task-threads-split';
export const SPLIT_READY = 'Explain how the access rules fit together.';
export const SPLIT_PASSAGES = {
  Q1: 'Each namespace keeps its own role bindings.',
  Q2: 'A cluster role applies wherever it is bound.',
  Q11: 'Only someone allowed to edit role bindings there can add one.',
  Q12: 'The binding names its subjects by kind and name.',
  Q111: 'An edit role in that namespace already grants impersonation.',
  /** A passage on each page that has no question yet. */
  ASK_ROOT: 'The audit log records every binding change.',
  ASK_Q1: 'Bindings are read again on every request.',
  ASK_Q11: 'A denied request names the rule it missed.',
  ASK_Q111: 'Service accounts follow the same rules as people.',
} as const;
export const SPLIT_TITLES = {
  Q1: 'Who can bind a role', Q2: 'Cluster roles', Q11: 'Editing role bindings', Q12: 'Binding subjects', Q111: 'Edit grants impersonation',
} as const;

export function buildSplitSession(): ThreadsFixtureSession {
  const P = 'a7b8c9';
  const t = (k: number) => ({ u: fxUuid(P, k, 'u'), a: fxUuid(P, k, 'a') });
  const ids = { R1: t(1), Q1: t(2), Q2: t(3), Q11: t(4), Q12: t(5), Q111: t(6) };
  const S = SPLIT_PASSAGES;
  const body = (seed: number, ...passages: string[]) => passages.map((x, k) => `${x} ${filler(seed + k, 70)}`).join('\n\n');
  const rows: FixtureRow[] = [
    { role: 'user', uuid: ids.R1.u, text: SPLIT_READY },
    { role: 'assistant', uuid: ids.R1.a, text: body(601, S.Q1, S.Q2, S.ASK_ROOT) },
    { role: 'user', uuid: ids.Q1.u, text: `> ${S.Q1}\n\nWho can bind a role in a namespace?` },
    { role: 'assistant', uuid: ids.Q1.a, text: body(611, S.Q11, S.Q12, S.ASK_Q1) },
    { role: 'user', uuid: ids.Q2.u, text: `> ${S.Q2}\n\nWhere does a cluster role apply?` },
    { role: 'assistant', uuid: ids.Q2.a, text: body(621, 'Wherever a binding points at it.') },
    { role: 'user', uuid: ids.Q11.u, text: `> ${S.Q11}\n\nWho is allowed to edit them?` },
    { role: 'assistant', uuid: ids.Q11.a, text: body(631, S.Q111, S.ASK_Q11) },
    { role: 'user', uuid: ids.Q12.u, text: `> ${S.Q12}\n\nWhat kinds of subjects are there?` },
    { role: 'assistant', uuid: ids.Q12.a, text: body(641, 'Users, groups and service accounts.') },
    { role: 'user', uuid: ids.Q111.u, text: `> ${S.Q111}\n\nDoes edit really allow impersonation?` },
    { role: 'assistant', uuid: ids.Q111.a, text: body(651, 'Yes, inside that namespace only.', S.ASK_Q111) },
  ];
  const at = '2026-11-03T02:00:00.000Z';
  const q = (key: keyof typeof SPLIT_TITLES, parent: string, seq: number, thread: string, question: string) => ({
    anchor: { msgId: ids[key].u, parent, quote: { exact: S[key] }, source: 'selection' as const, at },
    meta: { headId: ids[key].u, status: 'open' as const, title: SPLIT_TITLES[key], titleSource: 'ai' as const, titleState: 'done' as const, question, seq, thread, updatedAt: at },
  });
  const qs = [
    q('Q1', ids.R1.a, 1, '1', 'Who can bind a role in a namespace?'),
    q('Q2', ids.R1.a, 2, '2', 'Where does a cluster role apply?'),
    q('Q11', ids.Q1.a, 3, '1.1', 'Who is allowed to edit them?'),
    q('Q12', ids.Q1.a, 4, '1.2', 'What kinds of subjects are there?'),
    q('Q111', ids.Q11.a, 5, '1.1.1', 'Does edit really allow impersonation?'),
  ];
  return {
    sessionId: SPLIT_SESSION, taskId: SPLIT_TASK, title: 'Threads split screen fixture session',
    rows, parked: [], pinnedMessages: [],
    threadAnchors: qs.map((x) => x.anchor),
    threadMeta: qs.map((x) => x.meta),
  };
}

/** Its own session for the reading-place spec (session-reading-place.spec.ts):
 *  a long main conversation (twelve turns, a long answer each) with a question
 *  asked from the third answer and one from the eighth, each three turns long,
 *  filed between the main turns as a real transcript has them. Every page is
 *  taller than its box, so each has a place to keep. */
export const PLACE_SESSION = 'pw-threads-place-session';
export const PLACE_TASK = 'pw-task-threads-place';
export const PLACE_READY = 'Main turn 1: how does the cache start?';
export const PLACE_PASSAGES = {
  Q1: 'The third answer explains why the warm pages are read first.',
  Q2: 'The eighth answer says when a cold page is dropped.',
} as const;
export const PLACE_TITLES = { Q1: 'Warm pages first', Q2: 'Dropping cold pages' } as const;

export function buildPlaceSession(): ThreadsFixtureSession & { mainAnswer: (n: number) => string } {
  const P = 'b8c9d0';
  let k = 0;
  const t = () => { k++; return { u: fxUuid(P, k, 'u'), a: fxUuid(P, k, 'a') }; };
  const main = Array.from({ length: 12 }, () => t());
  const q1 = Array.from({ length: 3 }, () => t());
  const q2 = Array.from({ length: 3 }, () => t());
  const S = PLACE_PASSAGES;
  const long = (seed: number) => filler(seed, 260);
  const rows: FixtureRow[] = [];
  const mainTurn = (i: number) => {
    rows.push({ role: 'user', uuid: main[i].u, text: i === 0 ? PLACE_READY : `Main turn ${i + 1}: and then?` });
    const lead = i === 2 ? `${S.Q1} ` : i === 7 ? `${S.Q2} ` : '';
    rows.push({ role: 'assistant', uuid: main[i].a, text: `Main answer ${i + 1}. ${lead}${long(700 + i)}` });
  };
  const qTurns = (ids: typeof q1, quote: string, name: string, seed: number) => ids.forEach((x, j) => {
    rows.push({ role: 'user', uuid: x.u, text: j === 0 ? `> ${quote}\n\n${name} turn 1: why?` : `${name} turn ${j + 1}: more?` });
    rows.push({ role: 'assistant', uuid: x.a, text: `${name} answer ${j + 1}. ${long(seed + j)}` });
  });
  for (let i = 0; i < 4; i++) mainTurn(i);
  qTurns(q1, S.Q1, 'Q1', 800);
  for (let i = 4; i < 9; i++) mainTurn(i);
  qTurns(q2, S.Q2, 'Q2', 820);
  for (let i = 9; i < 12; i++) mainTurn(i);
  const at = '2026-11-08T02:00:00.000Z';
  const q = (ids: typeof q1, parent: string, quote: string, title: string, seq: number) => ({
    // A follow-up copies the question's anchor (one key = one question).
    anchors: ids.map((x, j) => ({ msgId: x.u, parent, quote: { exact: quote }, source: j === 0 ? 'selection' as const : 'sticky' as const, at })),
    meta: { headId: ids[0].u, status: 'open' as const, title, titleSource: 'ai' as const, titleState: 'done' as const, question: 'why?', seq, thread: String(seq), updatedAt: at },
  });
  const qs = [q(q1, main[2].a, S.Q1, PLACE_TITLES.Q1, 1), q(q2, main[7].a, S.Q2, PLACE_TITLES.Q2, 2)];
  return {
    sessionId: PLACE_SESSION, taskId: PLACE_TASK, title: 'Threads reading place fixture session',
    rows, parked: [], pinnedMessages: [],
    threadAnchors: qs.flatMap((x) => x.anchors),
    threadMeta: qs.map((x) => x.meta),
    mainAnswer: (n: number) => main[n - 1].a,
  };
}

export function allThreadsFixtures(nowMs: number): ThreadsFixtureSession[] {
  return [
    buildDenseSession(nowMs), buildAiSession(), buildCommentsSession(), buildDocCommentsSession(), buildFailedSession(nowMs), buildRewrittenSession(nowMs), buildReloadSession(),
    buildMapSession(nowMs), buildPinsOnlySession(nowMs), buildTaggedSession(nowMs), buildQueuedSession(), buildMergedSession(), buildMidTurnSession(), buildStrictSession(), buildSplitSession(), buildPlaceSession(),
    buildReviewSession(nowMs), buildReviewOldSession(nowMs), buildReviewMixedSession(nowMs), buildReviewFollowSession(nowMs), buildReviewFollowSession(nowMs, true),
  ];
}

/** The CLI transcript JSONL: one parentUuid chain, like a real transcript. */
export function fixtureJsonl(s: ThreadsFixtureSession, nowMs: number): string {
  const start = nowMs - 3_600_000;
  const lines = s.rows.flatMap((r, i) => {
    const base = {
      uuid: r.uuid,
      parentUuid: i === 0 ? null : s.rows[i - 1].uuid,
      sessionId: s.sessionId,
      timestamp: new Date(start + i * 2000).toISOString(),
    };
    if (r.queuedAs) {
      const op = (operation: string) => JSON.stringify({ type: 'queue-operation', operation, timestamp: base.timestamp, sessionId: s.sessionId, content: r.text });
      return [
        op('enqueue'),
        JSON.stringify({ ...base, type: 'attachment', attachment: { type: 'queued_command', prompt: r.text, commandMode: 'prompt', source_uuid: r.queuedAs } }),
        op('remove'),
      ];
    }
    return [JSON.stringify({
      ...base,
      type: r.role,
      ...(r.isApiError ? { isApiErrorMessage: true } : {}),
      message: r.content
        ? { role: r.role, content: r.content }
        : r.role === 'user'
          ? { role: 'user', content: r.text }
          : { role: 'assistant', content: [{ type: 'text', text: r.text }] },
    })];
  });
  return `${lines.join('\n')}\n`;
}

export function fixtureTask(s: ThreadsFixtureSession, nowIso: string): Record<string, unknown> {
  return {
    id: s.taskId, title: s.title.replace(' session', ' task'), status: 'in_progress', phase: 'IN_PROGRESS',
    priority: 'none', project: 'Walnut', source: 'local', session_ids: [s.sessionId], active_session_ids: [],
    session_id: s.sessionId, session_status: { process_status: 'stopped', mode: 'bypass' },
    created_at: nowIso, updated_at: nowIso, description: '', summary: '', note: '', subtasks: [],
  };
}

export function fixtureRecord(s: ThreadsFixtureSession, nowMs: number, cwd: string): Record<string, unknown> {
  return {
    claudeSessionId: s.sessionId, taskId: s.taskId, project: 'Walnut', process_status: 'stopped', mode: 'bypass',
    last_status_change: new Date(nowMs).toISOString(), startedAt: new Date(nowMs - 3_600_000).toISOString(),
    lastActiveAt: new Date(nowMs).toISOString(), messageCount: s.rows.length, cwd, title: s.title,
    threadAnchors: s.threadAnchors, threadMeta: s.threadMeta, pinnedMessages: s.pinnedMessages,
  };
}

/** Parked rows for session-message-queue.json, keyed by session id. */
export function fixtureParkedQueues(sessions: ThreadsFixtureSession[], nowMs: number): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const s of sessions) {
    if (!s.parked.length) continue;
    out[s.sessionId] = s.parked.map((p, i) => ({
      id: p.id, sessionId: s.sessionId, message: p.message, status: 'parked', userUuid: p.userUuid,
      enqueuedAt: new Date(nowMs - 120_000 + i).toISOString(), parkedAt: new Date(nowMs - 60_000).toISOString(),
      parkedReason: 'Session stopped by user; retry explicitly to send',
    }));
  }
  return out;
}

/** The seeded (reset) state of one fixture session, for resetThreadsFixture. */
export function seededThreadState(sessionId: string, nowMs: number): Pick<ThreadsFixtureSession, 'threadAnchors' | 'threadMeta' | 'pinnedMessages'> | null {
  const s = allThreadsFixtures(nowMs).find((x) => x.sessionId === sessionId);
  return s ? { threadAnchors: s.threadAnchors, threadMeta: s.threadMeta, pinnedMessages: s.pinnedMessages } : null;
}
