import { describe, expect, it } from 'vitest';
import { withoutMarkup } from '../../src/lib/mail-preview-text.js';
import { growth } from '../helpers/wall-clock-cures.js';

/**
 * The preview cleaner the server runs when it stores a mail's snippet and the mail list runs on what
 * an older version stored. The list's own cases (the outside-sender warning, a preview that repeats
 * the subject) are in tests/web/mail-format.test.ts.
 */
describe('withoutMarkup', () => {
  it('leaves a sentence as it is: braces, short addresses, comparisons, a masked number', () => {
    for (const words of [
      'The ferry leaves at nine. Bring the berth papers.',
      'Totals {draft: 3} for the marina.',
      'A {draft: 3} copy is attached for review.',
      'Table {rows: 3} is the one to check.',
      'Timetable at https://ferry.example/times today.',
      'a < b and b > c, so the tide table holds.',
      'Deploy when count<max is true and the queue drains by Friday.',
      'If x<y then z, and if depth<draft then wait for the tide.',
      'The card ending ****1234 was charged to account 55**9021.',
    ]) expect(withoutMarkup(words), words).toBe(words);
  });

  it('drops tags, a style sheet before the first word, picture addresses and drawn lines', () => {
    expect(withoutMarkup('Quarterly update <img title="7559" alt="7559" src="https://img.example/a.png"> for the dock'))
      .toBe('Quarterly update for the dock');
    expect(withoutMarkup('<p>Hello <b>Robin</b></p> <o:p class="x">the</o:p> ferry <BR/> leaves <td width=10>at nine')).toBe('Hello Robin the ferry leaves at nine');
    expect(withoutMarkup('See the chart <img alt="tide table" src="https://img.example/ti')).toBe('See the chart');
    expect(withoutMarkup('#outlook a {padding:0;}body{width:100% !important;} .ReadMsgBody{width:100%} The gate code changed.'))
      .toBe('The gate code changed.');
    expect(withoutMarkup('TD {padding:0} A:link {color:blue} P.note{margin:0} p{margin:0 padding:0 color:#333} Berth 12 is free.'))
      .toBe('Berth 12 is free.');
    expect(withoutMarkup('@media screen { td { padding: 0 } } @import url(sheet.css); Mooring fees are due.'))
      .toBe('Mooring fees are due.');
    expect(withoutMarkup('[cid:logo@01D] Hello [https://img.example/banner.png] there -------- <https://track.example/abc> friend'))
      .toBe('Hello there friend');
    // A line drawn against its words, as a meeting invite draws its headings.
    expect(withoutMarkup('Blocking some time for the review. ==============Dial-in details============== Join by phone ____now____ or ~~~~later'))
      .toBe('Blocking some time for the review. Dial-in details Join by phone now or later');
    expect(withoutMarkup('Notice *-*-*-*-* ends here, and ***** too')).toBe('Notice ends here, and too');
  });

  it('leaves nothing of a sheet the end of the text cut', () => {
    expect(withoutMarkup('body{margin:0} table td {border-collapse: coll')).toBe('');
    expect(withoutMarkup('p{margin:0 padding:0 color:#333 font-family:Arial line-height:1.4 width:100% height:auto display:block')).toBe('');
  });

  // The server compares the snippet it is about to store with the stored one: cleaning twice must
  // not change it, or every sync would rewrite the row.
  it('gives the same words when it runs on its own answer', () => {
    for (const words of [
      'Quarterly update <img src="https://img.example/a.png"> for the dock',
      '#outlook a {padding:0;} The gate code changed. ---- [ ] ( ) ==== done',
      '[cid:a] -- -- [image: Logo] ~~//~~ Hello <b>there</b> https://track.example/' + 'x'.repeat(60),
      'a {b:c} d {e:f} <p>g</p> [-----] (====) h',
      'x<y <b>z</b> ****1234 ---- a----b {c:d}',
    ]) {
      const once = withoutMarkup(words);
      expect(withoutMarkup(once), words).toBe(once);
    }
  });

  // A stranger writes this text and the server cleans it on its event loop. Every shape here is one a
  // pattern could match many ways: the work must grow with the text, never faster. Each shape is
  // cleaned once at 64 KB (the most the server hands the cleaner) and ten times at a tenth of that:
  // the same amount of text, so work in proportion costs about the same and a rescan ten times more.
  // The first rule block doubled its work with every two characters of the `td{a:a:` shape: 55
  // characters took 15 seconds (2026-12-09).
  it('does work in proportion to the text on hostile input', async () => {
    const shape = (piece: string, before = '', after = '') => (chars: number) => `${before}${piece.repeat(Math.ceil(chars / piece.length)).slice(0, chars)}${after}`;
    const hostile = [
      // A rule block with no end: declarations with and without `;`, spaces, a value, a nested brace.
      shape('a:', 'td{'), shape('a: ', 'td{'), shape('a:b ', 'td{'), shape('a :b; ', 'td{'), shape(';', 'td{'), shape('a:b;', 'td{', '{'),
      shape('margin:0 padding:0 color:#333 ', 'p{'), shape(' ', 'td{'), shape('a-b:c d;e:f g ', 'td, td{'),
      // Selectors with no block, and sheets that never close.
      shape('a '), shape('a,'), shape('.a'), shape('a>'), shape('td .a, '), shape('#a[b] '), shape(':a(b) '), shape('td '), shape('TD,'),
      shape('@media '), shape('@media x {'), shape('a{'), shape('a{b:'), shape('a{b:c;'), shape('{}'), shape('}'),
      shape('a{b:c} '), shape('a b c d {'), shape('a{b:c}', '', '{'), shape('td, ', '', '{x'), shape('td{a:b}', '', `td{${'a:'.repeat(40)}`),
      // Tags, comments and machine text that never end.
      shape('<a '), shape('<'), shape('</'), shape('<a b=c '), shape('<a b'), shape('<img '), shape('<!--'), shape('<!-- '), shape('--> '), shape('/*'), shape('/* a */ '),
      shape('<!-- ', '', 'td{a:b'), shape('/* a */', 'td{a:b '), shape('@import a; '), shape('@media a { } '),
      shape('[cid:'), shape('[https://'), shape('<https://'), shape('https://'), shape('-'), shape('-', 'a'), shape('-a'), shape('*', 'a'), shape('*-', 'a'), shape('=a'), shape('~/'),
      shape('[ '), shape('( '), shape(' '),
    ];
    let worst = 0;
    for (const input of hostile) {
      const times = await growth(input, withoutMarkup, 6_400, 2);
      worst = Math.max(worst, times);
      expect(times, JSON.stringify(input(24))).toBeLessThan(3);
    }
    // eslint-disable-next-line no-console
    console.info(`mail-preview-text: the worst hostile shape costs ${worst.toFixed(2)}x at ten times the length`);
  }, 120_000);
});
