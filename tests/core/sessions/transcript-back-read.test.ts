/**
 * What an engine switch or a move reads of a Claude Code transcript (transcript-back-read.ts, and
 * activeChainMessages of engine-switch-context.ts): a file too large to read whole is read from its
 * end back to the start of the active context, never a fixed tail, and a stop short of it is told;
 * and every message the model was given is a row, one sent while it worked included.
 * All conversations here are made up.
 */
import { describe, expect, it } from 'vitest';
import { readChainBackwards, transcriptLinesOf } from '../../../src/core/sessions/transcript-back-read.js';
import { activeChainMessages } from '../../../src/core/sessions/engine-switch-context.js';
import { parseSessionMessages } from '../../../src/core/session-history.js';

type Line = Record<string, unknown>;
const stamp = (n: number) => new Date(Date.UTC(2026, 11, 1) + n * 1000).toISOString();

/** A made-up transcript: each line follows the one before it on the chain. */
class Script {
  lines: Line[] = [];
  private n = 0;
  private last: string | null = null;
  private tree(line: Line): this {
    const uuid = `u-${++this.n}`;
    this.lines.push({ uuid, parentUuid: this.last, timestamp: stamp(this.n), sessionId: 's', ...line });
    this.last = uuid;
    return this;
  }
  user(text: string, extra: Line = {}) { return this.tree({ type: 'user', message: { role: 'user', content: text }, ...extra }); }
  /** An old Claude Code's line: on the chain by its parent, never a message. */
  progress() { return this.tree({ type: 'progress', data: {} }); }
  bot(text: string) { return this.tree({ type: 'assistant', message: { id: `m-${this.n}`, role: 'assistant', content: [{ type: 'text', text }] } }); }
  turns(from: number, to: number, fill = 200) {
    for (let i = from; i <= to; i++) this.user(`QUESTION-${i};`).bot(`ANSWER-${i}; ${'word '.repeat(fill)}`);
    return this;
  }
  compact(summary: string, kept: string[] = []) {
    this.last = null;
    this.tree({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 9, ...(kept.length ? { preservedMessages: { anchorUuid: `u-${this.n + 2}`, uuids: kept } } : {}) } });
    return this.user(summary, { isCompactSummary: true });
  }
  /** A message sent while the model worked: queued, handed over as an attachment, never a user line. */
  midTurn(text: string, o: { at?: string; prompt?: unknown; noTime?: boolean } = {}) {
    const at = o.at ?? stamp(++this.n);
    this.lines.push({ type: 'queue-operation', operation: 'enqueue', timestamp: at, sessionId: 's', ...(o.prompt ? {} : { content: text }) });
    this.tree({ type: 'attachment', attachment: { type: 'queued_command', prompt: o.prompt ?? text, source_uuid: `src-${this.n}`, ...(o.noTime ? {} : { timestamp: at }) } });
    this.lines.push({ type: 'queue-operation', operation: 'remove', timestamp: stamp(++this.n), sessionId: 's', ...(o.prompt ? {} : { content: text }) });
    return this;
  }
  requestCopy(bytes: number) { this.lines.push({ type: 'api-request-blob', message: { role: 'user', content: 'c'.repeat(bytes) } }); return this; }
  get bytes(): Buffer { return Buffer.from(this.lines.map((l) => JSON.stringify(l)).join('\n') + '\n'); }
}

function readerOf(file: Buffer) {
  const seen = { lowest: file.length };
  return {
    seen,
    readRangeBytes: async (_path: string, start: number, length: number) => {
      seen.lowest = Math.min(seen.lowest, start);
      const buf = file.subarray(start, start + length);
      return { buf, fileSize: file.length, eof: start + length >= file.length };
    },
  };
}
const LIMITS = { keepBytes: 1e9, readBytes: 1e9, deadlineMs: 60_000, blockBytes: 5_000 };
const back = async (file: Buffer, limits: Partial<typeof LIMITS> = {}) => {
  const reader = readerOf(file);
  const read = await readChainBackwards(reader, '/x.jsonl', file.length, { ...LIMITS, ...limits });
  return { ...read, lowest: reader.seen.lowest, ...await activeChainMessages(read.lines) };
};
const textOf = (messages: Array<{ text: string }>) => messages.map((m) => m.text).join('\n');

describe('a transcript too large to read whole', () => {
  it('is read back to its first line when nothing was compacted', async () => {
    const file = new Script().turns(1, 120).bytes;
    const got = await back(file);
    expect(got.skippedBytes).toBe(0);
    expect(got.compacted).toBe(false);
    expect(got.messages.filter((m) => m.role === 'user')).toHaveLength(120);
    expect(got.messages).toEqual((await activeChainMessages(await transcriptLinesOf(file))).messages);
  });

  it('is read back to the latest compaction and no further, whatever the tail in front of it holds', async () => {
    const file = new Script().turns(1, 300).compact('SUMMARY ONE').turns(301, 400).compact('SUMMARY TWO').turns(401, 460).bytes;
    const got = await back(file);
    expect(got).toMatchObject({ skippedBytes: 0, compacted: true });
    expect(textOf(got.messages)).toContain('SUMMARY TWO');
    expect(textOf(got.messages)).toContain('QUESTION-401;');
    expect(textOf(got.messages)).not.toContain('SUMMARY ONE');
    expect(got.messages).toEqual((await activeChainMessages(await transcriptLinesOf(file))).messages);
    expect(got.lowest, 'the older part is never read').toBeGreaterThan(file.length / 2);
  });

  it('is read past a compaction for the messages that compaction kept', async () => {
    const script = new Script().turns(1, 60);
    // The last two lines before the compaction stay in the context.
    const kept = script.lines.slice(-2).map((l) => l.uuid as string);
    script.requestCopy(20_000).compact('SUMMARY', kept).turns(61, 62);
    const got = await back(script.bytes);
    expect(got.skippedBytes).toBe(0);
    expect(textOf(got.messages)).toContain('ANSWER-60;');
    expect(textOf(got.messages)).not.toContain('ANSWER-58;');
  });

  it('drops the request copies, so they take no room from the conversation', async () => {
    const script = new Script();
    for (let i = 1; i <= 40; i++) script.turns(i, i, 20).requestCopy(6_000);
    const got = await back(script.bytes, { keepBytes: 40_000 });
    expect(got.skippedBytes).toBe(0);
    expect(textOf(got.messages)).toContain('QUESTION-1;');
  });

  it.each([['held', { keepBytes: 30_000 }], ['read', { readBytes: 30_000 }]])('says how much it left when the most bytes %s are reached', async (_name, limits) => {
    const file = new Script().turns(1, 200).bytes;
    const got = await back(file, limits);
    expect(got.skippedBytes).toBeGreaterThan(file.length / 2);
    // Every byte is either read into lines or counted as skipped.
    const read = got.lines.reduce((n, l) => n + Buffer.byteLength(l.raw) + 1, 0);
    expect(got.skippedBytes + read).toBeGreaterThanOrEqual(file.length - 1);
    expect(got.skippedBytes + read).toBeLessThanOrEqual(file.length + 1);
    expect(textOf(got.messages)).toContain('ANSWER-200;');
    expect(textOf(got.messages)).not.toContain('QUESTION-1;');
  });

  it('follows an old transcript\'s progress lines to the parent they stand for, at any block size', async () => {
    const script = new Script();
    for (let i = 1; i <= 40; i++) script.user(`QUESTION-${i};`).progress().bot(`ANSWER-${i}; ${'word '.repeat(100)}`);
    // A line with no parent near the end, off the chain: the start is not reached by meeting one.
    script.lines.splice(-9, 0, { uuid: 'note-1', parentUuid: null, type: 'system', subtype: 'informational', content: 'x', timestamp: stamp(1), sessionId: 's' });
    script.progress();
    script.lines.splice(-1, 0, { uuid: 'note', parentUuid: null, type: 'system', subtype: 'informational', content: 'x', timestamp: stamp(1), sessionId: 's' });
    const file = script.bytes;
    for (let blockBytes = 600; blockBytes < 6_000; blockBytes += 370) {
      const got = await back(file, { blockBytes });
      expect(got.skippedBytes).toBe(0);
      expect(textOf(got.messages), `blocks of ${blockBytes}`).toContain('QUESTION-1;');
    }
  });

  it('reads a line longer than a block whole', async () => {
    const got = await back(new Script().user('QUESTION-1;').bot(`LONG ${'é'.repeat(20_000)} END`).turns(2, 3).bytes);
    expect(got.skippedBytes).toBe(0);
    expect(textOf(got.messages)).toContain(`LONG ${'é'.repeat(20_000)} END`);
  });

  it('fails when the file changes under the read, never answers part of it as the whole', async () => {
    const file = new Script().turns(1, 50).bytes;
    const reader = { readRangeBytes: async (_p: string, start: number, length: number) => (start < file.length / 2 ? null : { buf: file.subarray(start, start + length), fileSize: file.length, eof: false }) };
    await expect(readChainBackwards(reader, '/x.jsonl', file.length, LIMITS)).rejects.toThrow(/changed while it was read/);
  });
});

describe('a message sent while the session worked', () => {
  const rows = async (script: Script) => (await activeChainMessages(await transcriptLinesOf(script.bytes))).messages;
  const said = (messages: Array<{ role: string; text: string; injected?: boolean }>) => messages.filter((m) => m.role === 'user' && !m.injected).map((m) => m.text);

  it('is carried where the model took it', async () => {
    const messages = await rows(new Script().user('ALPHA').bot('on it').midTurn('BRAVO').midTurn('CHARLIE').bot('got both').user('DELTA').bot('ok'));
    expect(messages.map((m) => m.text)).toEqual(['ALPHA', 'on it', 'BRAVO', 'CHARLIE', 'got both', 'DELTA', 'ok']);
  });

  it('is carried in every form Claude Code writes one', async () => {
    const same = stamp(500);
    const messages = await rows(new Script().user('ALPHA').bot('on it')
      .midTurn('PICTURE NOTE', { prompt: [{ type: 'text', text: 'PICTURE NOTE' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }] })
      .midTurn('NO TIME', { noTime: true })
      .midTurn('SAME MOMENT ONE', { at: same }).midTurn('SAME MOMENT TWO', { at: same })
      .bot('all four'));
    expect(said(messages)).toEqual(['ALPHA', 'PICTURE NOTE', 'NO TIME', 'SAME MOMENT ONE', 'SAME MOMENT TWO']);
  });

  it('leaves no message of the whole transcript out: the chain carries what a chat of the same file shows', async () => {
    const script = new Script().turns(1, 3, 3).midTurn('BRAVO').turns(4, 5, 3).midTurn('BRAVO').midTurn('CHARLIE').turns(6, 6, 3);
    const chat = parseSessionMessages(script.bytes.toString('utf8'));
    expect(said(await rows(script))).toEqual(said(chat));
  });
});
