import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

let tmpDir: string;

vi.mock('../../src/constants.js', () => createMockConstants());

import { WALNUT_HOME, WORKING_MEMORY_FILE } from '../../src/constants.js';
import { getWorkingMemory, isWorkingMemoryEmpty } from '../../src/core/working-memory.js';
import { EMPTY_WORKING_MEMORY } from '../helpers/memory-v2-seeders.js';

/**
 * Suite 2: Working Memory (Unit with Filesystem)
 */

beforeEach(async () => {
  tmpDir = WALNUT_HOME;
  await fsp.rm(tmpDir, { recursive: true, force: true });
  await fsp.mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true });
});

describe('getWorkingMemory', () => {
  it('2.3: returns file content', () => {
    const knownContent = '# Active Focus\nTesting working memory';
    fs.mkdirSync(path.dirname(WORKING_MEMORY_FILE), { recursive: true });
    fs.writeFileSync(WORKING_MEMORY_FILE, knownContent, 'utf-8');

    expect(getWorkingMemory()).toBe(knownContent);
  });

  it('2.4: returns null when file absent', () => {
    expect(getWorkingMemory()).toBeNull();
  });
});

describe('isWorkingMemoryEmpty', () => {
  it('2.5: reads the empty file older versions created as empty', () => {
    expect(isWorkingMemoryEmpty(EMPTY_WORKING_MEMORY)).toBe(true);
  });

  it('2.6: detects real content', () => {
    const content = EMPTY_WORKING_MEMORY.replace(
      '_What is the user currently working on? Active tasks, their IDs, and status._',
      'Working on Memory v2',
    );
    expect(isWorkingMemoryEmpty(content)).toBe(false);
  });

  it('2.7: returns true for null', () => {
    expect(isWorkingMemoryEmpty(null)).toBe(true);
  });
});
