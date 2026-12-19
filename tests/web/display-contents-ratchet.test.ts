/**
 * `display: contents` in the style sheets, one list: a rule added to it is looked at first.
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
 * class, an attribute, a media or container query that turns the rule on and off), and can a query
 * container stand under it? If both, make it a box in every state instead (give it the size its
 * children had as its parent's own), or add a browser spec that makes the change and counts the
 * boxes after it. A rule taken out is taken out of the list too, so the list stays what the sheets
 * hold.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const WEB = path.join(__dirname, '../../web/src');

/** Every `display: contents` declaration, as `<file> :: <selector>`, in the sheets' own order. */
function declared(): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.name.endsWith('.css')) files.push(f);
    }
  };
  walk(WEB);
  const out: string[] = [];
  for (const f of files.sort()) {
    // Comments blanked, so a rule in a comment never counts.
    const css = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/(^|;)\s*display\s*:\s*contents\b/.test(m[2]!)) continue;
      out.push(`${path.relative(WEB, f).split(path.sep).join('/')} :: ${m[1]!.replace(/\s+/g, ' ').trim()}`);
    }
  }
  return out;
}

/** The rules that declare `display: contents` today. */
const KNOWN: readonly string[] = [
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
  'styles/phone-fixes-r4.css :: .app-shell-navigation .mail-app .mail-reader-actions > .mail-task-slot, .app-shell-navigation .mail-app .mail-reader-actions .content-actions',
  'styles/plugin-updates.css :: .plugin-provenance-row',
  'styles/remote-hosts.css :: .rh-host-server-part',
  'styles/row-pills.css :: .home-navigation-scroll .todo-search-results .todo-item-content[data-search-meta] > .todo-item-title-row',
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
  'styles/thread-map.css :: .thread-map-list',
  'styles/thread-stay-field.css :: .thread-stay-live',
];

describe('display: contents in the style sheets', () => {
  const now = declared();

  it('finds the sheets', () => {
    expect(now.length).toBeGreaterThan(0);
  });

  it('declares it only in the rules listed here', () => {
    const added = now.filter((rule) => !KNOWN.includes(rule));
    expect(added, 'a new `display: contents`: see the note at the top of this file before listing it').toEqual([]);
  });

  it('lists no rule the sheets no longer hold', () => {
    const gone = KNOWN.filter((rule) => !now.includes(rule));
    expect(gone, 'taken out of the sheets (or its selector changed): take it out of the list here too').toEqual([]);
  });

  it('keeps the session panel\'s split and chat column boxes with no view open', () => {
    // The two wrappers the fault was found on: their rule with no state on it never declares `contents`.
    for (const wrapper of ['.session-panel-split', '.session-panel-chat-col']) {
      expect(now.filter((rule) => rule.endsWith(` :: ${wrapper}`)), `${wrapper} is a box in every state`).toEqual([]);
    }
  });
});
