import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('notes-v2-test'));

// The semantic leg is not under test here — stub the whole index lane so the
// hybrid search exercises only the structural (string) leg deterministically.
// It also keeps the reconciler (which upserts each changed note into the index,
// best-effort) from opening a real search.sqlite or loading an embedding model:
// that async file I/O would otherwise race test teardown.
vi.mock('../../../src/core/search/wiring.js', () => ({
  isSearchV2Enabled: () => true,
  searchV2Lane: vi.fn(async () => []),
  upsertSearchV2File: vi.fn(async () => {}),
  sweepSearchV2Files: vi.fn(async () => ({ changed: 0, removed: 0 })),
  getSearchIndexStatus: vi.fn(() => ({
    enabled: true, model: null, docs: 0, byKind: {},
    backfillRunning: false, error: null,
  })),
  searchIndexBackfillRunning: vi.fn(() => false),
}));

import express from 'express';
import request from 'supertest';
import { notesV2Router, settleIndexBootstrap } from '../../../src/web/routes/notes-v2.js';
import { errorHandler } from '../../../src/web/middleware/error-handler.js';
import { WALNUT_HOME } from '../../../src/constants.js';
import { rebuildIndex, resetNotesIndexer } from '../../../src/core/notes-indexer.js';

const NOTES_DIR = path.join(WALNUT_HOME, 'notes');

function createApp() {
  const app = express();
  app.use(express.json({ limit: '3mb' }));
  app.use('/api/notes-v2', notesV2Router);
  app.use(errorHandler);
  return app;
}

/** Helper to write a note file directly on disk */
async function writeNote(relPath: string, content: string): Promise<void> {
  const fullPath = path.join(NOTES_DIR, relPath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, content, 'utf-8');
}

/** Helper to read a note file from disk */
async function readNote(relPath: string): Promise<string> {
  return fs.readFile(path.join(NOTES_DIR, relPath), 'utf-8');
}

/** Helper to check if a file exists */
async function fileExists(relPath: string): Promise<boolean> {
  try {
    await fs.stat(path.join(NOTES_DIR, relPath));
    return true;
  } catch {
    return false;
  }
}

/**
 * Build the structural index from whatever is on disk. The structural sidecar
 * is the source of truth for search/backlinks/list/tags, so tests that write
 * notes directly to disk must reconcile before asserting index-backed reads.
 */
async function syncIndex(): Promise<void> {
  await rebuildIndex();
}

// Await the router bootstrap and every tracked rebuild before removing its home.
async function quiesceIndex(): Promise<void> {
  await settleIndexBootstrap();
}

beforeEach(async () => {
  await quiesceIndex();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(NOTES_DIR, { recursive: true });
  resetNotesIndexer(); // re-arm the reconciler for this test
});

afterEach(async () => {
  await quiesceIndex();
  // maxRetries: the off-loop indexer can still be flushing a sqlite write when
  // teardown starts; a bare rm intermittently hits ENOTEMPTY (flake).
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

// ─── GET / — File Tree ────────────────────────────────────────────────

describe('GET /api/notes-v2 (tree)', () => {
  it('returns empty tree when no notes exist', async () => {
    const app = createApp();
    const res = await request(app).get('/api/notes-v2');

    expect(res.status).toBe(200);
    expect(res.body.tree).toEqual([]);
  });

  it('returns tree with files and folders', async () => {
    await writeNote('hello.md', '# Hello');
    await writeNote('sub/nested.md', '# Nested');

    const app = createApp();
    const res = await request(app).get('/api/notes-v2');

    expect(res.status).toBe(200);
    const { tree } = res.body;
    expect(tree.length).toBe(2); // folder first, then file

    // Folder comes first (sorted: folders before files)
    const folder = tree.find((n: any) => n.type === 'folder');
    expect(folder).toBeDefined();
    expect(folder.name).toBe('sub');
    expect(folder.children).toHaveLength(1);
    expect(folder.children[0].name).toBe('nested.md');

    const file = tree.find((n: any) => n.type === 'file');
    expect(file).toBeDefined();
    expect(file.name).toBe('hello.md');
    expect(file.path).toBe('hello.md');
  });

  it('skips hidden files and non-attachment, non-.md files', async () => {
    await writeNote('.hidden.md', 'hidden');
    await fs.writeFile(path.join(NOTES_DIR, 'readme.txt'), 'not markdown'); // not an attachment type
    await writeNote('visible.md', '# Visible');

    const app = createApp();
    const res = await request(app).get('/api/notes-v2');

    expect(res.status).toBe(200);
    expect(res.body.tree).toHaveLength(1);
    expect(res.body.tree[0].name).toBe('visible.md');
    expect(res.body.tree[0].kind).toBe('note');
  });

  it('includes attachment files (png/jpg/pdf) marked kind=attachment', async () => {
    await writeNote('note.md', '# Note');
    await fs.mkdir(path.join(NOTES_DIR, '_attachment'), { recursive: true });
    await fs.writeFile(path.join(NOTES_DIR, '_attachment', 'pic.png'), 'PNGBYTES');
    await fs.writeFile(path.join(NOTES_DIR, '_attachment', 'scan.PDF'), '%PDF-1.4'); // uppercase ext
    await fs.writeFile(path.join(NOTES_DIR, '_attachment', 'data.csv'), 'a,b'); // excluded type

    const app = createApp();
    const res = await request(app).get('/api/notes-v2');

    expect(res.status).toBe(200);
    const folder = res.body.tree.find((n: any) => n.name === '_attachment');
    expect(folder).toBeDefined();
    const names = folder.children.map((c: any) => c.name).sort();
    expect(names).toEqual(['pic.png', 'scan.PDF']); // csv excluded
    for (const child of folder.children) {
      expect(child.kind).toBe('attachment');
    }
  });
});

// ─── GET /attachment — serve image/pdf bytes ─────────────────────────

describe('GET /api/notes-v2/attachment', () => {
  it('serves a png with the right content-type', async () => {
    await fs.mkdir(path.join(NOTES_DIR, '_attachment'), { recursive: true });
    await fs.writeFile(path.join(NOTES_DIR, '_attachment', 'pic.png'), 'PNGBYTES');

    const app = createApp();
    const res = await request(app)
      .get('/api/notes-v2/attachment')
      .query({ path: '_attachment/pic.png' });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/png');
    expect(res.headers['content-disposition']).toBe('inline');
    expect(res.body.toString()).toBe('PNGBYTES');
  });

  it('serves a pdf (uppercase ext) as application/pdf', async () => {
    await fs.mkdir(path.join(NOTES_DIR, '_attachment'), { recursive: true });
    await fs.writeFile(path.join(NOTES_DIR, '_attachment', 'scan.PDF'), '%PDF-1.4');

    const app = createApp();
    const res = await request(app)
      .get('/api/notes-v2/attachment')
      .query({ path: '_attachment/scan.PDF' });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
  });

  it('rejects a disallowed type (yaml)', async () => {
    await fs.writeFile(path.join(NOTES_DIR, 'evil.yaml'), 'x');
    const app = createApp();
    const res = await request(app).get('/api/notes-v2/attachment').query({ path: 'evil.yaml' });
    expect(res.status).toBe(400);
  });

  it('serves an svg only under a sandbox CSP, so its script runs nowhere', async () => {
    await fs.writeFile(path.join(NOTES_DIR, 'diagram.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const res = await request(createApp()).get('/api/notes-v2/attachment').query({ path: 'diagram.svg' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/svg+xml');
    expect(res.headers['content-security-policy']).toMatch(/^sandbox;.*default-src 'none'/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  describe('files a note links to that Notes does not show', () => {
    const get = (p: string, note = 'Bakery/Orders.md') => request(createApp()).get('/api/notes-v2/attachment').query({ path: p, note });

    it('serves each type as a download, whole or a range of it', async () => {
      const { LINKED_FILE_MIME } = await import('../../../src/core/notes/linked-files.js');
      await fs.mkdir(path.join(NOTES_DIR, 'Bakery'), { recursive: true });
      for (const ext of Object.keys(LINKED_FILE_MIME)) {
        await fs.writeFile(path.join(NOTES_DIR, 'Bakery', `sample \u4e00.${ext}`), `bytes of ${ext}`);
        const res = await get(`sample%20\u4e00.${ext}`).buffer(true).parse((r, done) => {
          const parts: Buffer[] = []; r.on('data', (c) => parts.push(c)); r.on('end', () => done(null, Buffer.concat(parts)));
        });
        expect(res.status, ext).toBe(200);
        expect(res.body.toString(), ext).toBe(`bytes of ${ext}`);
        expect(res.headers['content-type'], ext).toBe(LINKED_FILE_MIME[ext]);
        expect(res.headers['content-disposition'], ext).toMatch(/^attachment; filename\*=UTF-8''sample%20%E4%B8%80\./);
        expect(res.headers['x-content-type-options'], ext).toBe('nosniff');
      }
      const part = await get('sample \u4e00.txt').set('Range', 'bytes=0-4');
      expect(part.status).toBe(206);
      expect(part.text).toBe('bytes');
    });

    it('a link that says \"here\" opens the file beside the note before one of that name at the top', async () => {
      await writeNote('same.m4a', 'TOP LEVEL');
      await writeNote('Bakery/same.m4a', 'HERE');
      const length = async (ref: string) => Number((await get(ref).buffer(true)).headers['content-length']);
      expect(await length('./same.m4a')).toBe(4);
      expect(await length('same.m4a')).toBe(9);
      const { resolveAttachmentInIndex } = await import('../../../src/web/routes/notes-attachment.js');
      const index = ['same.pdf', 'Bakery/same.pdf'];
      expect(resolveAttachmentInIndex('./same.pdf', 'Bakery/Orders.md', index)).toBe('Bakery/same.pdf');
      expect(resolveAttachmentInIndex('same.pdf', 'Bakery/Orders.md', index)).toBe('same.pdf');
    });

    it('a range past the end is refused with that status, and nothing says when the file was written', async () => {
      await writeNote('Bakery/short.csv', 'a,b');
      const past = await get('short.csv').set('Range', 'bytes=100-200');
      expect(past.status).toBe(416);
      expect(past.body.error).toBeTruthy();
      const whole = await get('short.csv');
      expect(whole.headers['last-modified']).toBeUndefined();
      expect(whole.headers['cache-control']).toContain('no-transform');
    });

    it('a saved web page is never served as a page', async () => {
      await writeNote('Bakery/page.html', '<script>1</script>');
      const res = await get('page.html');
      expect(res.headers['content-type']).toBe('application/octet-stream');
      expect(res.headers['content-disposition']).toMatch(/^attachment/);
    });

    it('finds one by its name alone in another folder, nearest the note first', async () => {
      await writeNote('Bakery/Old/_attachment/bell.m4a', 'NEAR');
      await writeNote('Else/_attachment/bell.m4a', 'FAR');
      const res = await get('bell.m4a').buffer(true);
      expect(res.status).toBe(200);
      expect(Number(res.headers['content-length'])).toBe(4);
      const { getNotesTree } = await import('../../../src/core/notes-tree.js');
      expect(JSON.stringify((await getNotesTree()).tree)).not.toContain('bell.m4a');
    });

    it('never serves what is outside the vault, a secret, a private key or an unknown type', async () => {
      await writeNote('Bakery/config.yaml', 'token: x');
      await writeNote('Bakery/server.key', 'PRIVATE');
      await writeNote('Bakery/tool.command', 'echo');
      await writeNote('.backup/old/export.json', '{}');
      expect((await get('.backup/old/export.json')).status).toBe(404);
      const secret = path.join(WALNUT_HOME, 'device-auth.json');
      const outside = path.join(WALNUT_HOME, 'auth-profiles.json');
      await fs.writeFile(outside, '{"k":"v"}');
      await fs.symlink(outside, path.join(NOTES_DIR, 'Bakery', 'linked.json')).catch(() => {});
      for (const ref of ['config.yaml', 'server.key', 'tool.command']) expect((await get(ref)).status, ref).toBe(400);
      for (const ref of ['../../auth-profiles.json', '../../../etc/hosts.txt', secret, 'linked.json']) expect((await get(ref)).status, ref).toBe(404);
    });

    it('a note folder that is a link into the artifacts tree serves its files', async () => {
      const real = path.join(WALNUT_HOME, 'artifacts', 'notes', 'n_1', 'files');
      await fs.mkdir(path.join(real, '_attachment'), { recursive: true });
      await fs.writeFile(path.join(real, '_attachment', 'sample.m4a'), 'REAL');
      await fs.mkdir(NOTES_DIR, { recursive: true });
      await fs.symlink(real, path.join(NOTES_DIR, 'Library'));
      const res = await get('_attachment/sample.m4a', 'Library/Shelves.md').buffer(true);
      expect(res.status).toBe(200);
      expect(Number(res.headers['content-length'])).toBe(4);
    });

    it('a document over 50 MB on this disk is sent whole', async () => {
      const size = 51 * 1024 * 1024;
      await fs.mkdir(path.join(NOTES_DIR, 'Bakery'), { recursive: true });
      const fh = await fs.open(path.join(NOTES_DIR, 'Bakery', 'catalog.pdf'), 'w');
      await fh.truncate(size); await fh.close();
      const res = await request(createApp()).head('/api/notes-v2/attachment').query({ path: 'catalog.pdf', note: 'Bakery/Orders.md' });
      expect(res.status).toBe(200);
      expect(Number(res.headers['content-length'])).toBe(size);
    });
  });

  it('resolves a markdown image the way the note means it: relative to its folder, percent-decoded', async () => {
    // Notion exports write `![](Untitled%201.jpeg)` for the file `Untitled 1.jpeg`.
    await fs.mkdir(path.join(NOTES_DIR, 'Trips', 'Spring'), { recursive: true });
    await fs.mkdir(path.join(NOTES_DIR, 'Trips', 'shared'), { recursive: true });
    await fs.mkdir(path.join(NOTES_DIR, 'Other'), { recursive: true });
    await fs.writeFile(path.join(NOTES_DIR, 'Trips', 'Spring', 'Untitled 1.jpeg'), 'BESIDE');
    await fs.writeFile(path.join(NOTES_DIR, 'Other', 'Untitled 1.jpeg'), 'STRANGER');
    await fs.writeFile(path.join(NOTES_DIR, 'Trips', 'shared', 'map.png'), 'UP');
    const app = createApp();
    const get = (p: string) => request(app).get('/api/notes-v2/attachment').query({ path: p, note: 'Trips/Spring/Plan.md' });

    for (const ref of ['Untitled%201.jpeg', 'Untitled 1.jpeg', './Untitled%201.jpeg']) {
      const res = await get(ref);
      expect(res.status, ref).toBe(200);
      expect(res.body.toString(), ref).toBe('BESIDE');
    }
    const up = await get('../shared/map.png');
    expect(up.status).toBe(200);
    expect(up.body.toString()).toBe('UP');
    // A climb out of the vault is never served.
    expect((await get('../../../../etc/passwd.png')).status).toBe(404);
  });

  it('every image type the route serves inline is one each notes surface draws and the tree lists', async () => {
    // A new image type served inline but missing from NOTE_IMAGE_EXTS would show
    // as a file card in an embed; missing from ATTACHMENT_EXTS, the tree and the
    // vault-wide name match would not see it at all.
    const { INLINE_IMAGE_EXTS } = await import('../../../src/web/routes/notes-v2.js');
    const { ATTACHMENT_EXTS } = await import('../../../src/core/notes-tree.js');
    const { NOTE_IMAGE_EXTS } = await import('../../../web/src/components/notes/notes-image-types.js');
    expect(INLINE_IMAGE_EXTS.length).toBeGreaterThan(5);
    for (const ext of INLINE_IMAGE_EXTS) {
      expect(NOTE_IMAGE_EXTS.has(ext), ext).toBe(true);
      expect(ATTACHMENT_EXTS.has(ext), ext).toBe(true);
    }
    for (const ext of NOTE_IMAGE_EXTS) expect(INLINE_IMAGE_EXTS, ext).toContain(ext);
  });

  it('the companion copy resolves a markdown image the same way (relative, decoded)', async () => {
    const { resolveAttachmentInIndex } = await import('../../../src/web/routes/notes-attachment.js');
    const index = ['Trips/Spring/Untitled 1.jpeg', 'Other/Untitled 1.jpeg', 'Trips/shared/map.png'];
    expect(resolveAttachmentInIndex('Untitled%201.jpeg', 'Trips/Spring/Plan.md', index)).toBe('Trips/Spring/Untitled 1.jpeg');
    expect(resolveAttachmentInIndex('../shared/map.png', 'Trips/Spring/Plan.md', index)).toBe('Trips/shared/map.png');
    expect(resolveAttachmentInIndex('../../../x.png', 'Trips/Spring/Plan.md', index)).toBeNull();
  });

  it('a markdown image (exact=1) never draws a same-named file from elsewhere', async () => {
    await fs.mkdir(path.join(NOTES_DIR, 'Elsewhere'), { recursive: true });
    await fs.writeFile(path.join(NOTES_DIR, 'Elsewhere', 'image.png'), 'STRANGER');
    await fs.mkdir(path.join(NOTES_DIR, 'Here', 'shots'), { recursive: true });
    await fs.writeFile(path.join(NOTES_DIR, 'Here', 'shots', 'own.png'), 'OWN');
    const app = createApp();
    const get = (p: string, exact?: string) => request(app).get('/api/notes-v2/attachment')
      .query({ path: p, note: 'Here/Note.md', ...(exact ? { exact } : {}) });
    expect((await get('image.png', '1')).status).toBe(404);
    // The vault-wide name match stays for ![[embeds]] (no exact).
    expect((await get('image.png')).body.toString()).toBe('STRANGER');
    // An exact vault path still answers, and so does a path beside the note.
    expect((await get('Elsewhere/image.png', '1')).body.toString()).toBe('STRANGER');
    expect((await get('shots/own.png', '1')).body.toString()).toBe('OWN');
    const { resolveAttachmentInIndex } = await import('../../../src/web/routes/notes-attachment.js');
    expect(resolveAttachmentInIndex('image.png', 'Here/Note.md', ['Elsewhere/image.png'], { exact: true })).toBeNull();
  });

  it('an embed naming a vault path draws that path before a same-named file beside the note', async () => {
    // 2026-11-05 review: ![[shared/map.png]] in A/Note.md drew A/shared/map.png.
    await fs.mkdir(path.join(NOTES_DIR, 'shared'), { recursive: true });
    await fs.writeFile(path.join(NOTES_DIR, 'shared', 'map.png'), 'ROOT');
    await fs.mkdir(path.join(NOTES_DIR, 'A', 'shared'), { recursive: true });
    await fs.writeFile(path.join(NOTES_DIR, 'A', 'shared', 'map.png'), 'BESIDE');
    const app = createApp();
    const get = (exact?: string) => request(app).get('/api/notes-v2/attachment')
      .query({ path: 'shared/map.png', note: 'A/Note.md', ...(exact ? { exact } : {}) });
    expect((await get()).body.toString()).toBe('ROOT');
    // A markdown image means beside the note first; `note` and `vault` ask one place each.
    expect((await get('1')).body.toString()).toBe('BESIDE');
    expect((await get('note')).body.toString()).toBe('BESIDE');
    expect((await get('vault')).body.toString()).toBe('ROOT');
    await fs.rm(path.join(NOTES_DIR, 'A', 'shared', 'map.png'));
    expect((await get('note')).status).toBe(404);
    expect((await get('vault')).body.toString()).toBe('ROOT');
    const { resolveAttachmentInIndex } = await import('../../../src/web/routes/notes-attachment.js');
    const index = ['shared/map.png', 'A/shared/map.png'];
    expect(resolveAttachmentInIndex('shared/map.png', 'A/Note.md', index)).toBe('shared/map.png');
    expect(resolveAttachmentInIndex('shared/map.png', 'A/Note.md', index, { exact: true })).toBe('A/shared/map.png');
    expect(resolveAttachmentInIndex('shared/map.png', 'A/Note.md', index, { exact: true, only: 'vault' })).toBe('shared/map.png');
    expect(resolveAttachmentInIndex('map.png', 'A/Note.md', index, { exact: true, only: 'note' })).toBeNull();
  });

  it('a markdown image keeps a real Notion folder and can ask one spelling only', async () => {
    // 2026-11-05 review: exact=vault stripped `Notion/` and drew the root map.png.
    await fs.mkdir(path.join(NOTES_DIR, 'Notion'), { recursive: true });
    await fs.writeFile(path.join(NOTES_DIR, 'Notion', 'map.png'), 'NAMED');
    await fs.writeFile(path.join(NOTES_DIR, 'map.png'), 'ROOT');
    await fs.mkdir(path.join(NOTES_DIR, 'A'), { recursive: true });
    await fs.writeFile(path.join(NOTES_DIR, 'A', 'photo%41.png'), 'LITERAL');
    await fs.writeFile(path.join(NOTES_DIR, 'A', 'photoA.png'), 'DECODED');
    const app = createApp();
    const get = (q: Record<string, string>) => request(app).get('/api/notes-v2/attachment').query({ note: 'A/Note.md', ...q });
    expect((await get({ path: 'Notion/map.png', exact: 'vault' })).body.toString()).toBe('NAMED');
    expect((await get({ path: 'Notion/map.png', exact: '1' })).body.toString()).toBe('NAMED');
    // An embed keeps reading the legacy root as before.
    expect((await get({ path: 'Notion/map.png' })).body.toString()).toBe('NAMED');
    expect((await get({ path: 'photo%41.png', exact: 'note', decode: '0' })).body.toString()).toBe('LITERAL');
    expect((await get({ path: 'photoA.png', exact: 'note', decode: '0' })).body.toString()).toBe('DECODED');
    expect((await get({ path: 'photo%20A.png', exact: 'note', decode: '0' })).status).toBe(404);
    const { resolveAttachmentInIndex } = await import('../../../src/web/routes/notes-attachment.js');
    const index = ['Notion/map.png', 'map.png'];
    expect(resolveAttachmentInIndex('Notion/map.png', 'A/Note.md', index, { exact: true, only: 'vault' })).toBe('Notion/map.png');
    expect(resolveAttachmentInIndex('x%20y.png', 'A/Note.md', ['A/x y.png'], { exact: true, asWritten: true })).toBeNull();
  });

  it('a markdown image keeps a | in its file name; an embed reads it as a size', async () => {
    // 2026-11-05 review: ![](map.png%7Cbackup.png) drew A/map.png.
    await fs.mkdir(path.join(NOTES_DIR, 'A'), { recursive: true });
    await fs.writeFile(path.join(NOTES_DIR, 'A', 'map.png'), 'PLAIN');
    await fs.writeFile(path.join(NOTES_DIR, 'A', 'map.png|backup.png'), 'PIPED');
    const app = createApp();
    const get = (q: Record<string, string>) => request(app).get('/api/notes-v2/attachment').query({ note: 'A/Note.md', ...q });
    expect((await get({ path: 'map.png|backup.png', exact: 'note', decode: '0' })).body.toString()).toBe('PIPED');
    expect((await get({ path: 'map.png|300' })).body.toString()).toBe('PLAIN');
    const { resolveAttachmentInIndex } = await import('../../../src/web/routes/notes-attachment.js');
    const index = ['A/map.png', 'A/map.png|backup.png'];
    expect(resolveAttachmentInIndex('map.png|backup.png', 'A/Note.md', index, { exact: true, only: 'note', asWritten: true })).toBe('A/map.png|backup.png');
    expect(resolveAttachmentInIndex('map.png|300', 'A/Note.md', index)).toBe('A/map.png');
  });

  it('keeps a literal % in a filename', async () => {
    await fs.writeFile(path.join(NOTES_DIR, '100%25 done.png'), 'LITERAL');
    const res = await request(createApp()).get('/api/notes-v2/attachment').query({ path: '100%25 done.png', note: 'n.md' });
    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe('LITERAL');
  });

  it('rejects directory traversal (never serves a file outside the vault)', async () => {
    const app = createApp();
    const res = await request(app)
      .get('/api/notes-v2/attachment')
      .query({ path: '../../etc/passwd.png' });
    // resolveAttachmentPath folds "unsafe" + "not found" into one null → 404,
    // so a traversal path is never served (and doesn't leak existence).
    expect(res.status).toBe(404);
  });

  it('404s for a missing attachment', async () => {
    const app = createApp();
    const res = await request(app)
      .get('/api/notes-v2/attachment')
      .query({ path: '_attachment/nope.png' });
    expect(res.status).toBe(404);
  });

  it('serves a heic photo (what an iPhone camera writes)', async () => {
    await fs.mkdir(path.join(NOTES_DIR, '_attachment'), { recursive: true });
    await fs.writeFile(path.join(NOTES_DIR, '_attachment', 'IMG_1.heic'), 'HEICBYTES');

    const app = createApp();
    const res = await request(app)
      .get('/api/notes-v2/attachment')
      .query({ path: '_attachment/IMG_1.heic' });

    // Previously 400 "File type not allowed" — every phone photo in the vault
    // rendered as a broken embed.
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/heic');
    expect(res.headers['content-disposition']).toBe('inline');
  });

  it('accepts an Obsidian display-size suffix on the target', async () => {
    await fs.mkdir(path.join(NOTES_DIR, '_attachment'), { recursive: true });
    await fs.writeFile(path.join(NOTES_DIR, '_attachment', 'sized.png'), 'PNGBYTES');

    const app = createApp();
    const res = await request(app)
      .get('/api/notes-v2/attachment')
      // `![[sized.png|300]]` — the size is presentation, not part of the name.
      .query({ path: '_attachment/sized.png|300' });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/png');
  });

  it('uses ?note= to pick the copy nearest the embedding note', async () => {
    for (const folder of ['bakery', 'garden']) {
      await fs.mkdir(path.join(NOTES_DIR, folder, '_attachment'), { recursive: true });
      await fs.writeFile(
        path.join(NOTES_DIR, folder, '_attachment', 'image.jpg'), folder.toUpperCase(),
      );
    }

    const app = createApp();
    const garden = await request(app)
      .get('/api/notes-v2/attachment')
      .query({ path: 'image.jpg', note: 'garden/Seeds.md' });
    const bakery = await request(app)
      .get('/api/notes-v2/attachment')
      .query({ path: 'image.jpg', note: 'bakery/Ovens.md' });

    expect(garden.body.toString()).toBe('GARDEN');
    expect(bakery.body.toString()).toBe('BAKERY');
  });
});

// ─── POST /attachment — Pasted-image upload into the vault ───────────

describe('POST /api/notes-v2/attachment (upload)', () => {
  // 1x1 transparent PNG
  const PNG_B64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

  it('saves the image into _attachment/ beside the note and returns the vault-relative path', async () => {
    await writeNote('Areas/proj/My Note.md', '# Note');

    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/attachment')
      .send({ notePath: 'Areas/proj/My Note.md', data: PNG_B64, mediaType: 'image/png' });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.path).toMatch(/^Areas\/proj\/_attachment\/pasted-image-\d{14}-[0-9a-f]{6}\.png$/);

    // Bytes on disk match the upload
    const onDisk = await fs.readFile(path.join(NOTES_DIR, res.body.path));
    expect(onDisk.equals(Buffer.from(PNG_B64, 'base64'))).toBe(true);

    // The returned path round-trips through the GET /attachment streamer
    const served = await request(app)
      .get('/api/notes-v2/attachment')
      .query({ path: res.body.path });
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toContain('image/png');
  });

  it('handles a note path without the .md suffix (vault root)', async () => {
    await writeNote('Root.md', '# Root');

    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/attachment')
      .send({ notePath: 'Root', data: PNG_B64, mediaType: 'image/jpeg' });

    expect(res.status).toBe(200);
    expect(res.body.path).toMatch(/^_attachment\/pasted-image-\d{14}-[0-9a-f]{6}\.jpg$/);
  });

  it('two DIFFERENT images pasted in the same second get distinct filenames (content hash)', async () => {
    await writeNote('n.md', '');
    // Second image: same 1x1 PNG with one byte flipped in the IDAT payload region
    const other = Buffer.from(PNG_B64, 'base64');
    other[other.length - 20] ^= 0xff;
    const app = createApp();
    const r1 = await request(app)
      .post('/api/notes-v2/attachment')
      .send({ notePath: 'n.md', data: PNG_B64, mediaType: 'image/png' });
    const r2 = await request(app)
      .post('/api/notes-v2/attachment')
      .send({ notePath: 'n.md', data: other.toString('base64'), mediaType: 'image/png' });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    // Even within the same wall-clock second, the 6-hex content hash differs.
    expect(r1.body.path).not.toBe(r2.body.path);
    const dir = await fs.readdir(path.join(NOTES_DIR, '_attachment'));
    expect(dir.length).toBe(2);
  });

  it('rejects a disallowed media type', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/attachment')
      .send({ notePath: 'n.md', data: PNG_B64, mediaType: 'image/svg+xml' });
    expect(res.status).toBe(400);
  });

  it('rejects traversal in notePath', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/attachment')
      .send({ notePath: '../../outside/n.md', data: PNG_B64, mediaType: 'image/png' });
    expect(res.status).toBe(400);
  });

  it('rejects missing fields', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/attachment')
      .send({ notePath: 'n.md' });
    expect(res.status).toBe(400);
  });
});

// ─── GET /content/*path — Read Note ──────────────────────────────────

describe('GET /api/notes-v2/content/*path', () => {
  it('reads an existing note', async () => {
    await writeNote('test-note.md', '# Test\n\nContent here.');

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/content/test-note.md');

    expect(res.status).toBe(200);
    expect(res.body.content).toBe('# Test\n\nContent here.');
    expect(res.body.updatedAt).toBeDefined();
    expect(new Date(res.body.updatedAt).getTime()).toBeGreaterThan(0);
  });

  it('returns the frontmatter id when present', async () => {
    await writeNote('with-id.md', '---\nid: n_abc123\n---\n# Hi');

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/content/with-id.md');

    expect(res.status).toBe(200);
    expect(res.body.id).toBe('n_abc123');
  });

  it('reads note in subfolder', async () => {
    await writeNote('projects/walnut.md', '# Walnut Notes');

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/content/projects/walnut.md');

    expect(res.status).toBe(200);
    expect(res.body.content).toBe('# Walnut Notes');
  });

  it('auto-appends .md extension', async () => {
    await writeNote('auto-ext.md', 'works without extension');

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/content/auto-ext');

    expect(res.status).toBe(200);
    expect(res.body.content).toBe('works without extension');
  });

  it('returns 404 for non-existent note', async () => {
    const app = createApp();
    const res = await request(app).get('/api/notes-v2/content/does-not-exist.md');

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Note not found');
  });

  it('does not serve files outside notes dir via traversal', async () => {
    const app = createApp();
    const res = await request(app).get('/api/notes-v2/content/../../../etc/passwd');
    expect([400, 404]).toContain(res.status);
  });
});

// ─── PUT /content/*path — Create/Update Note ─────────────────────────

describe('PUT /api/notes-v2/content/*path', () => {
  it('creates a new note and stamps a frontmatter id at create time', async () => {
    const app = createApp();
    const res = await request(app)
      .put('/api/notes-v2/content/new-note.md')
      .send({ content: '# New Note\n\nFresh content.' });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.updatedAt).toBeDefined();
    // Identity contract: id stamped into frontmatter; response echoes it.
    expect(res.body.id).toMatch(/^n_/);

    const onDisk = await readNote('new-note.md');
    expect(onDisk).toContain(`id: ${res.body.id}`);
    expect(onDisk).toContain('# New Note');
    // contentHash reflects the STAMPED bytes (so the FE can refresh w/o a 409).
    const { computeContentHash } = await import('../../../src/utils/file-ops.js');
    expect(res.body.contentHash).toBe(computeContentHash(onDisk));
  });

  it('preserves an existing frontmatter id (does not re-stamp)', async () => {
    const app = createApp();
    const content = '---\nid: n_keepme\ntitle: Keep\n---\n# Body';
    const res = await request(app)
      .put('/api/notes-v2/content/keep.md')
      .send({ content });

    expect(res.status).toBe(200);
    expect(res.body.id).toBe('n_keepme');
    expect(await readNote('keep.md')).toBe(content); // byte-clean: unchanged
  });

  it('creates parent folders automatically', async () => {
    const app = createApp();
    const res = await request(app)
      .put('/api/notes-v2/content/deep/nested/note.md')
      .send({ content: 'nested' });

    expect(res.status).toBe(200);
    expect(await fileExists('deep/nested/note.md')).toBe(true);
  });

  it('updates an existing note', async () => {
    await writeNote('existing.md', '---\nid: n_exist\n---\nold content');

    const app = createApp();
    const res = await request(app)
      .put('/api/notes-v2/content/existing.md')
      .send({ content: '---\nid: n_exist\n---\nupdated content' });

    expect(res.status).toBe(200);
    expect(await readNote('existing.md')).toBe('---\nid: n_exist\n---\nupdated content');
  });

  it('rejects missing content field', async () => {
    const app = createApp();
    const res = await request(app)
      .put('/api/notes-v2/content/bad.md')
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('content');
  });

  it('rejects content exceeding 2MB', async () => {
    const app = createApp();
    const bigContent = 'x'.repeat(2_000_001);
    const res = await request(app)
      .put('/api/notes-v2/content/big.md')
      .send({ content: bigContent });

    expect(res.status).toBe(413);
    expect(res.body.error).toContain('too large');
  });

  it('does not write files outside notes dir via traversal', async () => {
    const app = createApp();
    const res = await request(app)
      .put('/api/notes-v2/content/../../etc/evil.md')
      .send({ content: 'hacked' });

    expect([400, 404]).toContain(res.status);
  });

  // 2026-11-16, CI: a tab restored from a deleted note saved into it with the hash it had read,
  // and the write brought the note back. A save naming the bytes it replaces is an edit, never
  // a create.
  it('refuses a save with a hash for a note deleted since it was read, and never brings it (or its folder) back', async () => {
    await writeNote('trip/plan.md', '---\nid: n_plan\n---\nfirst');
    const app = createApp();
    const read = await request(app).get('/api/notes-v2/content/trip/plan.md');
    expect(read.status).toBe(200);
    await fs.rm(path.join(NOTES_DIR, 'trip'), { recursive: true, force: true });

    const res = await request(app)
      .put('/api/notes-v2/content/trip/plan.md')
      .send({ content: '---\nid: n_plan\n---\nfirst, and more', expectedHash: read.body.contentHash });
    expect(res.status).toBe(410);
    expect(res.body.deleted).toBe(true);
    expect(await fileExists('trip/plan.md')).toBe(false);
    expect(await fileExists('trip')).toBe(false);

    // Saved on purpose with no hash, it is made again.
    const again = await request(app)
      .put('/api/notes-v2/content/trip/plan.md')
      .send({ content: '---\nid: n_plan\n---\nfirst, and more' });
    expect(again.status).toBe(200);
    expect(await readNote('trip/plan.md')).toBe('---\nid: n_plan\n---\nfirst, and more');
  });

  it('a plugin write with the hash of a deleted note rejects with code note_deleted and writes nothing', async () => {
    const { createPluginNotes } = await import('../../../src/core/plugins/notes-service.js');
    const notes = createPluginNotes();
    await writeNote('gone.md', '---\nid: n_gone\n---\nbefore');
    const read = await notes.read('gone.md');
    expect(read).not.toBeNull();
    await fs.rm(path.join(NOTES_DIR, 'gone.md'));
    await expect(notes.write('gone.md', 'after', { expectedHash: read!.hash })).rejects.toMatchObject({ code: 'note_deleted', currentHash: '' });
    expect(await fileExists('gone.md')).toBe(false);
  });
});

// ─── DELETE /content/*path — Delete Note ──────────────────────────────

describe('DELETE /api/notes-v2/content/*path', () => {
  it('deletes an existing note', async () => {
    await writeNote('to-delete.md', 'goodbye');

    const app = createApp();
    const res = await request(app).delete('/api/notes-v2/content/to-delete.md');

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(await fileExists('to-delete.md')).toBe(false);
  });

  it('cleans up empty parent directories', async () => {
    await writeNote('cleanup/deep/only-child.md', 'content');

    const app = createApp();
    await request(app).delete('/api/notes-v2/content/cleanup/deep/only-child.md');

    expect(await fileExists('cleanup/deep')).toBe(false);
    expect(await fileExists('cleanup')).toBe(false);
  });

  it('returns 404 for non-existent note', async () => {
    const app = createApp();
    const res = await request(app).delete('/api/notes-v2/content/ghost.md');

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Note not found');
  });

  it('does not delete files outside notes dir via traversal', async () => {
    const app = createApp();
    const res = await request(app).delete('/api/notes-v2/content/../../../etc/passwd');

    expect([400, 404]).toContain(res.status);
  });
});

// ─── POST /move — Rename/Move (id-keyed links survive, no rewrite) ──────

describe('POST /api/notes-v2/move', () => {
  it('moves/renames a note', async () => {
    const content = '---\nid: n_move_name\n---\n# Old Name';
    await writeNote('old-name.md', content);

    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/move')
      .send({ from: 'old-name.md', to: 'new-name.md' });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(await fileExists('old-name.md')).toBe(false);
    expect(await fileExists('new-name.md')).toBe(true);
    expect(await readNote('new-name.md')).toBe(content);
  });

  it('moves note to a different folder', async () => {
    const content = '---\nid: n_move_folder\n---\ncontent';
    await writeNote('root-note.md', content);

    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/move')
      .send({ from: 'root-note.md', to: 'archive/root-note.md' });

    expect(res.status).toBe(200);
    expect(await fileExists('root-note.md')).toBe(false);
    expect(await readNote('archive/root-note.md')).toBe(content);
  });

  it('does NOT rewrite link text on rename (links key on target id)', async () => {
    // Contract: updateWikiLinksInAll is deleted. Authored link text is left
    // byte-for-byte intact; the backlink edge survives via the target's id.
    await writeNote('target.md', '---\nid: n_target\n---\n# Target');
    await writeNote('linker.md', '---\nid: n_linker\n---\nSee [[target]] for details.');
    await syncIndex();

    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/move')
      .send({ from: 'target.md', to: 'renamed-target.md' });

    expect(res.status).toBe(200);
    // Link text in OTHER notes is unchanged (no whole-vault regex rewrite).
    expect(await readNote('linker.md')).toBe(
      '---\nid: n_linker\n---\nSee [[target]] for details.',
    );
  });

  it('returns 404 when source does not exist', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/move')
      .send({ from: 'nonexistent.md', to: 'dest.md' });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Source note not found');
  });

  it('returns 409 when destination already exists', async () => {
    await writeNote('a.md', 'a');
    await writeNote('b.md', 'b');
    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/move')
      .send({ from: 'a.md', to: 'b.md' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Destination note already exists');
  });

  it('rejects missing from/to fields', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/move')
      .send({ from: 'only-from.md' });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('from and to');
  });

  it('rejects path traversal in from/to', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/move')
      .send({ from: '../../etc/passwd', to: 'safe.md' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid path');
  });
});

describe('notes read and write locking', () => {
  it('tag rename waits for the shared lock and transforms the latest edited body', async () => {
    const { withUserFileLock } = await import('../../../src/utils/user-file-lock.js');
    const { renameNoteTag } = await import('../../../src/web/routes/notes-v2.js');
    await writeNote('tag-race.md', '---\nid: n_tag_race\n---\n#old original');
    await syncIndex();
    await settleIndexBootstrap();
    resetNotesIndexer();
    const file = path.join(NOTES_DIR, 'tag-race.md');
    let release!: () => void;
    let entered!: () => void;
    const ready = new Promise<void>(r => { entered = r; });
    const held = new Promise<void>(r => { release = r; });
    const holder = withUserFileLock(file, async () => {
      entered();
      await held;
      await fs.writeFile(file, '---\nid: n_tag_race\n---\n#old newest unrelated edit', 'utf8');
    });
    await ready;
    let done = false;
    const rename = renameNoteTag('old', 'new').then(value => { done = true; return value; });
    try {
      await new Promise(r => setTimeout(r, 40));
      expect(done).toBe(false);
    } finally { release(); await holder; }
    expect(await rename).toEqual({ ok: true, updated: 1 });
    expect(await readNote('tag-race.md')).toBe('---\nid: n_tag_race\n---\n#new newest unrelated edit');
  });

  it('a rejected stamp leaves the disk and index unchanged and emits no update', async () => {
    const { reconcileNoteNow } = await import('../../../src/core/notes-indexer.js');
    const { getNoteIdByPath } = await import('../../../src/core/notes-index.js');
    const { bus } = await import('../../../src/core/event-bus.js');
    await settleIndexBootstrap();
    resetNotesIndexer();
    await writeNote('blocked.md', 'content');
    const originalWrite = fs.writeFile.bind(fs);
    const failure = vi.spyOn(fs, 'writeFile').mockImplementation(async (...args: Parameters<typeof fs.writeFile>) => {
      if (args[0] === path.join(NOTES_DIR, 'blocked.md')) throw new Error('injected stamp write failure');
      return originalWrite(...args);
    });
    const emit = vi.spyOn(bus, 'emit');
    try {
      expect(await reconcileNoteNow('blocked.md')).toBeNull();
      expect(await readNote('blocked.md')).toBe('content');
      expect(getNoteIdByPath('blocked.md')).toBeUndefined();
      expect(emit).not.toHaveBeenCalled();
    } finally { failure.mockRestore(); emit.mockRestore(); }
  });

  it('a changed note before the stamp lock is not indexed under an unwritten id', async () => {
    const { reconcileNoteNow } = await import('../../../src/core/notes-indexer.js');
    const { getNoteIdByPath } = await import('../../../src/core/notes-index.js');
    await settleIndexBootstrap();
    resetNotesIndexer();
    await writeNote('changed.md', 'original');
    const file = path.join(NOTES_DIR, 'changed.md');
    const originalRead = fs.readFile.bind(fs);
    let reads = 0;
    const spy = vi.spyOn(fs, 'readFile').mockImplementation(async (...args: Parameters<typeof fs.readFile>) => {
      if (args[0] === file && ++reads === 2) await fs.writeFile(file, 'external edit', 'utf8');
      return originalRead(...args);
    });
    try {
      expect(await reconcileNoteNow('changed.md')).toBeNull();
      expect(getNoteIdByPath('changed.md')).toBeUndefined();
      expect(await readNote('changed.md')).toBe('external edit');
    } finally { spy.mockRestore(); }
  });

  it('a failed note replacement emits no update and preserves the original', async () => {
    const { bus, EventNames } = await import('../../../src/core/event-bus.js');
    await writeNote('write-failure.md', '---\nid: n_failure\n---\noriginal');
    await syncIndex();
    await settleIndexBootstrap();
    resetNotesIndexer();
    const originalWrite = fs.writeFile.bind(fs);
    const spy = vi.spyOn(fs, 'writeFile').mockImplementation(async (...args: Parameters<typeof fs.writeFile>) => {
      if (args[0] === path.join(NOTES_DIR, 'write-failure.md')) throw new Error('injected note write failure');
      return originalWrite(...args);
    });
    const emit = vi.spyOn(bus, 'emit');
    try {
      const res = await request(createApp()).put('/api/notes-v2/content/write-failure.md').send({ content: 'replacement' });
      expect(res.status).toBe(500);
      expect(await readNote('write-failure.md')).toBe('---\nid: n_failure\n---\noriginal');
      expect(emit.mock.calls.filter(call => call[0] === EventNames.NOTES_UPDATED)).toEqual([]);
    } finally { spy.mockRestore(); emit.mockRestore(); }
  });


});

// ─── GET /search?q= — Hybrid (string leg) Search ─────────────────────

describe('GET /api/notes-v2/search', () => {
  it('returns empty results for empty query', async () => {
    const app = createApp();
    const res = await request(app).get('/api/notes-v2/search?q=');

    expect(res.status).toBe(200);
    expect(res.body.results).toEqual([]);
  });

  it('returns empty results for missing query', async () => {
    const app = createApp();
    const res = await request(app).get('/api/notes-v2/search');

    expect(res.status).toBe(200);
    expect(res.body.results).toEqual([]);
  });

  it('finds notes containing search term (FTS), labeled exact', async () => {
    await writeNote('recipe.md', '# Chocolate Cake\n\nMix flour, cocoa, and sugar.');
    await writeNote('todo.md', '# Tasks\n\nBuy groceries.');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/search?q=chocolate');

    expect(res.status).toBe(200);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0].path).toBe('recipe.md');
    expect(res.body.results[0].matchType).toBe('exact');
    expect(res.body.results[0].id).toMatch(/^n_/); // id stamped during reconcile
    // Snippet highlights the matched span with <mark> for the FE viewer.
    expect(res.body.results[0].snippet.toLowerCase()).toContain('<mark>chocolate</mark>');
  });

  it('search is case-insensitive', async () => {
    await writeNote('upper.md', 'IMPORTANT: uppercase content');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/search?q=important');

    expect(res.status).toBe(200);
    expect(res.body.results).toHaveLength(1);
  });

  it('finds mid-token substring via the LIKE fallback', async () => {
    // FTS5 cannot match 'pollo' inside 'Apollo'; the capped LIKE leg can.
    await writeNote('apollo.md', '# Apollo\n\nLaunch sequence.');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/search?q=pollo');

    expect(res.status).toBe(200);
    expect(res.body.results.map((r: any) => r.path)).toContain('apollo.md');
  });

  it('searches in subfolders', async () => {
    await writeNote('deep/nested/note.md', 'findable content');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/search?q=findable');

    expect(res.status).toBe(200);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0].path).toBe('deep/nested/note.md');
  });
});

// ─── GET /backlinks/*path — Index-backed, id-keyed ───────────────────

describe('GET /api/notes-v2/backlinks/*path', () => {
  it('finds notes that link to the target (resolved by id)', async () => {
    await writeNote('target.md', '# Target Note');
    await writeNote('linker-a.md', 'Refers to [[target]] here.');
    await writeNote('linker-b.md', 'Also links: [[target|see this]].');
    await writeNote('unrelated.md', 'No links here.');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/backlinks/target.md');

    expect(res.status).toBe(200);
    expect(res.body.backlinks).toHaveLength(2);
    const paths = res.body.backlinks.map((b: any) => b.path).sort();
    expect(paths).toEqual(['linker-a.md', 'linker-b.md']);
    // Every resolved edge carries a status.
    for (const b of res.body.backlinks) expect(b.status).toBe('resolved');
  });

  it('does not include self in backlinks', async () => {
    await writeNote('self-ref.md', 'I link to [[self-ref]] myself.');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/backlinks/self-ref.md');

    expect(res.status).toBe(200);
    expect(res.body.backlinks).toHaveLength(0);
  });

  it('returns empty backlinks when no notes link to target', async () => {
    await writeNote('lonely.md', '# Lonely Note');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/backlinks/lonely.md');

    expect(res.status).toBe(200);
    expect(res.body.backlinks).toEqual([]);
  });

  it('includes snippet showing the link context', async () => {
    await writeNote('target.md', '# Target');
    await writeNote('source.md', 'Before context [[target]] after context');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/backlinks/target.md');

    expect(res.status).toBe(200);
    expect(res.body.backlinks).toHaveLength(1);
    expect(res.body.backlinks[0].snippet).toContain('[[target]]');
  });

  it('marks a bare link to two same-named notes as ambiguous', async () => {
    // Two id-less notes share a basename → a bare [[dup]] is genuinely ambiguous.
    await writeNote('a/dup.md', '---\nid: n_dupa\n---\n# Dup A');
    await writeNote('b/dup.md', '---\nid: n_dupb\n---\n# Dup B');
    await writeNote('src.md', '---\nid: n_src\n---\nLink [[dup]] here.');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/backlinks/a/dup.md');
    expect(res.status).toBe(200);
    const amb = res.body.backlinks.find((b: any) => b.status === 'ambiguous');
    expect(amb).toBeDefined();
    expect(amb.path).toBe('src.md');
    expect(amb.candidates).toEqual(expect.arrayContaining(['n_dupa', 'n_dupb']));
  });
});

// ─── GET /list — Flat List of All Notes (now returns id) ──────────────

describe('GET /api/notes-v2/list', () => {
  it('returns empty list when no notes exist', async () => {
    const app = createApp();
    const res = await request(app).get('/api/notes-v2/list');

    expect(res.status).toBe(200);
    expect(res.body.notes).toEqual([]);
  });

  it('returns flat list of all notes with id', async () => {
    await writeNote('root.md', '# Root');
    await writeNote('sub/nested.md', '# Nested');
    await writeNote('sub/deep/leaf.md', '# Leaf');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/list');

    expect(res.status).toBe(200);
    expect(res.body.notes).toHaveLength(3);

    const paths = res.body.notes.map((n: any) => n.path).sort();
    expect(paths).toEqual(['root.md', 'sub/deep/leaf.md', 'sub/nested.md']);

    const root = res.body.notes.find((n: any) => n.path === 'root.md');
    expect(root.name).toBe('root');
    expect(root.id).toMatch(/^n_/);
    expect(root.title).toBe('Root'); // from first H1
  });

  it('skips hidden files', async () => {
    await writeNote('.hidden.md', 'hidden');
    await writeNote('visible.md', 'visible');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/list');

    expect(res.status).toBe(200);
    expect(res.body.notes).toHaveLength(1);
    expect(res.body.notes[0].name).toBe('visible');
  });
});

// ─── GET /tags + /tags/:tag/notes + POST /tags/rename ────────────────

describe('tags', () => {
  it('returns frequency-ranked tags from frontmatter + inline hashtags', async () => {
    await writeNote('a.md', '---\nid: n_a\ntags: [standup, q3]\n---\nNotes #standup again');
    await writeNote('b.md', '---\nid: n_b\n---\nJust #standup here');
    await writeNote('c.md', '---\nid: n_c\ntags: [q3]\n---\nbody');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/tags');
    expect(res.status).toBe(200);
    const tags = res.body.tags as Array<{ tag: string; count: number }>;
    const standup = tags.find((t) => t.tag === 'standup');
    const q3 = tags.find((t) => t.tag === 'q3');
    expect(standup?.count).toBe(2); // a (fm+inline deduped) + b (inline)
    expect(q3?.count).toBe(2);      // a + c (frontmatter)
    // Frequency-ranked: standup and q3 both 2; order is count desc.
    expect(tags[0].count).toBeGreaterThanOrEqual(tags[tags.length - 1].count);
  });

  it('does not treat C# or #123 or URL fragments as tags', async () => {
    await writeNote('x.md', '---\nid: n_x\n---\nI use C# and issue #123 see https://h/p#frag and #real');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/tags');
    const tagNames = (res.body.tags as Array<{ tag: string }>).map((t) => t.tag);
    expect(tagNames).toContain('real');
    expect(tagNames).not.toContain('123');
    expect(tagNames).not.toContain('frag');
  });

  it('lists notes carrying a tag (newest first)', async () => {
    await writeNote('one.md', '---\nid: n_one\n---\n#topic one');
    await writeNote('two.md', '---\nid: n_two\n---\n#topic two');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/tags/topic/notes');
    expect(res.status).toBe(200);
    expect(res.body.notes.map((n: any) => n.path).sort()).toEqual(['one.md', 'two.md']);
  });

  it('renames a tag in only the carrying notes (targeted, not a scan)', async () => {
    await writeNote('has.md', '---\nid: n_has\n---\nA #oldtag in the body');
    await writeNote('other.md', '---\nid: n_other\n---\nNo tag here, just the word oldtag');
    await syncIndex();

    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/tags/rename')
      .send({ from: 'oldtag', to: 'newtag' });

    expect(res.status).toBe(200);
    expect(res.body.updated).toBe(1);
    expect(await readNote('has.md')).toContain('#newtag');
    expect(await readNote('has.md')).not.toContain('#oldtag');
    // The non-carrying note's plain word is untouched.
    expect(await readNote('other.md')).toContain('the word oldtag');
  });
});

// ─── Index status / rebuild ──────────────────────────────────────────

describe('index admin', () => {
  it('GET /index/status reports docCount + schemaVersion', async () => {
    await writeNote('one.md', '# One');
    await syncIndex();

    const app = createApp();
    const res = await request(app).get('/api/notes-v2/index/status');
    expect(res.status).toBe(200);
    expect(res.body.docCount).toBe(1);
    expect(typeof res.body.schemaVersion).toBe('number');
    expect(res.body).toHaveProperty('dbSizeBytes');
  });

  it('POST /index/rebuild responds with rebuilding:true', async () => {
    const app = createApp();
    const res = await request(app).post('/api/notes-v2/index/rebuild');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, rebuilding: true });
    // The endpoint kicks off an off-loop rebuild; let it settle before afterEach
    // wipes the home dir (otherwise the background write races the rm).
    await new Promise((r) => setTimeout(r, 150));
  });

  it('POST /index/stamp-ids stamps ids into id-less notes (batched migration)', async () => {
    await writeNote('legacy-a.md', '# Legacy A\n\nno id here');
    await writeNote('legacy-b.md', '---\ntitle: Legacy B\n---\nstill no id');

    const app = createApp();
    const res = await request(app).post('/api/notes-v2/index/stamp-ids');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    // `scanned` is a pure disk walk → always deterministic. The `stamped` COUNT,
    // however, races the off-loop bootstrap reconcile that ensureIndexBootstrap()
    // kicks at the top of this same route: that reconcile lazily back-writes an id
    // into an id-less note, so a note may already carry an id by the time
    // stampAllIds() counts it (then it's "already identified", not "stamped").
    // The migration's real contract is FULL ID COVERAGE on disk (asserted below),
    // not how many ids this particular call authored vs. the bootstrap authored.
    expect(res.body.scanned).toBe(2);
    expect(res.body.stamped + res.body.skipped).toBeLessThanOrEqual(2);
    // Both files now carry a frontmatter id on disk (the invariant that matters).
    expect(await readNote('legacy-a.md')).toMatch(/^---\nid: n_[0-9a-z]+\n---\n# Legacy A/);
    expect(await readNote('legacy-b.md')).toContain('id: n_');
    expect(await readNote('legacy-b.md')).toContain('title: Legacy B'); // preserved
    // ensureIndexBootstrap kicked an off-loop initNotesIndex rebuild on first
    // request; let it settle before afterEach wipes the home dir.
    await new Promise((r) => setTimeout(r, 150));
  });

  it('POST /index/merge-ids resolves divergent copies (earliest-created-wins)', async () => {
    // Two machines stamped the same id-less note → two copies, two ids, one
    // linker pointing at the title. Earliest created (winner) wins.
    await writeNote(
      'shared.md',
      '---\nid: n_w\ncreated: 2026-01-01T00:00:00.000Z\n---\n# Shared\n\nsame body',
    );
    await writeNote(
      'shared-copy.md',
      '---\nid: n_l\ncreated: 2026-02-01T00:00:00.000Z\n---\n# Shared\n\nsame body',
    );
    await syncIndex();

    const app = createApp();
    const res = await request(app).post('/api/notes-v2/index/merge-ids');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.groups).toBe(1);
    // The loser copy converged onto the winner id on disk.
    expect(await readNote('shared-copy.md')).toContain('id: n_w');
    expect(await readNote('shared-copy.md')).not.toContain('id: n_l');
  });
});

// ─── Security: Path Traversal ────────────────────────────────────────

describe('path traversal protection', () => {
  const traversalPaths = [
    '../../../etc/passwd',
    '..\\..\\..\\etc\\passwd',
    'foo/../../etc/passwd',
  ];

  for (const maliciousPath of traversalPaths) {
    it(`does not serve files outside NOTES_DIR for: ${maliciousPath}`, async () => {
      const app = createApp();
      const res = await request(app).get(`/api/notes-v2/content/${maliciousPath}`);
      expect([400, 404]).toContain(res.status);
      expect(res.body.content).toBeUndefined();
    });
  }

  it('resolveSafePath rejects move with traversal to', async () => {
    await writeNote('source.md', 'content');
    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/move')
      .send({ from: 'source.md', to: '../../etc/evil.md' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid path');
  });

  it('resolveSafePath rejects folder creation with traversal', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/folder')
      .send({ path: '../../etc' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid path');
  });
});

// ─── Review-fix coverage: Office attachments, ~$ lock files, /reveal,
//     attachment move (no .md suffix), tag-rename precision ────────────

describe('Office attachments in tree + streaming', () => {
  it('lists docx/xlsx as attachments and skips ~$ Office lock files', async () => {
    await writeNote('n.md', 'note');
    await fs.writeFile(path.join(NOTES_DIR, 'report.docx'), 'DOCX');
    await fs.writeFile(path.join(NOTES_DIR, 'sheet.XLSX'), 'XLSX');
    await fs.writeFile(path.join(NOTES_DIR, '~$report.docx'), 'LOCK');

    const app = createApp();
    const res = await request(app).get('/api/notes-v2');
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(
      (res.body.tree as Array<{ name: string; kind?: string }>).map((n) => [n.name, n]),
    );
    expect(byName['report.docx']?.kind).toBe('attachment');
    expect(byName['sheet.XLSX']?.kind).toBe('attachment');
    expect(byName['~$report.docx']).toBeUndefined();
  });

  it('serves docx as attachment download (RFC 5987-clean filename)', async () => {
    await fs.writeFile(path.join(NOTES_DIR, "Q3 plan's (final).docx"), 'DOCX');

    const app = createApp();
    const res = await request(app)
      .get('/api/notes-v2/attachment')
      .query({ path: "Q3 plan's (final).docx" });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('officedocument.wordprocessingml');
    const cd = res.headers['content-disposition']!;
    expect(cd).toContain('attachment');
    // ' * ( ) must be percent-encoded — a bare ' collides with the UTF-8'' delimiter.
    expect(cd).not.toMatch(/UTF-8''[^%]*['()*]/);
  });
});

describe('POST /api/notes-v2/move (attachments)', () => {
  it('moves an attachment verbatim — no .md suffix appended', async () => {
    await fs.writeFile(path.join(NOTES_DIR, 'img.png'), 'PNG');

    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/move')
      .send({ from: 'img.png', to: '_attachment/img.png' });

    expect(res.status).toBe(200);
    expect(await fileExists('_attachment/img.png')).toBe(true);
    expect(await fileExists('img.png')).toBe(false);
    expect(await fileExists('_attachment/img.png.md')).toBe(false);
  });
});

describe('POST /api/notes-v2/reveal', () => {
  it("mode 'path' resolves without spawning and returns the absolute path", async () => {
    await writeNote('some/note.md', 'hi');
    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/reveal')
      .send({ path: 'some/note.md', mode: 'path' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.fullPath).toBe(path.join(NOTES_DIR, 'some/note.md'));
  });

  it('rejects launching a disallowed file type (only notes + attachments open)', async () => {
    await fs.writeFile(path.join(NOTES_DIR, 'evil.command'), 'echo pwned');
    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/reveal')
      .send({ path: 'evil.command', mode: 'app' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('not allowed');
  });

  it('rejects bad mode and traversal path', async () => {
    const app = createApp();
    expect(
      (await request(app).post('/api/notes-v2/reveal').send({ path: 'a.md', mode: 'exec' })).status,
    ).toBe(400);
    expect(
      (await request(app).post('/api/notes-v2/reveal').send({ path: '../../etc/passwd', mode: 'path' })).status,
    ).toBe(404);
  });
});

describe('POST /api/notes-v2/tags/rename (precision)', () => {
  it('does not rewrite prefix-overlapping tags (#work vs #work-log)', async () => {
    await writeNote('t.md', '---\nid: n_t\ntags: [work]\n---\nBody #work and #work-log stay distinct');
    await syncIndex();

    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/tags/rename')
      .send({ from: 'work', to: 'job' });

    expect(res.status).toBe(200);
    const after = await readNote('t.md');
    expect(after).toContain('#job ');
    expect(after).toContain('#work-log');
    expect(after).not.toContain('#job-log');
  });

  it('does not corrupt non-tag frontmatter fields carrying the same word', async () => {
    await writeNote('f.md', '---\nid: n_f\ntitle: my work notes\ntags: [work]\n---\nBody #work');
    await syncIndex();

    const app = createApp();
    const res = await request(app)
      .post('/api/notes-v2/tags/rename')
      .send({ from: 'work', to: 'job' });

    expect(res.status).toBe(200);
    const after = await readNote('f.md');
    expect(after).toContain('title: my work notes'); // untouched
    expect(after).toContain('tags: [job]');
    expect(after).toContain('#job');
  });
});
