/**
 * A layer portalled to the body with a root of its own class is a phone layer on a phone too.
 *
 * The app shell's phone rules reach `.app-shell-navigation` and `.is-phone-layer` only, so a layer
 * portalled out of the shell has to join the phone layer itself. phone-finger-targets.test.ts holds
 * that for the overlay family's roots (`wn-overlay`, `wn-scrim`). 2026-12-22, the UI audit at
 * 393 px: the Home board's sheet is portalled with a class of its own (`home-board-sheet`), so
 * nothing asked it: its close key and its search's clear key took a 28 px tap, and its cards' keys
 * 17 to 20 px. The Org chart's sheet and a letter's reader stood off the layer the same way (one
 * portalled through a variable, one on the not measured list).
 *
 * Every root portalled to the body is one of: an overlay family root (the other guard's), a phone
 * layer, or named below with what it is. The list only shrinks: a new one joins the phone layer
 * (`usePhoneLayout`) and is measured there.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scanCss, walk } from './css-scan';
import { WEB_SRC } from './ui-standard-scan';
import { portalLayers, toBody } from './portal-scan';

const NOT_A_LAYER_OR_NOT_MEASURED: Record<string, string> = {
  // Nothing in it a finger presses.
  'hooks/useFullscreen.tsx': 'the backdrop behind a full-screen box',
  'components/common/FileContentView.tsx': 'the backdrop behind a full-screen file',
  'components/sessions/ThreadStackFrame.tsx': 'a hover tip',
  'components/tasks/PhonePullToRefresh.tsx': 'the mark of a pull to refresh',
  'components/tasks/TodoPanel.tsx': 'the drop zone of an unpin drag',
  'components/calendar/CalendarGridGhosts.tsx': 'the ghost of a calendar drag',
  // Drawn on a phone only, with phone rules of its own.
  'components/sessions/PromptCards.tsx': 'the plan layer of a phone',
  'components/common/PhoneConfirmSheet.tsx': 'the confirm sheet of a phone',
  'components/tasks/PhonePhaseSheet.tsx': 'the phase sheet of a phone',
  // Drawn on no phone.
  'components/common/DialogResizeEdges.tsx': 'the drag edges of a dialog (it draws nothing on a phone)',
  // Measured at 393 px (2026-12-22): nothing under 44 px.
  'components/common/UnpairedNotice.tsx': 'the sign-in page of an unpaired browser',
  'components/common/Lightbox.tsx': 'a picture and its close key',
  // Its controls take a finger by phone rules written for it alone, not by the phone layer.
  'components/common/NotificationPanel.tsx': 'the notification panel and its backdrop (styles/phone-pages.css)',
  // Written before this check, not measured on a phone yet.
  'components/sessions/SheetWidthEdges.tsx': 'the drag edges of a session sheet (each a separator that takes the focus)',
  'components/quickbar/QuickBarHost.tsx': 'the quick bar',
  'components/common/PageFind.tsx': 'the find bar',
  'components/common/SelectionAskPill.tsx': 'the pill over a selection',
  'components/layout/RailItemPill.tsx': 'the pill of a rail item',
  'components/notes/NoteZoom.tsx': 'a note picture zoomed',
  'components/content/ContentActionsHost.tsx': 'the composer of a content action',
  'apps/mail/MailAttachmentViewer.tsx': 'the attachment viewer',
};

const read = (rel: string) => fs.readFileSync(path.join(WEB_SRC, rel), 'utf8');
/**
 * A root with a class of its own: no overlay family layer in it (`wn-overlay`, `wn-scrim`; a menu's
 * `wn-menu` alone does not count, a sheet may hold a list of that look), and no phone layer.
 */
const offBoth = (layer: string) => toBody(layer) && !/\bwn-(overlay|scrim)\b/.test(layer) && !/is-phone-layer/.test(layer);

describe('a root portalled to the body with a class of its own', () => {
  const found = () => walk(WEB_SRC, ['.tsx']).map((f) => path.relative(WEB_SRC, f).split(path.sep).join('/')).sort()
    .filter((rel) => portalLayers(read(rel)).some(offBoth));

  it('joins the phone layer or is named, and the list follows every fix', () => {
    const now = found();
    expect(now.filter((f) => !(f in NOT_A_LAYER_OR_NOT_MEASURED)), 'a new root portalled to the body: add is-phone-layer on a phone (usePhoneLayout) and measure it there').toEqual([]);
    expect(Object.keys(NOT_A_LAYER_OR_NOT_MEASURED).filter((f) => !now.includes(f)), 'no longer found: drop it from the list').toEqual([]);
  });

  it('the Home board, the Org chart and a letter in its reader are phone layers', () => {
    const roots: Record<string, RegExp> = {
      'components/tasks/HomeBoardSheet.tsx': /className=\{`home-board-sheet[^`]*\$\{phone \? ' is-phone-layer' : ''\}`\}/,
      'components/org/OrgChartSheet.tsx': /className=\{`org-sheet-layer wn-scrim\$\{phone \? ' is-phone-layer' : ''\}`\}/,
      'components/inbox/LetterReader.tsx': /className=\{`hib-reader-overlay wn-scrim\$\{phone \? ' is-phone-layer' : ''\}`\}/,
    };
    for (const [rel, root] of Object.entries(roots)) {
      expect(portalLayers(read(rel)).filter((l) => toBody(l) && root.test(l)).length, `${rel}: its root, portalled to the body, with is-phone-layer on a phone`).toBeGreaterThan(0);
      expect(/const phone = usePhoneLayout\(\)/.test(read(rel)), `${rel}: usePhoneLayout`).toBe(true);
    }
  });

  it('the judge reads a root through a variable, and leaves a slot alone', () => {
    const viaVariable = 'const sheet = (\n  <div className="x-sheet"><Rows /></div>\n);\nreturn createPortal(sheet, document.body);';
    expect(portalLayers(viaVariable).some(offBoth)).toBe(true);
    expect(portalLayers(viaVariable.replace('"x-sheet"', "{`x-sheet${phone ? ' is-phone-layer' : ''}`}")).some(offBoth)).toBe(false);
    // A declaration with a type is read like one without.
    expect(portalLayers('const sheet: ReactNode = (\n  <div className="x-sheet wn-scrim" />\n);\nreturn createPortal(sheet, document.body);')[0]).toContain('x-sheet wn-scrim');
    // The nearest declaration above the call, when the name is declared twice.
    const twice = 'const panel = (<div className="x-pop wn-overlay" />);\nfunction B() {\n  const panel = (\n    <div className="x-sheet" />\n  );\n  return createPortal(panel, document.body);\n}';
    expect(portalLayers(twice).some(offBoth)).toBe(true);
    expect(portalLayers('createPortal(<div className="x-sheet"><Rows /></div>, document.body)').some(offBoth)).toBe(true);
    expect(portalLayers('createPortal(<div className="x-pop wn-overlay"><Rows /></div>, document.body)').some(offBoth)).toBe(false);
    // A menu inside a root of its own class does not make the root a menu.
    expect(portalLayers('createPortal(<div className="x-sheet"><ul className="x-rows wn-menu" /></div>, document.body)').some(offBoth)).toBe(true);
    expect(portalLayers('createPortal(<Chip compact />, kebabSlot)').some(offBoth)).toBe(false);
    expect(portalLayers('createPortal(<div className="x-sheet" onClick={() => move(a, document.body)} />, slot)').some(offBoth)).toBe(false);
    expect(portalLayers('createPortal(<div className="x-sheet" />, document.body, key)').some(offBoth)).toBe(true);
    expect(portalLayers('createPortal(<div className="x-sheet">One, two</div>, document.body, keyOf(a, b))').some(offBoth)).toBe(true);
    expect(portalLayers('createPortal(\n  <div className="x-sheet" />,\n  document.body,\n)').some(offBoth)).toBe(true);
  });
});

/**
 * A search field in a phone layer keeps its words' room. The field (`wn-field`) stands its mic
 * beside the words; a box with the mic laid over it (`mic-field-inline`) pads its words clear of
 * the mic instead. 2026-12-22: a rule written for a task's detail,
 * `.is-phone-layer .mic-field-inline > input { padding-right: 52px }`, reached the Home board's
 * search once the board was a phone layer, and "Search tasks" read "Searc" in a 190 px field.
 */
describe('a phone rule that pads a box for a mic laid over it', () => {
  const pads = () => walk(WEB_SRC, ['.css']).flatMap((file) => {
    const rel = path.relative(WEB_SRC, file).split(path.sep).join('/');
    return scanCss(rel, fs.readFileSync(file, 'utf8'))
      .filter((d) => /^padding(-right|-inline-end|-inline)?$/.test(d.prop))
      .flatMap((d) => d.selectors.filter((s) => /\.(is-phone-layer|app-shell-navigation)\b/.test(s) && /\.mic-field-inline[^,]*>\s*(:is\(|:where\()?\s*(input|textarea)/.test(s)).map((s) => `${rel}: ${s}`));
  });
  it('leaves the search field out', () => {
    const all = pads();
    expect(all.length, 'the task detail\'s rule is still read').toBeGreaterThan(0);
    expect(all.filter((s) => !/:not\(\.wn-field\)/.test(s)), 'add :where(:not(.wn-field)): the field stands its mic beside the words').toEqual([]);
  });
});
