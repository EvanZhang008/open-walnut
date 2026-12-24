/**
 * Page vitals: every few minutes the page logs how much it holds, so a page that grows in the
 * window someone really uses can be read from the server log next to the Mac app's own memory
 * lines (`[webcontent] page process footprint`, subsystem desktop).
 *
 * 2026-11-10: the Mac app's page process grew from about 0.9 GB to 2.3 GB in half an hour of
 * active use, in both WebKit malloc and graphics, while a headless probe of the same layout
 * stayed flat. Nothing in a test browser shows what grows in that window, so the page says it.
 *
 * Cheap reads only (a few DOM counts, the running animations, image and canvas sizes, the
 * scroll heights of the chat columns), one line every SAMPLE_MS, hidden or not, and one more
 * RETURN_SAMPLE_MS after the page shows again from a long hidden stretch: the person's return is
 * when a page catches up (2026-12-04 18:45 UTC: back after 12 hidden hours, the Mac app's page went
 * from 1.7 to 2.5 GB in a minute and the watchdog reloaded it, with no sample of what it showed).
 */
import { log } from './log';
import { collectLayerCandidates } from './page-layer-candidates';
import { pressServed } from './press-served';
import { installCanvasCensus, readCanvasCensus } from './canvas-census';
import { heldOutOfView } from './hidden-motion';
import { installFrameCensus, readFrameCensus } from './frame-census';

const SAMPLE_MS = 5 * 60_000;
/** A hidden stretch at least this long counts as being away. */
export const AWAY_MS = 10 * 60_000;
/** How long after the return its own sample is read: within the minute the page catches up. */
export const RETURN_SAMPLE_MS = 60_000;

type Probe = () => number;
const probes = new Map<string, Probe>();

/** A store adds what it holds (entries, rows), read at each sample. */
export function registerPageVital(name: string, read: Probe): () => void {
  probes.set(name, read);
  return () => { if (probes.get(name) === read) probes.delete(name); };
}

const mpx = (w: number, h: number) => ((w || 0) * (h || 0)) / 1e6;
const round1 = (n: number) => Math.round(n * 10) / 10;

export interface PageVitals {
  nodes: number;
  panels: number;
  msgRows: number;
  anims: number;
  topAnims: string;
  /** Of `anims`, the endless ones held because they are out of view (utils/hidden-motion.ts). */
  animsHeldOut: number;
  imgs: number;
  imgMpx: number;
  canvases: number;
  canvasMpx: number;
  iframes: number;
  svgs: number;
  scrollMpx: number;
  tallestScrollPx: number;
  viewport: string;
  ageMin: number;
  [probe: string]: number | string;
}

/** One reading of the page (exported for tests). */
export function readPageVitals(doc: Document = document, win: Window = window): PageVitals {
  const imgs = Array.from(doc.getElementsByTagName('img'));
  const canvases = Array.from(doc.getElementsByTagName('canvas'));
  const animNames = new Map<string, number>();
  let anims = 0;
  let animsHeldOut = 0;
  try {
    for (const a of doc.getAnimations?.() ?? []) {
      anims++;
      const name = (a as Animation & { animationName?: string }).animationName || a.constructor.name;
      animNames.set(name, (animNames.get(name) ?? 0) + 1);
      const on = (a.effect as KeyframeEffect | null)?.target;
      if (on && heldOutOfView(on)) animsHeldOut++;
    }
  } catch { /* no Web Animations */ }
  let scrollMpx = 0;
  let tallest = 0;
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>('.session-history, .org-rail-body'))) {
    scrollMpx += mpx(el.clientWidth, el.scrollHeight);
    tallest = Math.max(tallest, el.scrollHeight || 0);
  }
  const out: PageVitals = {
    nodes: doc.querySelectorAll('*').length,
    panels: doc.querySelectorAll('.session-panel').length,
    msgRows: doc.querySelectorAll('.session-msg').length,
    anims,
    topAnims: [...animNames].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, c]) => `${n}=${c}`).join(','),
    animsHeldOut,
    imgs: imgs.length,
    imgMpx: round1(imgs.reduce((s, i) => s + mpx(i.naturalWidth, i.naturalHeight), 0)),
    canvases: canvases.length,
    canvasMpx: round1(canvases.reduce((s, c) => s + mpx(c.width, c.height), 0)),
    iframes: doc.getElementsByTagName('iframe').length,
    svgs: doc.getElementsByTagName('svg').length,
    scrollMpx: round1(scrollMpx),
    tallestScrollPx: tallest,
    viewport: `${win.innerWidth}x${win.innerHeight}@${win.devicePixelRatio}`,
    ageMin: Math.round(win.performance.now() / 60_000),
  };
  for (const [name, read] of probes) {
    try { out[name] = read(); } catch { /* a probe never breaks the sample */ }
  }
  return out;
}

/**
 * Calls `sample` RETURN_SAMPLE_MS after the page shows again from a hidden stretch of AWAY_MS or
 * more (once per return; a page hidden again meanwhile skips it). Returns the listener's remover.
 */
export function sampleOnReturn(sample: () => void, doc: Document = document, now: () => number = Date.now): () => void {
  let hiddenAt = doc.visibilityState === 'visible' ? null : now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onChange = () => {
    if (doc.visibilityState !== 'visible') {
      hiddenAt ??= now();
      if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
      return;
    }
    const away = hiddenAt !== null && now() - hiddenAt >= AWAY_MS;
    hiddenAt = null;
    if (away && timer === undefined) timer = setTimeout(() => { timer = undefined; sample(); }, RETURN_SAMPLE_MS);
  };
  doc.addEventListener('visibilitychange', onChange);
  return () => { doc.removeEventListener('visibilitychange', onChange); if (timer !== undefined) clearTimeout(timer); };
}

let started = false;

/** Start the periodic sample (idempotent). */
export function initPageVitals(): void {
  if (started || typeof document === 'undefined') return;
  started = true;
  installCanvasCensus();
  installFrameCensus();
  const sample = async () => {
    // Its reads wait for a press being served (press-served.ts), as each chunk of the pass below does.
    await pressServed('layer census');
    // Hidden too: a hidden WKWebView holds every frame callback asked for meanwhile, so what a
    // hidden page keeps is read while it is hidden (2026-11-30: 2.5 GB of JS memory over three
    // hidden hours, with no sample to say what held it).
    const hidden = document.visibilityState !== 'visible';
    const vitals = { ...readPageVitals(), ...readCanvasCensus(), ...readFrameCensus(), hidden };
    // What WebKit may draw as layers of its own (page-layer-candidates.ts), read in chunks; not
    // while hidden, when nothing is drawn and a throttled timer would stretch the pass for minutes.
    const layers = hidden ? {} : await collectLayerCandidates().catch(() => ({}));
    log.info('page-vitals', 'sample', { ...vitals, ...layers } as unknown as Record<string, unknown>);
  };
  setInterval(() => { void sample(); }, SAMPLE_MS);
  sampleOnReturn(() => { void sample(); });
}
