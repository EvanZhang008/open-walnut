/**
 * Every way a switch or a move can end without a new session tells its asker
 * (src/core/sessions/switch-asker.ts), or is answered by the call itself. Three lists, each of
 * which fails on a new member until someone says how its asker hears:
 *  - who asks for a switch (a call of requestEngineSwitch) and what becomes of a refusal;
 *  - who runs a recorded one (runEngineSwitch);
 *  - who writes a switch down as failed.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { callsOf, catchesOf } from '../../helpers/source-calls.js';

const ROOT = path.resolve(__dirname, '../../..');
function srcFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? srcFiles(p) : /\.ts$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
  });
}
const code = new Map(srcFiles(path.join(ROOT, 'src')).map((p) => [
  path.relative(ROOT, p), fs.readFileSync(p, 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n'),
]));
/** `file -> how many times`, for the files whose code matches. */
function sites(re: RegExp): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [file, text] of code) {
    const n = [...text.matchAll(re)].length;
    if (n) out[file] = n;
  }
  return out;
}

describe('a switch that ends without a new session is told to its asker', () => {
  it('every caller that asks for one: its refusal is the call\'s answer, or is told', () => {
    expect(sites(/(?<!function )\brequestEngineSwitch\(/g)).toEqual({
      // Both wait a bounded while, then tell what comes later (session-switch-route.ts switchWithin).
      'src/web/routes/engine-switch-v1.ts': 1,
      // The second is a team's members, recorded in line after the answer: a refusal is told (tellSwitchAsker),
      // a failed run by runLine, or by the boot's resume after a restart.
      'src/web/routes/task-move-v1.ts': 2,
      // `detach`: a refusal is the send's answer, a later failure is told by engine-switch.ts.
      'src/web/routes/session-chat.ts': 1,
      // The transfer's own answer; past its wait the route tells it (transfer-v1.ts tellLateFailure).
      'src/core/transfer/in-task.ts': 1,
      // The start waits for it, and its refusal is the start's.
      'src/core/sessions/task-start.ts': 1,
      // A person's pick a restart left waiting (runWaitingPicks): no asker waits, and what comes of it is on the task.
      'src/core/sessions/engine-switch.ts': 1,
      // Walnut's own moves: no asker, each follows its move and tries again.
      'src/core/sessions/mac-resume-hold.ts': 1,
      'src/core/org/agents-follow.ts': 1,
    });
    for (const f of ['src/web/routes/engine-switch-v1.ts', 'src/web/routes/task-move-v1.ts']) expect(code.get(f), f).toContain('switchWithin(req, res, work, waitFor');
    expect(code.get('src/web/routes/task-move-v1.ts')).toContain('await tellSwitchAsker(refused)');
    expect(code.get('src/web/routes/transfer-v1.ts')).toContain('tellLateFailure(req');
  });

  it('every run of a recorded one: awaited by its caller, or its failure told', () => {
    expect(sites(/(?<!function )\brunEngineSwitch\(/g)).toEqual({
      // The caller's own (returned), the detached one, a waiting move told to run now (returned, or told), and a team's line.
      'src/core/sessions/engine-switch.ts': 4,
      'src/core/sessions/engine-switch-watch.ts': 1,
    });
    expect(code.get('src/core/sessions/engine-switch.ts')).toMatch(/void runEngineSwitch\([^;]*?\.catch\(\(err: unknown\) => tellSwitchFailed\(/);
    // A waiting move told to run now, in the background.
    expect(code.get('src/core/sessions/engine-switch.ts')).toMatch(/void run\.catch\(\(err: unknown\) => tellSwitchFailed\(task\.id, waiting, err\)\)/);
    const lines = callsOf(code.get('src/core/sessions/engine-switch.ts')!, 'runEngineSwitch(taskId, state, { now: opts.now && state.by !== `task:${taskId}` }).catch');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('return tellSwitchFailed(taskId, state, err)');
    const caught = catchesOf(code.get('src/core/sessions/engine-switch-watch.ts')!, 'runEngineSwitch');
    expect(caught).toHaveLength(1);
    expect(caught[0]).toContain('await tellSwitchFailed(taskId, pending, err)');
  });

  it('every place that writes one down as failed', () => {
    expect(sites(/engine_switch: \{[^{}]*?(?:\{[^{}]*\}[^{}]*?)*?state: 'failed'/g)).toEqual({
      // A newer pick took its place (told), and fail(), whose error goes to whoever ran it. A cancel (callOff, told)
      // writes it through a spread, and a person's words that could not be sent (deliverClaimed) are theirs to read.
      'src/core/sessions/engine-switch.ts': 2,
      // The wait ran out, and a cut start that may still run: both tell.
      'src/core/sessions/engine-switch-watch.ts': 2,
    });
    expect([...code.get('src/core/sessions/engine-switch.ts')!.matchAll(/\btellSwitchAsker\(\[/g)]).toHaveLength(2);
    expect([...code.get('src/core/sessions/engine-switch-watch.ts')!.matchAll(/\btellSwitchAsker\(\[/g)]).toHaveLength(2);
  });
});
