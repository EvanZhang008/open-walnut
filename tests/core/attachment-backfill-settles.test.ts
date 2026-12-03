/**
 * The attachment text backfill settles (src/core/attachment-text.ts): a file whose bytes are
 * unchanged but whose stat moved (an mtime touched by a sync, a copy) takes the new stat in its
 * row, so the next boot's backfill skips it on stat alone. 2026-12-03: 866 of 3,659 files had a
 * moved mtime and the same bytes; each boot (about 50 a day) read all 722 MB of them whole to hash
 * them, the biggest part of the server's memory bursts in its first minutes.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';

const helper = vi.hoisted(() => ({ asked: 0 }));
vi.mock('../../src/constants.js', () => createMockConstants('walnut-attachment-backfill'));
vi.mock('../../src/core/helper-build.js', () => ({
  ensureHelper: async () => { helper.asked++; return null; },
}));

import { NOTES_DIR, WALNUT_HOME } from '../../src/constants.js';
import { closeNotesIndexDb, getNotesIndexDb, upsertAttachmentText } from '../../src/core/notes-index.js';
import { attachmentQueueIdle, backfillAttachments } from '../../src/core/attachment-text.js';

const files = ['pics/a.png', 'pics/b.jpg', 'docs/c.pdf'];
const abs = (rel: string) => path.join(NOTES_DIR, rel);
const hashOf = (bytes: string) => createHash('sha256').update(bytes).digest('hex').slice(0, 12);

async function seed(): Promise<void> {
  for (const rel of files) {
    await fsp.mkdir(path.dirname(abs(rel)), { recursive: true });
    await fsp.writeFile(abs(rel), `bytes of ${rel}`);
    const stat = await fsp.stat(abs(rel));
    upsertAttachmentText({
      path: rel, content_hash: hashOf(`bytes of ${rel}`), text: `text of ${rel}`, method: 'ocr', status: 'ok',
      mtime: stat.mtime.toISOString(), size: stat.size,
    });
  }
}

/** Moves a file's mtime by `ms` without changing its bytes. */
function touch(rel: string, ms: number): void {
  const stat = fs.statSync(abs(rel));
  const at = new Date(stat.mtime.getTime() + ms);
  fs.utimesSync(abs(rel), at, at);
}

beforeEach(async () => {
  closeNotesIndexDb();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(NOTES_DIR, { recursive: true });
  helper.asked = 0;
  expect(getNotesIndexDb()).not.toBeNull();
  await seed();
});

afterEach(() => {
  vi.restoreAllMocks();
  closeNotesIndexDb();
});

describe('attachment text backfill', () => {
  it('queues nothing when every file matches its row', async () => {
    expect((await backfillAttachments()).queued).toBe(0);
  });

  it('a file touched with the same bytes is hashed once, then skipped on every later backfill', async () => {
    touch('pics/a.png', 1);
    touch('docs/c.pdf', 5000);
    expect((await backfillAttachments()).queued).toBe(2);
    await attachmentQueueIdle();
    // Same bytes: no extraction was asked for, and the text stays.
    expect(helper.asked).toBe(0);
    const row = getNotesIndexDb()!.prepare(`SELECT text, mtime FROM attachment_text WHERE path=?`).get('pics/a.png') as { text: string; mtime: string };
    expect(row.text).toBe('text of pics/a.png');
    expect(row.mtime).toBe(fs.statSync(abs('pics/a.png')).mtime.toISOString());
    // The stat-only update keeps the text searchable (the row's update trigger re-indexes it).
    const found = getNotesIndexDb()!.prepare(`SELECT rowid FROM attachment_fts WHERE attachment_fts MATCH 'png'`).all();
    expect(found).toHaveLength(1);
    // The next boot.
    expect((await backfillAttachments()).queued).toBe(0);
  });

  it('a file whose bytes changed is extracted again', async () => {
    await fsp.writeFile(abs('pics/b.jpg'), 'new bytes');
    expect((await backfillAttachments()).queued).toBe(1);
    await attachmentQueueIdle();
    expect(helper.asked).toBe(1);
  });

  it('hashes a file by reading it in pieces, never whole', async () => {
    const whole = vi.spyOn(fsp, 'readFile');
    touch('pics/a.png', 1);
    await backfillAttachments();
    await attachmentQueueIdle();
    expect(whole.mock.calls.filter(([p]) => String(p).startsWith(NOTES_DIR))).toEqual([]);
  });
});
