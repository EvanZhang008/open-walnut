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
 */

let refs: WeakRef<HTMLCanvasElement>[] = [];
let made = 0;
let installed = false;

/** Watch canvases made from now on (idempotent). */
export function installCanvasCensus(doc: Document = document): void {
  if (installed || typeof WeakRef === 'undefined') return;
  installed = true;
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
  return { canvasesMade: made, offCanvases: off, offCanvasMpx: Math.round(px / 1e5) / 10 };
}
