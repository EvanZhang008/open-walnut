/**
 * A prompt Claude Code's own scheduler fires again is nobody's new message (2026-12-20: one /loop
 * the user typed once read as 20 `sentBy: "person"` rows, 19 of them fires an hour apart, and a
 * person row is the word every task takes for his go-ahead).
 *
 * The fired line repeats the prompt word for word and carries no `origin`: Claude Code marks it
 * with `wakeupSource` and a `turnOrigin` that is not a person's. Tested here: the one predicate
 * (lib/history-session-envelope.ts nonHumanLine), then lines shaped as the CLI writes them, through
 * the real history parser and the JSONL reader of the companion and a host server, and that no
 * reader names a sender from `origin` alone.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { nonHumanLine, schedulerFire, unattendedTurn } from '../../../src/lib/history-session-envelope.js';
import { drainedSendIsAgent } from '../../../src/core/drained-sends.js';
import { transcriptSentBy, personTextOf } from '../../../src/core/sessions/transcript-sent-by.js';
import { parseSessionMessages } from '../../../src/core/session-history.js';
import { transcriptFromJsonl } from '../../../src/core/sessions/transcript-from-jsonl.js';
import { renderOwnTurns } from '../../../src/core/sessions/engine-switch-context.js';

/** What a line a person typed carries: nothing (an older CLI), or one of the two person turn origins. */
const PERSON_LINES: Array<[string, Record<string, unknown>]> = [
  ['no mark at all (an older CLI)', {}],
  ['turnOrigin sdk (typed in Walnut, handed over on stdin)', { turnOrigin: 'sdk' }],
  ['turnOrigin human (typed at the CLI\'s own prompt)', { turnOrigin: 'human' }],
  ['origin human with turnOrigin sdk', { origin: { kind: 'human' }, turnOrigin: 'sdk' }],
  ['turnOrigin unknown (no origin, not Walnut\'s stdin: the line that carried no mark before)', { turnOrigin: 'unknown' }],
];

/** Every way Claude Code says it began the turn itself, and values no release has written yet. */
const UNATTENDED_LINES: Array<[string, Record<string, unknown>]> = [
  ['a /loop wakeup (ScheduleWakeup)', { wakeupSource: 'loop_wakeup', turnOrigin: 'scheduled' }],
  ['a cron job or a missed scheduled task', { wakeupSource: 'schedule_wakeup', turnOrigin: 'scheduled' }],
  ['the fire\'s skill line: wakeupSource and no turnOrigin', { wakeupSource: 'loop_wakeup' }],
  ['turnOrigin scheduled with no wakeupSource', { turnOrigin: 'scheduled' }],
  ['a background run\'s notification', { turnOrigin: 'task_notification' }],
  ['a turn the CLI continued by itself', { turnOrigin: 'auto_continuation' }],
  ['another session\'s turn', { turnOrigin: 'peer' }],
  ['a turn the host made up', { turnOrigin: 'host_synthetic' }],
  ['a system turn', { turnOrigin: 'system' }],
  ['a wakeup source from a later release', { wakeupSource: 'a-source-from-a-future-release' }],
  ['a turn origin from a later release', { turnOrigin: 'a-origin-from-a-future-release' }],
  ['a turn origin that is not a string', { turnOrigin: { kind: 'scheduled' } }],
  ['a scheduler fire on a line stamped human', { origin: { kind: 'human' }, wakeupSource: 'loop_wakeup' }],
];

describe('the CLI\'s own word that it began the turn', () => {
  it.each(PERSON_LINES)('%s is a person\'s', (_name, line) => {
    expect(unattendedTurn(line)).toBe(false);
    expect(nonHumanLine(line)).toBe(false);
  });

  it.each(UNATTENDED_LINES)('%s is not a person\'s', (_name, line) => {
    expect(unattendedTurn(line)).toBe(true);
    expect(nonHumanLine(line)).toBe(true);
  });

  it('an empty or null mark is no mark', () => {
    for (const line of [{ wakeupSource: null }, { wakeupSource: '' }, { turnOrigin: null }, { origin: null }]) {
      expect(nonHumanLine(line), JSON.stringify(line)).toBe(false);
    }
  });

  it('a line with a non-human origin stays not a person\'s whatever its turn origin', () => {
    expect(nonHumanLine({ origin: { kind: 'peer' }, turnOrigin: 'sdk' })).toBe(true);
    expect(unattendedTurn({ origin: { kind: 'peer' }, turnOrigin: 'sdk' })).toBe(false);
  });

  it('a scheduler fire is the wakeup source or the scheduled turn origin, nothing else', () => {
    for (const line of [{ wakeupSource: 'loop_wakeup' }, { wakeupSource: 'schedule_wakeup' }, { turnOrigin: 'scheduled' }, { wakeupSource: 'a-source-from-a-future-release' }]) {
      expect(schedulerFire(line), JSON.stringify(line)).toBe(true);
    }
    for (const line of [{}, { turnOrigin: 'sdk' }, { turnOrigin: 'peer' }, { turnOrigin: 'task_notification' }, { origin: { kind: 'peer' } }, { wakeupSource: '' }]) {
      expect(schedulerFire(line), JSON.stringify(line)).toBe(false);
    }
  });

  it('no send of a line the scheduler fired reads as a person\'s, envelope or plain words', () => {
    for (const fired of [{ wakeupSource: 'loop_wakeup', turnOrigin: 'scheduled' }, { wakeupSource: 'schedule_wakeup' }, { turnOrigin: 'scheduled' }]) {
      expect(drainedSendIsAgent(fired, 'check the mill and report'), JSON.stringify(fired)).toBe(true);
    }
  });

  // The line's origin and its turn origin are its LAST send's (the CLI derives `peer` and
  // `task_notification` from the origin), so they say nothing of a person's words drained before it.
  it.each([
    ['a peer\'s line with no turn origin', { origin: { kind: 'peer' } }],
    ['a peer\'s line as the CLI writes it', { origin: { kind: 'peer' }, turnOrigin: 'peer' }],
    ['a background run\'s line as the CLI writes it', { origin: { kind: 'task-notification' }, turnOrigin: 'task_notification' }],
    ['a turn origin from a later release', { turnOrigin: 'a-origin-from-a-future-release' }],
    ['a typed line', { turnOrigin: 'sdk' }],
  ])('in %s, a person\'s plain words drained with it stay a person\'s', (_name, drained) => {
    expect(drainedSendIsAgent(drained, 'yes, ship it')).toBe(false);
  });
});

/** One JSONL line of a Claude Code transcript. */
const line = (o: Record<string, unknown>) => JSON.stringify(o);
const user = (uuid: string, ts: string, content: unknown, extra: Record<string, unknown> = {}) =>
  line({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content }, uuid, timestamp: ts, userType: 'external', entrypoint: 'sdk-cli', ...extra });
const queueOp = (operation: string, ts: string, content?: string) => line({ type: 'queue-operation', operation, timestamp: ts, sessionId: 's', ...(content ? { content } : {}) });
const reply = (id: string, ts: string, text: string) =>
  line({ type: 'assistant', uuid: `a-${id}`, timestamp: ts, message: { id, role: 'assistant', content: [{ type: 'text', text }] } });

const PROMPT = 'check the mill, rate it with two agents until 8/10';
const LOOP = `/loop ${PROMPT}`;
const COMMAND = `<command-message>loop</command-message>\n<command-name>/loop</command-name>\n<command-args>${PROMPT}</command-args>`;
const SKILL = '# /loop — schedule a recurring or self-paced prompt\n\nParse the input below into an interval and a prompt.';

/**
 * One prompt as Claude Code 2.1.322 writes it: an enqueue of the command as typed, its dequeue,
 * the command line, the skill's line beside it, then the reply. `mark` is what differs between
 * the time the person typed it and a fire.
 */
const turn = (n: number, at: string, mark: Record<string, unknown>, text = LOOP, shown = COMMAND) => {
  const t = (s: number) => `2026-12-19T${at}:${String(s).padStart(2, '0')}.000Z`;
  const { turnOrigin: _turnOrigin, ...companion } = mark;
  return [
    queueOp('enqueue', t(0), text),
    queueOp('dequeue', t(0)),
    user(`u${n}`, t(1), shown, { promptId: `p${n}`, ...mark }),
    ...(shown === COMMAND ? [user(`m${n}`, t(1), [{ type: 'text', text: SKILL }], { promptId: `p${n}`, isMeta: true, turnCompanion: true, ...companion })] : []),
    reply(`r${n}`, t(5), `Round ${n}: nothing new yet.`),
  ];
};
const FIRE = { wakeupSource: 'loop_wakeup', turnOrigin: 'scheduled', queueSkipAttachments: true };
const TYPED = { turnOrigin: 'sdk' };
const jsonl = (lines: string[]) => lines.join('\n') + '\n';

/** The user rows of both readers, as `sentBy` and text. */
const readers: Array<[string, (text: string) => Array<{ sentBy: string; text: string; personText?: string }>]> = [
  ['the history parser', (text) => parseSessionMessages(text)
    .filter((m) => m.role === 'user' && !m.injected)
    .map((m) => {
      const sentBy = transcriptSentBy(m);
      return { sentBy, text: m.text, ...(sentBy === 'person' && personTextOf(m.text) !== undefined ? { personText: personTextOf(m.text) } : {}) };
    })],
  ['the companion / host JSONL reader', (text) => (transcriptFromJsonl('s', text).messages as Array<{ role: string; text: string; sentBy?: string; personText?: string }>)
    .filter((m) => m.role === 'user' && m.text.includes(PROMPT))
    .map((m) => ({ sentBy: m.sentBy ?? 'none', text: m.text, ...(m.personText !== undefined ? { personText: m.personText } : {}) }))],
];

describe.each(readers)('through %s', (_name, rows) => {
  it('a /loop typed once and fired three times is one person row and three agent rows of the same words', () => {
    const read = rows(jsonl([
      ...turn(1, '16:17', TYPED),
      ...turn(2, '16:49', FIRE),
      ...turn(3, '17:20', FIRE),
      ...turn(4, '17:51', FIRE),
    ]));
    expect(read.map((r) => r.sentBy)).toEqual(['person', 'agent', 'agent', 'agent']);
    expect(new Set(read.map((r) => r.text))).toEqual(new Set([LOOP]));
    expect(read.slice(1).every((r) => r.personText === undefined)).toBe(true);
  });

  it('a cron job\'s plain prompt, fired, is an agent row though it reads as typed words', () => {
    const words = `${PROMPT}, then tell me`;
    const read = rows(jsonl([
      ...turn(1, '09:00', TYPED, words, words),
      ...turn(2, '10:00', { wakeupSource: 'schedule_wakeup', turnOrigin: 'scheduled' }, words, words),
    ]));
    expect(read).toEqual([{ sentBy: 'person', text: words }, { sentBy: 'agent', text: words }]);
  });

  it.each(UNATTENDED_LINES)('a line marked as %s is never a person row', (_mark, mark) => {
    const read = rows(jsonl(turn(1, '11:00', mark)));
    expect(read.length).toBeGreaterThan(0);
    expect(read.filter((r) => r.sentBy === 'person'), JSON.stringify(read)).toEqual([]);
  });

  it.each(PERSON_LINES)('a line with %s stays a person row', (_mark, mark) => {
    expect(rows(jsonl(turn(1, '12:00', mark)))).toEqual([{ sentBy: 'person', text: LOOP }]);
  });
});

describe('a line the CLI drained from several queued sends', () => {
  const WORDS = 'yes, ship the mill fix';
  const PEER = '<cross-session-message from="helper [310819]" from-session="ab0040cd-0000-4000-8000-000000000000">\nreview done\n</cross-session-message>';
  /** His words and then `last`, both queued behind a running turn and drained as one line marked `mark`. */
  const drained = (last: string, mark: Record<string, unknown>) => jsonl([
    reply('r0', '2026-12-19T14:00:30.000Z', 'working'),
    queueOp('enqueue', '2026-12-19T14:00:32.000Z', WORDS),
    queueOp('enqueue', '2026-12-19T14:00:33.000Z', last),
    queueOp('dequeue', '2026-12-19T14:00:41.000Z'),
    queueOp('dequeue', '2026-12-19T14:00:41.000Z'),
    user('f3bf1943-3045-4c1f-a5ae-78b635d7d3ed', '2026-12-19T14:00:41.000Z', `${WORDS}\n${last}`, { mergedSendUuids: ['87782fa1-2e16-44b3-b239-788c63f0b0b6'], ...mark }),
    reply('r1', '2026-12-19T14:00:45.000Z', 'ok'),
  ]);
  const senders: Array<[string, (text: string) => string[]]> = [
    ['the history parser', (text) => parseSessionMessages(text).filter((m) => m.role === 'user').map((m) => transcriptSentBy(m))],
    ['the companion / host JSONL reader', (text) => (transcriptFromJsonl('s', text).messages as Array<{ role: string; sentBy?: string }>).filter((m) => m.role === 'user').map((m) => m.sentBy ?? 'none')],
  ];

  describe.each(senders)('through %s', (_name, read) => {
    it.each([
      ['origin peer, turnOrigin peer', { origin: { kind: 'peer' }, turnOrigin: 'peer' }],
      ['origin peer, turnOrigin sdk', { origin: { kind: 'peer' }, turnOrigin: 'sdk' }],
      ['origin peer alone', { origin: { kind: 'peer' } }],
      ['origin task-notification, turnOrigin task_notification', { origin: { kind: 'task-notification' }, turnOrigin: 'task_notification' }],
    ])('his words drained before another session\'s mail stay his (%s)', (_mark, mark) => {
      expect(read(drained(PEER, mark))).toEqual(['person', 'agent']);
    });

    it('no send of a drained line the scheduler fired is his', () => {
      expect(read(drained(PROMPT, { wakeupSource: 'loop_wakeup', turnOrigin: 'scheduled' }))).toEqual(['agent', 'agent']);
    });
  });
});

describe('the context an engine switch carries', () => {
  it('labels a fired prompt as sent to the session, never as the user saying it again', async () => {
    const messages = parseSessionMessages(jsonl([...turn(1, '16:17', TYPED), ...turn(2, '16:49', FIRE), ...turn(3, '17:20', FIRE)]));
    const { text } = await renderOwnTurns(messages);
    expect(text.match(/^### User$/gm) ?? []).toHaveLength(1);
    expect(text.match(/^### Sent to the session \(not typed by the user\)$/gm) ?? []).toHaveLength(2);
  });
});

describe('a send the CLI took mid-turn', () => {
  const attachment = (ts: string, prompt: string, more: Record<string, unknown>) =>
    line({ type: 'attachment', uuid: `att-${ts}`, timestamp: ts, attachment: { type: 'queued_command', prompt, source_uuid: `src-${ts}`, commandMode: 'prompt', timestamp: ts, ...more } });
  const midTurn = (more: Record<string, unknown>) => parseSessionMessages(jsonl([
    user('u1', '2026-12-19T13:00:00.000Z', 'start the long job', TYPED),
    reply('r1', '2026-12-19T13:00:05.000Z', 'On it.'),
    queueOp('enqueue', '2026-12-19T13:00:06.000Z', PROMPT),
    queueOp('remove', '2026-12-19T13:00:07.000Z', PROMPT),
    attachment('2026-12-19T13:00:07.000Z', PROMPT, more),
    reply('r2', '2026-12-19T13:00:09.000Z', 'Noted.'),
  ])).filter((m) => m.role === 'user' && m.text === PROMPT).map((m) => transcriptSentBy(m));

  // The attachment carries the send's `origin` and nothing else of its sender (CLI 2.1.322).
  it('reads its sender off the origin of the attachment that took it', () => {
    expect(midTurn({})).toEqual(['person']);
    expect(midTurn({ origin: { kind: 'human' } })).toEqual(['person']);
    expect(midTurn({ origin: { kind: 'peer' } })).toEqual(['agent']);
    expect(midTurn({ origin: { kind: 'task-notification', subkind: 'scheduled-trigger' } })).toEqual(['agent']);
  });
});

describe('no reader names a sender from the origin alone', () => {
  const SRC = path.resolve(__dirname, '../../../src');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs)$/.test(e.name)) files.push(p);
    }
  };
  walk(SRC);
  const source = (f: string) => fs.readFileSync(f, 'utf8');

  it('the origin-only check is private to its file: every caller asks nonHumanLine of the whole line', () => {
    const callers = files.filter((f) => /\bnonHumanOrigin\b/.test(source(f))).map((f) => path.relative(SRC, f));
    expect(callers).toEqual(['lib/history-session-envelope.ts']);
    expect(source(path.join(SRC, 'lib/history-session-envelope.ts'))).not.toMatch(/export function nonHumanOrigin/);
  });

  it('nobody hands the sender checks one field of the line', () => {
    const narrowed = files.flatMap((f) => [...source(f).matchAll(/\b(?:nonHumanLine|unattendedTurn|schedulerFire|drainedSendIsAgent)\(\s*[\w.?]+\.(?:origin|turnOrigin|wakeupSource)\b/g)]
      .map((m) => `${path.relative(SRC, f)}: ${m[0]}`));
    expect(narrowed).toEqual([]);
  });

  it('each reader of user lines is listed with its calls (a new one passes the line before it is added here)', () => {
    const sites: Record<string, number> = {};
    for (const f of files) {
      const n = (source(f).match(/\b(?:nonHumanLine|drainedSendIsAgent)\(/g) ?? []).length;
      if (n) sites[path.relative(SRC, f)] = n;
    }
    expect(sites).toEqual({
      'lib/history-session-envelope.ts': 1,        // the definition
      'core/drained-sends.ts': 2,                  // drainedSendIsAgent: its definition and its one question
      'core/history-parse.ts': 5,                  // a new line, a merged line, a drained line, a mid-turn take and one cut away from its enqueue
      'core/sessions/transcript-from-jsonl.ts': 5, // an injected line, a string line, its drained sends, a line of blocks and its drained sends
      'core/sessions/unread-lines.ts': 1,          // a line the CLI never read: its own log of it, whole; a line it never logged has none
    });
  });
});
