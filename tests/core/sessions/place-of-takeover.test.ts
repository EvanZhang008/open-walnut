/**
 * Where a task runs once a switch handed it to another session (engine-switch-place.ts).
 * 2026-12-19, a release rehearsal: a transfer in the same task from folder-b to folder-c ran the
 * new session in folder-c, but task.cwd still named folder-b, so a later fresh start went back.
 *
 * The class guard: every write that marks an engine switch done (a new session, the task's
 * earlier session resumed, the boot watch finishing a run a restart cut short) takes its
 * folder and workspace from takeoverPlace.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { takeoverPlace, workspaceLeftBy } from '../../../src/core/sessions/engine-switch-place.js';
import type { EngineSwitchState, Task } from '../../../src/core/types.js';

const to = (cwd?: string): EngineSwitchState['to'] => ({ engine: 'claude', ...(cwd ? { cwd } : {}) });
const ws = { provider: 'git-worktree', host: '__local__', state: 'ready', root: '/wt/marina-ws', cwd: '/wt/marina-ws', repos: [] } as unknown as NonNullable<Task['workspace']>;

describe('takeoverPlace', () => {
  it('another folder on the same host: the task records it, and its folder is no longer missing', () => {
    expect(takeoverPlace({}, { to: to('/work/folder-c') }, '__local__', '__local__')).toEqual({ cwd: '/work/folder-c', cwd_missing: null });
  });

  it('a move leaves task.cwd alone: it names no host, and starts that name none read it here', () => {
    expect(takeoverPlace({}, { move: true, to: to() }, '__local__', 'cloud')).toEqual({});
    expect(takeoverPlace({}, { move: true, to: to('/srv/marina') }, '__local__', 'cloud')).toEqual({});
  });

  it('an engine switch in the same place writes nothing', () => {
    expect(takeoverPlace({}, { to: to() }, '__local__', '__local__')).toEqual({});
  });

  it('a move off the task\'s workspace leaves it (kept as a record), with no start or resume owed there', () => {
    const cur = { workspace: { ...ws, pending_start: { at: 'x' }, remade: { at: 'y', resume: true } } as never };
    const patch = takeoverPlace(cur, { move: true, to: to() }, '__local__', 'cloud');
    expect(patch.workspace).toMatchObject({ root: '/wt/marina-ws', state: 'ready', left: { to_host: 'cloud' }, remade: { resume: false } });
    expect((patch.workspace as { pending_start?: unknown }).pending_start).toBeUndefined();
  });

  it('another folder outside the workspace leaves it too; a folder inside it keeps it', () => {
    expect(workspaceLeftBy({ workspace: ws }, { to: to('/work/folder-c') }, '__local__')).toBeDefined();
    expect(takeoverPlace({ workspace: ws }, { to: to('/work/folder-c') }, '__local__', '__local__')).toMatchObject({ cwd: '/work/folder-c', workspace: { left: { to_host: '__local__' } } });
    expect(workspaceLeftBy({ workspace: ws }, { to: to('/wt/marina-ws/pkg') }, '__local__')).toBeUndefined();
    expect(workspaceLeftBy({ workspace: ws }, { to: to() }, '__local__')).toBeUndefined();
  });

  it('a folder inside the workspace the task keeps leaves task.cwd as it was (it outlives the worktree)', () => {
    expect(takeoverPlace({ workspace: ws }, { to: to('/wt/marina-ws/pkg') }, '__local__', '__local__')).toEqual({});
  });

  it('the console starts a new session in a workspace only while the task has not left it', async () => {
    const { isWorkspaceStartPlace, isWorkspaceUsable } = await import('../../../web/src/components/workspaces/workspace-text.js');
    const left = { ...ws, left: { to_host: '__local__', at: 'x' } } as never;
    expect(isWorkspaceStartPlace(ws as never)).toBe(true);
    expect(isWorkspaceStartPlace(left)).toBe(false);
    // Still usable for its own menu (remove it, rerun its setup).
    expect(isWorkspaceUsable(left)).toBe(true);
  });

  it('a workspace on another host than the old session\'s, or one already left, is not touched', () => {
    expect(workspaceLeftBy({ workspace: ws }, { move: true, to: to() }, 'cloud')).toBeUndefined();
    expect(workspaceLeftBy({ workspace: { ...ws, left: { to_host: 'cloud', at: 'x' } } }, { move: true, to: to() }, '__local__')).toBeUndefined();
  });
});

describe('every done write of an engine switch takes the task\'s place from takeoverPlace', () => {
  it('each updateTaskRaw that writes an engine_switch with state done spreads takeoverPlace', () => {
    const dir = path.resolve(__dirname, '../../../src/core/sessions');
    const writes: string[] = [];
    const missing: string[] = [];
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      for (const m of text.matchAll(/updateTaskRaw\(/g)) {
        const call = text.slice(m.index!, m.index! + 1800);
        const end = call.search(/\}\)?,\s*\{\s*source:/);
        const body = end > 0 ? call.slice(0, end) : call;
        // Any spread name (state, sw, cur.engine_switch): the done mark itself is what counts.
        if (!/engine_switch:\s*\{\s*\.\.\.[\w.?]+,\s*state:\s*'done'/.test(body)) continue;
        const at = `${f}:${text.slice(0, m.index!).split('\n').length}`;
        writes.push(f);
        if (!/\.\.\.takeoverPlace\(/.test(body)) missing.push(at);
      }
    }
    // The scan finds all three: handOver, resumeEarlier, and the boot watch.
    expect(writes.sort()).toEqual(['engine-switch-resume.ts', 'engine-switch-watch.ts', 'engine-switch.ts']);
    expect(missing).toEqual([]);
  });
});
