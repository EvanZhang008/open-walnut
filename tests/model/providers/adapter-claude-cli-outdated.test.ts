/**
 * A claude too old for the model it runs (2026-12-22: Opus 5.6 on CLI 2.1.322). Its refusal was worded as a
 * sign-in problem, every background call started a new process to meet it again (719 in nine hours), and the
 * readiness check said nothing was wrong. The fake CLI answers with the words the real one used.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeCliAdapter, MAX_CONCURRENT_CLI, cliFailureOf } from '../../../src/model/providers/adapter-claude-cli.js';
import type { AdapterCallOptions } from '../../../src/model/providers/types.js';
import {
  ClaudeCliOutdatedError, FLOOR_MS, RECHECK_MS, clearCliVersionRefusal, learnedCliFloor, localClaudeCliFloor, noteCliVersionRefusal,
  onLearnedCliFloorChange, readCliVersionRefusal, resetCliVersionRefusalsForTest, standingCliVersionRefusal,
} from '../../../src/core/hosts/claude-cli-outdated.js';

const SAID = "API Error: 400 bedrock: Claude Code 2.1.322 does not support this model; version 2.1.323 or newer is required. Run 'claude update', or update the Claude desktop app, then try again.";

let dir: string;
let runs: string;
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-clioutdated-')); runs = path.join(dir, 'runs'); });
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { resetCliVersionRefusalsForTest(); fs.writeFileSync(runs, ''); });

/** Put a fake claude in place, as an update does: another file behind the same link. */
function install(version: string, answer: string): string {
  const file = path.join(dir, version);
  const lines = [{ type: 'system', subtype: 'init', session_id: 's', model: 'global.anthropic.claude-opus-9-1' }, { type: 'result', subtype: 'success', result: answer }];
  fs.writeFileSync(file, `#!/usr/bin/env bash\necho run >> '${runs}'\ncat <<'JSONL'\n${lines.map((l) => JSON.stringify(l)).join('\n')}\nJSONL\n`, { mode: 0o755 });
  const link = path.join(dir, 'claude');
  fs.rmSync(link, { force: true });
  fs.symlinkSync(file, link);
  return link;
}
const started = (): number => fs.readFileSync(runs, 'utf-8').split('\n').filter(Boolean).length;
const call = (command: string, purpose: AdapterCallOptions['purpose']): AdapterCallOptions => ({
  providerConfig: { api: 'claude-cli', claude_cli_command: command }, model: 'default', maxTokens: 100, system: 's', purpose,
  messages: [{ role: 'user', content: 'hi' }],
});

describe('a claude too old for its model', () => {
  it('is named as that, starts one background process, and works again as soon as it is updated', async () => {
    const adapter = new ClaudeCliAdapter();
    const old = install('2.1.322', SAID);
    for (let i = 0; i < 4; i++) {
      const err = await adapter.sendMessage(call(old, 'background')).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ClaudeCliOutdatedError);
      expect((err as Error).message).toContain('needs 2.1.323 or newer');
      expect((err as Error).message).not.toMatch(/authenticate|sign in/);
    }
    expect(started()).toBe(1);
    // Someone waiting on the turn is always asked for.
    await expect(adapter.sendMessage(call(old, 'interactive'))).rejects.toBeInstanceOf(ClaudeCliOutdatedError);
    expect(started()).toBe(2);
    expect(learnedCliFloor()).toEqual({ minVersion: '2.1.323', model: 'global.anthropic.claude-opus-9-1' });

    const r = await adapter.sendMessage(call(install('2.1.355', 'hello'), 'background'));
    expect(r.content[0]).toMatchObject({ text: 'hello' });
    expect(learnedCliFloor()).toBeNull();
  });

  it('calls that arrive together start no more processes than the slots they get', async () => {
    const adapter = new ClaudeCliAdapter();
    const old = install('2.1.322', SAID);
    const all = await Promise.allSettled(Array.from({ length: 12 }, () => adapter.sendMessage(call(old, 'background'))));
    expect(all.every((r) => r.status === 'rejected' && r.reason instanceof ClaudeCliOutdatedError)).toBe(true);
    expect(started()).toBeLessThanOrEqual(MAX_CONCURRENT_CLI);
  });

  it('a model nobody asks for any more stops being the floor', () => {
    noteCliVersionRefusal('old-pick', { need: '9.1.9' }, { binary: 'b' }, 1_000);
    expect(learnedCliFloor(1_000 + FLOOR_MS - 1)?.minVersion).toBe('9.1.9');
    expect(learnedCliFloor(1_000 + FLOOR_MS)).toBeNull();
  });

  it('a background call asks again after a while: the settings may name another model by then', () => {
    noteCliVersionRefusal(undefined, { need: '2.1.323' }, { binary: 'b' }, 1_000);
    expect(standingCliVersionRefusal(undefined, 'b', 1_000 + RECHECK_MS - 1)).toEqual({ need: '2.1.323' });
    expect(standingCliVersionRefusal(undefined, 'b', 1_000 + RECHECK_MS)).toBeNull();
    expect(standingCliVersionRefusal('haiku', 'b', 1_000)).toBeNull();
  });

  it('is this machine\'s floor for the readiness check, which is told when it moves', async () => {
    let told = 0;
    const off = onLearnedCliFloorChange(() => { told++; });
    noteCliVersionRefusal(undefined, { need: '9.1.10' }, { binary: 'b' });
    noteCliVersionRefusal('haiku', { need: '9.1.9' }, { binary: 'b' });
    expect(told).toBe(1);
    expect((await localClaudeCliFloor())?.minVersion).toBe('9.1.10');
    clearCliVersionRefusal(undefined);
    expect(told).toBe(2);
    expect((await localClaudeCliFloor())?.minVersion).toBe('9.1.9');
    off();
  });
});

describe('what an error text of the CLI is called', () => {
  const failure = (text: string): string | undefined => cliFailureOf({ result: text } as never, '', '')?.message;

  it('only 401 and 403 of every API error code are a sign-in problem, and none is handed on as an answer', () => {
    for (let code = 400; code < 600; code++) {
      const message = failure(`API Error: ${code} something went wrong`);
      expect(message, String(code)).toBeDefined();
      expect(/could not authenticate/.test(message!), String(code)).toBe(code === 401 || code === 403);
    }
    for (const text of ['Failed to authenticate. API Error: 401 OAuth access token has expired', 'Not logged in', 'Please run /login']) {
      expect(failure(text), text).toMatch(/could not authenticate/);
    }
  });

  it('an answer about an error stays an answer', () => {
    expect(failure('The log says API Error: 400, version 2.1.323 or newer is required.')).toBeUndefined();
    expect(readCliVersionRefusal(SAID)).toEqual({ need: '2.1.323', have: '2.1.322' });
    expect(readCliVersionRefusal('prompt is too long')).toBeNull();
  });
});
