/**
 * Where each printable ASCII character sits on a US keyboard: its `code`, its Windows virtual key
 * code. One table for the debugger's real keys (cdp.ts) and the
 * page's own key events (page-agent.ts).
 *
 * A character's own char code is NOT its key code: "'" is 39 and "." is 46, the codes of ArrowRight
 * and Delete. 2026-12-17: `type` sent those, Chrome ran the arrow and the delete as editing commands
 * and dropped the characters, so a posted comment lost every apostrophe and full stop.
 */
export interface KeyPlace { code: string; keyCode: number }

const PUNCT: Record<string, [code: string, keyCode: number, shifted: string]> = {
  '`': ['Backquote', 192, '~'], '-': ['Minus', 189, '_'], '=': ['Equal', 187, '+'],
  '[': ['BracketLeft', 219, '{'], ']': ['BracketRight', 221, '}'], '\\': ['Backslash', 220, '|'],
  ';': ['Semicolon', 186, ':'], "'": ['Quote', 222, '"'], ',': ['Comma', 188, '<'],
  '.': ['Period', 190, '>'], '/': ['Slash', 191, '?'],
}
const SHIFTED_DIGITS = ')!@#$%^&*('

// What Shift makes of a key's own character ("1" is "!", "a" is "A").
const SHIFTED: Record<string, string> = {}

const LAYOUT: Record<string, KeyPlace> = (() => {
  const t: Record<string, KeyPlace> = { ' ': { code: 'Space', keyCode: 32 } }
  for (let i = 0; i < 26; i++) {
    const up = String.fromCharCode(65 + i)
    t[up.toLowerCase()] = { code: `Key${up}`, keyCode: 65 + i }
    t[up] = { code: `Key${up}`, keyCode: 65 + i }
    SHIFTED[up.toLowerCase()] = up
  }
  for (let d = 0; d < 10; d++) {
    t[String(d)] = { code: `Digit${d}`, keyCode: 48 + d }
    t[SHIFTED_DIGITS[d]] = { code: `Digit${d}`, keyCode: 48 + d }
    SHIFTED[String(d)] = SHIFTED_DIGITS[d]
  }
  for (const [ch, [code, keyCode, shifted]] of Object.entries(PUNCT)) {
    t[ch] = { code, keyCode }
    t[shifted] = { code, keyCode }
    SHIFTED[ch] = shifted
  }
  return t
})()

/** The key a character is typed with, or undefined for one a US keyboard has no key for (an accented letter, CJK, an emoji). */
export function keyPlace(ch: string): KeyPlace | undefined {
  return Object.prototype.hasOwnProperty.call(LAYOUT, ch) ? LAYOUT[ch] : undefined
}

/** The character Shift with this key types, or undefined when Shift changes nothing (it is shifted already, or has no key). */
export function shiftedOf(ch: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(SHIFTED, ch) ? SHIFTED[ch] : undefined
}
