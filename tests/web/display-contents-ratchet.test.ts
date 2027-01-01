/**
 * `display: contents`, one list: a rule or a module's own style added to it is looked at first.
 *
 * An element with `display: contents` draws no box of its own. One that is `contents` in one state
 * and a box in another is the shape that left parts of the page without a layout box in an older
 * Chromium (2026-12-19): the session panel's split and chat column were `contents` with no view
 * open and boxes with one, the composer's controls row under them is a query container
 * (`container-type`), and with a view open its send key had no box at all while its style still
 * drew it. The fault needs no rule to be wrong, so no reading of a sheet finds it; a browser
 * spec covers the change it makes (tests/e2e/browser/send-key-beside-view.spec.ts presses the send
 * key with each view open), and this list makes every new `display: contents` a decision.
 *
 * Before adding a line here: can the element be `contents` in one state and a box in another (a
 * class, an attribute, a media or container query that turns the rule on and off, a value a module
 * picks by state), and can a query container stand under it, or be it? If both, make it a box in
 * every state instead (give it the size its children had as its parent's own), or add a browser
 * spec that makes the change and counts the boxes after it (tests/e2e/browser/box-kept-helpers.ts).
 * A rule taken out is taken out of the list too, so the list stays what the app holds.
 *
 * Every line carries what those questions found for it (`Finding`), so a line is an answer and not
 * only a count; a rule that flips over a query container names the browser spec that guards it,
 * and the spec has to be there.
 *
 * What is read (tests/web/display-contents-scan.ts), in web/src and in the browser extension's
 * own pages (packages/browser-extension/src): every rule of the sheets, named with the at-rules
 * around it, and every `display` a module sets itself (an inline style, an assignment, CSS text),
 * named with the value as written.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { walk } from './css-scan';
import { contentsInline, contentsRules } from './display-contents-scan';

const REPO = path.join(__dirname, '../..');
/** Where the app's own pages are written: the web app, and the browser extension's panel and popup. */
const ROOTS = ['web/src', 'packages/browser-extension/src'];
const named = (f: string): string => path.relative(REPO, f).split(path.sep).join('/');

/** What the two questions at the top found for a listed rule. */
type Finding =
  /** One value for as long as the element lives: no class, attribute or query turns the rule on or off. */
  | 'one value'
  /** On and off, and off is `display: none`: no box in either state. */
  | 'none or contents'
  /** `contents` in one state and a box in another; no query container under it or on it (read in the source). */
  | 'flips, no container'
  /** It flips (`flips` says with what) over a query container, or is one: `guard` is the browser spec that makes the change and counts the boxes. */
  | { flips: string; guard: string };

/**
 * What `found` holds beyond `listed`, and what `listed` names that `found` no longer holds. An
 * entry counts as often as it stands: a listed rule written a second time is one more rule.
 */
function compare(found: readonly string[], listed: readonly string[]): { added: string[]; gone: string[] } {
  const less = (from: readonly string[], take: readonly string[]): string[] => {
    const left = [...take];
    return from.filter((entry) => {
      const at = left.indexOf(entry);
      if (at < 0) return true;
      left.splice(at, 1);
      return false;
    });
  };
  return { added: less(found, listed), gone: less(listed, found) };
}

/**
 * The rules that declare `display: contents` today, as `<file> :: [<at-rule> :: ]<selectors>`, each
 * with its finding (checked 2026-12-20).
 */
const KNOWN_RULES: ReadonlyArray<readonly [string, Finding]> = [
  ['web/src/apps/mail/mail-reader.css :: .mail-attachment-slot', 'one value'],
  ['web/src/components/actions/action-needed.css :: .ask-card-keys', 'one value'],
  ['web/src/components/actions/ask-card.css :: .ask-card-answer :is(.org-answer-inline, .action-needed-approval, .org-answer-options, .org-answer-multi)', 'none or contents'],
  ['web/src/components/actions/ask-card.css :: .ask-card-answer :is(.org-thread-follow, .org-thread-letter, .org-thread-choice)', 'one value'],
  ['web/src/components/drawing/drawing-workspace.css :: .drawing-workspace-overlay', 'one value'],
  ['web/src/popout/ext-panel.css :: .ext-home-composer.is-docked .chat-input-controls', { flips: 'with is-docked (the composer docked or grown); it is the query container itself, the send key its child', guard: 'tests/e2e/browser/extension-sidepanel.spec.ts' }],
  ['web/src/styles/attention-banner-dense.css :: .hpb-dense:not(.hpb-open) .hpb-body > .hft', 'flips, no container'],
  ['web/src/styles/board-kanban.css :: .kanban-detail-session .session-panel-inset .session-panel-split .session-panel-chat-col', 'one value'],
  ['web/src/styles/choice-controls.css :: .wn-group-rows', 'one value'],
  ["web/src/styles/composer-controls.css :: .composer-control[data-add-menu='true'], .composer-control[data-add-menu='true'] > .side-question-root", 'one value'],
  ['web/src/styles/engine-settings-popover.css :: .engine-settings-scope-press', 'one value'],
  ['web/src/styles/globals.css :: .session-live-row', 'one value'],
  ['web/src/styles/globals.css :: .picture-item-bare', 'one value'],
  ['web/src/styles/globals.css :: .app-routed-page', 'one value'],
  ['web/src/styles/globals.css :: .thread-stack-off', { flips: 'with the thread stack on or off (one element, its class thread-stack or thread-stack-off); the whole chat history stands inside', guard: 'tests/e2e/browser/thread-stack-boxes-kept.spec.ts' }],
  ['web/src/styles/globals.css :: .task-batch-menu', 'one value'],
  ['web/src/styles/globals.css :: .draft-walnut-meta-row .draft-decision-row', 'one value'],
  ['web/src/styles/globals.css :: .fv-office-mount', 'one value'],
  ['web/src/styles/header-fit.css :: .mirrored-icon', 'one value'],
  ['web/src/styles/home-navigation.css :: .home-navigation-scroll:not(.is-stacked) > .todo-tasks-section', 'flips, no container'],
  ['web/src/styles/inline-answer.css :: .org-answer-inline > .org-answer-options, .org-answer-inline > .org-answer-multi, .org-answer-multi > .org-answer-options', 'none or contents'],
  ['web/src/styles/org-page.css :: .org-router-overview-facts > div', 'one value'],
  ['web/src/styles/org-threads.css :: .org-thread-held-ask', 'one value'],
  ['web/src/styles/pdf-preview.css :: .fv-pdf-text .markedContent', 'one value'],
  ['web/src/styles/phone-fixes-r4.css :: @media (max-width: 768px), (pointer: coarse) and (max-height: 500px) :: .app-shell-navigation .mail-app .mail-reader-actions > .mail-task-slot, .app-shell-navigation .mail-app .mail-reader-actions .content-actions', 'flips, no container'],
  // A Settings row that opens its details, on a phone: its fold mark and its summary take cells of the row's own grid; under it are a key and a line of text.
  ['web/src/styles/phone-settings.css :: @media (max-width: 479px) :: .app-shell-navigation .settings-layout[data-phone-settings] .settings-row.settings-disclosure-row:has(> .settings-row-copy):has(> .settings-row-actions) > .settings-row-actions', 'flips, no container'],
  ['web/src/styles/plugin-updates.css :: .plugin-provenance-row', 'one value'],
  ['web/src/styles/remote-hosts.css :: .rh-host-server-part', 'one value'],
  ['web/src/styles/row-pills.css :: @media (min-width: 769px) and (min-height: 501px), (min-width: 769px) and (pointer: fine) :: .home-navigation-scroll .todo-search-results .todo-item-content[data-search-meta] > .todo-item-title-row', 'flips, no container'],
  ['web/src/styles/session-header-labels.css :: .session-header-labels-list > .task-tag-pills', 'one value'],
  ['web/src/styles/session-header-labels.css :: .session-panel-header-top[data-header-fit="tight"] .session-panel-title-meta', 'flips, no container'],
  ['web/src/styles/settings-backup.css :: .backup-contents', 'one value'],
  ['web/src/styles/settings-rows.css :: .settings-disclosure-content:not([hidden])', 'none or contents'],
  ['web/src/styles/settings-sections-addons.css :: .settings-addons-contents', 'one value'],
  ['web/src/styles/settings-sections-addons.css :: .devices-qr-block.settings-addons-contents', 'one value'],
  ['web/src/styles/settings-sections-configure.css :: .settings-rows-contents', 'one value'],
  ['web/src/styles/settings-task-providers.css :: .tp-rule-list', 'one value'],
  ['web/src/styles/sidebar-peek.css :: .rail-item-pill-body', 'one value'],
  ['web/src/styles/tasks-page.css :: .tp-toolbar .tp-chip[data-fit-button] .wn-chip-label', 'one value'],
  ['web/src/styles/thread-light-card.css :: .org-request-mine-words :is(.org-thread-words-fold, .org-thread-words)', 'one value'],
  // The head's name and latest line on a narrow card take cells of the head's own grid; under it are a title, its field and a line key.
  ['web/src/styles/thread-light-card.css :: @container thread-cards (max-width: 640px) :: .thread-light-name', 'flips, no container'],
  // By conversation: the thread's name and "1 to decide" stand in the item's own row on a wide item, in a wrapping row of their own on a narrow one; under it are a key and a line key.
  ['web/src/styles/thread-light-time.css :: .light-from-main', 'flips, no container'],
  ['web/src/styles/thread-map.css :: .thread-map-list', 'one value'],
  // The sweep's box in a Threads list's bar row (ThreadSweepBar.tsx): its lines and the row's keys share the row's own grid, at every width.
  ['web/src/styles/thread-sweep.css :: .thread-sweep', 'one value'],
  ['web/src/styles/thread-stay-field.css :: .thread-stay-live', { flips: "with a card held by his choice (stay-said.tsx keeps one tree: thread-stay-live, then thread-stay-field and thread-stay-under); the decision's field and its composer stand inside", guard: 'tests/e2e/browser/thread-reply-stays.spec.ts' }],
  ['packages/browser-extension/src/ui.css :: .item:has(.revealed) .row-text', 'flips, no container'],
];

/** The styles a module sets itself that can be `contents` today, as `<file> :: <the value as written>`. */
const KNOWN_INLINE: ReadonlyArray<readonly [string, Finding]> = [
  // The wrapper of a dialog drawn from a menu row: it only stops the dialog's events at the row,
  // and what it wraps is portalled out of it.
  ["web/src/components/tasks/ProjectHeaderMenus.tsx :: 'contents'", 'one value'],
];
const listed = (list: ReadonlyArray<readonly [string, Finding]>): string[] => list.map(([entry]) => entry);

describe('display: contents in the style sheets and the modules', () => {
  const sheets = ROOTS.flatMap((root) => walk(path.join(REPO, root), ['.css']).sort());
  const modules = ROOTS.flatMap((root) => walk(path.join(REPO, root), ['.ts', '.tsx']).sort());
  const rules = sheets.flatMap((f) => contentsRules(named(f), fs.readFileSync(f, 'utf8')));
  const inline = modules.flatMap((f) => contentsInline(named(f), fs.readFileSync(f, 'utf8')));

  it('finds the sheets and the modules of every root', () => {
    for (const root of ROOTS) {
      expect(sheets.filter((f) => named(f).startsWith(`${root}/`)).length, `${root}: sheets`).toBeGreaterThan(0);
      expect(modules.filter((f) => named(f).startsWith(`${root}/`)).length, `${root}: modules`).toBeGreaterThan(0);
    }
    expect(rules.length).toBeGreaterThan(0);
  });

  it('declares it only in the rules listed here', () => {
    expect(compare(rules, listed(KNOWN_RULES)).added, 'a new `display: contents` rule: see the note at the top of this file before listing it').toEqual([]);
  });

  it('sets it from a module only where listed here', () => {
    expect(compare(inline, listed(KNOWN_INLINE)).added, 'a module sets `display: contents` itself: see the note at the top of this file before listing it').toEqual([]);
  });

  it('lists nothing the sheets and the modules no longer hold', () => {
    const gone = [...compare(rules, listed(KNOWN_RULES)).gone, ...compare(inline, listed(KNOWN_INLINE)).gone];
    expect(gone, 'taken out of the app (or its selector, its query or its value changed): take it out of the list here too').toEqual([]);
  });

  it('names, for every rule that flips over a query container, a browser spec that counts the boxes', () => {
    for (const [entry, finding] of [...KNOWN_RULES, ...KNOWN_INLINE]) {
      if (typeof finding === 'string') continue;
      const spec = path.join(REPO, finding.guard);
      expect(fs.existsSync(spec), `${entry}: its guard ${finding.guard} is there`).toBe(true);
      expect(fs.readFileSync(spec, 'utf8'), `${entry}: its guard ${finding.guard} counts the boxes`).toContain('boxesLost(');
    }
  });

  it('keeps the session panel\'s split and chat column boxes with no view open', () => {
    // The two wrappers the fault was found on: their rule with no state on it never declares `contents`.
    for (const wrapper of ['.session-panel-split', '.session-panel-chat-col']) {
      expect(rules.filter((rule) => rule.endsWith(` :: ${wrapper}`)), `${wrapper} is a box in every state`).toEqual([]);
    }
  });
});

describe('what the display: contents list reads', () => {
  it('names a rule with the queries around it, so a listed selector declared again inside a query is a new rule', () => {
    const sheet = [
      '.thread-map-list { display: contents; }',
      '@media (max-width: 768px) { .thread-map-list { display: contents; } }',
      '@container panel (min-width: 300px) { @supports (display: grid) { .thread-map-list { color: red; display: contents !important; } } }',
    ].join('\n');
    const found = contentsRules('styles/thread-map.css', sheet);
    expect(compare(found, ['styles/thread-map.css :: .thread-map-list'])).toEqual({
      added: [
        'styles/thread-map.css :: @media (max-width: 768px) :: .thread-map-list',
        'styles/thread-map.css :: @container panel (min-width: 300px) :: @supports (display: grid) :: .thread-map-list',
      ],
      gone: [],
    });
  });

  it('counts a listed rule written a second time, and a custom property that carries the value', () => {
    const sheet = '.a { display: contents; }\n.b { color: red; }\n.a { display: contents; }\n.c { --shown: contents; display: var(--shown); }';
    expect(compare(contentsRules('styles/a.css', sheet), ['styles/a.css :: .a']).added).toEqual(['styles/a.css :: .a', 'styles/a.css :: .c']);
  });

  it('reads the style a component sets inline', () => {
    const source = "export const Row = () => <span style={{ display: 'contents' }} onClick={stop}><Dialog /></span>;";
    expect(compare(contentsInline('components/Row.tsx', source), []).added).toEqual(["components/Row.tsx :: 'contents'"]);
  });

  it('names a style that depends on state by its whole value, so a listed plain one does not cover it', () => {
    const source = [
      'export const Row = ({ open }: { open: boolean }) => (',
      "  <div style={{ color: 'red', display: open ? 'flex' : 'contents', gap: 4 }} />",
      ');',
    ].join('\n');
    expect(compare(contentsInline('components/Row.tsx', source), ["components/Row.tsx :: 'contents'"])).toEqual({
      added: ["components/Row.tsx :: open ? 'flex' : 'contents'"],
      gone: ["components/Row.tsx :: 'contents'"],
    });
  });

  it('reads an assignment, setProperty and CSS text, and never a comparison or a comment', () => {
    const source = [
      "el.style.display = 'contents';",
      `el.style.setProperty('display', narrow ? "contents" : 'block');`,
      `host.innerHTML = '<p style="color:red;display:contents">x</p>';`,
      `if (getComputedStyle(el).display === 'contents' || cs.display !== "contents") return;`,
      "// display: 'contents' in a comment",
      "/* el.style.display = 'contents' */",
      "const other = { display: 'flex', content: 'contents' };",
    ].join('\n');
    expect(contentsInline('utils/a.ts', source)).toEqual([
      "utils/a.ts :: 'contents'",
      'utils/a.ts :: narrow ? "contents" : \'block\'',
      'utils/a.ts :: contents',
    ]);
  });
});
