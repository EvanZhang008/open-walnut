/**
 * Settings > Phones & Cloud's "Agent move progress" card, as words (web/src/components/settings/sections/cloud/
 * agents-follow-model.ts): every outcome, records case and wait of the design's tables, the summaries of its
 * examples A (in progress, then done), B (all moved, records four ways) and C (every outcome at once), an older
 * record read as "not known" (never as "none came"), the read states, when the card is hidden and when five
 * minutes of failed reads are said to Walnut Health. Machine names are neutral stand-ins.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentsFollowAnswer, FollowNode, FollowRecord } from '../../web/src/api/agents-follow';
import {
  cardOf, healthReportDue, HEALTH_AFTER_MS, hereName, NO_READS, readAnswered, readFailed, readReported, readsGoOn, rowOf, rowsOf,
  type CardView, type FollowReads, type Names, type RowView,
} from '../../web/src/components/settings/sections/cloud/agents-follow-model';

const ORIGINAL_TZ = process.env.TZ;
// Invented times: done 8 minutes after the switch, read 2 minutes later. In the fixed zone below, the local date is one day before the UTC date.
const SWITCH_AT = '2026-11-29T05:40:00.000Z';
const DONE_AT = '2026-11-29T05:48:00.000Z';
const NOW = Date.parse('2026-11-29T05:50:00.000Z');
beforeAll(() => {
  process.env.TZ = 'America/Los_Angeles';
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});
afterAll(() => {
  vi.useRealTimers();
  process.env.TZ = ORIGINAL_TZ;
});

/** Spaces for the no-break spaces the card puts between a number and its noun, and a time and its AM/PM. */
const sp = (s: string) => s.replace(/\u00a0/g, ' ');

const LABELS: Record<string, string> = { 'alice-mac': 'Alice’s Mac', studio: 'Studio Mac' };
const NAMES: Names = { old: 'Alice’s Mac', here: 'devbox', host: (k) => (k === '__local__' ? 'devbox' : LABELS[k] ?? k) };
const CURRENT = { switchId: 'sw-a', state: 'led', from: 'm-old', to: 'm-new', oldMachineHost: 'alice-mac', at: SWITCH_AT };

const node = (title: string, over: Partial<FollowNode> = {}): FollowNode => ({
  taskId: `t-${title.toLowerCase().replace(/\W+/g, '-')}`, title, state: 'queued', at: SWITCH_AT, tries: 0, ...over,
});
const record = (nodes: FollowNode[], over: Partial<FollowRecord> = {}): FollowRecord => ({
  switchId: 'sw-a', oldMachine: 'alice-mac', startedAt: SWITCH_AT, nodes, ...over,
});
const answer = (follow: FollowRecord | null, over: Partial<AgentsFollowAnswer> = {}): AgentsFollowAnswer => ({
  follow, current: CURRENT, here: { mac: false, name: 'devbox' }, ...over,
});
const read = (follow: FollowRecord | null) => readAnswered(NO_READS, answer(follow), NOW);
const shown = (c: CardView) => {
  if (!c.shown) throw new Error('the card is hidden');
  return c;
};
const cardFor = (follow: FollowRecord | null, names: Names = NAMES) => shown(cardOf(read(follow), true, names));
const row = (n: FollowNode, rec: FollowRecord = record([n]), names: Names = NAMES): RowView => rowOf(n, rec, names);
const line = (n: FollowNode, rec?: FollowRecord, names?: Names) => sp(row(n, rec, names).line);
const brief = (rows: RowView[]) => rows.map((r) => `${r.title}: ${sp(r.status)}`);

const ALL_CAME = { memory: 4, missed: [], stayed: [] };
const WHICH = 'Alice’s Mac to devbox, today 9:40 PM';

// ── The design's examples ──

/** Example A, in progress: Walnut VP refused at the start (its model is not offered here), one moved, four to go. */
const exampleA = (): FollowNode[] => [
  node('Walnut VP', { state: 'stayed', outcome: 'not_moved', errorCode: 'model_not_offered', host: 'alice-mac', tries: 1, why: 'model global.x is not offered on devbox' }),
  node('Research lead', { state: 'moving', tries: 1 }),
  node('Calendar lead', { state: 'waiting', wait: 'turn', tries: 1 }),
  node('Home VP', { state: 'moving', wait: 'retry', errorCode: 'server_restarting', tries: 1 }),
  node('Mail lead'),
  node('Finance lead', { state: 'moved', tries: 1, session: 'continued', host: '__local__', records: ALL_CAME }),
];
/** Example A, done: every one but Walnut VP moved. */
const exampleADone = (): FollowRecord => record(exampleA().map((n) => (n.state === 'stayed' ? n
  : { ...n, state: 'moved' as const, wait: undefined, errorCode: undefined, tries: Math.max(1, n.tries), session: 'text' as const, host: '__local__', records: { memory: 2, missed: [], stayed: [] } })), { doneAt: DONE_AT });

/** Example B: all six moved, Claude Code's records four ways. */
const exampleB = (): FollowRecord => record([
  node('Walnut VP', { state: 'moved', tries: 1, session: 'continued', records: ALL_CAME }),
  node('Calendar lead', { state: 'moved', tries: 1, session: 'text', records: { memory: 2, missed: ['memory note notes/seeds.md', 'plan calendar-cleanup.md'], stayed: [{ kind: 'memory', name: 'notes/seeds.md' }, { kind: 'plan', name: 'calendar-cleanup.md' }] } }),
  node('Home VP', { state: 'moved', tries: 2, session: 'continued', records: { memory: 3, missed: ['its scheduled tasks'], stayed: [{ kind: 'scheduled' }] } }),
  node('Mail lead', { state: 'moved', tries: 1, session: 'text', recordsNotCarried: 'host_lost' }),
  node('Research lead', { state: 'moved', tries: 1 }),
  node('Finance lead', { state: 'moved', tries: 1, session: 'text', records: { memory: 0, missed: [], stayed: [] } }),
], { doneAt: DONE_AT });

/** Example C: every outcome in one list. */
const exampleC = (): FollowRecord => record([
  node('Finance lead', { state: 'moved', tries: 1, session: 'continued', records: ALL_CAME }),
  node('Walnut VP', { state: 'stayed', outcome: 'not_moved', errorCode: 'model_not_offered', host: 'alice-mac', tries: 1 }),
  node('Home VP', { state: 'stayed', outcome: 'not_moved', errorCode: 'transcript_not_written', oldStopped: true, host: 'alice-mac', tries: 1 }),
  node('Mail lead', { state: 'stayed', outcome: 'not_known', reads: 3 }),
  node('Research lead', { state: 'queued', wait: 'read', reads: 2 }),
  node('Notes lead', { state: 'stayed', outcome: 'no_move' }),
  node('Travel lead', { state: 'stayed', outcome: 'no_move', host: 'studio' }),
]);

describe('example A', () => {
  it('in progress: 1 of 6 moved, 1 not moved, 4 still to go, an amber "1 not moved" on the page', () => {
    const c = cardFor(record(exampleA()));
    expect(sp(c.summary)).toBe(`${WHICH} · 1 of 6 moved, 1 not moved, 4 still to go`);
    expect(c.status).toEqual({ tone: 'warn', word: '1 not moved' });
    expect(brief(c.rows!)).toEqual([
      'Walnut VP: Not moved', 'Research lead: Moving', 'Calendar lead: Waiting', 'Home VP: Waiting', 'Mail lead: Queued', 'Finance lead: Moved',
    ]);
    expect(c.rows!.map((r) => sp(r.line))).toEqual([
      '1 try · Still answering on Alice’s Mac · Refused before its old session was stopped: its model is not offered on devbox',
      '1 try · Moving its session to devbox',
      '1 try · Waits for its current turn to end; a turn is never cut, so it moves right after',
      '1 try · Walnut restarted during the move; tries again in a minute, and after 3 tries it stays on Alice’s Mac',
      'Not tried yet · Moves when the ones above are done, one at a time',
      '1 try · Continues the old session · Records: all came, 4 memory files',
    ]);
    // Open agent only for one that ended without moving; the raw refusal is the row's hover.
    expect(c.rows!.map((r) => r.openAgent)).toEqual([true, false, false, false, false, false]);
    expect(c.rows![0]!.tip).toBe('model global.x is not offered on devbox');
  });

  it('done: 5 of 6 moved, the one left named with where it still answers', () => {
    const c = cardFor(exampleADone());
    expect(sp(c.summary)).toBe(`${WHICH} · Done at 9:48 PM: 5 of 6 moved, Walnut VP still answering on Alice’s Mac`);
    // A time never breaks from its PM.
    expect(c.summary).toContain('9:48\u00a0PM');
    expect(c.summary).toContain('9:40\u00a0PM');
    expect(c.status).toEqual({ tone: 'warn', word: '1 not moved' });
    expect(c.rows![0]!.title).toBe('Walnut VP');
    expect(c.rows!.slice(1).every((r) => r.status === 'Moved')).toBe(true);
  });
});

describe('example B: all moved, the records four ways', () => {
  it('the summary counts each records case with the words of its rows', () => {
    const c = cardFor(exampleB());
    expect(sp(c.summary)).toBe(`${WHICH} · Done at 9:48 PM: all 6 moved · Records: some stayed on Alice’s Mac for 2, none came for 1, not known for 1`);
    expect(c.status).toBeNull();
  });

  it('each row says what came: all came, some stayed (one piece in parentheses, more under a fold), none came, not known', () => {
    const rows = cardFor(exampleB()).rows!;
    // Records short first (the record's order), then moved whole.
    expect(rows.map((r) => [r.title, r.kind])).toEqual([
      ['Calendar lead', 'moved_short'], ['Home VP', 'moved_short'], ['Mail lead', 'moved_short'], ['Research lead', 'moved_short'],
      ['Walnut VP', 'moved'], ['Finance lead', 'moved'],
    ]);
    const by = Object.fromEntries(rows.map((r) => [r.title, r]));
    expect(sp(by['Calendar lead']!.line)).toBe('1 try · Old session as text · Records: some stayed on Alice’s Mac, 2 memory files came');
    expect(by['Calendar lead']!.stayed).toEqual(['Memory file notes/seeds.md', 'Plan calendar-cleanup.md']);
    expect(sp(by['Home VP']!.line)).toBe('2 tries · Continues the old session · Records: some stayed on Alice’s Mac (scheduled tasks), 3 memory files came');
    expect(by['Home VP']!.stayed).toBeNull();
    expect(sp(by['Mail lead']!.line)).toBe('1 try · Old session as text · Records: none came, Alice’s Mac could not be reached during the move');
    expect(sp(by['Research lead']!.line)).toBe('1 try · Session and records: not known, the move’s record does not say');
    expect(sp(by['Walnut VP']!.line)).toBe('1 try · Continues the old session · Records: all came, 4 memory files');
    expect(sp(by['Finance lead']!.line)).toBe('1 try · Old session as text · Records: all came, it had no memory files');
    expect(rows.every((r) => r.tone === 'ok' && r.status === 'Moved' && !r.openAgent)).toBe(true);
  });
});

describe('example C: every outcome in one list', () => {
  it('counts each outcome apart; the page row is red with the most urgent counts', () => {
    const c = cardFor(exampleC());
    expect(sp(c.summary)).toBe(`${WHICH} · 1 of 7 moved, 2 not moved, 1 not known, 1 still being checked, 2 needed no move`);
    expect({ ...c.status, word: sp(c.status!.word) }).toEqual({ tone: 'error', word: '2 not moved, 1 not known' });
  });

  it('sorts not known, not moved, still going, moved, no move needed; each with its words, colour and Open agent', () => {
    const rows = cardFor(exampleC()).rows!;
    expect(rows.map((r) => [r.title, sp(r.status), r.tone, r.openAgent])).toEqual([
      ['Mail lead', 'Not known', 'error', true],
      ['Walnut VP', 'Not moved', 'warn', true],
      ['Home VP', 'Not moved', 'warn', true],
      ['Research lead', 'Checking', 'muted', false],
      ['Finance lead', 'Moved', 'ok', false],
      ['Notes lead', 'No move needed', 'muted', true],
      ['Travel lead', 'No move needed', 'muted', true],
    ]);
    expect(rows.map((r) => sp(r.line))).toEqual([
      'Not tried · Its session could not be read in 3 rounds, a minute apart, so it is not known which machine it runs on',
      '1 try · Still answering on Alice’s Mac · Refused before its old session was stopped: its model is not offered on devbox',
      '1 try · Back on its old session on Alice’s Mac · Its old session was stopped for the move, then the move failed: the task’s history could not be written on devbox',
      'Not tried yet · Its session could not be read (round 2 of 3, a minute apart); if round 3 fails too, it shows as Not known',
      '1 try · Continues the old session · Records: all came, 4 memory files',
      'Not tried · It has no session any more, so there was nothing to move',
      'Not tried · Its session runs on Studio Mac, not Alice’s Mac, so it stays there',
    ]);
  });
});

describe('outcomes not in the examples', () => {
  it('an old machine that could not be reached says only that: whether its old session answers is not known', () => {
    expect(line(node('Mail lead', { state: 'stayed', outcome: 'not_moved', errorCode: 'host_unreachable', tries: 3 }))).toBe('3 tries · Alice’s Mac could not be reached');
  });

  it('a refusal with a code it does not know reads in plain words, never the raw code', () => {
    expect(line(node('Mail lead', { state: 'stayed', outcome: 'not_moved', errorCode: 'brand_new_code', tries: 1 })))
      .toBe('1 try · Still answering on Alice’s Mac · Refused before its old session was stopped: the move did not go through');
  });

  it('done with more than one left, or one the old machine could not answer for, counts them', () => {
    const two = exampleADone();
    two.nodes[1] = { ...two.nodes[1]!, state: 'stayed', outcome: 'not_moved', errorCode: 'workspace_task', session: undefined, records: undefined };
    expect(sp(cardFor(two).summary)).toBe(`${WHICH} · Done at 9:48 PM: 4 of 6 moved, 2 not moved`);
    const lost = exampleADone();
    lost.nodes[0] = { ...lost.nodes[0]!, errorCode: 'host_unreachable' };
    expect(sp(cardFor(lost).summary)).toBe(`${WHICH} · Done at 9:48 PM: 5 of 6 moved, 1 not moved`);
    const back = exampleADone();
    back.nodes[0] = { ...back.nodes[0]!, oldStopped: true };
    expect(sp(cardFor(back).summary)).toBe(`${WHICH} · Done at 9:48 PM: 5 of 6 moved, Walnut VP back on its old session on Alice’s Mac`);
  });

  it('a not known among them makes the page row red even with none not moved', () => {
    const c = cardFor(record([node('Mail lead', { state: 'stayed', outcome: 'not_known', reads: 3 }), node('Finance lead', { state: 'moved', tries: 1, session: 'text', records: ALL_CAME })], { doneAt: DONE_AT }));
    expect({ ...c.status, word: sp(c.status!.word) }).toEqual({ tone: 'error', word: '1 not known' });
    expect(sp(c.summary)).toBe(`${WHICH} · Done at 9:48 PM: 1 of 2 moved, 1 not known`);
  });
});

describe('the waits: each says what it waits for and what happens if it never comes', () => {
  it('the old machine to connect: no time limit (a Mac, or another machine)', () => {
    const n = node('Mail lead', { state: 'waiting', wait: 'link' });
    expect(line(n)).toBe('Not tried yet · Waits for Alice’s Mac to connect, with no time limit; it moves once that Mac is online');
    expect(row(n).status).toBe('Waiting');
    expect(line(n, record([n]), { ...NAMES, old: 'olddev' })).toBe('Not tried yet · Waits for olddev to connect, with no time limit; it moves once that machine is online');
  });

  it('the old machine to connect after a takeover: or to be known gone', () => {
    const n = node('Mail lead', { state: 'waiting', wait: 'link' });
    expect(line(n, record([n], { takeover: true }))).toBe('Not tried yet · Waits for Alice’s Mac to connect, or to be known gone; it moves once either happens');
  });

  it('a conversation read again: round 1 says rounds 2 and 3, round 2 says round 3', () => {
    expect(line(node('Mail lead', { wait: 'read', reads: 1 }))).toBe('Not tried yet · Its session could not be read (round 1 of 3, a minute apart); if rounds 2 and 3 fail too, it shows as Not known');
    expect(row(node('Mail lead', { wait: 'read', reads: 1 })).status).toBe('Checking');
    expect(line(node('Mail lead', { wait: 'read' }))).toContain('(round 1 of 3, a minute apart)');
  });

  it('a retry names its reason, a turn waits for its end, and a pending move with no wait is Moving or Queued', () => {
    expect(line(node('Home VP', { state: 'moving', wait: 'retry', errorCode: 'start_failed', tries: 2 })))
      .toBe('2 tries · The new session did not start on devbox; tries again in a minute, and after 3 tries it stays on Alice’s Mac');
    expect(row(node('Mail lead', { state: 'moving', tries: 1 })).status).toBe('Moving');
    expect(row(node('Mail lead')).status).toBe('Queued');
  });

  it('a wait the record does not name (an older record) is said as not known', () => {
    const n = node('Mail lead', { state: 'waiting', tries: 1 });
    expect(line(n)).toBe('1 try · Waits, the move’s record does not say for what');
    expect(row(n).status).toBe('Waiting');
  });

  it('a list still going counts the checked apart from the ones to go', () => {
    const c = cardFor(record([node('Mail lead', { wait: 'read', reads: 1 }), node('Home VP', { state: 'waiting', wait: 'link' }), node('Notes lead')]));
    expect(sp(c.summary)).toBe(`${WHICH} · 0 of 3 moved, 1 still being checked, 2 still to go`);
    expect(c.status).toBeNull();
  });
});

describe('an older record (written before these fields) reads as not known, never as none came', () => {
  it('a moved node with no session and no records', () => {
    const n = node('Research lead', { state: 'moved', tries: 1, why: 'moved here' });
    expect(line(n)).toBe('1 try · Session and records: not known, the move’s record does not say');
    expect(row(n).kind).toBe('moved_short');
    const c = cardFor(record([n], { doneAt: DONE_AT }));
    expect(sp(c.summary)).toBe(`${WHICH} · Done at 9:48 PM: all 1 moved · Records: not known for 1`);
    expect(c.summary).not.toContain('none came');
  });

  it('a moved node with records but no session: the session is not known, the records say what came', () => {
    expect(line(node('Research lead', { state: 'moved', tries: 1, records: ALL_CAME }))).toBe('1 try · Session: not known · Records: all came, 4 memory files');
  });

  it('records with sentences only (no pieces): the sentences are what stayed, under the fold even for one', () => {
    const r = row(node('Research lead', { state: 'moved', tries: 1, session: 'text', records: { memory: 1, missed: ['its scheduled tasks (the folder is not known)'] } }));
    expect(sp(r.line)).toBe('1 try · Old session as text · Records: some stayed on Alice’s Mac, 1 memory file came');
    expect(r.stayed).toEqual(['its scheduled tasks (the folder is not known)']);
  });

  it('a stayed node with no outcome is Not moved in grey (not known to work on the old machine), its why not known', () => {
    const n = node('Walnut VP', { state: 'stayed', tries: 1, why: 'its model is not offered here' });
    const r = row(n);
    expect(sp(r.line)).toBe('1 try · Why is not known, the move’s record does not say');
    expect([r.status, r.tone, r.openAgent]).toEqual(['Not moved', 'muted', true]);
    // Alone, the page row's count is grey too; beside one sure to answer on the old machine it is amber.
    const alone = cardOf(readAnswered(NO_READS, answer(record([n])), NOW), true, NAMES);
    expect(alone.shown && alone.status).toEqual({ tone: 'muted', word: '1 not moved' });
    const sure = node('Home VP', { state: 'stayed', tries: 1, outcome: 'not_moved', errorCode: 'model_not_offered', host: 'alice-mac' });
    const both = cardOf(readAnswered(NO_READS, answer(record([n, sure])), NOW), true, NAMES);
    expect(both.shown && both.status).toEqual({ tone: 'warn', word: '2 not moved' });
  });

  it('a record before here was answered still names this machine', () => {
    const r = readAnswered(NO_READS, answer(record(exampleA()), { here: undefined }), NOW);
    expect(cardOf(r, true, NAMES).shown).toBe(true);
  });
});

describe('this machine\'s name', () => {
  it('a Mac is "This Mac"; any other server goes by the switch\'s name for it, its host name only when the switch gave none', () => {
    const cur = { switchId: 'sw-a', to: 'devbox' };
    expect(hereName({ mac: true, name: 'box-one' }, cur, 'This Mac')).toBe('This Mac');
    expect(hereName({ mac: false, name: '0000abcd0001' }, cur, 'This Mac')).toBe('devbox');
    expect(hereName({ mac: false, name: '0000abcd0001' }, { switchId: 'sw-a' }, 'This Mac')).toBe('0000abcd0001');
    expect(hereName({ mac: false, name: '' }, null, 'This Mac')).toBe('this machine');
    // A server before it answered `here` (older): Settings' own name.
    expect(hereName(undefined, cur, 'This Mac')).toBe('This Mac');
  });
});

describe('a count keeps its noun whole', () => {
  it('"3 memory files" breaks neither after the number nor inside the noun', () => {
    const r = row(node('Home VP', { state: 'moved', tries: 1, session: 'continued', records: { memory: 3, missed: [], stayed: [] } }));
    expect(r.line).toContain('3\u00a0memory\u00a0files');
  });
});

describe('records pieces', () => {
  it('pieces of one kind and name are said once; a piece with no name says its kind', () => {
    const r = row(node('Calendar lead', { state: 'moved', tries: 1, session: 'text', records: { memory: 0, missed: ['a', 'b', 'c'], stayed: [{ kind: 'subagents' }, { kind: 'subagents' }, { kind: 'transcript' }, { kind: 'rest' }] } }));
    expect(r.stayed).toEqual(['Subagent transcripts', 'Raw transcript', 'The rest of its records']);
    expect(sp(r.line)).toBe('1 try · Old session as text · Records: some stayed on Alice’s Mac, no memory files came');
  });
});

describe('the read states', () => {
  const rec = record(exampleA());

  it('no list yet: getting it, with every agent on the old machine meanwhile; no Details', () => {
    const c = cardFor(null);
    expect(sp(c.summary)).toBe(`${WHICH} · Getting the move list... Until it comes, every agent works on Alice’s Mac as before; checking every 5 seconds`);
    expect([c.rows, c.status]).toEqual([null, null]);
  });

  it('a record of an older switch is never shown as this one', () => {
    const c = cardFor(record(exampleA(), { switchId: 'sw-old' }));
    expect(sp(c.summary)).toContain('Getting the move list...');
    expect(c.rows).toBeNull();
  });

  it('the first read cannot read the record: said, with the moves going on and Walnut Health after 5 minutes', () => {
    const r = readAnswered(NO_READS, answer(null, { error: 'agents-follow.json could not be parsed' }), NOW);
    const c = shown(cardOf(r, true, NAMES));
    expect(sp(c.summary)).toBe(`${WHICH} · Couldn’t read the move progress: its record could not be read. The moves go on without it; trying again every 5 seconds, and after 5 minutes it shows in Walnut Health`);
    expect([c.rows, c.status]).toEqual([null, null]);
    const none = shown(cardOf(readFailed(r, 'no_answer', NOW + 5_000), true, NAMES));
    expect(sp(none.summary)).toContain('Couldn’t read the move progress: no answer from this Walnut.');
  });

  it('a read that fails after one was shown keeps the last one, marked not live; the next good read is live again', () => {
    const good = readAnswered(NO_READS, answer(rec), NOW - 6 * 60_000); // 9:44 PM
    const stale = shown(cardOf(readFailed(good, 'no_answer', NOW), true, NAMES));
    expect(sp(stale.summary)).toBe(`As of 9:44 PM, not live: no answer from this Walnut, trying again every 5 seconds · ${WHICH} · 1 of 6 moved, 1 not moved, 4 still to go`);
    expect(stale.status).toEqual({ tone: 'muted', word: 'Not live' });
    expect(stale.rows).toHaveLength(6);
    const unreadable = shown(cardOf(readAnswered(good, answer(null, { error: 'torn' }), NOW), true, NAMES));
    expect(sp(unreadable.summary)).toMatch(/^As of 9:44 PM, not live: its record could not be read, /);

    const next = exampleA();
    next[1] = { ...next[1]!, state: 'moved', session: 'text', records: ALL_CAME };
    const live = shown(cardOf(readAnswered(readFailed(good, 'no_answer', NOW), answer(record(next)), NOW + 5_000), true, NAMES));
    expect(sp(live.summary)).toBe(`${WHICH} · 2 of 6 moved, 1 not moved, 3 still to go`);
    expect(live.status).toEqual({ tone: 'warn', word: '1 not moved' });
  });
});

describe('no card', () => {
  const rec = record(exampleA());
  it('with the experiment off', () => {
    expect(cardOf(read(rec), false, NAMES)).toEqual({ shown: false });
  });
  it('on a server without the route (404), and it stops reading', () => {
    const r = readFailed(read(rec), 'absent', NOW);
    expect(cardOf(r, true, NAMES)).toEqual({ shown: false });
    expect(readsGoOn(r)).toBe(false);
  });
  it('without a switch that made this machine the leader, or one with no old machine named', () => {
    expect(cardOf(readAnswered(NO_READS, answer(rec, { current: null }), NOW), true, NAMES)).toEqual({ shown: false });
    expect(cardOf(readAnswered(NO_READS, answer(rec, { current: { ...CURRENT, oldMachineHost: undefined } }), NOW), true, NAMES)).toEqual({ shown: false });
  });
  it('when the old machine had no VP or lead to move', () => {
    expect(cardOf(read(record([], { doneAt: DONE_AT })), true, NAMES)).toEqual({ shown: false });
  });
  it('before any read, or when the first read got no answer (no switch known)', () => {
    expect(cardOf(NO_READS, true, NAMES)).toEqual({ shown: false });
    expect(cardOf(readFailed(NO_READS, 'no_answer', NOW), true, NAMES)).toEqual({ shown: false });
  });
});

describe('reading on, and Walnut Health', () => {
  const rec = record(exampleA());
  it('reads on until the move is done, and while reads fail', () => {
    expect(readsGoOn(NO_READS)).toBe(true);
    expect(readsGoOn(read(rec))).toBe(true);
    expect(readsGoOn(read(null))).toBe(true);
    expect(readsGoOn(read(exampleADone()))).toBe(false);
    expect(readsGoOn(readFailed(read(exampleADone()), 'no_answer', NOW))).toBe(true);
    expect(readsGoOn(readAnswered(NO_READS, answer(rec, { current: null }), NOW))).toBe(false);
    // A done record of an older switch is not this one's: reads go on.
    expect(readsGoOn(read(record([], { switchId: 'sw-old', doneAt: DONE_AT })))).toBe(true);
  });

  it('a run of failures is said once after 5 minutes, from its first failure; a good read starts a new run', () => {
    let r: FollowReads = read(rec);
    r = readFailed(r, 'no_answer', NOW);
    r = readFailed(r, 'no_answer', NOW + 60_000);
    expect(r.failing!.since).toBe(NOW);
    expect(healthReportDue(r, NOW + HEALTH_AFTER_MS - 1)).toBe(false);
    expect(healthReportDue(r, NOW + HEALTH_AFTER_MS)).toBe(true);
    r = readReported(r);
    expect(healthReportDue(readFailed(r, 'no_answer', NOW + HEALTH_AFTER_MS + 5_000), NOW + HEALTH_AFTER_MS + 5_000)).toBe(false);
    r = readAnswered(r, answer(rec), NOW + 2 * HEALTH_AFTER_MS);
    expect(r.failing).toBeNull();
    r = readFailed(r, 'no_answer', NOW + 3 * HEALTH_AFTER_MS);
    expect(r.failing).toEqual({ since: NOW + 3 * HEALTH_AFTER_MS, why: 'no_answer', reported: false });
    expect(healthReportDue(r, NOW + 4 * HEALTH_AFTER_MS)).toBe(true);
  });

  it('never for a server with no switch to show', () => {
    const r = readFailed(readAnswered(NO_READS, answer(null, { current: null }), NOW), 'no_answer', NOW);
    expect(healthReportDue(r, NOW + HEALTH_AFTER_MS)).toBe(false);
  });
});

describe('the list order', () => {
  it('kinds in order, the record order within a kind', () => {
    const rows = rowsOf(record([
      node('a', { state: 'stayed', outcome: 'no_move' }),
      node('b', { state: 'moved', tries: 1, session: 'text', records: ALL_CAME }),
      node('c', { state: 'moved', tries: 1 }),
      node('d'),
      node('e', { state: 'stayed', outcome: 'not_moved', errorCode: 'workspace_task', tries: 1 }),
      node('f', { state: 'stayed', outcome: 'not_known', reads: 3 }),
      node('g', { state: 'stayed', outcome: 'not_moved', errorCode: 'engine_not_on_host', tries: 1 }),
    ]), NAMES);
    expect(rows.map((r) => r.title)).toEqual(['f', 'e', 'g', 'd', 'c', 'b', 'a']);
  });
});
