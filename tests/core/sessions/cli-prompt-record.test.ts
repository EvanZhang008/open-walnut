/**
 * The session row keeps the prompt its CLI sends (src/core/sessions/cli-prompt-record.ts).
 *
 * Claude Code sends the prompt a conversation recorded until it compacts, whatever a later launch
 * passes. 2026-12-14: a session resumed three times on rebuilt prompts was recorded on the current
 * Threads rules while its CLI still sent those of its last compaction, three weeks before; no change
 * of them was ever told. Every transcript here is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import { readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-cli-prompt-record'));
import { WALNUT_HOME } from '../../../src/constants.js';
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js';
import { WALNUT_PROMPT_MARK } from '../../../src/core/sessions/session-context.js';
import { cliRecordedPrompt, cliSendsLaunch } from '../../../src/core/sessions/cli-prompt-record.js';
import { notePlaceCompaction } from '../../../src/core/sessions/place-notice.js';
import { canonicalJsonlPath } from '../../../src/core/session-file-reader.js';
import type { PromptCacheFacts } from '../../../src/core/sessions/prompt-cache.js';

const OLD = `${WALNUT_PROMPT_MARK} (old rules: answer one line for each)`;
const NEW = `${WALNUT_PROMPT_MARK} (current rules)`;
const CC_BASE = 'You are Claude Code, a made-up base prompt.\n\n';
const t = (i: number) => new Date(Date.UTC(2026, 10, 23, 18, i)).toISOString();

const snapshot = (prompt: string, i: number) => JSON.stringify({ type: 'attachment', timestamp: t(i), attachment: { type: 'prompt_snapshot', systemPrompt: ['x-billing-header', CC_BASE + prompt] } });
const shape = (prompt: string, i: number) => JSON.stringify({ type: 'api-request-shape', timestamp: t(i), shape: { system: [{ type: 'text', text: 'x-billing-header' }, { type: 'text', text: CC_BASE + prompt }] } });
const boundary = (i: number) => JSON.stringify({ type: 'system', subtype: 'compact_boundary', uuid: `b${i}`, timestamp: t(i) });
const user = (text: string, i: number) => JSON.stringify({ type: 'user', timestamp: t(i), message: { role: 'user', content: text } });

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-prompt-record-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});
const file = async (lines: string[]) => {
  const p = path.join(dir, `${randomUUID()}.jsonl`);
  await fs.writeFile(p, lines.join('\n') + '\n');
  return p;
};

describe('cliRecordedPrompt reads what the CLI sends from its own transcript', () => {
  it('the last record since the last compaction, in either row form', async () => {
    expect(await cliRecordedPrompt(await file([user('hi', 0), boundary(1), snapshot(OLD, 2), user('next', 3)]))).toEqual({ state: 'recorded', prompt: OLD });
    expect(await cliRecordedPrompt(await file([boundary(1), shape(OLD, 2), user('next', 3)]))).toEqual({ state: 'recorded', prompt: OLD });
    expect(await cliRecordedPrompt(await file([snapshot(OLD, 1), shape(NEW, 2)]))).toEqual({ state: 'recorded', prompt: NEW });
  });

  it('none when the last compaction came after the last record, or there is no record at all', async () => {
    expect(await cliRecordedPrompt(await file([snapshot(OLD, 1), user('x', 2), boundary(3), user('y', 4)]))).toEqual({ state: 'none' });
    expect(await cliRecordedPrompt(await file([user('x', 1), user('y', 2)]))).toEqual({ state: 'none' });
  });

  it('a message or a tool call that only names a boundary or a record is neither', async () => {
    const quoted = user('the "compact_boundary" and "prompt_snapshot" rows', 4);
    const grep = JSON.stringify({ type: 'assistant', timestamp: t(5), message: { content: [{ type: 'tool_use', name: 'Grep', input: { pattern: 'prompt_snapshot', note: 'compact_boundary' } }] } });
    expect(await cliRecordedPrompt(await file([snapshot(OLD, 1), quoted, grep]))).toEqual({ state: 'recorded', prompt: OLD });
  });

  it('a render point after the last record: the next request renders the launch prompt', async () => {
    const render = JSON.stringify({ type: 'attachment', timestamp: t(3), attachment: { type: 'prompt_render_point', cause: 'set_model_system_prompt' } });
    expect(await cliRecordedPrompt(await file([snapshot(OLD, 1), render, user('x', 4)]))).toEqual({ state: 'none' });
    expect(await cliRecordedPrompt(await file([render, snapshot(OLD, 4)]))).toEqual({ state: 'recorded', prompt: OLD });
  });

  it('a record line across the read chunks is read whole', async () => {
    const big = `${OLD} ${'w'.repeat(300_000)}`;
    const filler = Array.from({ length: 900 }, (_, i) => user('f'.repeat(1_000), i % 60));
    expect(await cliRecordedPrompt(await file([boundary(0), snapshot(big, 1), ...filler]))).toEqual({ state: 'recorded', prompt: big });
  });

  it('unknown past the scan limit, on a record without the Walnut prompt, and on a missing file', async () => {
    const filler = Array.from({ length: 200 }, (_, i) => user('f'.repeat(1_000), i % 60));
    expect(await cliRecordedPrompt(await file([snapshot(OLD, 0), ...filler]), 100_000)).toEqual({ state: 'unknown' });
    expect(await cliRecordedPrompt(await file([snapshot('no Walnut words here', 0)]))).toEqual({ state: 'unknown' });
    expect(await cliRecordedPrompt(path.join(dir, 'missing.jsonl'))).toEqual({ state: 'unknown' });
  });
});

describe('cliSendsLaunch: a launch is sent only where the conversation holds no record', () => {
  const asked: PromptCacheFacts = { tokens: 10, requestAt: t(9), compactedAt: t(5) };
  const unasked: PromptCacheFacts = { tokens: 10, requestAt: t(5), compactedAt: t(5) };
  let prior: string | undefined;
  beforeEach(() => { prior = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = dir; });
  afterEach(() => { if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prior; });

  const row = (over: Record<string, unknown> = {}) => ({ claudeSessionId: randomUUID(), cwd: '/tmp/marina', appliedAppendSystemPrompt: NEW, promptCache: asked, ...over });
  const transcript = async (sid: string, lines: string[]) => {
    const p = canonicalJsonlPath(sid, '/tmp/marina');
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, lines.join('\n') + '\n');
  };

  it("a local row's transcript names the prompt the CLI keeps, also against the row", async () => {
    const r = row();
    await transcript(r.claudeSessionId, [boundary(1), snapshot(OLD, 2), user('x', 3)]);
    expect(await cliSendsLaunch(r)).toEqual({ sendsLaunch: false, reads: OLD, from: 'recorded' });
    const fresh = row();
    await transcript(fresh.claudeSessionId, [snapshot(OLD, 1), boundary(2)]);
    expect(await cliSendsLaunch(fresh)).toEqual({ sendsLaunch: true });
  });

  it('with no transcript to read: sent only when nothing was asked since the last compaction', async () => {
    expect(await cliSendsLaunch(row())).toEqual({ sendsLaunch: false, reads: NEW, from: 'row' });
    expect(await cliSendsLaunch(row({ promptCache: unasked }))).toEqual({ sendsLaunch: true });
    // Another host's transcript is not read here, nor one a resume cuts at an earlier message.
    const remote = row({ host: 'devbox' });
    await transcript(remote.claudeSessionId, [snapshot(OLD, 1)]);
    expect(await cliSendsLaunch(remote)).toEqual({ sendsLaunch: false, reads: NEW, from: 'row' });
    const cut = row({ pendingResumeSessionAt: 'm1' });
    await transcript(cut.claudeSessionId, [snapshot(OLD, 1), boundary(2)]);
    expect(await cliSendsLaunch(cut)).toEqual({ sendsLaunch: false, reads: NEW, from: 'row' });
  });
});

describe('a compaction moves the row to the prompt of the process that compacted', () => {
  beforeEach(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true });
    await fs.mkdir(WALNUT_HOME, { recursive: true });
  });

  it('known launch: the row takes it; nothing known: the row stays', async () => {
    const sid = randomUUID();
    await createSessionRecord(sid, 'task-1', 'marina', WALNUT_HOME);
    await updateSessionRecord(sid, { appliedAppendSystemPrompt: OLD });
    await notePlaceCompaction(sid, 'b1');
    expect((await getSessionByClaudeId(sid))?.appliedAppendSystemPrompt).toBe(OLD);
    await notePlaceCompaction(sid, 'b2', Date.now(), async () => undefined);
    expect((await getSessionByClaudeId(sid))?.appliedAppendSystemPrompt).toBe(OLD);
    await notePlaceCompaction(sid, 'b3', Date.now(), NEW);
    const after = await getSessionByClaudeId(sid);
    expect(after?.appliedAppendSystemPrompt).toBe(NEW);
    expect(after?.lastCompactUuid).toBe('b3');
    // An adopted process: read from its argv.
    await notePlaceCompaction(sid, 'b4', Date.now(), async () => OLD);
    expect((await getSessionByClaudeId(sid))?.appliedAppendSystemPrompt).toBe(OLD);
  });
});

/**
 * The class: a row moved to a prompt its CLI does not send. Every write of the prompt onto an
 * existing row asks where the CLI sends it; a new write fails here until it does.
 */
describe('guard: every write of appliedAppendSystemPrompt onto an existing row knows what the CLI sends', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../src');
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.ts') ? [path.join(d, e.name)] : []));
  // Every update of a row whose patch (its next 600 characters) sets the prompt.
  const writes = walk(root).flatMap((f) => {
    const src = readFileSync(f, 'utf8');
    return [...src.matchAll(/\bupdateSessionRecord\w*\(/g)]
      .filter((m) => /appliedAppendSystemPrompt: /.test(src.slice(m.index!, m.index! + 600).split(/\}\)|\}, \(/)[0]!))
      .map((m) => ({ file: path.relative(root, f), at: m.index!, src }));
  });
  /** Each known write and what makes it right. */
  const KNOWN: Record<string, (w: { at: number; src: string }) => boolean> = {
    // A resume, the owed prompt and a respawn: only after cliSendsLaunch said the CLI sends it, or what its transcript names.
    'providers/claude-code-session.ts': ({ at, src }) => {
      const member = src.slice(src.lastIndexOf('\n  private async ', at), at);
      if (member.includes('data.preassignedSessionId')) return true;
      return member.includes('cliSendsLaunch(');
    },
    // A fork's backfill: only onto a row that holds none.
    'core/sessions/spawn-prefix.ts': ({ at, src }) => src.slice(Math.max(0, at - 1500), at).includes('if (remembered === undefined)'),
    // A compaction: the prompt of the process that compacted.
    'core/sessions/place-notice.ts': ({ at, src }) => src.slice(Math.max(0, at - 1500), at).includes('const launchNow ='),
  };

  it('finds the writes', () => {
    expect(writes.filter((w) => w.file === 'providers/claude-code-session.ts').length).toBeGreaterThanOrEqual(4);
    expect(writes.some((w) => w.file === 'core/sessions/place-notice.ts')).toBe(true);
  });

  it.each(writes.map((w) => [`${w.file}@${w.at}`, w] as const))('%s', (_name, w) => {
    // Clearing it (the prompt not known) moves the row to no prompt the CLI does not send.
    if (/appliedAppendSystemPrompt: undefined\b/.test(w.src.slice(w.at, w.at + 600))) return;
    const rule = KNOWN[w.file];
    expect(rule, `a new write of the prompt onto a row in ${w.file}: ask cliSendsLaunch first (cli-prompt-record.ts)`).toBeDefined();
    expect(rule!(w)).toBe(true);
  });

  it('the stale-notice check of a cold resume reads the prompt the CLI sends, not the launch', () => {
    const src = readFileSync(path.join(root, 'providers/claude-code-session.ts'), 'utf8');
    expect(src).not.toMatch(/dropStaleNotices\(sessionId, msgs, spawnPrompt\)/);
    expect(src.match(/dropStaleNotices\(sessionId, msgs, readsPrompt\)/g)?.length).toBe(2);
  });
});
