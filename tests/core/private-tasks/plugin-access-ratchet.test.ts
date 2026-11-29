/**
 * Ratchet: a sync plugin never reads or changes a task kept local (src/core/private-tasks/
 * visibility.ts). Every method of the plugin API's `tasks` group (src/core/plugins/server-api.ts),
 * read from the source, either screens task ids against the filter or is listed here with why it
 * needs none. A write is one `write.run('tasks.<name>')` there; its body, which the leader also runs
 * for a plugin placed on another machine, is in plugin-walnut-writes.ts and is read from there.
 * A new method fails here until it is placed.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SCREENS = /providerVisible|providerMayWrite|withoutKept/;
/** Methods that take no existing task, with why. */
const NO_TASK: Record<string, string> = {
  create: 'makes a new task; the birth check (private-tasks/birth.ts) decides its source',
  keepInPlugin: 'marks tasks as the plugin\'s own (plugin_only); a sync plugin keeps none',
  folders: 'lists folders, no task text',
  createFolder: 'makes a folder',
  deleteFolder: 'deletes an empty folder only',
  pinGroups: 'lists pin groups, no task text',
  ensurePinGroup: 'makes a pin group',
};

describe('plugin API access to tasks kept local', () => {
  it('every tasks.* method screens the task ids it takes, or takes none', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../../src/core/plugins/server-api.ts'), 'utf8');
    const start = src.indexOf('\n    tasks: {');
    expect(start).toBeGreaterThan(0);
    const end = src.indexOf('\n    },\n', start);
    const block = src.slice(start, end);
    const heads = [...block.matchAll(/^ {6}(?:async )?(\w+)\(/gm)];
    expect(heads.length).toBeGreaterThan(10);
    const writes = fs.readFileSync(path.join(__dirname, '../../../src/core/plugins/plugin-walnut-writes.ts'), 'utf8');
    /** A write's body: the implementation the API delegates to, whichever server runs it. */
    const writeBody = (name: string): string => {
      const at = writes.indexOf(`async 'tasks.${name}'(`);
      expect(at, `the implementation of tasks.${name}`).toBeGreaterThan(0);
      const next = writes.indexOf("\n  async '", at + 1);
      return writes.slice(at, next < 0 ? writes.length : next);
    };
    const unscreened: string[] = [];
    heads.forEach((m, i) => {
      let body = block.slice(m.index!, heads[i + 1]?.index ?? block.length);
      const delegated = /write\.run\('tasks\.(\w+)'/.exec(body);
      if (delegated) body = writeBody(delegated[1]!);
      if (!SCREENS.test(body) && !(m[1] in NO_TASK)) unscreened.push(m[1]);
    });
    expect(unscreened, 'screen these against the private-task filter or list them in NO_TASK with why').toEqual([]);
    for (const name of Object.keys(NO_TASK)) expect(heads.some((m) => m[1] === name), name).toBe(true);
  });
});
