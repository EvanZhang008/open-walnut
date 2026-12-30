/**
 * What a session said aloud beside its running step (src/core/sessions/voice-aside.ts) goes in as a user line, and
 * the phone draws a row by its role: both readers that build the phone's rows give it a role of its own, which an
 * app already installed draws as the session's words, not as a system card. One conversation, read by both.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-said-aloud-transcript'));
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader());
const CWD = '/tmp/marina/workspace';
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async (id: string) => ({ claudeSessionId: id, cwd: CWD, process_status: 'idle', startedAt: '2026-11-06T00:00:00Z', lastActiveAt: '2026-11-06T00:00:00Z' }),
}));

import { CLAUDE_HOME } from '../../../src/constants.js';
import { encodeProjectPath } from '../../../src/core/session-history.js';
import { buildSessionTranscript } from '../../../src/core/session-projection.js';
import { transcriptRowsFromJsonl } from '../../../src/core/sessions/transcript-from-jsonl.js';
import { saidAloudNote } from '../../../src/core/sessions/voice-aside.js';

const tmpBase = path.dirname(CLAUDE_HOME);
beforeEach(async () => { await fsp.rm(tmpBase, { recursive: true, force: true }); await fsp.mkdir(tmpBase, { recursive: true }); });
afterEach(async () => { await fsp.rm(tmpBase, { recursive: true, force: true }).catch(() => {}); });

const at = (s: number) => `2026-11-06T09:00:${String(s).padStart(2, '0')}.000Z`;
const user = (uuid: string, text: string, s: number) => ({ type: 'user', uuid, timestamp: at(s), message: { role: 'user', content: [{ type: 'text', text }] } });
const reply = (uuid: string, content: unknown[], s: number) => ({ type: 'assistant', uuid, timestamp: at(s), message: { id: `msg-${uuid}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content } });
const queueOp = (operation: string, content: string, s: number) => ({ type: 'queue-operation', operation, timestamp: at(s), sessionId: 's', content });
/** A line the CLI took between two calls of a running turn: in its transcript, and in the stream file, where Walnut marks each line it wrote. */
const taken = (uuid: string, prompt: string, s: number) => [
  queueOp('enqueue', prompt, s - 10), queueOp('remove', prompt, s),
  { type: 'attachment', uuid, timestamp: at(s), attachment: { type: 'queued_command', prompt, source_uuid: `src-${uuid}`, commandMode: 'prompt', timestamp: at(s) } },
];
const marked = (uuid: string, text: string, s: number) => [{ ...user(uuid, text, s), subtype: 'walnut-injected', walnutMessageId: `qm-${uuid}` }];
const own = (uuid: string, text: string, s: number) => [user(uuid, text, s)];

const WORDS = 'The second part is running, "nothing" failed <so far>.';

it.each(['between two calls', 'as a line of its own'])('both readers give the words as the session\'s, taken %s', async (how) => {
  const midTurn = how === 'between two calls';
  const sid = 'said-aloud-transcript';
  const lines = (line: typeof own | typeof taken) => [
    user('u1', 'run all parts', 1),
    reply('a1', [{ type: 'text', text: 'Running them.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: './step.sh 2' } }], 2),
    { type: 'user', uuid: 'r1', timestamp: at(20), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
    ...line('q1', 'where are you?', 21),
    ...line('q2', saidAloudNote(WORDS, 'where are you?'), 22),
    reply('a2', [{ type: 'text', text: 'All parts passed.' }], 23),
  ];
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD));
  await fsp.mkdir(dir, { recursive: true });
  const file = (ls: unknown[]) => ls.map((l) => JSON.stringify(l)).join('\n');
  await fsp.writeFile(path.join(dir, `${sid}.jsonl`), file(lines(midTurn ? taken : own)));
  const shown = (rows: ReadonlyArray<{ role: string; text: string; kind?: string }>) => rows.filter((r) => !r.kind).map((r) => [r.role, r.text]);
  const expected = [['user', 'run all parts'], ['assistant', 'Running them.'], ['user', 'where are you?'], ['aside', WORDS], ['assistant', 'All parts passed.']];
  expect(shown((await buildSessionTranscript(sid, { rich: true })).messages)).toEqual(expected);
  expect(shown((await buildSessionTranscript(sid)).messages)).toEqual(expected);
  const tail = transcriptRowsFromJsonl(file(lines(midTurn ? marked : own)));
  expect(shown(tail)).toEqual(expected);
  // The row still names the message it was, so a phone that lists it as waiting takes it off its list.
  if (midTurn) expect(tail.find((r) => r.text === WORDS)?.walnutMessageId).toBe('qm-q2');
});

it('a row says which message its words answer, and whose words they stand for', async () => {
  const sid = 'said-aloud-instead';
  const lines = [
    ...own('q1', 'how long?', 1), ...own('q2', saidAloudNote('Two minutes.', 'how long?', 'qm-q1'), 2),
    ...own('q3', 'and then?', 3), ...own('q4', saidAloudNote('Two minutes, then the tests.', 'and then?', 'qm-q3', 'qm-q1'), 4),
    ...own('q5', `${saidAloudNote('One.', 'a', 'qm-a')}\n\n${saidAloudNote('Both.', 'b', 'qm-b', 'qm-a')}`, 5),
    ...own('q6', `${saidAloudNote('Three.', 'c', 'qm-c')}\n\n${saidAloudNote('Four.', 'd', 'qm-d')}`, 6),
  ].map((l) => JSON.stringify(l)).join('\n');
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD));
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, `${sid}.jsonl`), lines);
  const expected = [
    { text: 'Two minutes.', saidFor: 'qm-q1' },
    { text: 'Two minutes, then the tests.', saidFor: 'qm-q3', saidInstead: ['qm-q1'] },
    { text: 'Both.', saidFor: 'qm-b', saidInstead: ['qm-a'] },
    { text: 'Three.\n\nFour.', saidParts: [{ saidFor: 'qm-c', text: 'Three.' }, { saidFor: 'qm-d', text: 'Four.' }] },
  ];
  for (const rows of [(await buildSessionTranscript(sid, { rich: true })).messages, (await buildSessionTranscript(sid)).messages, transcriptRowsFromJsonl(lines)]) {
    const asides = rows.filter((r) => r.role === 'aside');
    expect(asides).toHaveLength(4);
    asides.forEach((r, i) => expect(r).toMatchObject(expected[i]));
    expect(asides[0]).not.toHaveProperty('saidInstead');
    for (const one of asides.slice(0, 3)) expect(one).not.toHaveProperty('saidParts');
  }
});

// Apps already installed know no such role: what makes them draw it right must stay true of the source they were built from.
it('the phone draws any row that is not the user\'s as the session\'s, and only `assistant` ones are matched to the stream', async () => {
  const app = async (file: string) => (await fsp.readFile(new URL(`../../../ios-native/Walnut/${file}`, import.meta.url), 'utf8')).replace(/\s+/g, ' ');
  expect(await app('API/Models.swift')).toContain('var isUser: Bool { role == "user" }');
  expect(await app('Views/Chat/MessageRow.swift')).toContain('case nil: if message.isUser { userBubble } else { assistantText }');
  expect(await app('Stores/SessionConversationStore.swift')).toContain('func isReplyText(_ m: ChatMessage) -> Bool { m.role == "assistant" && m.kind == nil }');
});
