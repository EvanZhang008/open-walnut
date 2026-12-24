/**
 * A picture sent with a message is never dropped (2026-11-23, the user: "we should never cause
 * message loss"; messages and what they carry are never lost). Every picture of a send is kept,
 * in order, or the send is refused BEFORE anything is queued with an ImageAttachError the sender
 * sees (the composer keeps the words and the pictures). The old code filtered out an unsupported
 * type, cut the list at 5, skipped an oversized one, skipped a stale upload and skipped a failed
 * save, and the words went on alone, so the agent answered about a picture it never saw.
 *
 * The second half is a guard over the source: the send paths (web, phone, quick bar, API, letter
 * and Board answers) must go through the checked helpers in src/web/routes/images.ts, and none
 * may cut or filter a picture list on its own.
 *
 * WALNUT_HOME (and IMAGES_DIR under it) is an isolated tmpdir.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-pictures-never-dropped'));

import { IMAGES_DIR } from '../../../src/constants.js';
import {
  ImageAttachError, MAX_SESSION_IMAGES, checkImagePayloads, checkImageRefNames, processAndSaveImages,
  resolveImageRefs, saveSessionPictures,
} from '../../../src/web/routes/images.js';
import { sessionImagesOf } from '../../../src/web/routes/session-send-v1.js';
import { inlineAnswerPictures, saveAnswerPictures } from '../../../src/core/answer-pictures.js';

// A real 1x1 PNG.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const pic = (mediaType = 'image/png') => ({ data: PNG, mediaType });
const pics = (n: number) => Array.from({ length: n }, () => pic());

function upload(name: string): string {
  fs.mkdirSync(IMAGES_DIR, { recursive: true });
  fs.writeFileSync(path.join(IMAGES_DIR, name), Buffer.from(PNG, 'base64'));
  return name;
}

async function refusal(p: Promise<unknown> | (() => unknown)): Promise<ImageAttachError> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (err) {
    expect(err).toBeInstanceOf(ImageAttachError);
    return err as ImageAttachError;
  }
  throw new Error('expected the send to be refused, it went');
}

afterEach(() => vi.restoreAllMocks());

describe('a picture list is kept whole or refused, never shortened', () => {
  it('every picture comes back, in order', () => {
    const list = [pic('image/png'), pic('image/jpeg'), pic('image/gif'), pic('image/webp')];
    expect(checkImagePayloads(list)).toEqual(list);
    expect(checkImagePayloads(undefined)).toEqual([]);
    expect(checkImagePayloads([])).toEqual([]);
  });

  it('one past the cap refuses the whole send, it is never cut to the cap', async () => {
    const err = await refusal(() => checkImagePayloads(pics(6)));
    expect(err.code).toBe('too_many_images');
    expect(err.status).toBe(400);
    expect(err.message).toMatch(/6 pictures.*at most 5/);
  });

  it('a type the session cannot read refuses the send and names the picture', async () => {
    const err = await refusal(() => checkImagePayloads([pic(), pic('image/heic')]));
    expect(err.code).toBe('image_unsupported_type');
    expect(err.message).toMatch(/Picture 2 of 2 is image\/heic/);
  });

  it('an entry with no picture data refuses the send (it was filtered out before)', async () => {
    expect((await refusal(() => checkImagePayloads([pic(), { mediaType: 'image/png' }]))).code).toBe('image_invalid');
    expect((await refusal(() => checkImagePayloads([pic(), { data: '', mediaType: 'image/png' }]))).code).toBe('image_invalid');
    expect((await refusal(() => checkImagePayloads('not a list'))).code).toBe('image_invalid');
  });

  it('a ref naming no upload refuses the send', async () => {
    expect((await refusal(() => checkImageRefNames([{ filename: '../../etc/passwd' }]))).code).toBe('image_invalid');
  });
});

describe('a message to a session keeps every picture', () => {
  it('more than five pictures all reach the session: it reads them by path, so none is cut', async () => {
    const paths = await saveSessionPictures(pics(8), undefined);
    expect(paths).toHaveLength(8);
    expect(MAX_SESSION_IMAGES).toBe(20);
    for (const p of paths) expect(fs.existsSync(p)).toBe(true);
    expect(sessionImagesOf(pics(8))).toHaveLength(8);
    // Past the sanity bound the send is refused, still never shortened.
    expect((await refusal(() => sessionImagesOf(pics(MAX_SESSION_IMAGES + 1)))).code).toBe('too_many_images');
  });

  it('an oversized picture is shrunk to fit and kept, never skipped', async () => {
    // A real 3000x3000 noise PNG: past the old 14,000,000-char base64 ceiling, which used to
    // filter it out without a word. It is downscaled and recompressed, then saved.
    const sharp = (await import('sharp')).default;
    const raw = Buffer.alloc(3000 * 3000 * 3);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24;
    const png = await sharp(raw, { raw: { width: 3000, height: 3000, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
    const big = png.toString('base64');
    expect(big.length).toBeGreaterThan(14_000_000);
    const [saved] = await saveSessionPictures([{ data: big, mediaType: 'image/png' }], undefined);
    expect(saved).toMatch(/\.jpg$/);
    expect(fs.statSync(saved!).size).toBeLessThan(5_000_000);
  }, 60_000);

  it('a picture that cannot be shrunk to fit refuses the send with 413, naming it', async () => {
    // Bytes sharp cannot read stay as they came, past the per-picture limit.
    const unreadable = Buffer.alloc(5 * 1024 * 1024, 7).toString('base64');
    const before = fs.existsSync(IMAGES_DIR) ? fs.readdirSync(IMAGES_DIR).length : 0;
    const err = await refusal(saveSessionPictures([pic(), { data: unreadable, mediaType: 'image/png' }], undefined));
    expect(err.code).toBe('image_too_large');
    expect(err.status).toBe(413);
    expect(err.message).toMatch(/Picture 2 of 2 is 5 MB even after shrinking it/);
    // The picture this send already wrote is removed again.
    expect(fs.existsSync(IMAGES_DIR) ? fs.readdirSync(IMAGES_DIR).length : 0).toBe(before);
  }, 30_000);

  it('uploaded refs all resolve, or a stale one refuses the send (it was skipped before)', async () => {
    const a = upload('1700000000001-aaaaaaaaaaaa.png');
    const b = upload('1700000000002-bbbbbbbbbbbb.png');
    expect(await saveSessionPictures(undefined, [{ filename: a }, { filename: b }]))
      .toEqual([path.join(IMAGES_DIR, a), path.join(IMAGES_DIR, b)]);
    const err = await refusal(saveSessionPictures(undefined, [{ filename: a }, { filename: '1700000000003-cccccccccccc.png' }]));
    expect(err.code).toBe('image_not_found');
    expect(err.message).toMatch(/Picture 2 of 2 is no longer on the server/);
    await expect(resolveImageRefs([{ filename: '1700000000003-cccccccccccc.png' }])).rejects.toBeInstanceOf(ImageAttachError);
  });

  it('a save that fails refuses the send with the reason (it was logged and skipped before)', async () => {
    const before = fs.existsSync(IMAGES_DIR) ? fs.readdirSync(IMAGES_DIR).length : 0;
    const write = fsp.writeFile.bind(fsp);
    let calls = 0;
    // The first write lands, the second fails: the first is removed again, nothing is left.
    vi.spyOn(fsp, 'writeFile').mockImplementation(async (...args: Parameters<typeof fsp.writeFile>) => {
      if (++calls === 2) throw new Error('ENOSPC: no space left on device');
      return write(...args);
    });
    const err = await refusal(saveSessionPictures([pic(), { data: Buffer.from('second').toString('base64'), mediaType: 'image/png' }], undefined));
    expect(err.code).toBe('image_save_failed');
    expect(err.status).toBe(500);
    expect(err.message).toMatch(/ENOSPC/);
    expect(calls).toBe(2);
    expect(fs.existsSync(IMAGES_DIR) ? fs.readdirSync(IMAGES_DIR).length : 0).toBe(before);
  });
});

describe('the main chat (model image blocks) refuses past its cap instead of cutting', () => {
  it('five go as blocks; six refuse', async () => {
    const five = await processAndSaveImages(pics(5));
    expect(five?.savedImages).toHaveLength(5);
    expect(five?.imageContentBlocks).toHaveLength(5);
    expect((await refusal(processAndSaveImages(pics(6)))).code).toBe('too_many_images');
    expect(await processAndSaveImages(undefined)).toBeNull();
  });
});

describe('answer pictures (letters, Board threads and choices) are kept whole or refused', () => {
  it('a good picture beside a bad one refuses the answer, never sends the good one alone', async () => {
    expect((await refusal(saveAnswerPictures({ images: [pic(), { data: 'x', mediaType: 'text/plain' }] }))).code).toBe('image_unsupported_type');
    expect((await refusal(saveAnswerPictures({ images: pics(6) }))).code).toBe('too_many_images');
    expect((await refusal(saveAnswerPictures({ imageRefs: ['1700000000009-dddddddddddd.png'] }))).code).toBe('image_not_found');
    expect((await refusal(inlineAnswerPictures({ imageRefs: ['1700000000009-dddddddddddd.png'] }))).code).toBe('image_not_found');
    expect((await refusal(inlineAnswerPictures({ images: pics(6) }))).code).toBe('too_many_images');
    expect(await saveAnswerPictures({ images: [pic(), { data: Buffer.from('another picture').toString('base64'), mediaType: 'image/png' }] })).toHaveLength(2);
  });
});

// ── Guard over the source: where a picture list may be cut, filtered or skipped ──

const ROOT = path.resolve(import.meta.dirname, '../../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== '__tests__' && entry.name !== 'node_modules') out.push(...sourceFiles(rel)); continue; }
    if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(rel);
  }
  return out;
}

describe('guard: the drop sites stay closed', () => {
  it('no server code cuts a picture list to a cap', () => {
    // `.slice(0, MAX_…)` on a picture list is how five of six pictures went and the sixth vanished.
    const cut = /\.slice\(0,\s*(MAX_SESSION_IMAGES|MAX_IMAGES_PER_MESSAGE|MAX_ANSWER_PICTURES|MAX_IMAGES|maxImagesPerMessage\(\))\)/;
    const hits = sourceFiles('src').filter((f) => cut.test(read(f)));
    expect(hits).toEqual([]);
  });

  it('only images.ts writes a picture to disk, so every save is the checked, all-or-nothing one', () => {
    const callers = sourceFiles('src').filter((f) => /\bsaveImageToDisk\(/.test(read(f)));
    expect(callers).toEqual([path.join('src', 'web', 'routes', 'images.ts')]);
  });

  it('every send path takes its pictures through the checked helpers', () => {
    // [file, what it must call]: one row per entry point found on 2026-11-23.
    const sites: Array<[string, RegExp]> = [
      // The web console's session composer (WS session:send).
      ['src/web/routes/session-chat.ts', /await saveSessionPictures\(data\.images, data\.imageRefs\)/],
      // The phone's session send (primary and companion).
      ['src/web/routes/session-send-v1.ts', /images = sessionImagesOf\(req\.body\?\.images\)/],
      ['src/web/routes/session-send-v1.ts', /savedPaths = \(await savePicturesToDisk\(images\)\)/],
      ['src/web/routes/session-send-v1.ts', /images = await compressImagesInMemory\(images\)[\s\S]*fitsImageSaveLimits/],
      // The quick bar, Ask Main and a task's chat.
      ['src/web/routes/quick-input-v1.ts', /sessionImagesOf\(req\.body\?\.images\)/],
      ['src/web/routes/quick-input-v1.ts', /withImagePaths\(text, \(await savePicturesToDisk\(images\)\)/],
      // Talk to CEO.
      ['src/web/routes/content-v1.ts', /const images = sessionImagesOf\(req\.body\?\.images\)/],
      // Quick start, side threads and fork.
      ['src/web/routes/sessions.ts', /processAndSaveImages\(images, MAX_SESSION_IMAGES\)/],
      // The main agent's chat over the API.
      ['src/web/routes/api-v1.ts', /images = checkImagePayloads\(req\.body\?\.images\)/],
      // Letter and Board answers.
      ['src/core/answer-pictures.ts', /checkImagePayloads\(body\.images, MAX_ANSWER_PICTURES\)/],
      ['src/core/answer-pictures.ts', /checkImageRefNames\(body\.imageRefs, MAX_ANSWER_PICTURES\)/],
      // A picture a remote host would not take is named with the reason, not passed on bare.
      ['src/providers/outbound-attachments.ts', /rewriteShipped\(rewritten, new Map\(\), imageFailed\)/],
      // ... and the sender is told in the session chat.
      ['src/providers/outbound-attachments.ts', /this\.tellUndelivered\(imageFailed, owner\)/],
      ['src/providers/outbound-attachments.ts', /if \(!conn\?\.connected\) return this\.markUndelivered\(message, LINK_DOWN_REASON, owner, record\)/],
      // A session this server runs on another host copies at the write, through the one copy step.
      ['src/providers/remote-session-manager.ts', /return this\._attachments\.prepare\(message, this\.conn, \{ sessionId: this\._sid, taskId: this\._taskId \}\)/],
      // A web answer box says what it did not take, and a read from before a clear never lands.
      ['web/src/components/common/image-attachments.ts', /setNotice\(leftOutNotice\(left\)\)/],
      ['web/src/components/common/image-attachments.ts', /if \(gen !== generation\.current\) return;/],
      ['web/src/components/common/PictureStrip.tsx', /pictures\.notice/],
      // A session retry whose upload is gone uploads the pictures again instead of failing forever.
      ['web/src/hooks/useSessionSend.ts', /isStaleImageRefError\(e\.message\) \? withoutUploadedNames\(failedMsg\.images\)/],
      // A queued main-chat message refused when it went out keeps its bubble, with the reason and Retry.
      ['web/src/hooks/useChat.ts', /if \(outcome === 'failed'\) markQueuedFailed\(next, lastSendErrorRef\.current\)/],
      ['web/src/components/chat/PluginChatView.tsx', /onRetry=\{message\.failed/],
      ['web/src/components/notes/NotesChat.tsx', /onRetry=\{msg\.failed/],
    ];
    for (const [file, must] of sites) expect(read(file), file).toMatch(must);
    expect(read('src/web/routes/sessions.ts').match(/processAndSaveImages\(images, MAX_SESSION_IMAGES\)/g)).toHaveLength(3);
    // The phone's companion path refuses an oversized picture BEFORE it stops the running turn.
    const v1 = read('src/web/routes/session-send-v1.ts');
    expect(v1.indexOf('images = await compressImagesInMemory(images)')).toBeGreaterThan(0);
    expect(v1.indexOf('images = await compressImagesInMemory(images)')).toBeLessThan(v1.indexOf("callPrimaryControl('interrupt'"));
    // The old silent filters are gone.
    expect(read('src/web/routes/session-send-v1.ts')).not.toMatch(/extractValidImages/);
    expect(read('src/web/routes/session-chat.ts')).not.toMatch(/MAX_IMAGE_BASE64_LENGTH|Failed to save session image/);
    expect(read('src/web/routes/quick-input-v1.ts')).not.toMatch(/quick input image not saved/);
  });

  it('every hand of words to a session its host runs copies their attachments to the host first', () => {
    // 2026-12-11: a session its host runs gets its words over the session channel (a start, a
    // resume, a send's lines, an answer to a prompt), never through RemoteSessionManager, and none
    // of them copied a picture: it reached the agent as a path of this machine. A new file that
    // hands words to a host must take them through linesForHost or shipForHostSession and be
    // listed here with how many times it names a hand (a call, its type, an import: any new one counts). What the hands carry is checked by behaviour in
    // tests/providers/host-judged-send-attachments.test.ts and tests/providers/host-resume.test.ts.
    const hands: Record<string, { calls: number; through: RegExp }> = {
      // A send's lines, and the send's own copy of the words.
      'src/providers/host-judged-send.ts': { calls: 2, through: /const hand = await linesForHost\(sid, host, taken\.lines, [^\n]+\n\s+payload\.queued = hand\.queued\n\s+if \(typeof payload\.message === 'string'\) payload\.message = hand\.words\n\s+a = await side\.sendToHost\(host, payload\)/ },
      // A resume, with the lines that wake it (its own message is empty).
      'src/providers/host-resume.ts': { calls: 3, through: /body\.queued = \(await linesForHost\(sid, host, lines\)\)\.queued/ },
      // A start's first message, and its spilled text.
      'src/providers/host-judged-runner.ts': { calls: 3, through: /payload\.largePrompt = await forHost\([\s\S]+payload\.message = await forHost\(data\.message\)/ },
      // Asks the host to hold: no words go.
      'src/providers/host-handover.ts': { calls: 1, through: /sendToHost\(host, \{ sessionId: sid, message: '', queued: \[\], holdOnly: true \}\)/ },
    };
    const defines = new Set(['src/core/session-channel/leader-side.ts', 'src/core/session-channel/switch-catch-up.ts'].map((f) => path.normalize(f)));
    const code = (f: string) => read(f).replace(/^\s*(\/\/|\*).*$/gm, '');
    const HAND = /\b(sendToHost|startOnHost|startOnHostCatchingUp)\b/g;
    const found = Object.fromEntries(sourceFiles('src')
      .filter((f) => !defines.has(f))
      .map((f) => [f, (code(f).match(HAND) ?? []).length] as const)
      .filter(([, n]) => n > 0));
    // Every mention counts (a call, an alias, a bind): a second hand in a listed file turns this red too.
    expect(found).toEqual(Object.fromEntries(Object.entries(hands).map(([f, h]) => [path.normalize(f), h.calls])));
    for (const [file, h] of Object.entries(hands)) expect(read(file), file).toMatch(h.through);
    // A queued row becomes a host's line in ONE place, host-lines.ts.
    const users = sourceFiles('src').filter((f) => /\bqueuedLineOf\b/.test(code(f)));
    expect(users).toEqual([path.join('src', 'providers', 'host-lines.ts')]);
    const lines = read('src/providers/host-lines.ts');
    expect(lines).not.toMatch(/export function queuedLineOf/);
    expect(lines).toMatch(/return shipForHostSession\(host, words, owner, owner\.alias, record\)/);
    // An answer to a prompt: the proxy copies from here, it never asks the host (whose own transport is a local one).
    const proxy = read('src/providers/remote-judged-session.ts');
    expect(proxy).toMatch(/return shipForHostSession\(this\.host, message, \{ sessionId: this\.sid, taskId: this\.taskId \}, row\?\.host\)/);
    expect(proxy).not.toMatch(/this\.call\('prepareOutbound'/);
  });

  it('every rewrite that gives a path or a name of a host session a mirror slot first asks if it is this machine\'s', () => {
    // A mirror slot is filled by asking the session's host. A picture a person sent is in this
    // machine's store and on no host: given a slot, it is a 404 and a broken image, and the row
    // reads a slot path (2026-12-11, twice: by its store path, then by its bare name in a listing).
    // A new place that mints slots turns this red: it takes both rules (remote-image-mirror.ts
    // isThisMachinesPath for a path, ownPictureNamed for a name) and joins this list.
    const mints: Record<string, number> = {
      'src/core/session-history.ts': 2,
      'src/providers/remote-session-manager.ts': 2,
    };
    // A request plans a picture it names of a host when no read planned it (the server started
    // since): the browser's image route and the phone's media route, through the one place that
    // gives it a slot (planned-pictures.ts planRequestedPicture). It writes no row: its rule is
    // that a file of this machine's own disk was served before, so only a path that was not is
    // given a slot.
    const requestMints: Record<string, number> = { 'src/core/planned-pictures.ts': 1 };
    const code = (f: string) => read(f).replace(/^\s*(\/\/|\*).*$/gm, '');
    const MINT = /\b(?:resolveSessionMirrorPath|sessionMirrorPath)\(/g;
    const home = path.normalize('src/core/remote-image-mirror.ts');
    const found = Object.fromEntries(sourceFiles('src')
      .filter((f) => f !== home)
      .map((f) => [f, (code(f).match(MINT) ?? []).length] as const)
      .filter(([, n]) => n > 0));
    expect(found).toEqual(Object.fromEntries(Object.entries({ ...mints, ...requestMints }).map(([f, n]) => [path.normalize(f), n])));
    expect(code('src/web/routes/local-image.ts')).toMatch(/if \(!remote \|\| isMirrorPath\(filePath\) \|\| inOwnPictureStore\(filePath\)\) try \{[\s\S]+?if \(!buffer && !planned && cachePath && !isMirrorPath\(filePath\)\) planned = await planRequestedPicture\(host as string, filePath, session, cachePath\)/);
    // The phone's route: this disk first (step 1), and a mirror slot's own path is never planned.
    expect(code('src/web/routes/media-v1.ts')).toMatch(/buffer = await fsp\.readFile\(filePath\)[\s\S]+?const got = await fetchPlanned\(host, filePath, session\)/);
    expect(code('src/web/routes/media-v1.ts')).toMatch(/isMirrorPath\(remotePath\)\s+\? plannedPictureInSlot\(remotePath\)\s+: plannedPictureFor\(host, remotePath, session\)\s+\?\? await planRequestedPicture\(/);
    // Nobody else plans a request's picture.
    expect(sourceFiles('src').filter((f) => /\bplanRequestedPicture\(/.test(code(f))).sort()).toEqual(['src/core/planned-pictures.ts', 'src/web/routes/local-image.ts', 'src/web/routes/media-v1.ts'].map((f) => path.normalize(f)).sort());
    for (const file of Object.keys(mints)) {
      const src = code(file);
      // A path: skipped before its slot. A name: read as the store's picture before its slot.
      expect(src, file).toMatch(/if \(isThisMachinesPath\(remotePath\)\) continue[\s\S]+?resolveSessionMirrorPath\(sessionId, remotePath\)/);
      expect(src, file).toMatch(/const own = ownPictureNamed\(relName\)\s+if \(own\) \{\s+rewritten = rewritten\.replace\(nameRe, \(\) => own\)\s+continue\s+\}[\s\S]+?resolveSessionMirrorPath\(sessionId, cwdPath/);
    }
    // A picture a row names is the host's to answer for, by a bare name (a guess) or a whole path
    // (a file since deleted, a path of another machine a peer quoted), and no read waits for a
    // host (a wait of up to a second sat here once, on every history read). A row keeps the words
    // written, always, for every reader: a slot put in unasked read as a path nobody wrote over a
    // picture that could not load (names, then paths: 2026-12-11), and a slot put in once the
    // file came made a reply read one way while it streamed and another once it was history.
    const history = code('src/core/session-history.ts');
    const replay = history.slice(history.indexOf('export async function rewriteHistoryRemoteImages('), history.indexOf('function rewrittenRows('));
    expect(replay.length).toBeGreaterThan(2000);
    // What the replay awaits: its own module import, and nothing else. The host is asked behind
    // it (planned-pictures.ts askHostForPicture), and no reader of any kind is given a moment.
    expect([...new Set(replay.match(/\bawait [\w.]+\(/g))].sort()).toEqual(['await import(']);
    expect(replay).not.toMatch(/setTimeout|Promise\.(race|all|allSettled)|settledWithin|awaitPendingMirror|hasPendingMirror|snapshotWaitMs|startMirrorDownload|downloadToMirror/);
    expect(replay).toMatch(/void askHostForPicture\(picture\)\.catch\(\(\) => \{\}\)/);
    // The rule, for a path and a name alike and for every reader: the words written. No slot is
    // written into a text anywhere: the one text the replay changes is a sent picture of this
    // machine's own store named by its file name, which reads as that picture.
    expect(replay).not.toMatch(/\bput\(|names\.push\(|\.split\([^)]*\)\.join\(|=> picture\.slot\)|=> slot\)/);
    expect(replay).not.toMatch(/rewritten = rewritten\.split\(/);
    expect(history.match(/rewritten = rewritten\.replace\(nameRe,/g) ?? []).toHaveLength(1); // the store's own picture, by its name
    expect(replay.match(/\brewritten = /g)).toHaveLength(2); // its start, and that picture
    // The reader that once waited a moment and named a picture by its slot (the /api/v1 history
    // route, taken for the phone's own read) is a reader like the others: the phone's app reads
    // the transcript, never rewritten, and asks /api/v1/media for the path as written. The option
    // is gone from the source, comments included, and stays gone.
    for (const f of sourceFiles('src')) expect(read(f), f).not.toMatch(/snapshotWaitMs|SNAPSHOT_IMAGE_WAIT_MS/);
    // And no file that hands a session's rows to a reader waits for a picture or names a slot
    // around the rewrite either: none of them knows the mirror at all.
    for (const f of ['src/core/sessions/session-lifecycle.ts', 'src/core/sessions/fork-prefix.ts', 'src/core/sessions/session-extras.ts', 'src/core/subagent-ready-view.ts', 'src/core/history-ready-view.ts', 'src/web/routes/sessions.ts']) {
      expect(code(f), f).not.toMatch(/awaitPendingMirror|hasPendingMirror|settledWithin|[sS]essionMirrorPath|REMOTE_IMAGES_DIR|remote-image-mirror/);
    }
    // A fork's ancestors are read one way by every caller. Beside the fork, a caller names only the
    // rows its sources are read for (fork-prefix.ts ForkReadAt: where a source too long to read
    // whole is read, and whose panel draws a page of one): never a wait, never a way to name a picture.
    const forkReads = sourceFiles('src').flatMap((f) => (code(f).match(/\breadForkPrefix\([^\n]*/g) ?? []).map((call) => `${f}: ${call}`)).filter((l) => !/readForkPrefix\(record: SessionRecord/.test(l));
    expect(forkReads.every((l) => /readForkPrefix\((?:record, sessionId, (?:\{ rows: messages \}|atForkPoint \? \{ rows: own \} : undefined)|paged, pagedId, readAt)\)/.test(l)), forkReads.join('\n')).toBe(true);
    expect(forkReads).toHaveLength(3);
    expect(code('src/core/sessions/fork-prefix.ts')).toMatch(/export async function readForkPrefix\(record: SessionRecord, sessionId: string, at\?: ForkReadAt\): Promise<ForkPrefix> \{/);
    expect(code('src/core/sessions/fork-prefix.ts')).toMatch(/export interface ForkReadAt \{\s+rows: readonly SessionHistoryMessage\[\]\s+page\?: boolean\s+nextTime\?: string\s+(?:\/\*\*[^\n]*\*\/\s+)?shownBy\?: \{ sessionId: string; host: string \| undefined \}\s+\}/);
    // The mechanism that replaced a row once its picture came is gone, and stays gone.
    for (const f of sourceFiles('src')) expect(code(f), f).not.toMatch(/imagesPending|history:revised|HISTORY_REVISED/);

    // EVERY READER of a host session's rows. A row read before its file came gets its picture
    // with no reopen in each of them, by the same way: the row keeps its words, the read plans
    // the picture (planned-pictures.ts) and starts its fetch, and the browser's own request for
    // the path as written is answered from the plan. A new reader (a new call of the rewrite
    // under any name, a new file that takes it as a dependency) turns this red until it is
    // listed here. Every one reads the words as written; the one option is `shownBy` (a fork
    // shows rows of another session: its browser asks by the fork's id, on the fork's machine).
    const READERS: Array<{ file: string; what: string; call: RegExp; times: number }> = [
      { file: 'src/web/routes/sessions.ts', what: 'the first paint from the disk copy, the first paint\'s preview, the full read', call: /rewriteHistoryRemoteImages\((?:rows|messages), record\.host!?, sessionId, record\.cwd\)/g, times: 3 },
      { file: 'src/web/routes/sessions.ts', what: 'an older page of a long session', call: /rewriteHistoryRemoteImages\(page\.messages, record\.host, sessionId, record\.cwd\)/g, times: 1 },
      { file: 'src/web/routes/sessions.ts', what: 'a delta that reaches back past the window, and the rows it revises', call: /rewriteHistoryRemoteImages\((?:slice|revised), record\.host, sessionId, record\.cwd\)/g, times: 2 },
      { file: 'src/core/sessions/fork-prefix.ts', what: 'a fork\'s ancestors: as read, the part of one read at the fork point, an older page of one (SOURCE_READERS below)', call: /rewriteHistoryRemoteImages\(rows, place\.host, place\.claudeSessionId, place\.cwd, \{ shownBy \}\)/g, times: 1 },
      { file: 'src/core/sessions/session-extras.ts', what: 'a subagent\'s rows, read whole', call: /rewriteHistoryRemoteImages\(messages, record\.host, sessionId, record\.cwd\)/g, times: 1 },
      { file: 'src/core/subagent-ready-view.ts', what: 'a subagent\'s rows, from its kept view', call: /d\.rewriteImages\(messages, record\.host, record\.claudeSessionId, record\.cwd\)/g, times: 1 },
      { file: 'src/core/history-ready-view.ts', what: 'the kept view of a session\'s history (what an open paints first, and its refresher)', call: /deps\.rewriteImages\(messages, record\.host, sessionId, record\.cwd\)/g, times: 1 },
      { file: 'src/core/sessions/session-lifecycle.ts', what: 'the /api/v1 history route (GET /api/v1/sessions/:id/history)', call: /rewriteHistoryRemoteImages\(messages, record\.host, sessionId, record\.cwd\);/g, times: 1 },
    ];
    const defined = path.normalize('src/core/session-history.ts');
    // Every call of the rewrite in the source, by its name or by the one dependency name it is
    // handed on under (`rewriteImages`, with or without an object in front).
    const CALL = /\b(?:rewriteHistoryRemoteImages|rewriteImages)\((?!rows: )/g;
    const calls: Record<string, number> = {};
    for (const f of sourceFiles('src')) {
      // (Less the comments that open and close on one line, which `code` keeps.)
      const src = code(f).replace(/\/\*.*?\*\//g, '');
      const called = (src.match(CALL) ?? []).length - (f === defined ? 1 : 0);
      if (called > 0) calls[f] = called;
      if (f === defined) continue;
      // The rewrite goes by no other name and is handed nowhere else: each mention of it is a
      // call, a line that imports it, or its one dependency name; each mention of that name is a
      // call, its declaration, or where the rewrite is put under it. (An argument, a new
      // variable, a destructured copy: red, until its reader is listed.)
      const mentions = (src.match(/\brewriteHistoryRemoteImages\b/g) ?? []).length;
      const direct = (src.match(/\brewriteHistoryRemoteImages\(/g) ?? []).length;
      const imported = src.split('\n').filter((line) =>
        /^\s*import \{[^}]*\brewriteHistoryRemoteImages\b[^}]*\} from /.test(line)
        || /^\s*const \[?[^=]*\{[^}=]*\brewriteHistoryRemoteImages\b[^}=]*\}[^=]*= await (?:import|Promise\.all)\(/.test(line)).length;
      const asDependency = (src.match(/\brewriteImages: rewriteHistoryRemoteImages\b/g) ?? []).length;
      expect(mentions, `${f}: the rewrite under another name`).toBe(direct + imported + asDependency);
      const named = (src.match(/\brewriteImages\b/g) ?? []).length;
      const namedCalls = (src.match(/(?:\bd|\bdeps)\.rewriteImages\((?!rows: )/g) ?? []).length;
      const declared = (src.match(/^\s*rewriteImages\(rows: SessionHistoryMessage\[\]/gm) ?? []).length;
      expect(named, `${f}: the rewrite's dependency under another shape`).toBe(namedCalls + declared + asDependency);
    }
    // (A reader that hands out rows with no call of the rewrite at all is past this guard: its
    // pictures have no plan, and are asked of the host by the path as written.)
    const listed: Record<string, number> = {};
    for (const reader of READERS) {
      const found = code(reader.file).match(reader.call) ?? [];
      expect(found, `${reader.file}: ${reader.what}`).toHaveLength(reader.times);
      listed[path.normalize(reader.file)] = (listed[path.normalize(reader.file)] ?? 0) + reader.times;
    }
    expect(calls).toEqual(listed);

    // A fork's ancestors reach the rewrite through one function (fork-prefix.ts shownRows: the rows
    // of a source, asked for by the session whose panel draws them, on that session's machine).
    // Its readers are listed as the rewrite's own are: a new one turns this red until it is here.
    const prefixSrc = code('src/core/sessions/fork-prefix.ts');
    const SOURCE_READERS: Array<{ what: string; call: RegExp }> = [
      { what: 'its ancestors as read, whole or as a window', call: /messages: await shownRows\(src\.messages, place, shownBy\)/g },
      // At every read of the fork, a part kept from an earlier one included: its pictures stay planned.
      { what: 'the part of one read at the fork point', call: /const part = sourceParts\.get\(key\) \?\? await readSourcePart\(place, points, below, key\)\s+return part && \{ rows: await shownRows\(part\.rows, place, shownBy\), reachedStart: part\.reachedStart \}/g },
      { what: 'an older page of one, for the history route (sourcePageShownBy)', call: /return shownRows\(rows, place, await shownByOf\(by\)\)/g },
    ];
    for (const reader of SOURCE_READERS) expect(prefixSrc.match(reader.call) ?? [], reader.what).toHaveLength(1);
    // (Its declaration, and those three.)
    expect(prefixSrc.match(/\bshownRows\(/g) ?? []).toHaveLength(SOURCE_READERS.length + 1);
    expect(sourceFiles('src').filter((f) => f !== path.normalize('src/core/sessions/fork-prefix.ts') && /\bshownRows\(/.test(code(f)))).toEqual([]);
    expect(prefixSrc).toMatch(/return \{ sessionId: by\.sessionId, host: normalizeHost\(by\.host\) === normalizeHost\(undefined\) \? '' : by\.host! \}/);
    const pageReaders = sourceFiles('src').flatMap((f) => (code(f).match(/\bsourcePageShownBy\([^\n]*/g) ?? []).map((call) => `${f}: ${call}`)).filter((l) => !/sourcePageShownBy\(rows: SessionHistoryMessage/.test(l));
    expect(pageReaders, pageReaders.join('\n')).toHaveLength(1);
    expect(pageReaders[0]).toContain(`${path.normalize('src/web/routes/sessions.ts')}: sourcePageShownBy(page.messages, place, { sessionId, host: record.host })`);

    // The plan: made for every picture the replay and the stream see, a whole path and a bare
    // name (found by the session too: two sessions in one folder can mean two files by one name).
    expect(replay.match(/planPicture\(\{ host, sessionId, slot, candidates, askedAs, bare, /g)).toHaveLength(1);
    expect(replay).toMatch(/const picture = planOf\(slot, \[remotePath\], remotePath, false\)/);
    expect(replay).toMatch(/const picture = planOf\(slot, candidates, cwdPath, true\)/);
    // A row read before is not scanned again, and its pictures are still planned on every read:
    // the plan stays the newest, comes back when it left, and learns of a fork that shows the row.
    expect(replay).toMatch(/for \(const seen of memo\?\.pictures \?\? \[\]\) planPicture\(\{ \.\.\.seen, host, sessionId, \.\.\.asker \}\)/);
    const planned = code('src/core/planned-pictures.ts');
    expect(planned).toMatch(/const key = requestKey\(asker\.host, plan\.askedAs, plan\.bare \? asker\.sessionId : ''\)/);
    // The fetch: one per picture however many readers ask (joining counts no ask), and a host
    // that did not answer is asked again: every session that draws the picture is told when a
    // file came, when the next ask is due, and when the host's link is back.
    expect(planned).toMatch(/const joined = hasPendingMirror\(picture\.slot\)\s+const fetch = startMirrorDownload\(picture\.host, picture\.slot, [\s\S]+?if \(joined\) return fetch\s+picture\.retry\.tries\+\+/);
    expect(planned).toMatch(/if \(came\) \{\s+picture\.retry = \{ tries: 0, at: 0 \}\s+for \(const asker of picture\.askers\) notePicturesMayLoad\(asker\.sessionId, asker\.host\)/);
    expect(planned).toMatch(/else if \(pictureUndecided\(picture\) && picture\.retry\.tries < PICTURE_TRIES\) \{\s+for \(const asker of picture\.askers\) notePicturesMayLoadLater\(asker\.sessionId, asker\.host, retryMs\)/);
    expect(planned).toMatch(/bus\.emit\(EventNames\.PICTURES_MAY_LOAD, \{ sessionId, host \}, \['web-ui'\]/);
    expect(code('src/web/server.ts')).toMatch(/unsubscribePictureAsks = askPicturesAgainOnConnect\(addOnDaemonHostConnected\)/);
    // Every fetch into a slot starts there (a fetch started past it ends with nobody told): the
    // mirror's starter is called from the plan and nowhere else.
    const starters = sourceFiles('src').filter((f) => f !== path.normalize('src/core/remote-image-mirror.ts') && /\bstartMirrorDownload\(/.test(code(f)));
    expect(starters).toEqual([path.normalize('src/core/planned-pictures.ts')]);

    // The request: a path as written is found by the machine asked, the path and the session; a
    // slot by itself. It is answered from the plan (never a second ask of the host for the path
    // as written), and says "the host did not answer" apart from "no such file".
    const route = code('src/web/routes/local-image.ts');
    expect(route).toMatch(/planned = isMirrorPath\(filePath\)\s+\? plannedPictureInSlot\(filePath\)\s+: plannedPictureFor\(remote \? host : '', filePath, typeof session === 'string' \? session : undefined\)/);
    expect(route).toMatch(/if \(!buffer && planned\) buffer = await plannedPictureBytes\(planned\)/);
    expect(route).toMatch(/if \(!buffer && !planned && cachePath\) buffer = await downloadToMirror\(host as string, filePath, cachePath\)/);
    expect(route).toMatch(/if \(planned && pictureUndecided\(planned\)\) res\.status\(503\)/);
    // A request no read planned (the server started since) plans the picture itself: a host that
    // is away is "not said yet", and the browser is told when to ask again.
    expect(route).toMatch(/if \(!buffer && !planned && cachePath && !isMirrorPath\(filePath\)\) planned = await planRequestedPicture\(host as string, filePath, session, cachePath\)/);
    const plans = code('src/core/planned-pictures.ts');
    expect(plans).toMatch(/export async function planRequestedPicture\([^)]*\): Promise<PlannedPicture> \{\s+const sessionId = typeof session === 'string' && SESSION_ID\.test\(session\) \? session : ''\s+const slot = sessionId \? resolveSessionMirrorPath\(sessionId, hostPath\) : slotWithoutSession\s+const picture = planPicture\(\{ host, sessionId, slot, candidates: \[hostPath\], askedAs: hostPath, bare: false \}\)/);
    // The phone's request is answered from the same plan, and says "the host did not answer"
    // beside its 404 (a header: the status and body an older app reads are as they were).
    const media = code('src/web/routes/media-v1.ts');
    expect(media).toMatch(/const bytes = await plannedPictureBytes\(picture\)\s+return \{ bytes, away: !bytes && pictureUndecided\(picture\) \}/);
    expect(media).toMatch(/if \(hostAway\) res\.setHeader\(MEDIA_RETRY_HEADER, MEDIA_RETRY_HOST_AWAY\)\s+res\.status\(404\)\.json\(\{ error: \{ code: 'not_found', message: 'Image not found' \} \}\)/);
    // And its session is told on the phones' feed when to ask again.
    expect(code('src/web/routes/events-v1.ts')).toMatch(/if \(name === EventNames\.PICTURES_MAY_LOAD\) \{[\s\S]+?emitFeedEvent\('pictures-may-load', \{ session_id: sessionId \}\)/);

    // The browser: a strip's address names the session (a bare name is found by it), in the
    // streaming reply and the persisted row alike, and a picture whose request failed is asked
    // for again when the server says so, wherever on the page it stands.
    expect(read('web/src/utils/agent-text-source.ts')).toMatch(/const session = render\.session && render\.session !== 'external' \? `&session=\$\{encodeURIComponent\(render\.session\)\}` : ''/);
    expect(read('web/src/components/sessions/SessionMessage.tsx').match(/<ReplyImageStrip [^>]*sessionId=\{sessionId\}/g)).toHaveLength(1);
    expect(read('web/src/components/sessions/StreamingBlockView.tsx').match(/<ReplyImageStrip [^>]*sessionId=\{sessionId\}/g)).toHaveLength(1);
    for (const f of ['web/src/components/sessions/SessionMessage.tsx', 'web/src/components/sessions/StreamingBlockView.tsx', 'web/src/components/sessions/BashToolCall.tsx']) {
      expect(read(f).match(/<ReplyImageStrip (?![^>]*sessionId=)/g) ?? [], f).toHaveLength(0);
      // Every render context a strip or a tool's pictures are drawn with carries the session.
      for (const made of read(f).match(/\{ images: \w+, \.\.\.\((?:imageHost|host) \? \{ host(?:: imageHost)? \} : \{\}\)[^\n]*/g) ?? []) expect(made, f).toMatch(/\.\.\.\(sessionId \? \{ session: sessionId \} : \{\}\)/);
    }
    expect(read('web/src/utils/missed-pictures.ts')).toMatch(/wsClient\.onEvent\('pictures:may-load', [\s\S]+?retryMissedPictures\(host, doc\)/);
    expect(read('web/src/main.tsx')).toMatch(/^  installMissedPictureWatch\(\);$/m);
    // A picture that came under a versioned address is the same picture to the row drawn next (no flash).
    expect(read('web/src/utils/image-size-hold.ts')).toMatch(/return src && isProxiedImageSrc\(src\) \? stripImageVersion\(src\) : src;/);

    // The live stream says the words written too: it plans and fetches, and writes no slot.
    const stream = code('src/providers/remote-session-manager.ts');
    const inbound = stream.slice(stream.indexOf('  processInbound(text: string'), stream.indexOf('return rewritten', stream.indexOf('  processInbound(text: string')));
    expect(inbound.length).toBeGreaterThan(1000);
    expect(inbound).toMatch(/planPicture\(\{ host: this\.hostKey, sessionId, slot, candidates: \[hostPath\], askedAs: hostPath, bare \}\)/);
    expect(inbound).toMatch(/askHostForPicture\(picture, \(p\) => this\.downloadRemoteFile\(p, slot\)\)/);
    expect(inbound.match(/\brewritten = /g)).toHaveLength(2); // its start, and the store's own picture by its name
    expect(inbound).toMatch(/rewritten = rewritten\.replace\(nameRe, \(\) => own\)/);
    expect(inbound).not.toMatch(/\.join\(|=> slot\)/);
    // A slot's path is built in three files and nowhere else: the mirror's own module, and the two
    // routes' host caches, keyed by a path a REQUEST names (never one read out of a row's words).
    const byHand = sourceFiles('src').filter((f) => /path\.join\(REMOTE_IMAGES_DIR\b/.test(code(f)));
    expect(byHand.sort()).toEqual(['src/core/remote-image-mirror.ts', 'src/web/routes/local-image.ts', 'src/web/routes/media-v1.ts'].map((f) => path.normalize(f)).sort());
    // Both routes answer an unfilled slot of a picture of this machine with the picture itself.
    for (const route of ['src/web/routes/local-image.ts', 'src/web/routes/media-v1.ts']) expect(code(route), route).toMatch(/ownPictureOfSlot\(filePath\)/);
  });
});
