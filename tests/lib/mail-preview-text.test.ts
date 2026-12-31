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
      'The paper boat puzzle shows ****0000 on the sail and 00**0000 on the hull.',
      'The lighthouse model puzzle has **** **** 0000 as its clue.',
      // A `<` before the name of a tag, with the words of the sentence after it.
      'Ships in <a week, and the dock opens Monday.',
      'It takes <a minute to sign in.',
      'Label <B means a lower shelf in the library.',
      'Depth <p at low tide, so wait > an hour.',
      // Words in angle brackets.
      'Reply <yes> or <no> by Friday.',
      'Vec<u8> and List<String> are the two types.',
      'Usage: moor <berth> <hours>',
      'Write to Robin <robin@example.com> today.',
      // A sentence that opens the way a rule without a tag name does.
      '.env {PORT: 3000} is what the app reads.',
      '[Draft] {status: ready} Please review the plan.',
      '#12 {state: open} needs an owner.',
    ]) expect(withoutMarkup(words), words).toBe(words);
  });

  it('drops tags, a style sheet before the first word, picture addresses and drawn lines', () => {
    expect(withoutMarkup('Quarterly update <img title="7559" alt="7559" src="https://img.example/a.png"> for the dock'))
      .toBe('Quarterly update for the dock');
    expect(withoutMarkup('<p>Hello <b>Robin</b></p> <o:p class="x">the</o:p> ferry <BR/> leaves <td width=10>at nine')).toBe('Hello Robin the ferry leaves at nine');
    expect(withoutMarkup('See the chart <img alt="tide table" src="https://img.example/ti')).toBe('See the chart');
    expect(withoutMarkup('#outlook a {padding:0;}body{width:100% !important;} .ReadMsgBody{width:100%} The seed list is ready.'))
      .toBe('The seed list is ready.');
    expect(withoutMarkup('TD {padding:0} A:link {color:blue} P.note{margin:0} p{margin:0 padding:0 color:#333} Berth 12 is free.'))
      .toBe('Berth 12 is free.');
    expect(withoutMarkup('@media screen { td { padding: 0 } } @import url(sheet.css); Mooring lines are ready.'))
      .toBe('Mooring lines are ready.');
    expect(withoutMarkup('[cid:logo@01D] Hello [https://img.example/banner.png] there -------- <https://track.example/abc> friend'))
      .toBe('Hello there friend');
    // A line drawn against its words, as a meeting invite draws its headings.
    expect(withoutMarkup('Blocking some time for the review. ==============Dial-in details============== Join by phone ____now____ or ~~~~later'))
      .toBe('Blocking some time for the review. Dial-in details Join by phone now or later');
    expect(withoutMarkup('Notice *-*-*-*-* ends here, and ***** too')).toBe('Notice ends here, and too');
    // A line of long dashes, written as escapes: the characters are test data.
    expect(withoutMarkup('Tide table \u2014\u2014\u2014\u2014\u2014\u2014 high at nine \u2500\u2500\u2500\u2500 low at three')).toBe('Tide table high at nine low at three');
    // The comments an office mail program wraps its sheet in.
    expect(withoutMarkup('<!--[if mso]><style>td{padding:0}</style><![endif]--> Hello Robin <!-- a note --> again <!DOCTYPE html>'))
      .toBe('Hello Robin again');
    // Bare attributes, and a value after them, closed or cut by the end.
    expect(withoutMarkup('Berth <td nowrap>12</td> is <input disabled/> free <svg/> now <img alt src="https://img.example/a')).toBe('Berth 12 is free now');
    // A rule with no tag name is a rule when it declares a property of a style sheet.
    expect(withoutMarkup('.ExternalClass{width:100%} #top , .note {-webkit-text-size-adjust:none} [lang] {mso-style-priority:99} Seeds are sorted.'))
      .toBe('Seeds are sorted.');
    // What one reading drops uncovers a sheet, and brackets that are now empty.
    expect(withoutMarkup('-------- p{margin:0} The seed list is ready.')).toBe('The seed list is ready.');
    expect(withoutMarkup('[cid:logo@01D] td{padding:0} Sign here ( [_____] ) thanks')).toBe('Sign here thanks');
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
      '#outlook a {padding:0;} The seed list is ready. ---- [ ] ( ) ==== done',
      '[cid:a] -- -- [image: Logo] ~~//~~ Hello <b>there</b> https://track.example/' + 'x'.repeat(60),
      'a {b:c} d {e:f} <p>g</p> [-----] (====) h',
      'x<y <b>z</b> ****0000 ---- a----b {c:d}',
      '-------- p{margin:0} The seed list is ready.',
      'Sign here ( [_____] ) thanks',
      '[cid:a] ==== <!-- x --> #top{color:red} ( ( [----] ) ) **** **** 0000 <a week',
      '<!--[if mso]><style>td{padding:0}</style><![endif]--> Hello <yes> .env {PORT: 3000}',
    ]) {
      const once = withoutMarkup(words);
      expect(withoutMarkup(once), words).toBe(once);
    }
  });

  // A stranger writes this text and the server cleans it on its event loop. Every shape here is one a
  // pattern could match many ways: the work must grow with the text, never faster. Each shape is
  // cleaned once at 64 KB (the most the server hands the cleaner) and ten times at a tenth of that:
  // the same amount of text, so work in proportion costs about the same and a rescan ten times more.
  // A rule block pattern that backtracks can double its work with every two characters of the
  // `td{a:a:` shape, so even a short text could block the event loop for seconds.
  it('does work in proportion to the text on hostile input', async () => {
    // Whole pieces at both lengths: the cleaner reads a text again while a reading changes it, and a
    // text cut in the middle of a piece can take one reading more than the same shape cut elsewhere.
    const shape = (piece: string, before = '', after = '') => (chars: number) => `${before}${piece.repeat(Math.floor(chars / piece.length))}${after}`;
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
      // Tags with bare attributes, declarations, rules with no tag name, masked groups, nested brackets.
      shape('<td a b c '), shape('<a b c d e '), shape('<td a '), shape('<!'), shape('<!['), shape('<!-- a '), shape('<a:b '), shape('<a/'),
      shape('.a{b:c} '), shape('.a{color:b} '), shape('.a,', '', '{color:b}'), shape('[a]{b:'), shape('#a{mso-b:'),
      shape('**** '), shape('**** ', '', '1234'), shape('* '), shape('\u2014'), shape('( [', '', '] )'), shape('(', '', ')'), shape('-------- p{a:b} '),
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
