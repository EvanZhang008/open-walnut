/**
 * What the reader's place in a session chat is, and how it is found again
 * (web/src/components/sessions/reader-place.ts readerPlaceIn, placeShift, pressable).
 *
 * The browser spec (tests/e2e/browser/chat-late-growth.spec.ts) holds the flows; these hold the
 * rules no browser run meets every time:
 *   - the place is the line of text at the middle of what the box shows, never the row that holds it;
 *   - a line drawn again is found by its row, tag, words and order, in its own row first (a streamed
 *     reply draws its lines again on every word: the whole chat is not searched for that);
 *   - a row is found again by its id, never by its index;
 *   - with none of its lines drawn any more, the first rows in view stand in;
 *   - after a press the control pressed is the place; plain text and a control stuck to an edge are not.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { placeShift, pressable, readerPlaceIn } from '../../web/src/components/sessions/reader-place';
import { chat, drawAgain, installPage, noBox, page, six, sixRows } from './reader-anchor-model';

beforeAll(installPage);
beforeEach(() => page.reset());

describe('the place', () => {
  it('is the line of text at the middle of the box, never the row that holds it', () => {
    const c = sixRows();
    const place = readerPlaceIn(c.box)!;
    expect(place.lines[0]!.el).toBe(c.lines[3]![1]);
    expect(place.lines.map((m) => m.el.tagName)).toEqual(['P', 'P', 'P', 'P']);
    expect(place.lines[0]!.top).toBe(400);
    // The first rows in view stand behind the lines: rows 2 (cut by the top edge) and 3.
    expect(place.rows.map((m) => m.el)).toEqual([c.rows[2], c.rows[3]]);
  });

  it('with the box\'s top covered (a thread\'s card over a third of it), the place is the line at the middle of what shows', () => {
    const c = sixRows();
    // 400 px of the 800 are covered: rows show from 400 to 800, and the middle of that is 600.
    c.cover(400);
    const place = readerPlaceIn(c.box)!;
    expect(place.lines[0]!.top).toBe(600);
    expect(place.lines[0]!.el).toBe(c.lines[2]![5]);
    // What lands between the middle of the box (400) and the line read (600) moves the line: it is put back.
    c.above[2] = 45;
    expect(placeShift(c.box, place)!.by).toBe(45);
    // What lies over its bottom (the composer) counts the same: rows show from 400 to 700, the middle is 550.
    c.above[2] = 0;
    c.box.setAttribute('data-pad-bottom', '100');
    expect(readerPlaceIn(c.box)!.lines[0]!.el).toBe(c.lines[2]![4]);
  });

  it('what lands inside the row read, above its line, moves the line: the row\'s own top says nothing', () => {
    const c = sixRows();
    const place = readerPlaceIn(c.box)!;
    const rowTop = c.rows[3]!.getBoundingClientRect().top;
    c.above[3] = 35;
    expect(c.rows[3]!.getBoundingClientRect().top).toBe(rowTop);
    expect(placeShift(c.box, place)!.by).toBe(35);
  });

  it('what lands under the line read, in view or not, moves nothing', () => {
    const c = sixRows();
    const place = readerPlaceIn(c.box)!;
    c.above[4] = 60;
    c.above[5] = 60;
    expect(placeShift(c.box, place)!.by).toBe(0);
  });

  it('a line drawn again as another element is found in its row by its words, the same one of several that say the same', () => {
    const c = chat([six(0), ['a', 'yes', 'b', 'c', 'yes', 'd'], six(2), six(3)], 600);
    // The middle (400) is on row 1's fifth line: the second "yes".
    const place = readerPlaceIn(c.box)!;
    expect(place.lines[0]!.el).toBe(c.lines[1]![4]);
    drawAgain(c, 1);
    drawAgain(c, 2);
    c.above[1] = 40;
    const searched = vi.spyOn(c.box, 'querySelectorAll');
    // The first "yes" stands 300 px higher: taken for the line read, the box would go up by that.
    const shift = placeShift(c.box, place)!;
    expect(shift.by).toBe(40);
    expect(shift.el).toBe(c.lines[1]![4]);
    // Its row stayed: the chat's other rows are not looked through.
    expect(searched).not.toHaveBeenCalled();
  });

  it('a row drawn again whole is found by its id, and the line in it', () => {
    const c = chat([six(0), six(1), six(2), six(3)], 600);
    const place = readerPlaceIn(c.box)!;
    expect(place.lines[0]!.el).toBe(c.lines[1]![4]);
    c.redrawRow(1);
    drawAgain(c, 1);
    c.above[0] = 20;
    const shift = placeShift(c.box, place)!;
    expect(shift.by).toBe(20);
    expect(shift.el).toBe(c.lines[1]![4]);
  });

  it('with none of its lines drawn any more, the first row in view stands in', () => {
    const c = chat([six(0), six(1), six(2), six(3)], 600);
    const place = readerPlaceIn(c.box)!;
    drawAgain(c, 1, ['other', 'words', 'now', 'in', 'this', 'row']);
    drawAgain(c, 2, ['and', 'in', 'this', 'one', 'as', 'well']);
    c.above[0] = 50;
    // Row 1 is the first in view: 50 px landed above it.
    const shift = placeShift(c.box, place)!;
    expect(shift.by).toBe(50);
    expect(shift.mark).toBe(place.rows[0]);
    // Drawn again as another element, it is found by its id.
    c.redrawRow(1);
    expect(placeShift(c.box, place)!.el).toBe(c.rows[1]);
  });

  it('a row is found again by its id, never by its index: an older page gives every row another index', () => {
    const c = chat([six(0), six(1), six(2), six(3)], 600);
    for (const [i, row] of c.rows.entries()) { row.removeAttribute('data-message-id'); row.setAttribute('data-msg-index', String(i)); }
    const place = readerPlaceIn(c.box)!;
    expect(place.rows).toEqual([]);
    drawAgain(c, 1);
    drawAgain(c, 2);
    c.above[0] = 50;
    expect(placeShift(c.box, place)).toBeNull();
  });

  it('a child that draws no box of its own is walked into, and never ends the search for the middle early', () => {
    const c = sixRows();
    // Row 3 stands in a wrapper with no box (a live row), and an empty one stands before it.
    const empty = noBox();
    const wrapper = noBox();
    c.box.insertBefore(empty, c.rows[3]!);
    c.box.insertBefore(wrapper, c.rows[3]!);
    wrapper.appendChild(c.rows[3]!);
    const place = readerPlaceIn(c.box)!;
    expect(place.lines[0]!.el).toBe(c.lines[3]![1]);
    expect(place.rows.map((m) => m.el)).toEqual([c.rows[2], c.rows[3]]);
    c.above[1] = 70;
    expect(placeShift(c.box, place)!.by).toBe(70);
  });

  it('after a press the control pressed is the place: what lands between it and the middle moves nothing', () => {
    const c = sixRows();
    // Row 2's fifth line stands at 100 in view; the middle line is in row 3.
    const pressed = c.lines[2]![4]!;
    const middle = readerPlaceIn(c.box)!;
    const place = readerPlaceIn(c.box, pressed)!;
    expect(place.lines.map((m) => m.el)).toEqual([pressed, c.rows[2]]);
    c.above[3] = 50;
    expect(placeShift(c.box, middle)!.by).toBe(50);
    expect(placeShift(c.box, place)!.by).toBe(0);
    c.above[1] = 30;
    expect(placeShift(c.box, place)!.by).toBe(30);
  });
});

describe('what a press acts on', () => {
  it('is a control, or the plain element that shows the pointer cursor; never plain text', () => {
    const c = sixRows();
    const line = c.lines[2]![4]!;
    expect(pressable(c.box, line)).toBeNull();
    line.setAttribute('role', 'button');
    expect(pressable(c.box, line)).toBe(line);
    // The words of a button: the button.
    const words = document.createElement('span');
    line.appendChild(words);
    expect(pressable(c.box, words)).toBe(line);
    // A row that takes presses as a whole (the cursor is inherited by what is in it).
    c.rows[4]!.setAttribute('data-pointer', '');
    expect(pressable(c.box, c.lines[4]![0]!)).toBe(c.rows[4]);
  });

  it('is never a control stuck to an edge: where it stands says nothing of where the rows are', () => {
    const c = sixRows();
    const header = c.lines[2]![4]!;
    header.setAttribute('role', 'button');
    header.setAttribute('data-position', 'sticky');
    expect(pressable(c.box, header)).toBeNull();
    // Nor a button in a header that is stuck.
    header.removeAttribute('role');
    const copy = document.createElement('button');
    header.appendChild(copy);
    expect(pressable(c.box, copy)).toBeNull();
  });
});
