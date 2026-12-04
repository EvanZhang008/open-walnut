/**
 * A shape drawn again reuses its own cache canvas, and a shape with no label on an arrow makes no
 * label canvas (edits to the pinned editor, made by web/excalidraw-edits.ts as its files load).
 *
 * The editor draws every shape once into a canvas of its own and copies that onto the scene. It
 * draws a shape again whenever the shape changed (each pointer move of a pen stroke, a drag, a
 * resize, a zoom), and each time it made a new canvas, plus a second 300x150 one for an arrow's
 * label that only an arrow with a label uses. The old ones wait for garbage collection, and
 * WebKit keeps their pixels meanwhile in surfaces charged to the page's graphics memory.
 * Measured in the Mac app 2026-12-04 01:21 to 01:36 UTC: 15 minutes of pen strokes on an
 * 82-shape drawing made 10,645 canvases, and the page's graphics grew from 703 to 1921 MB
 * (thousands of small surfaces) until the watchdog reloaded it at 3422 MB.
 *
 * Now the editor marks a shape's cache entry stale where it dropped it, draws the stale shape
 * into the canvas it already had (setting its size clears it and frees the old pixels at once),
 * and gives a shape with no arrow label its own canvas in that slot, which only an arrow with a
 * label reads. Ratchets: tests/web/excalidraw-edits.test.ts (the edits still apply),
 * tests/e2e/browser/drawing-canvas-reuse.spec.ts (pen strokes make no canvas per move).
 */
import type { EditorEdit } from './excalidraw-edits';

const WHAT = 'a shape drawn again reuses its cache canvas (web/excalidraw-canvas-reuse.ts)';
const DEV = 'dist/dev/chunk-4FTI6OG3.js';
const PROD = 'dist/prod/chunk-K2UTITRG.js';
const REUSE = '__walnutReuse';

export const CANVAS_REUSE_EDITS: readonly EditorEdit[] = [
  // A shape's shape cache missed: its canvas entry is marked stale, not dropped.
  {
    file: DEV,
    from: 'elementWithCanvasCache.delete(element);',
    to: '{ const walnutStale = elementWithCanvasCache.get(element); if (walnutStale) walnutStale.walnutStale = true; }',
    what: WHAT,
  },
  {
    file: PROD,
    from: 'Jo.delete(t);',
    to: '{let walnutStale=Jo.get(t);walnutStale&&(walnutStale.walnutStale=!0)}',
    what: WHAT,
  },
  // A stale entry is drawn again, into the canvases it holds.
  {
    file: DEV,
    from: 'if (!prevElementWithCanvas || shouldRegenerateBecauseZoom ||',
    to: 'if (!prevElementWithCanvas || prevElementWithCanvas.walnutStale || shouldRegenerateBecauseZoom ||',
    what: WHAT,
  },
  {
    file: PROD,
    from: 'if(!i||a||i.theme!==r.theme',
    to: 'if(!i||i.walnutStale||a||i.theme!==r.theme',
    what: WHAT,
  },
  {
    file: DEV,
    from: 'const elementWithCanvas = generateElementCanvas(\n      element,\n      elementsMap,\n      zoom,\n      renderConfig,\n      appState\n    );',
    to: 'const elementWithCanvas = generateElementCanvas(\n      element,\n      elementsMap,\n      zoom,\n      renderConfig,\n      appState,\n      prevElementWithCanvas\n    );',
    what: WHAT,
  },
  {
    file: PROD,
    from: 'let U=K1(e,t,o,n,r);',
    to: 'let U=K1(e,t,o,n,r,i);',
    what: WHAT,
  },
  // The generator takes the old entry's canvas instead of a new one.
  {
    file: DEV,
    from: 'var generateElementCanvas = (element, elementsMap, zoom, renderConfig, appState) => {\n  const canvas = document.createElement("canvas");',
    to: `var generateElementCanvas = (element, elementsMap, zoom, renderConfig, appState, ${REUSE}) => {\n  const canvas = ${REUSE}?.canvas ?? document.createElement("canvas");`,
    what: WHAT,
  },
  {
    file: PROD,
    from: 'K1=(e,t,n,r,o)=>{let i=document.createElement("canvas"),',
    to: `K1=(e,t,n,r,o,${REUSE})=>{let i=${REUSE}?.canvas??document.createElement("canvas"),`,
    what: WHAT,
  },
  // The label canvas only for an arrow with a label (the only reader); else the shape's own.
  {
    file: DEV,
    from: 'const boundTextCanvas = document.createElement("canvas");\n  const boundTextCanvasContext = boundTextCanvas.getContext("2d");\n  if (isArrowElement(element) && boundTextElement) {',
    to: `const boundTextCanvas = isArrowElement(element) && boundTextElement ? (${REUSE} && ${REUSE}.boundTextCanvas !== ${REUSE}.canvas ? ${REUSE}.boundTextCanvas : document.createElement("canvas")) : canvas;\n  const boundTextCanvasContext = boundTextCanvas.getContext("2d");\n  if (isArrowElement(element) && boundTextElement) {`,
    what: WHAT,
  },
  {
    file: PROD,
    from: 'E=document.createElement("canvas"),g=E.getContext("2d");if(ee(e)&&b){',
    to: `E=ee(e)&&b?(${REUSE}&&${REUSE}.boundTextCanvas!==${REUSE}.canvas?${REUSE}.boundTextCanvas:document.createElement("canvas")):i,g=E.getContext("2d");if(ee(e)&&b){`,
    what: WHAT,
  },
];
