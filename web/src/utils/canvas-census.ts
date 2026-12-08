/**
 * Canvases the page made that are not in the document, for the page vitals line.
 *
 * A canvas outside the document still holds its pixels, and WebKit draws a 2D canvas into a
 * surface the page process owns (graphics memory). The drawing editor makes such canvases itself
 * (a cache canvas per shape, export canvases), so the vitals' DOM count of canvases misses them
 * (2026-11-30: the Mac app's page held a dozen 31 to 33 MB surfaces with two canvases in the DOM,
 * and swung by 300 to 500 MB within a minute while the drawing was open).
 *
 * Each canvas made through document.createElement is held by a WeakRef only, so this never keeps
 * one alive; a sample counts the ones still alive and out of the document, and their pixels.
 *
 * It also counts every change of a canvas's size and the pixels each change allocates: a canvas
 * gets a new backing store at every size change, and WebKit keeps the old one's surface a while.
 * 2026-12-07 an open drawing took the Mac app's page from 2348 to 3582 MB in 13 minutes with
 * only 9 canvases made; the editor's two full-box canvases (8 Mpx each at that window) are sized
 * again whenever its box changes size, and these counts say how often that happened.
 */

let refs: WeakRef<HTMLCanvasElement>[] = [];
let made = 0;
let resizes = 0;
let resizedPx = 0;
const installed = new WeakSet<Document>();

function countSize(before: number, after: number, other: number): void {
  // A canvas emptied to free its pixels (canvas-release.ts) allocates nothing.
  if (after === before || after === 0 || other === 0) return;
  resizes++;
  resizedPx += after * other;
}

/** Counts size changes made through the width and height properties and attributes. */
const watched = new WeakSet<HTMLCanvasElement>();
function watchSizes(proto: HTMLCanvasElement): void {
  if (watched.has(proto)) return;
  watched.add(proto);
  for (const key of ['width', 'height'] as const) {
    const d = Object.getOwnPropertyDescriptor(proto, key);
    if (!d?.get || !d.set) continue;
    const { get, set } = d;
    Object.defineProperty(proto, key, {
      ...d,
      set(this: HTMLCanvasElement, value: number) {
        const before = get.call(this) as number;
        set.call(this, value);
        countSize(before, get.call(this) as number, key === 'width' ? this.height : this.width);
      },
    });
  }
  // React sets a canvas's width and height as attributes.
  const setAttribute = proto.setAttribute;
  proto.setAttribute = function setAttributeCounted(this: HTMLCanvasElement, name: string, value: string) {
    const key = String(name).toLowerCase();
    if (key !== 'width' && key !== 'height') return setAttribute.call(this, name, value);
    const before = this[key];
    setAttribute.call(this, name, value);
    countSize(before, this[key], key === 'width' ? this.height : this.width);
  };
}

/** Watch canvases made from now on (idempotent). */
export function installCanvasCensus(doc: Document = document): void {
  if (installed.has(doc) || typeof WeakRef === 'undefined') return;
  installed.add(doc);
  const proto = doc.defaultView?.HTMLCanvasElement?.prototype;
  if (proto) watchSizes(proto);
  const create = doc.createElement;
  doc.createElement = function createElementCounted(this: Document, tag: string, options?: ElementCreationOptions) {
    const el = create.call(this, tag, options);
    if (el.localName === 'canvas') {
      made++;
      refs.push(new WeakRef(el as HTMLCanvasElement));
    }
    return el;
  } as typeof doc.createElement;
}

export interface CanvasCensus {
  /** Canvases made since the page loaded. */
  canvasesMade: number;
  /** Of those, alive and not in the document now, and their pixels in megapixels. */
  offCanvases: number;
  offCanvasMpx: number;
  /** Size changes of any canvas since the page loaded, and the megapixels they allocated. */
  canvasResizes: number;
  canvasResizeMpx: number;
}

export function readCanvasCensus(): CanvasCensus {
  const alive: WeakRef<HTMLCanvasElement>[] = [];
  let off = 0;
  let px = 0;
  for (const ref of refs) {
    const c = ref.deref();
    if (!c) continue;
    alive.push(ref);
    if (c.isConnected) continue;
    off++;
    px += (c.width || 0) * (c.height || 0);
  }
  refs = alive;
  return {
    canvasesMade: made, offCanvases: off, offCanvasMpx: Math.round(px / 1e5) / 10,
    canvasResizes: resizes, canvasResizeMpx: Math.round(resizedPx / 1e5) / 10,
  };
}
