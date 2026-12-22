/**
 * The page a slow measure happened on, in a few coarse words, for its over-budget line
 * (frame-cause.ts): which page, how many chat panels, how big the document is, whether a chat is
 * full screen, what kind of box has the caret and about how much text it holds.
 *
 * 2026-12-22: a day of real use had 638 keys over their 50 ms budget, and no line said which page
 * he typed on, how heavy it was or where the caret was, so a test page could not be made like it.
 *
 * Privacy: every field is a number, a size class or a word from a fixed list here. The route is its
 * first part and only a known one (`other` for anything else; never an id, a path or a query); the
 * box is named by its kind, never by its text, title or placeholder; its text only by a size class
 * of its length.
 */

/** The first part of the app's routes (App.tsx, and the pages its catch-all serves). */
export const ROUTES: ReadonlySet<string> = new Set([
  'tasks', 'org', 'apps', 'settings', 'notes', 'routines', 'passwords', 'mail', 'sessions', 'memory', 'agents',
  'commands', 'plugins', 'open-ref', 'connect-extension', 'search', 'chat', 'quickbar', 'popout', 'cron', 'usage',
  'skills', 'hooks', 'repos', 'time', 'timeline', 'calendar',
]);

/** The document's size is counted at most this often: a run of slow keys counts it once. */
const NODES_FRESH_MS = 2_000;

export const FIELD_KINDS = ['composer', 'thread-reply', 'editor', 'textarea', 'input', 'other', 'none'] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];
export const FIELD_PLACES = ['panel', 'org', 'other'] as const;
export const TEXT_CLASSES = ['0', '<100', '<1k', '<10k', '10k+'] as const;

export interface PageShape {
  route: string;
  panels: number;
  /** The element count, by its 5,000 below (`15k`: 15,000 to 19,999), `40k+` past that. */
  nodes: string;
  fullscreen: boolean;
  field: FieldKind;
  /** Where a composer is: a Home or side panel, an Org node's chat, elsewhere. */
  fieldIn?: (typeof FIELD_PLACES)[number];
  /** The text in the box with the caret, by its length's size class. */
  text?: string;
}

/** The first part of a path, when it is one of the app's routes; `home` for `/`, else `other`. */
export function routeOf(pathname: string): string {
  const first = pathname.split('/').filter(Boolean)[0];
  if (first === undefined) return 'home';
  return ROUTES.has(first) ? first : 'other';
}

/** A count by its 5,000 below. */
export function nodesClass(n: number): string {
  if (n >= 40_000) return '40k+';
  return n < 5_000 ? '<5k' : `${Math.floor(n / 5_000) * 5}k`;
}

/** A text length by its size class. */
export function textClass(n: number): string {
  if (n <= 0) return '0';
  if (n < 100) return '<100';
  if (n < 1_000) return '<1k';
  if (n < 10_000) return '<10k';
  return '10k+';
}

function fieldOf(el: Element | null, doc: Document): Pick<PageShape, 'field' | 'fieldIn' | 'text'> {
  if (!el || el === doc.body || el === doc.documentElement) return { field: 'none' };
  const tag = el.tagName.toUpperCase();
  const len = (): number => {
    if (tag === 'TEXTAREA' || tag === 'INPUT') return String((el as HTMLInputElement).value ?? '').length;
    return (el.textContent ?? '').length;
  };
  if (tag === 'TEXTAREA' && el.classList.contains('chat-input-textarea')) {
    const fieldIn = el.closest('.org-chat-host') ? 'org' : el.closest('.session-panel') ? 'panel' : 'other';
    return { field: 'composer', fieldIn, text: textClass(len()) };
  }
  if (tag === 'TEXTAREA' && el.classList.contains('thread-card-input')) return { field: 'thread-reply', text: textClass(len()) };
  if ((el as HTMLElement).isContentEditable === true || el.closest('.cm-editor')) return { field: 'editor', text: textClass(len()) };
  if (tag === 'TEXTAREA') return { field: 'textarea', text: textClass(len()) };
  if (tag === 'INPUT') {
    // A password box says nothing of its length either.
    const type = String((el as HTMLInputElement).type || 'text').toLowerCase();
    return type === 'password' ? { field: 'input' } : { field: 'input', text: textClass(len()) };
  }
  return { field: 'other' };
}

let nodesAt = -Infinity;
let nodesSeen = 0;

/** The page now (exported for tests: `now` is performance.now()). */
export function pageShape(doc: Document = document, pathname: string = location.pathname, now: number = performance.now()): PageShape {
  if (now - nodesAt >= NODES_FRESH_MS || now < nodesAt) {
    nodesSeen = doc.getElementsByTagName('*').length;
    nodesAt = now;
  }
  return {
    route: routeOf(pathname),
    panels: doc.getElementsByClassName('session-panel').length,
    nodes: nodesClass(nodesSeen),
    fullscreen: doc.getElementsByClassName('open-walnut-fullscreen').length > 0,
    ...fieldOf(doc.activeElement, doc),
  };
}

/** Tests only. */
export function resetPageShapeForTests(): void {
  nodesAt = -Infinity;
  nodesSeen = 0;
}
