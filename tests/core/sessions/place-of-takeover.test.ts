/**
 * Where a task runs once a switch handed it to another session (engine-switch-place.ts).
 * 2026-12-19, a release rehearsal: a transfer in the same task from folder-b to folder-c ran the
 * new session in folder-c, but task.cwd still named folder-b, so a later fresh start went back.
 * The same day a move to another host kept task.cwd on the old host's folder; the task now records
 * the host with its folder (Task.cwd_place), so a move writes both.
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
  it('another folder on the same host: the task records it with its host, and its folder is no longer missing', () => {
    expect(takeoverPlace({}, { to: to('/work/folder-c') }, '__local__', '__local__')).toEqual({ cwd: '/work/folder-c', cwd_place: { host: '__local__', cwd: '/work/folder-c' }, cwd_missing: null });
    expect(takeoverPlace({}, { to: to('/srv/folder-c') }, 'cloud', 'cloud')).toEqual({ cwd: '/srv/folder-c', cwd_place: { host: 'cloud', cwd: '/srv/folder-c' }, cwd_missing: null });
  });

  it('a move records the folder the new session runs in, on the host it moved to', () => {
    expect(takeoverPlace({}, { move: true, to: to() }, '__local__', 'cloud', '/srv/tasks/t1/marina')).toEqual({ cwd: '/srv/tasks/t1/marina', cwd_place: { host: 'cloud', cwd: '/srv/tasks/t1/marina' }, cwd_missing: null });
    // The folder the move asked for, when the session's own is not known.
    expect(takeoverPlace({}, { move: true, to: to('/srv/marina') }, '__local__', 'cloud')).toEqual({ cwd: '/srv/marina', cwd_place: { host: 'cloud', cwd: '/srv/marina' }, cwd_missing: null });
    // A move back to this machine names it.
    expect(takeoverPlace({}, { move: true, to: to() }, 'cloud', '__local__', '/Users/me/marina')).toMatchObject({ cwd: '/Users/me/marina', cwd_place: { host: '__local__', cwd: '/Users/me/marina' } });
    // Neither known: nothing to record.
    expect(takeoverPlace({}, { move: true, to: to() }, '__local__', 'cloud')).toEqual({});
  });

  it('a resume of an earlier session records the folder that session runs in', () => {
    expect(takeoverPlace({}, { to: to('/work/folder-c') }, '__local__', '__local__', '/work/folder-c/pkg')).toMatchObject({ cwd: '/work/folder-c/pkg', cwd_place: { host: '__local__', cwd: '/work/folder-c/pkg' } });
  });

  it('a lead (a VP is one) or router: the directory its session runs in is never the task\'s folder; a folder the switch asked for is (2026-12-19 reviews)', () => {
    for (const org_role of ['lead', 'router'] as const) {
      // A move: the node runs in its private task directory (org-own-folder.ts), no folder of the task to
      // record; the host it runs on now is recorded apart (Task.node_place).
      expect(takeoverPlace({ org_role }, { move: true, to: to() }, '__local__', 'cloud', '/srv/tasks/t1')).toEqual({ node_place: { host: 'cloud' } });
      // A folder change on the same host: task.cwd takes it, with its host, for the subtasks to inherit.
      expect(takeoverPlace({ org_role }, { to: to('/work/folder-c') }, '__local__', '__local__', '/home/me/tasks/t1')).toEqual({ cwd: '/work/folder-c', cwd_place: { host: '__local__', cwd: '/work/folder-c' }, cwd_missing: null });
      // A move that names a folder records that folder on the new host.
      expect(takeoverPlace({ org_role }, { move: true, to: to('/srv/marina') }, '__local__', 'cloud', '/srv/tasks/t1')).toMatchObject({ cwd: '/srv/marina', cwd_place: { host: 'cloud', cwd: '/srv/marina' } });
    }
    // Main and an ask: their folder is Walnut's data folder, or their task directory on another host. Neither is
    // a folder of the task to record; the host is.
    for (const who of [{ org_role: 'main' as const, walnut_agent: true }, { walnut_agent: true }]) {
      expect(takeoverPlace(who, { move: true, to: to() }, '__local__', 'cloud', '/srv/main')).toEqual({ node_place: { host: 'cloud' } });
    }
  });

  it('an engine switch in the same place writes nothing, whatever folder its new session reports', () => {
    expect(takeoverPlace({}, { to: to() }, '__local__', '__local__')).toEqual({});
    expect(takeoverPlace({}, { to: to() }, '__local__', '__local__', '/work/folder-b')).toEqual({});
  });

  it('a move back into the workspace it left makes it the task\'s again; anywhere else it stays left', () => {
    const left = { ...ws, left: { to_host: 'cloud', at: '2026-12-01T00:00:00Z' } };
    expect(takeoverPlace({ workspace: left }, { move: true, to: to() }, 'cloud', '__local__', '/wt/marina-ws/pkg')).toMatchObject({ workspace: ws, cwd: '/wt/marina-ws/pkg', cwd_place: { host: '__local__' } });
    expect(takeoverPlace({ workspace: left }, { move: true, to: to() }, 'cloud', '__local__', '/wt/marina-ws')).not.toHaveProperty('workspace.left');
    // Its work returned into it while the session runs in the task directory.
    expect(takeoverPlace({ workspace: left }, { move: true, to: to(), returned_into: ['/wt/marina-ws'] }, 'cloud', '__local__', '/tasks/t1')).toMatchObject({ workspace: ws });
    for (const [host, cwd] of [['__local__', '/tasks/t1/marina'], ['laptop', '/wt/marina-ws']]) expect(takeoverPlace({ workspace: left }, { move: true, to: to() }, 'cloud', host!, cwd)).not.toHaveProperty('workspace');
  });

  it('a move off the task\'s workspace leaves it (kept as a record), with no start or resume owed there', () => {
    const cur = { workspace: { ...ws, pending_start: { at: 'x' }, remade: { at: 'y', resume: true } } as never };
    const patch = takeoverPlace(cur, { move: true, to: to() }, '__local__', 'cloud', '/srv/tasks/t1/marina-ws');
    expect(patch).toMatchObject({ cwd: '/srv/tasks/t1/marina-ws', cwd_place: { host: 'cloud', cwd: '/srv/tasks/t1/marina-ws' } });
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

  it('the same path on another host than the kept workspace\'s is no folder of it', () => {
    const cloudWs = { ...ws, host: 'cloud' } as typeof ws;
    expect(takeoverPlace({ workspace: cloudWs }, { to: to('/wt/marina-ws/pkg') }, '__local__', '__local__')).toMatchObject({ cwd: '/wt/marina-ws/pkg', cwd_place: { host: '__local__', cwd: '/wt/marina-ws/pkg' } });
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
