/**
 * On a phone every shared control takes a finger (C19: 44 px each way, in hit testing), from ONE
 * rule at its definition, not screen by screen.
 *
 * 2026-11-27, the UI audit at 390 px on the user's data: 63 of 210 taps on the first screens were
 * 36 px or less (Org's keys and rows, the Agents and Commands cards' menu keys, Memory's rows, the
 * Time page's tabs, segments and keys, an Apps card's switch), while Home, Calendar, Routines and
 * Settings passed only because each had its own phone rules. The keys (buttons.css), tabs,
 * segments, disclosures, switches and chips (choice-controls.css) each have one phone rule now.
 *
 * This holds three things a browser walk (tests/e2e/browser/phone-finger-targets.spec.ts) cannot:
 * - each family's phone rule is there and reaches 44 px;
 * - the key's touch outset is its ::before, so a key that draws a ::before of its own (a badge, a
 *   detail line) would have that drawing moved and stretched: every ::before on a key is listed here;
 * - the switch's phone size lives at its definition only (Settings and Routines each had a copy);
 * - no screen's rule draws an icon key 44 px tall on its 24 or 28 px width (a capsule): its 44 px
 *   is the family's target.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scanCss, walk, type Decl } from './css-scan';
import { FAMILY, WEB_SRC, btnCompanions, keyFiles, lastCompoundClasses, pluginStyles } from './ui-standard-scan';
import { compoundsOf, specificity } from './ui-off-key-scan';
import { portalCalls, portalLayers } from './portal-scan';

const PHONE = /max-width:\s*768px/;
const read = (rel: string) => fs.readFileSync(path.join(WEB_SRC, rel), 'utf8');
const decls = (rel: string) => scanCss(rel, read(rel));
const phoneDecls = (rel: string) => decls(rel).filter((d) => d.atRules.some((a) => PHONE.test(a)));
/** The declaration of `prop` whose selector list has one matching `sel`. */
const find = (list: Decl[], sel: RegExp, prop: string) => list.find((d) => d.prop === prop && d.selectors.some((s) => sel.test(s)));
const px44 = (v: string | undefined) => !!v && /(^|\D)44px/.test(v);
/**
 * Classes written beside `btn`, template literals read whole: btnCompanions stops at the first quote
 * inside a template (`btn ${on ? 'btn-icon' : 'btn-sm'} org-settings-btn`), and a key's own ::before
 * written on such a class must still be found.
 */
function keyClasses(): Set<string> {
  const out = btnCompanions();
  for (const file of keyFiles(['.tsx', '.ts'])) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/className=\{`([^`]*)`\}/g)) {
      const words = m[1]!.match(/[A-Za-z][\w-]*/g) ?? [];
      if (words.includes('btn')) for (const w of words) out.add(w);
    }
  }
  // A component that writes `btn ...${className}`: every className a caller hands it names a key
  // (NoticeClose's region-error-close, 2026-11-27 review: static, its target spread over its notice).
  const keyComponents = new Set<string>();
  for (const file of keyFiles(['.tsx'])) {
    const text = fs.readFileSync(file, 'utf8');
    if (!/className=\{`btn [^`]*\$\{\s*className/.test(text)) continue;
    for (const m of text.matchAll(/export (?:default )?function ([A-Z]\w*)/g)) keyComponents.add(m[1]!);
  }
  for (const file of keyFiles(['.tsx'])) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/<([A-Z]\w*)\b[^>]*?\bclassName=(?:"([^"]*)"|\{['`]([^'`]*)['`]\})/g)) {
      if (!keyComponents.has(m[1]!)) continue;
      for (const w of (m[2] ?? m[3] ?? '').match(/[A-Za-z][\w-]*/g) ?? []) out.add(w);
    }
  }
  return out;
}

/** A selector without its `:has(...)` arguments: what the element contains does not make it a key. */
function withoutHas(sel: string): string {
  let out = '';
  for (let i = 0; i < sel.length; i++) {
    if (!sel.startsWith(':has(', i)) { out += sel[i]; continue; }
    let depth = 0;
    for (i += 4; i < sel.length; i++) {
      if (sel[i] === '(') depth++;
      else if (sel[i] === ')' && --depth === 0) break;
    }
  }
  return out;
}

describe('each shared control has its phone finger rule at its definition', () => {
  it('a key: 44 px wide for real (an icon key: its ::before), and a ::before 44 px tall', () => {
    const list = phoneDecls('styles/buttons.css');
    const before = /\.btn:not\(\.btn-link-inline[^)]*\)::before$/;
    expect(px44(find(list, /\.btn:not\(\.btn-link-inline, \.btn-icon\)$/, 'min-width')?.value), 'min-width 44px').toBe(true);
    // An icon key keeps its square; its target is 44 px wide instead.
    expect(find(list, /\.btn-icon:not\(\[data-detail\]\)::before$/, 'width')?.value).toBe('max(100%, 44px)');
    expect(find(list, before, 'height')?.value).toBe('max(100%, 44px)');
    expect(find(list, before, 'content')?.value).toBe("''");
    expect(find(list, before, 'position')?.value).toBe('absolute');
    expect(find(list, /:where\(\.btn:not\(\.btn-link-inline\)\)$/, 'position')?.value).toBe('relative');
  });

  it('a link key (.btn-link) takes a finger like every key: only .btn-link-inline, a link inside a sentence, is left out', () => {
    // 2026-12-01: the phone rule said `.btn:not(.btn-link)`, so every standalone link key (Forgot
    // master password?, 147x20 on the Passwords lock screen) kept its words' height. A phone rule of
    // the key family that leaves `.btn-link` out again fails here.
    const rules = phoneDecls('styles/buttons.css').flatMap((d) => d.selectors);
    const leftOut = rules.filter((s) => /:not\([^)]*\.btn-link(?![\w-])/.test(s));
    expect(leftOut, 'a phone key rule that leaves .btn-link out').toEqual([]);
    expect(rules.some((s) => /\.btn:not\(\.btn-link-inline, \[data-detail\]\)::before$/.test(s)), 'the touch outset reaches a link key').toBe(true);
  });

  it('a tab, a segment, a disclosure line, a switch and a chip', () => {
    const list = phoneDecls('styles/choice-controls.css');
    expect(px44(find(list, /\.wn-tabs:not\(\.wn-tabs-tiles\) > \.wn-tab$/, 'min-height')?.value)).toBe(true);
    expect(px44(find(list, /\.wn-seg-item$/, 'min-height')?.value)).toBe(true);
    expect(px44(find(list, /\.wn-seg-item$/, 'min-width')?.value)).toBe(true);
    // A small one keeps its drawing, as a key does: a 44 px target about each segment's middle, in
    // the room the strip's own padding keeps for it (a strip that scrolls clips what is past its
    // padding box), which the strip's margin takes back from the line.
    const small = /\.wn-seg\.wn-seg-sm$/;
    expect(find(list, /\.wn-seg\.wn-seg-sm > \.wn-seg-item$/, 'min-height')?.value, 'a small segment is not drawn taller').toBe('0');
    expect(find(list, /\.wn-seg\.wn-seg-sm > \.wn-seg-item::before$/, 'height')?.value).toBe('max(100%, 44px)');
    expect(find(list, /\.wn-seg\.wn-seg-sm > \.wn-seg-item::before$/, 'position')?.value).toBe('absolute');
    expect(px44(find(list, small, 'min-height')?.value), 'the strip holds the targets').toBe(true);
    expect(find(list, small, 'padding')?.value).toBe('8px');
    expect(find(list, small, 'margin')?.value, 'and takes no more room than its track').toBe('-8px');
    expect(find(list, small, 'background-clip')?.value, 'the track is drawn 28 px tall').toBe('content-box');
    expect(px44(find(list, /\.wn-disclosure:not\(\.wn-disclosure-inline, \.wn-disclosure-icon\)$/, 'min-height')?.value)).toBe(true);
    expect(find(list, /\.toggle-switch\.settings-switch:not\(\.wn-switch-sm\)$/, 'width')?.value).toBe('51px');
    expect(find(list, /\.toggle-switch\.settings-switch:not\(\.wn-switch-sm\)$/, 'height')?.value).toBe('31px');
    // 31 px tall and 7 px past each way: a 45 px target.
    expect(find(list, /\.toggle-switch\.settings-switch:not\(\[aria-hidden='true'\]\)::before$/, 'inset')?.value).toBe('-7px -2px');
    expect(find(list, /\.wn-switch-sm:not\(\[aria-hidden='true'\]\)::before$/, 'inset')?.value, 'a small switch: 16 + 28 = 44 tall, 28 + 16 = 44 wide').toBe('-14px -8px');
    expect(find(list, /\.wn-check::before$/, 'width')?.value, 'a box: a 44 px target round its 16 px').toBe('44px');
    expect(px44(find(list, /\.wn-check-row$/, 'min-height')?.value)).toBe(true);
    expect(px44(find(list, /\.wn-pick-row$/, 'min-height')?.value)).toBe(true);
    expect(find(list, /\.wn-chip::before$/, 'height')?.value).toBe('max(100%, 44px)');
    expect(px44(find(list, /\.wn-chip$/, 'min-width')?.value)).toBe(true);
    expect(px44(find(list, /summary:not\(\.markdown-body summary, \.markdown summary\)$/, 'min-height')?.value)).toBe(true);
  });

  // 2026-12-22: a chip, a box's keys and a field's words were sized for the app shell alone, so in a
  // phone layer portalled out of it (a dialog, a sheet, a letter's reader) a chip took a 24 px tap
  // and a reply box drew 44 px circles from edge to edge.
  it('a family rule for a phone names both phone scopes, the app shell and a phone layer', () => {
    // box-mic.css also holds two rules of the Tasks page's own toolbar, which no layer draws.
    const pageOwn = /\.todo-panel-toolbar\b/;
    const oneScope = ['styles/buttons.css', 'styles/input-box.css', 'styles/choice-controls.css', 'styles/box-mic.css', 'styles/overlay-family.css', 'styles/pick-and-nav.css']
      .flatMap((rel) => phoneDecls(rel))
      .flatMap((d) => d.selectors.filter((s) => !pageOwn.test(s) && /\.app-shell-navigation\b/.test(s) !== /\.is-phone-layer\b/.test(s)).map((s) => `${d.file}:${d.line} ${s}`));
    expect([...new Set(oneScope)], 'write :is(.app-shell-navigation, .is-phone-layer)').toEqual([]);
    // The check reads the rules it is about: the chip's target and a box's keys are in both scopes.
    const both = (list: Decl[], sel: RegExp, prop: string) => !!find(list, sel, prop)?.selectors.every((s) => /^:is\(\.app-shell-navigation,\s*\.is-phone-layer\)\s/.test(s));
    expect(both(phoneDecls('styles/choice-controls.css'), /\.wn-chip::before$/, 'height'), 'the chip target').toBe(true);
    expect(both(phoneDecls('styles/choice-controls.css'), /:has\(> \.wn-chip\)$/, 'row-gap'), 'a row of chips').toBe(true);
    expect(both(phoneDecls('styles/input-box.css'), /\.wn-input-send$/, 'background-clip'), 'a box key drawn 36 px').toBe(true);
    expect(both(phoneDecls('styles/input-box.css'), /\.wn-field > :is\(input, textarea\)$/, 'font-size'), 'a field: 16 px words').toBe(true);
  });

  it('a field: at least 44 px wide', () => {
    const list = phoneDecls('styles/input-box.css');
    expect(px44(list.find((d) => d.prop === 'min-width' && d.selectors.some((x) => /:where\(input:not/.test(x)))?.value)).toBe(true);
  });

  // 2026-12-18, the task detail's Due picker at 393 px: its pills were 28 px tall with 6 px between
  // rows, a day 45x26, a month step 24x24 (44 controls under a finger's size). The browser walk is
  // tests/e2e/browser/phone-date-picker.spec.ts.
  it('the date picker: a day is 44 px tall, its rows of keys stand 16 px apart, the hour row is 44 px', () => {
    const list = phoneDecls('styles/globals.css');
    // Each in both phone scopes (the app shell and a phone layer), never a rule of every window.
    const scoped = (d: Decl | undefined) => !!d && d.selectors.every((s) => /^:is\(\.app-shell-navigation,\s*\.is-phone-layer\)\s/.test(s));
    const day = find(list, /\.dp-month-day$/, 'height');
    expect(px44(day?.value) && scoped(day), 'a day: 44 px tall').toBe(true);
    const rows = find(list, /\.dp-pills(?![\w-])/, 'row-gap');
    expect(rows?.value === '16px' && scoped(rows), 'rows of pills: 16 px apart').toBe(true);
    const hour = find(list, /\.dp-time-row(?![\w-])/, 'min-height');
    expect(px44(hour?.value) && scoped(hour), 'the hour row: 44 px').toBe(true);
    // The picker's own layers are wide enough for seven 44 px days, and never wider than the window.
    expect(find(list, /\.dp-popover\b.*\.is-phone-layer$/, 'width')?.value).toBe('min(348px, calc(100vw - 16px))');
  });

  it('no other stylesheet sizes the switch for a phone again', () => {
    const copies = walk(WEB_SRC, ['.css'])
      .map((f) => path.relative(WEB_SRC, f))
      .filter((rel) => rel !== 'styles/choice-controls.css')
      .flatMap((rel) => phoneDecls(rel))
      .filter((d) => d.selectors.some((s) => /\.toggle-switch/.test(s)) && /^(width|height|inset)$/.test(d.prop))
      .map((d) => `${d.file}:${d.line} ${d.prop}`);
    expect(copies).toEqual([]);
  });
});

/**
 * Every ::before written on a key, by file and selector, with why it may stay. A key is an element
 * with `.btn` or a class the TSX writes beside `btn`. The phone rule's own outset is not listed; a
 * new one fails here: give it ::after, or add it with the reason the outset may cover it.
 */
const KEY_BEFORE: Record<string, string> = {
  // An option row of an ask card: its ::before is the row's detail line, and the phone rule leaves
  // it out (`:not([data-detail])`); the row is taller than 44 px with its two lines.
  'components/actions/ask-card.css :: .ask-card-answer .org-answer-options .btn[data-detail]::before': 'detail line',
  'components/actions/ask-card.css :: .org-decided-options .org-answer-options .btn[data-detail]::before': 'detail line',
  'components/actions/ask-card.css :: .ask-card-answer .org-answer-options .btn.btn-primary[data-detail]::before': 'detail line',
  // The same 44 px outset, written for the session surfaces before the family had one.
  'styles/phone-fixes.css :: .app-shell-navigation .session-history .msg-more-btn::before': 'the same outset',
  'styles/phone-session.css :: .phone-topbar .phone-bar-slot .task-action-btn::before': 'the same outset',
  'styles/phone-session.css :: .app-shell-navigation :is(.session-panel, .main-page-chat, .draft-session-panel) :is( .msg-copy-btn, .chat-plus-btn, .mic-btn, .mode-toggle-pill, .composer-model-pill, .composer-direct-control )::before': 'the same outset',
  // A link inside a wrapping line of small text (ThreadUndoLine.tsx): an outset of its own, the title's reaching up and Undo's down, so neither takes the other's press.
  'styles/thread-layers.css :: .org-thread-parent-line .btn-link.btn-link-inline::before': 'its own outset',
  'styles/thread-layers.css :: .org-thread-parent-line .btn-link.btn-link-inline[data-testid="org-thread-undo-change"]::before': 'its own outset',
};

describe('a key is a box its target can stand in', () => {
  // The target is an absolute ::before: on a static key it stands in the nearest positioned box
  // instead, 44 px tall and that box's width (2026-11-27: the phone bar's Menu key was static, and
  // its target spread over the whole bar and took the tap meant for the page's name).
  it('no stylesheet makes a key static', () => {
    const companions = keyClasses();
    const found: string[] = [];
    for (const file of walk(WEB_SRC, ['.css'])) {
      const rel = path.relative(WEB_SRC, file);
      for (const d of decls(rel)) {
        if (d.prop !== 'position' || !/^static\b/.test(d.value)) continue;
        for (const sel of d.selectors) {
          if (/::?(before|after)\s*$/.test(sel)) continue;
          const cls = lastCompoundClasses(withoutHas(sel));
          if (cls.some((c) => c === 'btn' || (companions.has(c) && !/^(is|has)-/.test(c)))) found.push(`${rel}:${d.line} ${sel.trim()}`);
        }
      }
    }
    expect(found, 'give the key position: relative (absolute and fixed keep their target too)').toEqual([]);
  });

  // A relative key honours the top/right another rule gave it for an absolute place (2026-11-27
  // review: the compact error's × went 8 px down and left, the phone bar's Menu key 12 px).
  it('a key made relative clears the offsets another rule placed it at', () => {
    const companions = keyClasses();
    const isKey = (c: string) => c !== 'btn' && companions.has(c) && !/^(is|has)-/.test(c);
    const placed = new Map<string, string>();
    const relative: { cls: string[]; where: string; resets: boolean }[] = [];
    const bySel = new Map<string, Decl[]>();
    for (const file of walk(WEB_SRC, ['.css'])) {
      const rel = path.relative(WEB_SRC, file);
      for (const d of decls(rel)) for (const sel of d.selectors) {
        if (/::?(before|after)/.test(sel)) continue;
        const k = `${rel} :: ${d.atRules.join(' ')} :: ${sel.trim()}`;
        bySel.set(k, [...(bySel.get(k) ?? []), d]);
      }
    }
    for (const [k, list] of bySel) {
      const cls = lastCompoundClasses(withoutHas(k.split(' :: ')[2]!)).filter(isKey);
      if (!cls.length) continue;
      const pos = list.find((d) => d.prop === 'position')?.value ?? '';
      const offsets = list.filter((d) => /^(top|right|bottom|left|inset)$/.test(d.prop));
      if (/^(absolute|fixed)/.test(pos) && offsets.some((d) => !/^(auto|0|0px)$/.test(d.value))) for (const c of cls) placed.set(c, k);
      if (/^relative/.test(pos)) relative.push({ cls, where: `${list[0]!.file}:${list[0]!.line} ${k.split(' :: ')[2]}`, resets: offsets.length > 0 });
    }
    const found = relative.filter((r) => !r.resets && r.cls.some((c) => placed.has(c))).map((r) => r.where);
    expect(found, 'add inset: auto beside its position: relative').toEqual([]);
  });
});

describe('a key draws no ::before of its own', () => {
  it('every ::before on a key is the phone outset or listed', () => {
    const companions = keyClasses();
    const found = new Set<string>();
    for (const file of walk(WEB_SRC, ['.css'])) {
      const rel = path.relative(WEB_SRC, file);
      for (const d of decls(rel)) {
        for (const sel of d.selectors) {
          if (!/::?before\s*$/.test(sel)) continue;
          const cls = lastCompoundClasses(withoutHas(sel.replace(/::?before\s*$/, '')));
          // A state class (is-on, has-x) is written on keys and on other things alike: it names no key.
          if (!cls.some((c) => c === 'btn' || (companions.has(c) && !/^(is|has)-/.test(c)))) continue;
          const key = `${rel} :: ${sel.replace(/\s+/g, ' ').trim()}`;
          if (rel === 'styles/buttons.css' && /\.btn(-icon)?:not\([^)]*\)::before$/.test(sel)) continue;
          found.add(key);
        }
      }
    }
    const unlisted = [...found].filter((k) => !(k in KEY_BEFORE));
    expect(unlisted, 'a ::before on a key the phone outset would move: give it ::after or list it').toEqual([]);
    const gone = Object.keys(KEY_BEFORE).filter((k) => !found.has(k));
    expect(gone, 'listed but no longer in the source: drop it from the list').toEqual([]);
  });
});

/**
 * An overlay portalled to the body (a popover, a dialog) is outside the app shell, so the phone rule
 * above (`.app-shell-navigation .btn`) misses its keys unless it joins the phone layer
 * (`is-phone-layer`, as OrgSettingsMenu and TaskDetailModal do). 2026-11-29 review: both Calendar
 * popovers' keys took a 28 px tap at 390 px wide. The overlays below were written before this check
 * and still miss it: the list only shrinks (a fixed one leaves it, a new one fails). The file viewer
 * hands its root as a variable, which this check could not read until 2026-12-22 (portalLayers).
 */
const PORTAL_WITHOUT_PHONE_LAYER = new Set([
  'components/common/FileViewer.tsx',
  'components/sessions/QuotePinSelectionBar.tsx',
]);

/**
 * The same for a layer whose keys that check cannot see, because a child component or its caller's
 * children draw them. 2026-12-18: the mail correction card's keys were its two steps', so it stood
 * off the phone layer unseen (choice rows 24 px, keys with no target). Every portalled layer that is
 * not a menu joins the phone layer. The ones below were written before this check and none was
 * measured on a phone yet: the list only shrinks. A menu (`wn-menu`) is left out here: its rows are
 * not family keys.
 */
const PORTAL_LAYER_NOT_MEASURED = new Set([
  'components/common/MicPopover.tsx',
  'components/layout/ScratchpadHost.tsx',
  'components/notes/CommandPalette.tsx',
  'components/notes/slash-commands/SlashCommandPortal.tsx',
  'components/notes/wiki-link/WikiLinkDisambiguation.tsx',
  'components/passwords/PasswordsUnlockSheet.tsx',
  'components/sessions/ProjectStartFlyout.tsx',
  'components/sessions/SessionBrowserChip.tsx',
  'components/sessions/SessionHeaderLabels.tsx',
  'components/sessions/SessionServersChip.tsx',
  'components/sessions/SessionTerminal.tsx',
  'components/settings/PluginProvenanceFlyout.tsx',
  'components/settings/PluginUpdateButton.tsx',
  'components/tasks/FilterChipMenu.tsx',
  'components/tasks/FilterMenu.tsx',
  'components/tasks/FilterOverflowMenu.tsx',
  'components/tasks/LinkHoverCard.tsx',
  'components/tasks/WaitingChip.tsx',
]);
const isLayerOffPhone = (call: string) => /\bwn-(overlay|scrim)\b/.test(call) && !/\bwn-menu\b/.test(call) && !/is-phone-layer/.test(call);

const FAMILY_KEY = /className=(?:"btn[\s"]|\{`btn[\s`$]|\{['"]btn[\s'"])/;
/** The date picker draws family keys of its own (its pills, the month's steps). */
const HOLDS_PICKER = /<DatePicker(Content)?\b/;
const missesPhoneLayer = (call: string) => /\bwn-(overlay|scrim)\b/.test(call) && (FAMILY_KEY.test(call) || HOLDS_PICKER.test(call)) && !/is-phone-layer/.test(call);

describe('an overlay portalled to the body joins the phone layer', () => {
  const missing = () => walk(WEB_SRC, ['.tsx']).map((f) => path.relative(WEB_SRC, f).split(path.sep).join('/')).sort()
    .filter((rel) => portalLayers(read(rel)).some(missesPhoneLayer));
  it('no new overlay with family keys stays off it, and the list follows every fix', () => {
    const now = missing();
    expect(now.filter((f) => !PORTAL_WITHOUT_PHONE_LAYER.has(f)), 'portalled with family keys: add is-phone-layer on a phone (usePhoneLayout)').toEqual([]);
    expect([...PORTAL_WITHOUT_PHONE_LAYER].filter((f) => !now.includes(f)), 'joined the phone layer: drop it from the list').toEqual([]);
    for (const f of ['components/calendar/CalendarItemPopover.tsx', 'components/calendar/QuickCreatePopover.tsx']) expect(now).not.toContain(f);
  });
  it('finds a portal that misses it and passes one that joins it', () => {
    const off = 'createPortal(<div className="x-pop wn-overlay"><button className="btn btn-sm">Save</button></div>, document.body)';
    const on = "createPortal(<div className={`x-pop wn-overlay${phone ? ' is-phone-layer' : ''}`}><button className=\"btn\">Save</button></div>, document.body)";
    expect(portalCalls(off).some(missesPhoneLayer)).toBe(true);
    expect(portalCalls(on).some(missesPhoneLayer)).toBe(false);
    // Keys a child draws are not in the call's text: the date picker is named.
    expect(portalCalls('createPortal(<div className="x-pop wn-overlay"><DatePicker inline date={day} /></div>, document.body)').some(missesPhoneLayer)).toBe(true);
  });
  it('no new portalled layer that is not a menu stays off it, whoever draws its keys', () => {
    const now = walk(WEB_SRC, ['.tsx']).map((f) => path.relative(WEB_SRC, f).split(path.sep).join('/')).sort()
      .filter((rel) => portalLayers(read(rel)).some(isLayerOffPhone))
      .filter((rel) => !PORTAL_WITHOUT_PHONE_LAYER.has(rel));
    expect(now.filter((f) => !PORTAL_LAYER_NOT_MEASURED.has(f)), 'a portalled layer: add is-phone-layer on a phone (usePhoneLayout) and measure it there').toEqual([]);
    expect([...PORTAL_LAYER_NOT_MEASURED].filter((f) => !now.includes(f)), 'joined the phone layer: drop it from the list').toEqual([]);
    expect(now).not.toContain('apps/mail/MailCorrectPopover.tsx');
    // The judge: a layer whose body is a component is found; a menu and a layer that joined are not.
    expect(portalCalls('createPortal(<div className="x-card wn-overlay"><Steps /></div>, document.body)').some(isLayerOffPhone)).toBe(true);
    expect(portalCalls('createPortal(<div className="x-menu wn-menu wn-overlay"><Rows /></div>, document.body)').some(isLayerOffPhone)).toBe(false);
    expect(portalCalls("createPortal(<div className={`x-card wn-overlay${phone ? ' is-phone-layer' : ''}`}><Steps /></div>, document.body)").some(isLayerOffPhone)).toBe(false);
  });
  // A flyout whose body is its caller's (`{children}`) shows no key in its own text either: the
  // layers that hold the date picker are named, each with the class of its portalled root.
  it('every layer that holds the date picker joins it', () => {
    const hosts: Record<string, RegExp> = {
      'components/common/DatePicker.tsx': /dp-popover/,
      'components/calendar/EventCreateForm.tsx': /cal-day-flyout/,
      'components/org/OrgThreadSnooze.tsx': /org-snooze-menu/,
      'components/org/OrgAlertSnooze.tsx': /org-snooze-menu/,
      'components/tasks/SnoozeChoices.tsx': /task-kebab-project-flyout/,
    };
    for (const [rel, root] of Object.entries(hosts)) {
      const calls = portalCalls(read(rel)).filter((c) => root.test(c));
      expect(calls.length, `${rel}: its portalled layer`).toBeGreaterThan(0);
      for (const c of calls) expect(/is-phone-layer/.test(c), `${rel}: add is-phone-layer on a phone`).toBe(true);
    }
  });
  // A card whose steps are components of their own shows no key in its portal's text either.
  it('the mail correction card joins it, and its rows and sentence links are 44 px on a phone', () => {
    const calls = portalCalls(read('apps/mail/MailCorrectPopover.tsx')).filter((c) => /mail-correct wn-overlay/.test(c));
    expect(calls.length, 'its portalled layer').toBeGreaterThan(0);
    for (const c of calls) expect(/is-phone-layer/.test(c), 'add is-phone-layer on a phone').toBe(true);
    const list = phoneDecls('apps/mail/mail-learn.css');
    const scoped = (d: Decl | undefined) => !!d && d.selectors.every((s) => /^:is\(\.app-shell-navigation,\s*\.is-phone-layer\)\s/.test(s));
    const row = find(list, /\.mail-correct-choice$/, 'min-height');
    expect(px44(row?.value) && scoped(row), 'a choice row: 44 px tall').toBe(true);
    // A sentence link is the family's (.btn-link-inline: 44 px on a phone, above): the card draws none of its own.
    const step = read('apps/mail/MailCorrectStepRule.tsx');
    for (const id of ['mail-correct-samples', 'mail-correct-keep-earlier', 'mail-correct-reload', 'mail-correct-try-again']) {
      const tag = step.match(new RegExp(`<button\\b[^>]*data-testid="${id}"`))?.[0] ?? '';
      expect(/className="btn btn-link btn-link-inline"/.test(tag), `${id}: the family's sentence link`).toBe(true);
    }
    for (const prop of ['min-height', 'min-width']) {
      const link = phoneDecls('styles/buttons.css').find((d) => d.prop === prop && d.selectors.some((s) => /^\.btn-link\.btn-link-inline$/.test(s)));
      expect(px44(link?.value), `a sentence link: ${prop} 44 px`).toBe(true);
    }
  });
});

/**
 * Phone rules that draw every key of a scope 44 px tall, each with why an icon key in its reach is
 * still a circle, or why it is not. Keep it short: the rule for a new scope is `:not(.btn-icon)`,
 * where the family's 44 px target reaches the scope (`.app-shell-navigation` or a phone layer, under
 * the phone layout's query); a scope it does not reach keeps its height and is named here.
 */
const TALL_KEY_SCOPES: Record<string, string> = {
  'styles/phone-fixes-r4.css :: .app-shell-navigation .mail-app .mail-reader-actions .mail-round-btn': 'on a phone a mail action shows its name under its icon: a column, 52 px tall, not an icon alone',
  'styles/remote-hosts.css :: .rh-join-command .btn': 'the one key of a join command is a word key (Copy)',
  'styles/phone-fixes-r4.css :: .app-shell-navigation .fv-html-toolbar > .btn': "the bar's own children are word keys; its icon keys stand in .fv-doc-bar-tools",
  'components/common/empty-state.css :: .empty-state-actions > button': "an empty state's next steps are word keys",
  'styles/human-inbox-items.css :: .hii-item button': "a letter item's keys are word keys (Mark read, Talk to CEO, New task)",
};

/** The two icon keys of the family: `.btn-icon` (28 px) and `.btn-icon.btn-sm` (24 px). */
type IconKind = 'icon28' | 'icon24';
const BOTH: IconKind[] = ['icon28', 'icon24'];
/**
 * What the family's rule for each weighs (buttons.css: `.btn-icon { width; min-width; min-height }`
 * and the same on `.btn-icon.btn-sm`). It sets no `height`, so a `height` always reaches the key.
 */
const FAMILY_WEIGHT: Record<IconKind, [number, number, number]> = { icon28: [0, 1, 0], icon24: [0, 2, 0] };

/**
 * Classes the TSX writes beside `btn-icon`, in any `...ClassName` prop, as a string or a template,
 * each with the icon keys it is on: a rule on one of them sizes an icon key. A template may add
 * `btn-sm` by a condition, so it counts as both. Not read: a class a ternary or a helper picks, and
 * one a caller hands to a component that adds `btn-icon` itself; the browser walk measures those.
 */
function iconKeyClasses(): Map<string, Set<IconKind>> {
  const out = new Map<string, Set<IconKind>>();
  for (const file of keyFiles(['.tsx'])) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/[A-Za-z]*[cC]lassName=(?:"([^"]*)"|\{'([^']*)'\}|\{`([^`]*)`\})/g)) {
      const words = (m[1] ?? m[2] ?? m[3] ?? '').match(/[A-Za-z][\w-]*/g) ?? [];
      if (!words.includes('btn-icon')) continue;
      const kinds: IconKind[] = m[3] !== undefined ? BOTH : [words.includes('btn-sm') ? 'icon24' : 'icon28'];
      for (const w of words) {
        if (FAMILY.has(w)) continue;
        const set = out.get(w) ?? out.set(w, new Set()).get(w)!;
        for (const k of kinds) set.add(k);
      }
    }
  }
  return out;
}

const pxOf = (v: string) => { const m = /^(\d+(?:\.\d+)?)px\b/.exec(v.replace(/\s*!important$/, '').trim()); return m ? Number(m[1]) : undefined; };
/** A phone query: the phone layout's own (768 px), a narrower one, or a touch pointer. */
const isPhoneQuery = (a: string) => /pointer:\s*coarse/.test(a) || [...a.matchAll(/max-width:\s*(\d+(?:\.\d+)?)px/g)].some((m) => Number(m[1]) <= 768);
/** Family classes an icon key never carries: a rule on one of them reaches no icon key. */
const NEVER_ICON = new Set(['btn-link', 'btn-block', 'btn-round']);

/**
 * Sheets linked after buttons.css (global-styles.ts): a rule of theirs as heavy as the family's
 * wins. Every other sheet comes before the family's, so its rule must weigh more.
 */
const AFTER_FAMILY = (() => {
  const names = [...read('styles/global-styles.ts').matchAll(/^import '\.\/([\w-]+\.css)';/gm)].map((m) => `styles/${m[1]}`);
  return new Set(names.slice(names.indexOf('styles/buttons.css') + 1));
})();
/**
 * A rule's `width`, `min-width` or `min-height` reaches an icon key only when it beats the family's
 * own for that key (2026-12-13: a host row's `.rh-row-more { width: 44px; height: 44px }` lost its
 * width to `.btn-icon`, kept its height, and drew 28x44).
 */
function beatsFamily(rel: string, sel: string, kind: IconKind): boolean {
  const w = specificity(sel);
  const f = FAMILY_WEIGHT[kind];
  const d = w[0] - f[0] || w[1] - f[1] || w[2] - f[2];
  return d > 0 || (d === 0 && AFTER_FAMILY.has(rel));
}

const NOT_ARG = /:not\(((?:[^()]|\([^()]*\))*)\)/g;
const LIST = /:(?:is|where)\(((?:[^()]|\([^()]*\))*)\)/;
/** Stands where a compound leaves the icon key out. */
const ICON_OUT = '!no-icon-key!';
const rawLast = (sel: string) => compoundsOf(withoutHas(sel)).at(-1) ?? '';
/** The items of a selector list, a comma inside brackets left alone. */
function splitTop(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let at = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { out.push(list.slice(at, i)); at = i + 1; }
  }
  out.push(list.slice(at));
  return out.map((x) => x.trim()).filter(Boolean);
}
/**
 * A compound as each alternative of its `:is()` / `:where()` lists. A `:not()` with `.btn-icon` as
 * a whole item becomes ICON_OUT (`:not(.btn-icon.btn-sm)` leaves out the small ones alone); any
 * other `:not()` is dropped.
 */
function alternatives(compound: string): string[] {
  const expand = (c: string): string[] => {
    const m = LIST.exec(c);
    if (!m) return [c];
    const rest = c.replace(m[0], '');
    return splitTop(m[1]!).flatMap((x) => expand(/^[A-Za-z*]/.test(rest) ? rest + x : x + rest));
  };
  return expand(compound.replace(NOT_ARG, (_m, args: string) => (splitTop(args).includes('.btn-icon') ? ICON_OUT : '')));
}
const classesIn = (compound: string) => [...compound.replace(/\[[^\]]*\]/g, '').matchAll(/\.([A-Za-z][\w-]*)/g)].map((m) => m[1]!);
const isAnyButton = (alt: string) => /^(?:button|\*)(?![\w-])/.test(alt) || /\[role=["']?button["']?\]/.test(alt);
/** `#id`, `[id=...]`, `[data-testid=...]`: one named element, not any key of a scope. */
const namesOne = (alt: string) => /#[\w-]+|\[(?:id|data-testid)[~|^$*]?=/.test(alt);
/** A selector up to its last compound, combinators kept: the scope it reaches into. */
const scopeOf = (sel: string) => { const s = withoutHas(sel).trim(); return s.slice(0, s.length - rawLast(sel).length).replace(/\s+/g, ' ').trim(); };
/** A rule of `outer` reaches what stands in `inner`: the same scope, or one around it (never through a child or sibling step). */
const scopeFits = (inner: string, outer: string) => outer === '' || inner === outer || (!/[>+~]$/.test(outer) && inner.startsWith(`${outer} `));

/** The icon keys one alternative of a rule's last compound can be, or none. */
function iconKindsOf(alt: string, iconClasses: Map<string, Set<IconKind>>): IconKind[] {
  if (alt.includes(ICON_OUT)) return [];
  const classes = classesIn(alt);
  if (classes.some((c) => NEVER_ICON.has(c))) return [];
  const own = classes.filter((c) => !FAMILY.has(c));
  const small = classes.includes('btn-sm');
  // A class of its own: the icon keys that carry it.
  if (own.length) return BOTH.filter((k) => own.some((c) => iconClasses.get(c)?.has(k)) && (!small || k === 'icon24'));
  // Any key of the scope: a family class, a button, a role, every element; never one named element.
  if (namesOne(alt) || !(classes.length > 0 || isAnyButton(alt))) return [];
  return small ? ['icon24'] : BOTH;
}

/**
 * Rules of one stylesheet, inside a phone query, that draw an icon key 40 px or taller and not as
 * wide. A rule reaches an icon key when its last compound names `.btn-icon`, a class an icon key
 * carries, or any key of a scope (a family class, `button`, `[role=button]`, `*`) without leaving
 * the icon key out. Its `height` always lands; its `min-height`, `width` and `min-width` only where
 * the rule beats the family's own (beatsFamily). The key is as wide when a width of that size
 * lands on it too: from the same rule, or from another rule of the sheet under the same query, in
 * the same scope or one around it, that reaches every key the tall rule does (no state, no
 * attribute, no class the tall rule does not name beyond `btn` and `btn-icon`) and does not leave
 * the icon key out.
 *
 * Not read: a size that is not in px (`rem`, a `var()`, `calc()`), `block-size`, a height that
 * comes from padding or a stretching parent, and a companion in another sheet (that one only costs
 * a finding to name). The browser walk (phone-finger-targets.spec.ts) measures what this cannot.
 */
export function tallKeyRules(rel: string, text: string, iconClasses: Map<string, Set<IconKind>>): string[] {
  const rules = new Map<string, Decl[]>();
  for (const d of scanCss(rel, text)) {
    if (!d.atRules.some(isPhoneQuery)) continue;
    const key = `${d.atRules.join('|')}§${d.selectors.join(',')}`;
    (rules.get(key) ?? rules.set(key, []).get(key)!).push(d);
  }
  const px = (list: Decl[], prop: string) => Math.max(0, ...list.map((d) => (d.prop === prop ? pxOf(d.value) ?? 0 : 0)));
  const widthOf = (list: Decl[]) => Math.max(px(list, 'width'), px(list, 'min-width'));
  // What the sheet's phone rules make wide, per query and scope.
  const wide: { media: string; scope: string; sel: string; classes: string[]; w: number }[] = [];
  for (const list of rules.values()) {
    const w = widthOf(list);
    if (!w) continue;
    const media = list[0]!.atRules.join('|');
    for (const sel of list[0]!.selectors) {
      for (const alt of alternatives(rawLast(sel))) {
        // A state or an attribute widens only some of the keys.
        if (alt.includes(ICON_OUT) || /[:[]/.test(alt)) continue;
        const classes = classesIn(alt);
        if (classes.length || isAnyButton(alt)) wide.push({ media, scope: scopeOf(sel), sel, classes, w });
      }
    }
  }
  const out: string[] = [];
  for (const list of rules.values()) {
    const height = px(list, 'height');
    const minHeight = px(list, 'min-height');
    if (Math.max(height, minHeight) < 40) continue;
    const media = list[0]!.atRules.join('|');
    for (const sel of list[0]!.selectors) {
      const raw = rawLast(sel);
      if (/::/.test(raw)) continue;
      const scope = scopeOf(sel);
      const stretches = alternatives(raw).some((alt) => iconKindsOf(alt, iconClasses).some((kind) => {
        const lands = beatsFamily(rel, sel, kind);
        const tall = Math.max(height, lands ? minHeight : 0);
        if (tall < 40) return false;
        if (lands && widthOf(list) >= tall) return false;
        const named = classesIn(alt);
        return !wide.some((x) => x.media === media && x.w >= tall && scopeFits(scope, x.scope) && beatsFamily(rel, x.sel, kind)
          && x.classes.every((c) => c === 'btn' || c === 'btn-icon' || named.includes(c)));
      }));
      if (stretches) out.push(`${rel} :: ${sel.replace(/\s+/g, ' ').trim()}`);
    }
  }
  return out;
}

describe('on a phone an icon key keeps its circle', () => {
  // 2026-12-13, a sweep of the Settings panes at 390 px: a host's More was 28x44, a mail rule's
  // move keys and the Advanced pane's row marks 24x44. One Settings rule drew every `.btn` of a pane
  // 44 px tall; an icon key is 24 or 28 px wide, so its on look and its press drew a capsule. Its
  // 44 px is the family's target (buttons.css), never a height.
  const phone = (body: string) => `@media (max-width: 768px), (pointer: coarse) and (max-height: 500px) { ${body} }`;
  const none = new Map<string, Set<IconKind>>();
  const more = new Map([['row-more', new Set(BOTH)]]);
  const more28 = new Map([['row-more', new Set<IconKind>(['icon28'])]]);
  const more24 = new Map([['row-more', new Set<IconKind>(['icon24'])]]);
  const found = (css: string, icons = none, rel = 'a.css') => tallKeyRules(rel, css, icons).length;

  it('finds a scope rule that stretches an icon key, and passes one that leaves it out', () => {
    expect(found(phone('.pane .btn { min-height: 44px; }'))).toBe(1);
    expect(found(phone('.pane button { min-height: 44px; }'))).toBe(1);
    expect(found(phone('.pane .btn-icon { height: 44px; }'))).toBe(1);
    expect(found(phone('.list .row-more { min-height: 44px; }'), more)).toBe(1);
    expect(found('@media (pointer: coarse) { .list button { min-height: 44px; } }')).toBe(1);
    // Left out, a word key of its own class, a rule outside a phone query, a height under a finger's.
    expect(found(phone('.pane .btn:not(.btn-icon) { min-height: 44px; }'))).toBe(0);
    expect(found(phone('.pane .btn:not(.btn-link, .btn-icon) { min-height: 44px; }'))).toBe(0);
    expect(found(phone('.pane .btn:where(:not(.btn-icon)) { min-height: 44px; }'))).toBe(0);
    expect(found(phone('.pane .btn.save-key { min-height: 44px; }'))).toBe(0);
    expect(found('.pane .btn { min-height: 44px; }')).toBe(0);
    expect(found(phone('.pane .btn { min-height: 28px; }'))).toBe(0);
  });

  it('reads the other ways a rule names any key of a scope', () => {
    // A list of keys, a family class other than `btn`, a role, every element.
    expect(found(phone('.pane :is(button, [role=button]) { min-height: 44px; }'))).toBe(1);
    expect(found(phone('.pane :is(.btn, .chip) { min-height: 44px; }'))).toBe(1);
    expect(found(phone('.bar .btn-ghost { min-height: 44px; }'))).toBe(1);
    expect(found(phone('.app .row .btn-sm { min-height: 44px; }'))).toBe(1);
    expect(found(phone('.pane [role="button"] { min-height: 44px; }'))).toBe(1);
    expect(found(phone('.app .pane > * { min-height: 44px; }'))).toBe(1);
    // An attribute every key has does not name one element; a test id or an id does.
    expect(found(phone('.pane .btn[aria-label] { min-height: 44px; }'))).toBe(1);
    expect(found(phone('.pane button[type="button"] { min-height: 44px; }'))).toBe(1);
    expect(found(phone(".card button[data-testid='card-status'] { min-height: 44px; }"))).toBe(0);
    expect(found(phone('.card #card-status { min-height: 44px; }'))).toBe(0);
    // Leaving out the small icon keys alone still stretches the 28 px ones; one item of a list
    // leaving the icon key out says nothing of the others.
    expect(found(phone('.pane .btn:not(.btn-icon.btn-sm) { min-height: 44px; }'))).toBe(1);
    expect(found(phone('.pane :is(.btn:not(.btn-icon), .row-more) { min-height: 44px; }'), more)).toBe(1);
    expect(found(phone('.pane :is(.btn:not(.btn-icon), .chip) { min-height: 44px; }'))).toBe(0);
    // A narrower phone query counts; a tablet's does not.
    expect(found('@media (max-width: 640px) { .pane .btn { min-height: 44px; } }')).toBe(1);
    expect(found('@media (max-width: 1024px) { .pane .btn { min-height: 44px; } }')).toBe(0);
    // A link key and a row key are never an icon key.
    expect(found(phone('.pane .btn-link { min-height: 44px; }'))).toBe(0);
    expect(found(phone('.pane .btn.btn-block { min-height: 44px; }'))).toBe(0);
  });

  it('counts a size only where it beats the family\'s own for that key', () => {
    // The family writes width, min-width and min-height on `.btn-icon` and on `.btn-icon.btn-sm`,
    // never a height, and its sheet follows a component's: a rule as heavy loses those three.
    // The host row's More: its width lost, its height landed.
    expect(found(phone('.row-more { width: 44px; height: 44px; }'), more28)).toBe(1);
    expect(found(phone('.list .row-more { width: 44px; height: 44px; }'), more28)).toBe(0);
    // The same rule on a small icon key ties with `.btn-icon.btn-sm`.
    expect(found(phone('.list .row-more { width: 44px; height: 44px; }'), more24)).toBe(1);
    expect(found(phone('.app .list .row-more { width: 44px; height: 44px; }'), more24)).toBe(0);
    // A min-height that loses stretches nothing.
    expect(found(phone('.row-more { min-height: 44px; }'), more28)).toBe(0);
    expect(found(phone('.list .row-more { min-width: 44px; min-height: 44px; }'), more24)).toBe(0);
    expect(found(phone('.row .btn-sm { min-height: 44px; }'))).toBe(0);
    expect(found(phone('.pane > * { min-height: 44px; }'))).toBe(0);
    // Any icon key of a scope: both sizes are read.
    expect(found(phone('.pane .btn-icon { width: 44px; height: 44px; }'))).toBe(1);
    expect(found(phone('.app .pane .btn-icon { width: 44px; height: 44px; }'))).toBe(0);
    // A sheet linked after the family's wins at the same weight.
    expect(AFTER_FAMILY.has('styles/page-head.css')).toBe(true);
    expect(AFTER_FAMILY.has('styles/buttons.css')).toBe(false);
    expect(found(phone('.pane .btn-icon { width: 44px; height: 44px; }'), none, 'styles/page-head.css')).toBe(0);
  });

  it('counts a width from another rule only for the same keys under the same query', () => {
    expect(found(phone('.app .list .row-more, .app .list .row-add { min-height: 44px; } .app .list .row-more { min-width: 44px; }'), more)).toBe(0);
    expect(found(phone('.app .pane .btn { min-height: 44px; } .app .pane .btn-icon { width: 44px; }'))).toBe(0);
    expect(found(phone('.app .pane :is(button, a.btn) { min-height: 44px; } .app .pane .btn-icon { width: 44px; }'))).toBe(0);
    // A scope around it makes its keys as wide.
    expect(found(phone('.card :is(button, a[href]) { min-height: 44px; min-width: 44px; } .card .foot .btn { min-height: 44px; }'))).toBe(0);
    // Too light to land on the small icon key, a width that leaves the icon key out, one for some
    // of the keys only.
    expect(found(phone('.app .pane .btn { min-height: 44px; } .app .pane :where(.btn-icon) { width: 44px; }'))).toBe(1);
    expect(found(phone('.app .pane .btn { min-height: 44px; } .app .pane .btn:not(.btn-icon) { min-width: 44px; }'))).toBe(1);
    expect(found(phone('.app .pane .btn { min-height: 44px; } .app .pane .btn.btn-primary { min-width: 44px; }'))).toBe(1);
    expect(found(phone('.app .pane .btn { min-height: 44px; } .app .pane .btn-icon:hover { min-width: 44px; }'))).toBe(1);
    expect(found(phone('.app .list .row-more { min-height: 44px; } .app .list .row-more.is-open { min-width: 44px; }'), more)).toBe(1);
    // Another scope, a child step the tall rule does not take, another query, a smaller width.
    expect(found(phone('.app .pane .btn { min-height: 44px; } .app .other .btn-icon { width: 44px; }'))).toBe(1);
    expect(found(phone('.app .a .row-more { min-height: 44px; } .app .b .row-more { min-width: 44px; }'), more)).toBe(1);
    expect(found(phone('.app .pane .btn { min-height: 44px; } .app .pane > .btn-icon { width: 44px; }'))).toBe(1);
    expect(found(phone('.app .pane > .row .btn { min-height: 44px; } .app .pane > .btn-icon { width: 44px; }'))).toBe(1);
    expect(found(`${phone('.app .pane .btn { min-height: 44px; }')} @media (pointer: coarse) { .app .pane .btn-icon { width: 44px; } }`)).toBe(1);
    expect(found(phone('.app .list .row-more { min-height: 52px; min-width: 44px; }'), more)).toBe(1);
  });

  it('no screen rule draws an icon key taller than it is wide', () => {
    const iconClasses = iconKeyClasses();
    // The scan reads the tree: the app has icon keys with a class of their own, a prop's included.
    expect([...(iconClasses.get('rh-row-more') ?? [])]).toEqual(['icon28']);
    expect(iconClasses.size).toBeGreaterThan(100);
    const sheets: [string, string][] = [
      ...walk(WEB_SRC, ['.css']).map((f): [string, string] => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')]),
      ...pluginStyles(),
    ];
    const all = sheets.filter(([rel]) => rel !== 'styles/buttons.css').flatMap(([rel, text]) => tallKeyRules(rel, text, iconClasses));
    expect(all.filter((f) => !TALL_KEY_SCOPES[f]), 'leave the icon key out (`:where(:not(.btn-icon))` keeps the rule\'s weight): it keeps its circle and takes the 44 px target of buttons.css').toEqual([]);
    expect(Object.keys(TALL_KEY_SCOPES).filter((k) => !all.includes(k)), 'a kept scope that is gone leaves the list').toEqual([]);
  });
});
