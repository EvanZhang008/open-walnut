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
 * spec that makes the change and counts the boxes after it. A rule taken out is taken out of the
 * list too, so the list stays what the app holds.
 *
 * What is read (tests/web/display-contents-scan.ts): every rule of web/src's sheets, named with the
 * at-rules around it, and every `display` a module of web/src sets itself (an inline style, an
 * assignment, CSS text), named with the value as written.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { walk } from './css-scan';
import { contentsInline, contentsRules } from './display-contents-scan';

const WEB = path.join(__dirname, '../../web/src');
const named = (f: string): string => path.relative(WEB, f).split(path.sep).join('/');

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
 * The rules that declare `display: contents` today, as `<file> :: [<at-rule> :: ]<selectors>`.
 * A line with no note says the rule stood in the sheets when the list was made (2026-12-19), not
 * that the questions above were answered for it. A line added since says how they were answered.
 */
const KNOWN_RULES: readonly string[] = [
  'apps/mail/mail-reader.css :: .mail-attachment-slot',
  'components/actions/ask-card.css :: .ask-card-answer :is(.org-answer-inline, .action-needed-approval, .org-answer-options, .org-answer-multi)',
  'components/actions/ask-card.css :: .ask-card-answer :is(.org-thread-follow, .org-thread-letter, .org-thread-choice)',
  'components/drawing/drawing-workspace.css :: .drawing-workspace-overlay',
  'popout/ext-panel.css :: .ext-home-composer.is-docked .chat-input-controls',
  'styles/attention-banner-dense.css :: .hpb-dense:not(.hpb-open) .hpb-body > .hft',
  'styles/board-kanban.css :: .kanban-detail-session .session-panel-inset .session-panel-split .session-panel-chat-col',
  'styles/choice-controls.css :: .wn-group-rows',
  "styles/composer-controls.css :: .composer-control[data-add-menu='true'], .composer-control[data-add-menu='true'] > .side-question-root",
  'styles/engine-settings-popover.css :: .engine-settings-scope-press',
  'styles/globals.css :: .session-live-row',
  'styles/globals.css :: .picture-item-bare',
  'styles/globals.css :: .app-routed-page',
  'styles/globals.css :: .thread-stack-off',
  'styles/globals.css :: .task-batch-menu',
  'styles/globals.css :: .draft-walnut-meta-row .draft-decision-row',
  'styles/globals.css :: .fv-office-mount',
  'styles/header-fit.css :: .mirrored-icon',
  'styles/home-navigation.css :: .home-navigation-scroll:not(.is-stacked) > .todo-tasks-section',
  'styles/inline-answer.css :: .org-answer-inline > .org-answer-options, .org-answer-inline > .org-answer-multi',
  'styles/org-page.css :: .org-router-overview-facts > div',
  'styles/org-threads.css :: .org-thread-held-ask',
  'styles/pdf-preview.css :: .fv-pdf-text .markedContent',
  'styles/phone-fixes-r4.css :: @media (max-width: 768px), (pointer: coarse) and (max-height: 500px) :: .app-shell-navigation .mail-app .mail-reader-actions > .mail-task-slot, .app-shell-navigation .mail-app .mail-reader-actions .content-actions',
  'styles/plugin-updates.css :: .plugin-provenance-row',
  'styles/remote-hosts.css :: .rh-host-server-part',
  'styles/row-pills.css :: @media (min-width: 769px) and (min-height: 501px), (min-width: 769px) and (pointer: fine) :: .home-navigation-scroll .todo-search-results .todo-item-content[data-search-meta] > .todo-item-title-row',
  'styles/session-header-labels.css :: .session-header-labels-list > .task-tag-pills',
  'styles/session-header-labels.css :: .session-panel-header-top[data-header-fit="tight"] .session-panel-title-meta',
  'styles/settings-backup.css :: .backup-contents',
  'styles/settings-rows.css :: .settings-disclosure-content:not([hidden])',
  'styles/settings-sections-addons.css :: .settings-addons-contents',
  'styles/settings-sections-addons.css :: .devices-qr-block.settings-addons-contents',
  'styles/settings-sections-configure.css :: .settings-rows-contents',
  'styles/settings-task-providers.css :: .tp-rule-list',
  'styles/sidebar-peek.css :: .rail-item-pill-body',
  'styles/tasks-page.css :: .tp-toolbar .tp-chip[data-fit-button] .wn-chip-label',
  // Came with its rule (2026-12-20), so the questions above were asked for it. It turns on and
  // off with the bar's `data-fit='stacked'` (ThreadListBar.tsx, useBarFit.ts). No query container
  // stands under the sweep bar and it is none itself: of the sheets' rules that make an element a
  // query container, none names a part of it (ThreadSweepBar.tsx draws keys, words and notes).
  "styles/thread-list-bar.css :: .thread-list-bar[data-fit='stacked'] > .thread-sweep",
  'styles/thread-map.css :: .thread-map-list',
  'styles/thread-stay-field.css :: .thread-stay-live',
];

/** The styles a module sets itself that can be `contents` today, as `<file> :: <the value as written>`. */
const KNOWN_INLINE: readonly string[] = [
  // The wrapper of a dialog drawn from a menu row: it only stops the dialog's events at the row.
  // One value in every state, and what it wraps is portalled out of it.
  "components/tasks/ProjectHeaderMenus.tsx :: 'contents'",
];

describe('display: contents in the style sheets and the modules', () => {
  const sheets = walk(WEB, ['.css']).sort();
  const modules = walk(WEB, ['.ts', '.tsx']).sort();
  const rules = sheets.flatMap((f) => contentsRules(named(f), fs.readFileSync(f, 'utf8')));
  const inline = modules.flatMap((f) => contentsInline(named(f), fs.readFileSync(f, 'utf8')));

  it('finds the sheets and the modules', () => {
    expect(sheets.length).toBeGreaterThan(0);
    expect(modules.length).toBeGreaterThan(0);
    expect(rules.length).toBeGreaterThan(0);
  });

  it('declares it only in the rules listed here', () => {
    expect(compare(rules, KNOWN_RULES).added, 'a new `display: contents` rule: see the note at the top of this file before listing it').toEqual([]);
  });

  it('sets it from a module only where listed here', () => {
    expect(compare(inline, KNOWN_INLINE).added, 'a module sets `display: contents` itself: see the note at the top of this file before listing it').toEqual([]);
  });

  it('lists nothing the sheets and the modules no longer hold', () => {
    const gone = [...compare(rules, KNOWN_RULES).gone, ...compare(inline, KNOWN_INLINE).gone];
    expect(gone, 'taken out of the app (or its selector, its query or its value changed): take it out of the list here too').toEqual([]);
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
