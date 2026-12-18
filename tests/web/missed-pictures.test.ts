/**
 * A picture that did not load is asked for again when the server says it may load now
 * (web/src/utils/missed-pictures.ts): the rule, on stand-in image elements. The browser half is
 * tests/e2e/browser/missed-picture-asked-again.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/api/ws', () => ({ wsClient: { onEvent: () => () => {} } }));

import {
  MISSED_PICTURE_GAP_MS, MISSED_PICTURE_MAX_GAP_MS, MISSED_PICTURE_PROBES, missedPictureGap,
  PICTURE_BOX, noteMissedPicture, notePictureFailed, notePictureLoaded, pictureHostOf, retryMissedPictures, _missedPictureProbesForTesting,
  type PictureProbe,
} from '@/utils/missed-pictures';

const srcOf = (path: string, host = 'devbox') => `/api/local-image?path=${encodeURIComponent(path)}${host ? `&host=${host}` : ''}`;

type Box = { style: { display: string }; dataset: Record<string, string | undefined>; matches: (sel: string) => boolean };
type Img = HTMLImageElement & { box: Box };
function fakeImg(src: string, opts: { strip?: boolean; bare?: boolean } = {}): Img {
  // Rendered text and a component's own pictures stand in a box that says when one did not load
  // (PICTURE_BOX); a strip's item, and a bare <img>, do not.
  const box: Box = { style: { display: '' }, dataset: {}, matches: (sel) => sel === PICTURE_BOX && !opts.strip && !opts.bare };
  const attrs: Record<string, string> = { src };
  const img = {
    box,
    dataset: { lightboxSrc: src } as Record<string, string | undefined>,
    isConnected: true,
    loading: 'lazy',
    getAttribute: (k: string) => attrs[k] ?? null,
    get src() { return attrs.src!; },
    set src(v: string) { attrs.src = v; },
    // A strip item, or (rendered markdown) just the element around the image.
    closest: (sel: string) => (opts.strip && sel === '.tool-result-image-item' ? box : null),
    parentElement: opts.strip ? { style: { display: '' }, matches: () => false } : box,
  };
  return img as unknown as Img;
}
/** A page holding `imgs`: the marked ones are what the retry looks for. */
const pageOf = (imgs: Img[]) => ({
  querySelectorAll: (sel: string) => (sel === 'img[data-picture-missed]' ? imgs.filter((i) => i.dataset.pictureMissed !== undefined) : []),
}) as unknown as Document;
/** A failed load, as the page's error listener sees it (a strip also hides its box). */
function failed(img: Img): Img {
  noteMissedPicture(img);
  img.box.style.display = 'none';
  return img;
}

/** A probe whose answers the test gives, one request at a time. */
function heldProbe() {
  const asked: string[] = [];
  const waiting: Array<(status: number | 'network') => void> = [];
  const probe: PictureProbe = (url) => new Promise((resolve, reject) => {
    asked.push(url);
    waiting.push((status) => (status === 'network' ? reject(new Error('network')) : resolve({ status })));
  });
  const answer = async (status: number | 'network') => {
    waiting.shift()!(status);
    // (The answer passes through a few promise links before the next probe starts.)
    for (let i = 0; i < 8; i++) await Promise.resolve();
  };
  return { probe, asked, answer, inFlight: () => waiting.length };
}
/** Every probe answered so far has run to its end. (Not vi.waitFor: with a faked clock each of its looks moves the clock on.) */
const idle = async () => {
  for (let i = 0; i < 50 && _missedPictureProbesForTesting() > 0; i++) await Promise.resolve();
  expect(_missedPictureProbesForTesting()).toBe(0);
};

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-11T00:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

describe('which pictures are watched', () => {
  it('the machine a picture of the route is asked of; any other address is not one', () => {
    expect(pictureHostOf(srcOf('/w/a.png'))).toBe('devbox');
    expect(pictureHostOf(srcOf('/w/a.png', ''))).toBe('');
    expect(pictureHostOf(srcOf('/w/a.png', 'local'))).toBe('');
    expect(pictureHostOf(srcOf('/w/a.png', '__local__'))).toBe('');
    expect(pictureHostOf(`${srcOf('/w/a.png')}&session=abc&r=again1`)).toBe('devbox');
    expect(pictureHostOf('/api/images/abc.png')).toBeNull();
    expect(pictureHostOf('https://example.com/a.png?host=devbox')).toBeNull();
  });

  it('a failed picture of the route is marked; one that loads is unmarked and its hidden box shows again', () => {
    for (const strip of [true, false]) {
      const img = failed(fakeImg(srcOf('/w/a.png'), { strip }));
      expect(img.dataset.pictureMissed).toBe('0');
      notePictureLoaded(img);
      expect(img.dataset.pictureMissed).toBeUndefined();
      expect(img.box.style.display).toBe('');
    }
    // Another address is never marked, and a picture never marked has no box shown for it.
    const other = fakeImg('/api/images/abc.png');
    noteMissedPicture(other);
    expect(other.dataset.pictureMissed).toBeUndefined();
    other.box.style.display = 'none';
    notePictureLoaded(other);
    expect(other.box.style.display).toBe('none');
  });

  it('a picture that failed says so on its box, whatever its address, until it loads; a strip hides its own box and a bare <img> has none', () => {
    // An upload (no retry for it), a file of this machine and one of another: none may draw broken.
    for (const src of ['/api/images/1797284033839-8bc79881ce34.jpg', srcOf('/w/a.png', ''), srcOf('/w/a.png')]) {
      const img = fakeImg(src);
      notePictureFailed(img);
      expect(img.box.dataset.pictureFailed, src).toBe('');
      // Hidden by its box, it is no longer lazy: a later address of it is still asked for.
      expect(img.loading, src).toBe('eager');
      notePictureLoaded(img);
      expect(img.box.dataset.pictureFailed, src).toBeUndefined();
    }
    for (const opts of [{ strip: true }, { bare: true }]) {
      const img = fakeImg(srcOf('/w/a.png'), opts);
      notePictureFailed(img);
      expect(img.box.dataset.pictureFailed).toBeUndefined();
      expect(img.loading).toBe('lazy');
    }
    // The boxes: the block of rendered text, and a component's own (`picture-item`).
    expect(PICTURE_BOX.split(',').map((x) => x.trim())).toEqual(['.inline-image-block', '.picture-item']);
  });
});

describe('asking again', () => {
  it('only the pictures of the machine the server named', async () => {
    const here = failed(fakeImg(srcOf('/w/a.png', 'devbox')));
    const elsewhere = failed(fakeImg(srcOf('/w/b.png', 'otherbox')));
    const local = failed(fakeImg(srcOf('/w/c.png', '')));
    const { probe, asked, answer } = heldProbe();
    expect(retryMissedPictures('devbox', pageOf([here, elsewhere, local]), probe)).toBe(1);
    expect(asked).toEqual([`${srcOf('/w/a.png', 'devbox')}&r=again1`]);
    await answer(404);
    await idle();
    // A fork on this machine draws its ancestor's pictures with no host named.
    expect(retryMissedPictures('', pageOf([here, elsewhere, local]), probe)).toBe(1);
    expect(asked[1]).toBe(`${srcOf('/w/c.png', '')}&r=again1`);
    await answer(404);
    await idle();
  });

  it('the picture is there (200): the <img> is pointed at it under the new address, eagerly, and its lightbox too', async () => {
    const img = failed(fakeImg(srcOf('/w/a.png'), { strip: true }));
    const { probe, answer } = heldProbe();
    retryMissedPictures('devbox', pageOf([img]), probe);
    await answer(200);
    await idle();
    expect(img.getAttribute('src')).toBe(`${srcOf('/w/a.png')}&r=again1`);
    expect(img.dataset.lightboxSrc).toBe(`${srcOf('/w/a.png')}&r=again1`);
    expect(img.loading).toBe('eager');
    // The load that follows unmarks it and shows the strip item hidden for it.
    notePictureLoaded(img);
    expect(img.box.style.display).toBe('');
  });

  it('no such file (404): the mark comes off and it is never asked for again', async () => {
    const img = failed(fakeImg(srcOf('/w/gone.png')));
    const { probe, asked, answer } = heldProbe();
    retryMissedPictures('devbox', pageOf([img]), probe);
    await answer(404);
    await idle();
    expect(img.dataset.pictureMissed).toBeUndefined();
    expect(img.getAttribute('src')).toBe(srcOf('/w/gone.png'));
    vi.setSystemTime(Date.now() + MISSED_PICTURE_GAP_MS * 2);
    expect(retryMissedPictures('devbox', pageOf([img]), probe)).toBe(0);
    expect(asked).toHaveLength(1);
  });

  it.each([503, 'network'] as const)('the host has not said (%s): the mark stays, and it is asked for on a later event, not sooner than the gap', async (status) => {
    const img = failed(fakeImg(srcOf('/w/a.png')));
    const { probe, asked, answer } = heldProbe();
    retryMissedPictures('devbox', pageOf([img]), probe);
    await answer(status);
    await idle();
    expect(img.dataset.pictureMissed).toBe('1');
    expect(img.getAttribute('src')).toBe(srcOf('/w/a.png'));
    // An event right after asks nothing; one after the gap asks again, under the next address.
    expect(retryMissedPictures('devbox', pageOf([img]), probe)).toBe(0);
    vi.setSystemTime(Date.now() + MISSED_PICTURE_GAP_MS);
    expect(retryMissedPictures('devbox', pageOf([img]), probe)).toBe(1);
    expect(asked[1]).toBe(`${srcOf('/w/a.png')}&r=again2`);
    await answer(200);
    await idle();
    expect(img.getAttribute('src')).toBe(`${srcOf('/w/a.png')}&r=again2`);
  });

  it('a few at a time on the whole page, and a picture with a probe on its way is not queued twice', async () => {
    const imgs = Array.from({ length: 7 }, (_, i) => failed(fakeImg(srcOf(`/w/n${i}.png`))));
    const { probe, asked, answer, inFlight } = heldProbe();
    expect(retryMissedPictures('devbox', pageOf(imgs), probe)).toBe(7);
    expect(inFlight()).toBe(MISSED_PICTURE_PROBES);
    // A second event while they wait queues none of them again.
    expect(retryMissedPictures('devbox', pageOf(imgs), probe)).toBe(0);
    for (let i = 0; i < 7; i++) {
      expect(inFlight()).toBeLessThanOrEqual(MISSED_PICTURE_PROBES);
      await answer(503);
    }
    await idle();
    expect(asked).toHaveLength(7);
  });

  it('a picture whose host stays silent is asked for ever less often, and still asked however long the host is away', async () => {
    // The event names a machine: other sessions of it cause it too, every few seconds while
    // their pictures arrive. A fixed number of asks would be used up before the host is back.
    expect([1, 2, 3, 4, 5, 20].map(missedPictureGap)).toEqual([5_000, 10_000, 20_000, 40_000, MISSED_PICTURE_MAX_GAP_MS, MISSED_PICTURE_MAX_GAP_MS]);
    const img = failed(fakeImg(srcOf('/w/a.png')));
    const { probe, asked, answer } = heldProbe();
    for (let tries = 1; tries <= 20; tries++) {
      expect(retryMissedPictures('devbox', pageOf([img]), probe), `ask ${tries}`).toBe(1);
      await answer(503);
      await idle();
      // An event inside the wait asks nothing; one at its end asks again.
      vi.setSystemTime(Date.now() + missedPictureGap(tries) - 1);
      expect(retryMissedPictures('devbox', pageOf([img]), probe), `inside the wait after ask ${tries}`).toBe(0);
      vi.setSystemTime(Date.now() + 1);
    }
    expect(asked).toHaveLength(20);
    // The host is back: the next ask has the picture.
    expect(retryMissedPictures('devbox', pageOf([img]), probe)).toBe(1);
    await answer(200);
    await idle();
    expect(img.getAttribute('src')).toBe(`${srcOf('/w/a.png')}&r=again21`);
  });

  it('a picture that left the page, was drawn again or loaded while it was probed is not pointed anywhere', async () => {
    const gone = failed(fakeImg(srcOf('/w/a.png')));
    const loaded = failed(fakeImg(srcOf('/w/b.png')));
    const { probe, answer } = heldProbe();
    retryMissedPictures('devbox', pageOf([gone, loaded]), probe);
    (gone as unknown as { isConnected: boolean }).isConnected = false;
    notePictureLoaded(loaded);
    await answer(200);
    await answer(200);
    await idle();
    expect(gone.getAttribute('src')).toBe(srcOf('/w/a.png'));
    expect(loaded.getAttribute('src')).toBe(srcOf('/w/b.png'));
  });
});
