/**
 * A window that stayed open across a deploy can still fetch ITS OWN build's
 * chunks over HTTP.
 *
 * This is the contract that stops a flash seen in the Mac app (2026-09-03): the
 * first click on a path flashed the page and opened nothing, and only a second
 * click worked. The Mac app window lives across every deploy. A deploy re-hashes
 * and wipes `/assets`, so the old bundle's first fetch of a lazily-loaded chunk
 * (the CodeMirror grammar the Files panel needs, requested only at that click)
 * 404ed, `vite:preloadError` fired, and the tab reloaded on top of the click.
 *
 * Asserted here, at the level the browser actually experiences:
 *  - the previous build's entry AND chunk answer 200 with their real bytes,
 *  - the current build is served for `/` and its own assets,
 *  - a name no build ever had still 404s (the loud path the client's reload
 *    recovery depends on, and the reason a missing asset never becomes HTML),
 *  - an answer that is not the file (that 404, a file the disk would not open) is
 *    one no cache may keep: the reload that follows it reaches the server again,
 *  - a root's read error is the answer even where a kept build holds a copy of the
 *    file, and its one failure line says the status that went out,
 *  - the page itself: one the build's folder cannot read comes from the newest kept
 *    build with that file's own headers, and one no root can read is an error, never a
 *    request left without an answer.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Readable } from 'node:stream';
import type { Server } from 'node:http';
import { refreshStaticMirror } from '../../src/web/static-mirror';

let tmp: string;
let staticDir: string;
let mirrorDir: string;
let server: Server & { address: () => { port: number } };
let port: number;

const OLD_GRAMMAR = 'grammar-go-OLDHASH.js';
const NEW_GRAMMAR = 'grammar-go-NEWHASH.js';
const OLD_GRAMMAR_BYTES = 'export const goGrammar = "v1"\n';

const indexFor = (hash: string) =>
  `<!doctype html><script type="module" src="/assets/index-${hash}.js"></script>`;

function writeBuild(hash: string, grammar: string, grammarBytes: string) {
  fs.rmSync(path.join(staticDir, 'assets'), { recursive: true, force: true });
  fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(staticDir, 'index.html'), indexFor(hash));
  fs.writeFileSync(path.join(staticDir, 'assets', `index-${hash}.js`), `entry ${hash}\n`);
  fs.writeFileSync(path.join(staticDir, 'assets', grammar), grammarBytes);
}

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-mirror-prev-'));
  staticDir = path.join(tmp, 'stage', 'dist', 'web', 'static');
  mirrorDir = path.join(tmp, 'mirror');
  fs.mkdirSync(staticDir, { recursive: true });

  // Build 1 goes live, and the window that is about to go stale loads it.
  writeBuild('OLDBUILD', OLD_GRAMMAR, OLD_GRAMMAR_BYTES);
  await refreshStaticMirror({ staticDir, mirrorDir });
  // A deploy: new hashes, old assets gone from the primary entirely.
  writeBuild('NEWBUILD', NEW_GRAMMAR, 'export const goGrammar = "v2"\n');
  expect(fs.existsSync(path.join(staticDir, 'assets', OLD_GRAMMAR))).toBe(false);

  process.env.WALNUT_WEB_STATIC_DIR = staticDir;
  process.env.WALNUT_WEB_STATIC_MIRROR = mirrorDir;
  const { startServer } = await import('../../src/web/server.js');
  server = await startServer({ port: 0, dev: false }) as typeof server;
  port = server.address().port;
  // The mirror's refresh goes on after the start (static-mirror.ts): the copy of NEWBUILD lands before the cases.
  const { _startStepsSettledForTesting } = await import('../../src/web/server.js');
  await _startStepsSettledForTesting();
}, 120_000);

afterAll(async () => {
  delete process.env.WALNUT_WEB_STATIC_MIRROR;
  delete process.env.WALNUT_WEB_STATIC_DIR;
  await new Promise<void>((r) => server?.close(() => r()));
  fs.rmSync(tmp, { recursive: true, force: true });
});

const get = async (p: string) => {
  const res = await fetch(`http://localhost:${port}${p}`);
  return { status: res.status, type: res.headers.get('content-type') ?? '', body: await res.text() };
};

describe('serving a previous build after a deploy', () => {
  it('answers the stale window\'s chunk with its real bytes, not a 404', async () => {
    const chunk = await get(`/assets/${OLD_GRAMMAR}`);
    expect(chunk.status, 'the chunk the click needed must not 404').toBe(200);
    expect(chunk.body).toBe(OLD_GRAMMAR_BYTES);
    expect(chunk.type).toContain('javascript');
    // Its entry bundle too — a hard reload of that window still works.
    expect((await get('/assets/index-OLDBUILD.js')).status).toBe(200);
  });

  it('still serves the CURRENT build for the document and its own assets', async () => {
    const index = await get('/');
    expect(index.status).toBe(200);
    expect(index.body, 'a new load must get the new build, not the kept one').toContain('index-NEWBUILD.js');
    expect((await get(`/assets/${NEW_GRAMMAR}`)).status).toBe(200);
    expect((await get('/assets/index-NEWBUILD.js')).status).toBe(200);
  });

  it('caches hashed assets for a year and revalidates the shell, from the primary and the mirror', async () => {
    const cache = async (p: string, headers: Record<string, string> = {}) => {
      const res = await fetch(`http://localhost:${port}${p}`, { headers });
      await res.arrayBuffer();
      return { status: res.status, cache: res.headers.get('cache-control'), etag: res.headers.get('etag') };
    };
    const year = 'public, max-age=31536000, immutable';
    expect((await cache('/assets/index-NEWBUILD.js')).cache).toBe(year);
    expect((await cache(`/assets/${OLD_GRAMMAR}`)).cache, 'a kept build is just as immutable').toBe(year);
    for (const p of ['/', '/index.html', '/tasks', '/sessions?id=x']) {
      expect((await cache(p)).cache, p).toBe('no-cache');
    }
    // no-cache still lets a warm load skip the bytes: the shell answers 304.
    // fetch() adds `Cache-Control: no-cache` to a conditional request unless one
    // is set, which forces a full answer; a browser's warm load sends max-age=0.
    const first = await cache('/index.html');
    expect(first.etag).toBeTruthy();
    expect((await cache('/index.html', { 'if-none-match': first.etag!, 'cache-control': 'max-age=0' })).status).toBe(304);
  });

  it('reports the bundle it serves, so a tab can tell it has drifted', async () => {
    const cfg = await (await fetch(`http://localhost:${port}/api/config`)).json();
    expect(cfg.webAssets.bundle).toBe('NEWBUILD');
    expect(cfg.webAssets.ok).toBe(true);
    expect(cfg.webAssets.mirrorReady).toBe(true);
  });

  it('a chunk no build ever had is STILL a loud 404, never the SPA shell', async () => {
    const bogus = await get('/assets/index-NEVEREXISTED.js');
    expect(bogus.status, 'the client reload recovery needs this to stay honest').toBe(404);
    // The exact 2026-08 bug was a 200 carrying index.html, which the browser
    // then tried to parse as a module. Any error body is fine; the SPA shell
    // is not (Express's own 404 page is HTML, hence body and not content-type).
    expect(bogus.body).not.toContain('index-NEWBUILD.js');
    // And a real SPA deep link is unaffected.
    const route = await get('/sessions?id=whatever');
    expect(route.status).toBe(200);
    expect(route.body).toContain('index-NEWBUILD.js');
  });

  // 2026-12-18: a window whose start failed on one file reloads to get past it
  // (web/src/boot-guard-inline.ts). An error answer a cache kept would be handed
  // to that reload in place of the file.
  it('an answer that is not the file is never one a cache may keep', async () => {
    const headersOf = async (p: string) => {
      const res = await fetch(`http://localhost:${port}${p}`);
      const body = await res.text();
      const h = (name: string) => res.headers.get(name);
      return { status: res.status, cache: h('cache-control'), etag: h('etag'), modified: h('last-modified'), ranges: h('accept-ranges'), type: h('content-type') ?? '', body };
    };
    const missing = await headersOf('/assets/index-NEVEREXISTED.js');
    expect(missing.status).toBe(404);
    expect.soft(missing.cache, 'a miss a cache may keep').toBe('no-store');

    // A file the root found and then could not open (too many open files): send
    // had written the file's own headers, a year of `immutable` among them, before
    // the read failed, and they rode on the 500.
    const file = '/assets/index-NEWBUILD.js';
    const served = await headersOf(file);
    expect(served.status).toBe(200);
    expect(served.cache).toBe('public, max-age=31536000, immutable');
    const onDisk = path.join(staticDir, 'assets', 'index-NEWBUILD.js');
    // A kept build holds a copy of this file (the mirror took the current build at the start),
    // which no read below refuses: the primary's error must be the answer all the same, never
    // "an error, then a 200 from the next root".
    const copies = fs.readdirSync(mirrorDir, { recursive: true }).map(String).filter((f) => path.basename(f) === 'index-NEWBUILD.js');
    expect(copies.length, 'no kept build holds the file: the case below would prove nothing about the chain').toBeGreaterThanOrEqual(1);
    const { log } = await import('../../src/logging/index.js');
    const warned = vi.spyOn(log.web, 'warn');
    const open = fs.createReadStream;
    const spy = vi.spyOn(fs, 'createReadStream').mockImplementation(((target: fs.PathLike, options?: unknown) => {
      if (String(target) !== onDisk) return open(target, options as never);
      const stream = new Readable({ read() {} });
      process.nextTick(() => stream.destroy(Object.assign(new Error(`EMFILE: too many open files, open '${onDisk}'`), { code: 'EMFILE', syscall: 'open' })));
      return stream as unknown as fs.ReadStream;
    }) as typeof fs.createReadStream);
    try {
      const failed = await headersOf(file);
      expect(failed.status).toBe(500);
      expect.soft(failed.cache, "the file's year of immutable rode on the error").toBe('no-store');
      expect.soft(failed.etag, "the file's ETag rode on the error").not.toBe(served.etag);
      expect.soft(failed.modified, "the file's Last-Modified rode on the error").toBeNull();
      expect.soft(failed.ranges).toBeNull();
      expect.soft(failed.type, "the error's body went out as the file's type").toContain('application/json');
      expect(failed.body).toContain('EMFILE');
      // One failure line, for the 500 that went out (static-failure-log.ts): none says a file
      // was not served under a status that served it.
      const lines = warned.mock.calls.filter((c) => c[0] === 'a static file was not served').map((c) => c[1] as { file: string; status: number; code: string | null });
      expect(lines.filter((l) => l.file === 'index-NEWBUILD.js')).toEqual([expect.objectContaining({ status: 500, code: 'EMFILE', aborted: false })]);
    } finally {
      spy.mockRestore();
      warned.mockRestore();
    }
    // The next ask is answered with the file, as before.
    const again = await headersOf(file);
    expect(again.status).toBe(200);
    expect(again.body).toBe(served.body);
    expect(again.cache).toBe('public, max-age=31536000, immutable');
  });

  it('a HEAD that misses is answered as the GET is: a 404 no cache may keep', async () => {
    const res = await fetch(`http://localhost:${port}/assets/index-NEVEREXISTED.js`, { method: 'HEAD' });
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('etag')).toBeNull();
  });

  // Everything that goes wrong once send has found the file comes after send wrote the file's
  // headers. serve-static passes each of these on as an error (it goes on silently only for a
  // name the root does not hold), so the answer is the error handler's: read here, GET and HEAD.
  it('a file found and not handed over (a precondition, a range past its end, gone before the open) is an error with nothing of the file on it', async () => {
    const file = '/assets/index-NEWBUILD.js';
    const ask = async (init: RequestInit) => {
      const res = await fetch(`http://localhost:${port}${file}`, init);
      const h = (name: string) => res.headers.get(name);
      await res.text();
      return { status: res.status, cache: h('cache-control'), etag: h('etag'), modified: h('last-modified'), ranges: h('accept-ranges'), length: h('content-range') };
    };
    const served = await ask({});
    expect(served.status).toBe(200);
    expect(served.etag).toBeTruthy();
    const onDisk = path.join(staticDir, 'assets', 'index-NEWBUILD.js');
    const size = fs.statSync(onDisk).size;
    const clean = (what: string, answer: Awaited<ReturnType<typeof ask>>) => {
      expect.soft(answer.cache, `${what}: a cache may keep it`).toBe('no-store');
      expect.soft(answer.etag, `${what}: the file's ETag rode on it`).not.toBe(served.etag);
      expect.soft(answer.modified, `${what}: the file's Last-Modified rode on it`).toBeNull();
      expect.soft(answer.ranges, `${what}: the file's Accept-Ranges rode on it`).toBeNull();
    };
    for (const method of ['GET', 'HEAD']) {
      const precondition = await ask({ method, headers: { 'If-Match': '"not-this-one"' } });
      expect(precondition.status, `${method} with a precondition that does not hold`).toBe(412);
      clean(`${method} 412`, precondition);
      const pastTheEnd = await ask({ method, headers: { Range: `bytes=${size + 10}-` } });
      expect(pastTheEnd.status, `${method} with a range past the file's end`).toBe(416);
      clean(`${method} 416`, pastTheEnd);
      // The one thing of the file a 416 does say: how long it is.
      expect.soft(pastTheEnd.length, `${method} 416: the answer does not say how long the file is`).toBe(`bytes */${size}`);
    }
    // Gone between the stat and the open: a deploy, or a sweep of the folder.
    const open = fs.createReadStream;
    const spy = vi.spyOn(fs, 'createReadStream').mockImplementation(((target: fs.PathLike, options?: unknown) => {
      if (String(target) !== onDisk) return open(target, options as never);
      const stream = new Readable({ read() {} });
      process.nextTick(() => stream.destroy(Object.assign(new Error(`ENOENT: no such file or directory, open '${onDisk}'`), { code: 'ENOENT', syscall: 'open' })));
      return stream as unknown as fs.ReadStream;
    }) as typeof fs.createReadStream);
    try {
      const gone = await ask({});
      expect(gone.status).toBe(404);
      clean('gone before the open', gone);
    } finally {
      spy.mockRestore();
    }
    // And the file is itself again for the next ask.
    const again = await ask({});
    expect(again.status).toBe(200);
    expect(again.etag).toBe(served.etag);
    expect(again.cache).toBe('public, max-age=31536000, immutable');
  });

  // The page itself (a deep link, any address that is not a file): server.ts sends index.html
  // from the build's folder, then from the newest kept build.
  describe('the page', () => {
    /** Opens of the named index.html files fail as a disk out of file handles fails them, after send wrote their headers. */
    const unreadable = (which: (file: string) => boolean) => {
      const open = fs.createReadStream;
      return vi.spyOn(fs, 'createReadStream').mockImplementation(((target: fs.PathLike, options?: unknown) => {
        if (path.basename(String(target)) !== 'index.html' || !which(String(target))) return open(target, options as never);
        const stream = new Readable({ read() {} });
        process.nextTick(() => stream.destroy(Object.assign(new Error(`EMFILE: too many open files, open '${String(target)}'`), { code: 'EMFILE', syscall: 'open' })));
        return stream as unknown as fs.ReadStream;
      }) as typeof fs.createReadStream);
    };

    it('that no root can read is answered with an error, never left without an answer', async () => {
      const spy = unreadable(() => true);
      try {
        // Far past any answer of a server on this machine: none by then is a request left hanging.
        const res = await fetch(`http://localhost:${port}/sessions?id=whatever`, { signal: AbortSignal.timeout(5_000) }).catch((error: unknown) => error);
        expect(res instanceof Response, `the request was left without an answer: ${String(res)}`).toBe(true);
        const answer = res as Response;
        expect(answer.status).toBe(500);
        expect.soft(answer.headers.get('cache-control'), 'an error a cache may keep').toBe('no-store');
        expect.soft(answer.headers.get('last-modified'), "index.html's Last-Modified rode on the error").toBeNull();
        expect.soft(answer.headers.get('content-type') ?? '', "the error's body went out as the page's type").toContain('application/json');
        await answer.text();
      } finally {
        spy.mockRestore();
      }
      // And the page is itself again.
      const again = await get('/sessions?id=whatever');
      expect(again.status).toBe(200);
      expect(again.type).toContain('text/html');
      expect(again.body).toContain('index-NEWBUILD.js');
    });

    it("that the newest kept build answers in the primary's place carries that file's own date", async () => {
      // The kept builds' copies, set apart from the primary's by their date.
      const copies = fs.readdirSync(mirrorDir, { recursive: true }).map(String).filter((f) => path.basename(f) === 'index.html').map((f) => path.join(mirrorDir, f));
      expect(copies.length, 'no kept build holds a page').toBeGreaterThanOrEqual(1);
      const then = new Date('2001-02-03T04:05:06Z');
      for (const copy of copies) fs.utimesSync(copy, then, then);
      const primary = path.join(staticDir, 'index.html');
      const spy = unreadable((file) => file === primary);
      try {
        const res = await fetch(`http://localhost:${port}/sessions?id=whatever`, { signal: AbortSignal.timeout(5_000) });
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type') ?? '').toContain('text/html');
        expect(res.headers.get('cache-control')).toBe('no-cache');
        expect(res.headers.get('last-modified'), "the primary's date on the kept build's page").toBe(then.toUTCString());
        expect(await res.text()).toContain('<script type="module"');
      } finally {
        spy.mockRestore();
      }
    });
  });
});
