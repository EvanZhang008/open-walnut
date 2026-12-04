/**
 * A list item in a canvas text box wraps under its own text, not under its marker
 * (web/src/components/drawing/text-lists.ts, wrapListLine). The editor wraps text in one internal
 * function, wrapText, that no prop or export reaches, so its one call to wrapLine asks a page-wide
 * hook first: one edited line in each of the pinned editor's builds (web/excalidraw-edits.ts
 * makes them as the files load).
 */
import type { EditorEdit } from './excalidraw-edits';

const HOOK = 'globalThis.__walnutWrapLine';
const WHAT = 'wrapText asks the list wrap hook first (web/excalidraw-list-wrap.ts)';

/** Each build's file, the line wrapText calls wrapLine with, and the line that asks the hook first. */
export const LIST_WRAP_EDITS: readonly EditorEdit[] = [
  {
    file: 'dist/dev/chunk-4FTI6OG3.js',
    from: 'const wrappedLine = wrapLine(originalLine, font, maxWidth);',
    to: `const wrappedLine = typeof ${HOOK} === "function" ? ${HOOK}(originalLine, font, maxWidth, wrapLine, getLineWidth) : wrapLine(originalLine, font, maxWidth);`,
    what: WHAT,
  },
  {
    file: 'dist/prod/chunk-K2UTITRG.js',
    from: 'let s=Y6(i,t,n);r.push(...s)',
    to: `let s=typeof ${HOOK}=="function"?${HOOK}(i,t,n,Y6,En):Y6(i,t,n);r.push(...s)`,
    what: WHAT,
  },
];
