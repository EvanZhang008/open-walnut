/**
 * Which plain folders a move never copies whole (core/transfer/task-work.ts unmovableFolder). A task that
 * ran in the machine's temp folder took everyone's scratch files along: macOS names /tmp by its real path,
 * /private/tmp, which the rule for a system folder did not know.
 */
import { describe, it, expect } from 'vitest';
import { unmovableFolder } from '../../../src/core/transfer/task-work.js';

describe('a folder a move never copies whole', () => {
  it.each(['/', '/tmp', '/private/tmp', '/private/tmp/', '/var/tmp', '/private/var/tmp', '/private/var', '/private/etc', '/var/folders/ab/cd/T', '/private/var/folders/ab/cd/T',
    '/home/pier', '/Users/pier', '/local/home/pier', '/Users/pier/.open-walnut', '/Users/pier/.open-walnut/notes'])('%s', (dir) => {
    expect(unmovableFolder(dir)).toBe(true);
  });
  it.each(['/tmp/marina', '/private/tmp/marina', '/var/folders/ab/cd/T/marina', '/private/work', '/Users/pier/notes', '/srv/data/marina'])('%s is a task\'s own folder', (dir) => {
    expect(unmovableFolder(dir)).toBe(false);
  });
});
