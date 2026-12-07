/**
 * Credentials kept out of every text Walnut derives from a message (2026-12-06: a message to Main
 * opened with a one-time code, and the thread's stand-in title, its first line, carried the code
 * into the handoff receipt). A title, a preview, a notification body or a summary travels further
 * than the message it came from: cards, receipts, letters, pushes, the phone's lock screen, task
 * sync. So every writer of such text passes it through here first; the message itself is never
 * changed.
 *
 *   a bare value line   a line that is nothing but a code or a password-shaped token (`482913`,
 *                       `4829 13`, `G-482913`, `Xy8#kP2!q`, `sk-...`, a hardware key's 44-letter
 *                       one-time password, an unbroken run of 24 letters and digits) is dropped
 *                       from a title or a preview, so the next line names it
 *   a named value       a value after a word that names a credential (`code: 482913`,
 *                       `password is hunter2`, `token=...`, the Chinese words for a verification
 *                       code or a password) is replaced with the mask; the words around it stay
 *   a known key shape   an API key, a JWT, a private-key block or a long random token anywhere in
 *                       a line is masked by its shape alone
 *
 * Prose keeps its words: an ordinary sentence, a year, a version, a task id, a commit hash or a
 * path is left as it is (tests/core/credential-text.test.ts holds both directions). Guarded by
 * tests/core/credential-text-writers-ratchet.test.ts: every writer of a derived title or preview
 * goes through here.
 */

export const CREDENTIAL_MASK = '•••'

/** What a title of nothing but a credential reads where no letter language is at hand. */
export const CREDENTIAL_STAND_IN = 'A code or password (hidden)'

/**
 * Words that name a credential. A latin word stands alone (`bypass` is not `pass`); a Chinese word
 * may sit inside a longer one (the word for "SMS verification code" holds the one for
 * "verification code"), written as `\u` escapes: verification code, check code, confirmation code,
 * dynamic code, one-time password, security code, authorization code, activation code, passphrase,
 * password, secret key.
 */
const SECRET_WORDS_LATIN = [
  'verification\\s+code', 'security\\s+code', 'confirmation\\s+code', 'log-?in\\s+code', 'sign-?in\\s+code',
  'access\\s+code', 'auth(?:entication|orization)?\\s+code', 'one[-\\s]time\\s+(?:pass)?code', 'one[-\\s]time\\s+password',
  'one[-\\s]time\\s+pin', 'backup\\s+codes?', 'recovery\\s+codes?', 'pairing\\s+code', 'otp', 'totp', '2fa(?:\\s+code)?',
  'mfa(?:\\s+code)?', 'passcode', 'passphrase', 'password', 'passwd', 'pwd', 'api[-_\\s]?key', 'secret(?:\\s+key)?',
  'access\\s+key', 'private\\s+key', 'client\\s+secret',
]
const SECRET_WORDS_CJK = [
  '\\u9a8c\\u8bc1\\u7801', '\\u6821\\u9a8c\\u7801', '\\u786e\\u8ba4\\u7801', '\\u52a8\\u6001\\u7801', '\\u52a8\\u6001\\u5bc6\\u7801',
  '\\u4e00\\u6b21\\u6027\\u5bc6\\u7801', '\\u5b89\\u5168\\u7801', '\\u6388\\u6743\\u7801', '\\u6fc0\\u6d3b\\u7801', '\\u53e3\\u4ee4',
  '\\u5bc6\\u7801', '\\u5bc6\\u94a5',
]
/** Words too common in prose to mask any value after them: only a code-shaped one (`code 482913`, `pin 4821`), or a long token after `token`. */
const CODE_WORDS = ['code', 'pin', 'pin\\s+code']
/** `pass` and `pw` name a password only with a colon or an equals sign after them (`pw: x`), never in prose (`pass 2 args`). */
const SHORT_WORDS = ['pass', 'pw']

const LATIN = (words: string[]): string => `(?<![A-Za-z0-9_])(?:${words.join('|')})(?![A-Za-z])`

/** Glue between the naming word and its value: `is`, `:`, `=`, the Chinese "is", "as" and colon, a dash. */
const GLUE = '(?:\\s*(?:is|was|:|=|\\uff1a|\\u662f|\\u4e3a|\\u70ba|-|\\u2014)\\s*|\\s+)'
const HARD_GLUE = '(?:\\s*(?::|=|\\uff1a)\\s*)'

/** A run with no whitespace and no sentence punctuation. */
const RUN = '[^\\s,;\\uff0c\\uff1b\\u3002]+'

/** A line that names a secret: every value-shaped ASCII run in it is masked, wherever it stands (`the wifi password for the office is X`). */
const STRONG_LINE_RE = new RegExp(`${LATIN(SECRET_WORDS_LATIN)}|${SECRET_WORDS_CJK.join('|')}`, 'iu')
/** A word that names a secret, then its colon, equals sign or "is", then the value. */
const STRONG_GLUED_RE = new RegExp(`((?:${LATIN(SECRET_WORDS_LATIN)}|${SECRET_WORDS_CJK.join('|')})(?:\\s*\\([^)\\n]{0,40}\\))?\\s*(?::|=|\\uff1a|\\u662f|\\u4e3a|\\bis\\b|\\bwas\\b)\\s*)([\\x21-\\x7e]+)`, 'giu')
/** A run of printable ASCII: the unit a value is judged in (Chinese words around a code are left out of it). */
const ASCII_RUN_RE = /[\x21-\x7e]+/g
const SHORT_RE = new RegExp(`(${LATIN(SHORT_WORDS)}${HARD_GLUE})(${RUN})`, 'giu')
/** `error code 10054`, `exit code 12345`, `status code 4040`: a code a program returns, no secret. */
const NOT_SECRET_CODE = '(?<!(?:error|exit|status|return|response|http|reason|zip|postal|country|area)\\s+)'
const CODE_RE = new RegExp(`((?:${NOT_SECRET_CODE}${LATIN(CODE_WORDS)}|\\u7801)${GLUE})(${RUN})`, 'giu')
const TOKEN_RE = new RegExp(`((?:${LATIN(['token', 'access\\s+token', 'auth\\s+token', 'refresh\\s+token'])}|\\u4ee4\\u724c)${GLUE})(${RUN})`, 'giu')

/** A code: 4 to 12 digits with an optional short letter prefix (`G-482913`), or 6 to 10 capitals and digits mixed (`A7K9Q2`). */
const CODE_SHAPE_RE = /^(?:[A-Za-z]{1,3}-)?\d{4,12}$|^(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,10}$/

/** "482913 is your verification code", "G-482913 is your code": the value comes first. */
const VALUE_FIRST_RE = /(^|\s)((?:[A-Za-z]-)?\d[\d\s-]{2,14}\d)(\s+(?:is|was)\s+(?:your|the)\b[^\n]{0,80}?\b(?:code|password|passcode|pin|otp)\b)/giu

/** Shapes that are a key wherever they stand. */
const KEY_SHAPES: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{16,}=*/g,
  // A hardware key's one-time password: 32 to 64 letters of its own alphabet (modhex), no English word.
  /(?<![A-Za-z])[cbdefghijklnrtuv]{32,64}(?![A-Za-z])/g,
]

/**
 * A long random token: a run of 24 or more characters, no path or dot in it, upper, lower and digits
 * mixed (judged in the callback: lookaheads at every start made the match quadratic on a long run).
 */
const LONG_RUN_RE = /(?<![A-Za-z0-9_+/.-])[A-Za-z0-9_+-]{24,}(?![A-Za-z0-9_+/.-])/g
const isRandomRun = (r: string): boolean => /[A-Z]/.test(r) && /[a-z]/.test(r) && /\d/.test(r)

/** A code alone: 4 to 8 digits, in groups at most, with an optional one-letter prefix (`G-482913`; `ABC-1234` is a ticket). */
const BARE_CODE_RE = /^(?:[A-Za-z]-)?\d(?:[\d\s-]{2,10})\d$/

/** A year or a date on its own line is not a code. */
const NOT_A_CODE_RE = /^(?:19|20)\d{2}$|^\d{4}-\d{1,2}-\d{1,2}$/

/** A word of prose with its signs (`Walnut's`, `don't`, `@someone`, `#tag`, `Wi-Fi`): never a value. */
const PROSE_WORD_RE = /^[@#]?[A-Za-z]+(?:['\u2019-][A-Za-z]+)*$/

function charClasses(s: string): number {
  let n = 0
  if (/[a-z]/.test(s)) n++
  if (/[A-Z]/.test(s)) n++
  if (/\d/.test(s)) n++
  if (/[^A-Za-z0-9\-_.]/.test(s)) n++
  return n
}

/** A password-shaped token alone on a line: 8 to 128 characters, three kinds of character, not a URL, an email or a path. */
function passwordShaped(s: string): boolean {
  if (s.length < 8 || s.length > 128 || /\s/.test(s)) return false
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(s)) return false
  if (s.includes('/') || /^[~.@]/.test(s)) return false
  // A place in a file (`task-manager.ts:3478`) and a type or a call (`Array<Int32>`, `f(x1)`) are code.
  if (/:\d+$/.test(s) || /[<>()[\]{}]/.test(s)) return false
  // A file name, a dotted version or a qualified name (`foo.test.ts`, `v1.2.3`, `a.b.c`).
  if (/^[\w-]+(?:\.[\w-]+)+$/.test(s) && !/[^\w.-]/.test(s)) return false
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(s)) return false
  if (PROSE_WORD_RE.test(s)) return false
  return charClasses(s) >= 3
}

/** Any word that names a credential, the short and the common ones too: a text with none, no digit, no long run and no lone long word holds no credential. */
const ANY_WORD_RE = new RegExp(`${STRONG_LINE_RE.source}|${LATIN([...CODE_WORDS, ...SHORT_WORDS, 'token', 'bearer'])}|\\u7801|\\u4ee4\\u724c`, 'iu')

/**
 * The cheap first look every call takes (a title is masked on every write of its store): false means
 * no rule below can match, so the text goes back as it came.
 */
function mayHoldCredential(text: string): boolean {
  // A key shape is a run of 16 characters or more wherever it stands.
  if (/\d/.test(text) || ANY_WORD_RE.test(text) || /[^\s]{16,}/.test(text)) return true
  return text.split('\n').some((l) => { const t = l.trim(); return t.length >= 8 && !/\s/.test(t) })
}

/**
 * True when the line, its markdown marks set aside, is nothing but a credential value. `sure`: only
 * the shapes no title a person writes has (a key, a hardware key's one-time password, a run of 24,
 * a code of 6 to 8 digits), for a title someone wrote rather than one Walnut cut from a message: a
 * ticket number, a phone number, a file place or a short number stays.
 */
export function isBareCredentialLine(line: string, sure = false): boolean {
  const t = line.replace(/^[>#*\-\s]+/, '').replace(/[`*_]+/g, '').trim()
  if (!t) return false
  if (BARE_CODE_RE.test(t) && !NOT_A_CODE_RE.test(t)) {
    const digits = t.replace(/\D/g, '').length
    if (digits >= (sure ? 6 : 4) && digits <= 8) return true
  }
  if (!sure && passwordShaped(t)) return true
  // One unbroken run of 24 letters and digits mixed is no word: a code or a key. Letters alone are a
  // word or filler (`xxxx...`), unless they are a hardware key's one-time password (KEY_SHAPES modhex).
  if (/^[A-Za-z0-9]{24,}$/.test(t) && /\d/.test(t) && /[A-Za-z]/.test(t)) return true
  if (/^[A-Za-z0-9_+-]{24,}$/.test(t) && isRandomRun(t)) return true
  return KEY_SHAPES.some((re) => { re.lastIndex = 0; const m = re.exec(t); re.lastIndex = 0; return !!m && m[0].length >= t.length - 2 })
}

/**
 * The text with every named value and every key shape replaced by the mask. Lines stay where they
 * are. `found` collects each value masked (credentialValuesIn).
 */
export function maskCredentials(text: string, found?: string[]): string {
  if (!text || !mayHoldCredential(text)) return text
  const hide = (v: string): string => { found?.push(v); return CREDENTIAL_MASK }
  let out = text
  for (const re of KEY_SHAPES) out = out.replace(re, (m: string) => hide(m))
  out = out.replace(LONG_RUN_RE, (r) => (isRandomRun(r) ? hide(r) : r))
  // A value right after a word that names a secret and its colon or "is" (`password is hunter2`): any
  // value that is not an ordinary word of a sentence about it (`password is required`).
  out = out.replace(STRONG_GLUED_RE, (whole, lead: string, value: string) => {
    const v = trimTail(value.replace(/^[("'<[*_`]+/, ''))
    return v && v !== CREDENTIAL_MASK && namedValue(v) ? `${lead}${value.replace(v, () => hide(v))}` : whole
  })
  const masked = (test: (v: string) => boolean) => (whole: string, lead: string, value: string): string => {
    const v = trimTail(value)
    return v && v !== CREDENTIAL_MASK && test(v) ? `${lead}${hide(v)}${value.slice(v.length)}` : whole
  }
  out = out.split('\n').map((line) => (STRONG_LINE_RE.test(line) ? line.replace(ASCII_RUN_RE, (run, at: number) => {
    const v = trimTail(run.replace(/^[("'<[*_`]+/, ''))
    // A number after the word that counts it (`PR 1234`, `line 3478`, `room 4021`) is no value.
    if (/^\d+$/.test(v) && NUMBERED_RE.test(line.slice(Math.max(0, at - 12), at))) return run
    return v && v !== CREDENTIAL_MASK && secretValue(v) ? run.replace(v, () => hide(v)) : run
  }) : line)).join('\n')
  out = out.split('\n').map((line) => maskNear(line, hide)).join('\n')
  const short = masked(namedValue)
  const code = masked((v) => CODE_SHAPE_RE.test(v))
  const token = masked((v) => v.length >= 16 && /\d/.test(v) && /[A-Za-z]/.test(v) && !v.includes('/'))
  out = out.replace(SHORT_RE, (w: string, l: string, v: string) => short(w, l, v))
  out = out.replace(CODE_RE, (w: string, l: string, v: string) => code(w, l, v))
  out = out.replace(TOKEN_RE, (w: string, l: string, v: string) => token(w, l, v))
  out = out.replace(VALUE_FIRST_RE, (_w, pre: string, v: string, rest: string) => `${pre}${hide(v)}${rest}`)
  return out
}

/** Every credential value in the text: what withoutCredentials drops or masks. */
export function credentialValuesIn(text: string): string[] {
  const found: string[] = []
  for (const line of text.split('\n')) {
    if (isBareCredentialLine(line)) found.push(line.replace(/^[>#*\-\s]+/, '').replace(/[`*_]+/g, '').trim())
    else maskCredentials(line, found)
  }
  return [...new Set(found)].filter((v) => v.length >= 4)
}

/**
 * A cut of a longer text (a search snippet) with the values its source holds masked, the ones cut
 * at its edges too: `values` comes from credentialValuesIn over the lines the cut was taken from,
 * since a value's label may sit outside the cut.
 */
export function maskValuesIn(cut: string, values: readonly string[]): string {
  let out = cut
  for (const v of [...values].sort((a, b) => b.length - a.length)) {
    out = out.split(v).join(CREDENTIAL_MASK)
    for (let k = v.length - 1; k >= 4; k--) {
      const head = v.slice(0, k)
      const tail = v.slice(-k)
      const end = out.replace(/\.\.\.$/, '')
      if (end.endsWith(head)) { out = `${end.slice(0, -k)}${CREDENTIAL_MASK}${out.slice(end.length)}`; break }
      const lead = out.match(/^\.\.\./)?.[0] ?? ''
      if (out.slice(lead.length).startsWith(tail)) { out = `${lead}${CREDENTIAL_MASK}${out.slice(lead.length + k)}`; break }
    }
  }
  return out
}

/** Words that count a number after them: a pull request, an issue, a line, a port, a room. */
const NUMBERED_RE = /(?:^|[^A-Za-z])(?:pr|issue|ticket|bug|line|port|room|build|step|page|item|version|release|floor|no\.?|#)\s*$/i

const NEAR_STRONG_RE = new RegExp(`${LATIN(SECRET_WORDS_LATIN)}|${SECRET_WORDS_CJK.join('|')}`, 'giu')
const NEAR_CODE_RE = new RegExp(`${NOT_SECRET_CODE}${LATIN(CODE_WORDS)}`, 'giu')
/** Words between a credential's name and an "is" before its value: at most this many (`pin code for the door is 4821`). */
const NEAR_WORDS = 6

/**
 * A value one step away from its name: right after it with no glue (`use password hunter2 for the
 * wifi`), or after the first "is", "was" or colon within NEAR_WORDS words of it (`the pin code for
 * the door is 4821`). Only a value with a digit counts (nearValue), and for `code` and `pin` only a
 * code's shape: a word (`the password for this box is long`) stays.
 */
function maskNear(line: string, hide: (v: string) => string): string {
  if (!/\d/.test(line)) return line
  const spans: Array<[number, string]> = []
  const value = (w: string): string => trimTail(w.replace(/^[("'<[*_`\u201c\u2018]+/, ''))
  const scan = (re: RegExp, strong: boolean) => {
    re.lastIndex = 0
    for (let m = re.exec(line); m; m = re.exec(line)) {
      const base = m.index + m[0].length
      // A bounded window: NEAR_WORDS words fit in it, and a long line stays linear.
      const rest = line.slice(base, base + 240)
      // The clause the name stands in: up to a comma, a semicolon or a sentence's end (a sign inside a value is no end).
      const clause = rest.slice(0, rest.search(/[,;!?.](?:\s|$)|[\uff0c\uff1b\u3002]|$/))
      const words = [...clause.matchAll(/\S+/g)].slice(0, NEAR_WORDS + 2)
      if (!words.length) continue
      const push = (i: number, test: (v: string) => boolean): boolean => {
        const w = words[i]
        if (!w) return false
        const v = value(w[0])
        if (!v || !test(v)) return false
        spans.push([base + w.index! + w[0].indexOf(v), v])
        return true
      }
      // Already masked once: this name is done, and the words after it stay (a second pass is stable).
      if (value(words[0][0]) === CREDENTIAL_MASK) continue
      if (strong && push(0, (v) => nearValue(v, false))) continue
      const glue = words.findIndex((w, i) => i <= NEAR_WORDS && /^(?:is|was)$|:$/i.test(w[0]))
      if (glue < 0) continue
      if (glue + 1 < words.length && value(words[glue + 1][0]) === CREDENTIAL_MASK) continue
      push(glue + 1, strong ? (v) => nearValue(v, true) : (v) => CODE_SHAPE_RE.test(v))
    }
  }
  scan(NEAR_STRONG_RE, true)
  scan(NEAR_CODE_RE, false)
  if (!spans.length) return line
  // One pass, left to right, each place once (`pin` and `code` of `pin code` name the same value).
  const parts: string[] = []
  let from = 0
  for (const [at, v] of spans.sort((a, b) => a[0] - b[0])) {
    if (at < from) continue
    parts.push(line.slice(from, at), hide(v))
    from = at + v.length
  }
  parts.push(line.slice(from))
  return parts.join('')
}

/** Lowercase hex with a letter (a commit), or lowercase words and digits joined by dashes (a task id, a UUID). */
const ID_RE = /^(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}$|^(?=[a-z0-9-]*[a-z])[a-z0-9]+(?:-[a-z0-9]+)+$/

/**
 * A value near its name has a digit: 4 to 8 digits, letters and digits from 6, or three kinds of
 * character from 8; after an "is" or a colon (`glued`), any of 4 characters or more with a digit.
 */
function nearValue(v: string, glued: boolean): boolean {
  if (!v || v === CREDENTIAL_MASK || !/\d/.test(v) || v.length > 128) return false
  if (v.includes('/') || /^\d{1,3}$/.test(v) || /^(?:19|20)\d{2}$/.test(v)) return false
  // A version, a file, a date, a ticket or a place in a file (`v2.3.1`, `notes2.md`, `ABC-1234`, `x.ts:12`).
  if (/^v?\d+(?:\.\d+)+$/i.test(v) || /^[\w-]+(?:\.[\w-]+)+$/.test(v) || /^\d{4}-\d{1,2}-\d{1,2}$/.test(v)) return false
  if (/^[A-Z]{2,}-\d+$/.test(v) || /:\d+$/.test(v) || /^#\d+$/.test(v) || ID_RE.test(v)) return false
  if (/^[$\u20ac\u00a3]\d/.test(v) || /^\d+(?:[.,]\d+)?(?:%|ms|s|kb|mb|gb|px)$/i.test(v)) return false
  if (/^\d{4,8}$/.test(v)) return true
  if (glued) return v.length >= 4
  if (/[A-Za-z]/.test(v) && /^[A-Za-z0-9]+$/.test(v)) return v.length >= 6
  return v.length >= 8 && charClasses(v) >= 3
}

/** Sentence punctuation after a value is not part of it. */
function trimTail(v: string): string { return v.replace(/[.,;:!?)\]>"'*_`\u3001\uff01\uff1f\uff09]+$/u, '') }

/** Words a sentence about a password puts after its "is" or colon, never a password itself. */
const STATUS_WORDS = new Set([
  'required', 'incorrect', 'invalid', 'wrong', 'correct', 'expired', 'expiring', 'changed', 'reset', 'set',
  'missing', 'empty', 'blank', 'needed', 'optional', 'hidden', 'shown', 'saved', 'stored', 'protected',
  'weak', 'strong', 'secure', 'insecure', 'too', 'not', 'the', 'same', 'different', 'locked', 'disabled',
  'enabled', 'here', 'there', 'below', 'above', 'attached', 'unknown', 'none', 'null', 'undefined', 'true',
  'false', 'yes', 'no', 'ok', 'okay', 'fine', 'good', 'bad', 'new', 'old', 'in', 'on', 'at', 'for', 'from',
  'with', 'still', 'now', 'also', 'being', 'been', 'manager', 'policy', 'field', 'page', 'flow', 'form',
  'prompt', 'dialog', 'screen', 'rules', 'length', 'strength', 'vault', 'redacted', 'masked',
  'never', 'always', 'sent', 'valid', 'gone', 'lost', 'case', 'what', 'that', 'this', 'which', 'only',
  'just', 'then', 'when', 'where', 'about', 'into', 'over', 'under', 'after', 'before', 'without',
])

/** A value glued to a word that names a secret: anything with a digit or a sign, or a word of 4 letters or more that is no status word. */
function namedValue(v: string): boolean {
  if (v.includes('/') || /^\d{1,3}$/.test(v)) return false
  if (/[\p{Script=Han}]/u.test(v)) return false
  if (/[^A-Za-z]/.test(v)) return v.length >= 4
  // A word that says what happened to it (`OTP was never tried`, `password was rotated`, `code is expiring`).
  if (/(?:ed|ly|ing)$/i.test(v)) return false
  return v.length >= 4 && !STATUS_WORDS.has(v.toLowerCase())
}

/**
 * A word after a word that names a secret is its value when it has four digits or more, or is
 * password-shaped; an ordinary word (`password reset`, `secret santa`) and a path are not.
 */
function secretValue(v: string): boolean {
  if (v.includes('/') || (/^[a-z][a-z0-9+.-]*:/i.test(v) && v.includes('//'))) return false
  if (/^\d{1,3}$/.test(v)) return false
  // A year (`secret santa 2024`, `pass: 2024 results`).
  if (/^(?:19|20)\d{2}$/.test(v)) return false
  if (PROSE_WORD_RE.test(v)) return false
  // A ticket, a place in a file, a name with a number (`ABC-1234`, `x.ts:3478`, `iPhone15`): a value
  // that shape is found next to its name only (maskNear).
  if (/^[A-Z]{2,}-\d+$/.test(v) || /:\d+$/.test(v) || /^[A-Za-z]+\d{1,3}$/.test(v)) return false
  // A commit, a task id or a UUID (`f48ad7314b`, `fa125f9b-4618-55e3-aba3-0e612e88b4ff`, `mvil3n7t-5e42`).
  if (ID_RE.test(v)) return false
  // A pull request, money or a date (`#1234`, `$1250`, `2026-12-07`).
  if (/^#\d+$/.test(v) || /^[$\u20ac\u00a3]\d[\d,.]*$/.test(v) || /^\d{4}-\d{1,2}-\d{1,2}$/.test(v)) return false
  // A file name or a dotted version (`notes.md`, `v2.3.1`).
  if (/^[\w-]+(?:\.[\w-]+)+$/.test(v) && !/\d{4,}/.test(v)) return false
  // Three kinds of character make a value from 8 on (`IPv6`, `OAuth2` are names).
  if (/\d{4,}/.test(v) || (charClasses(v) >= 3 && v.length >= 8)) return true
  // Two kinds alone (`fa125f9b`, `mvil3n7t-5e42`, `build42x`) are ids and names: a value of that shape
  // is found next to its name only (maskNear).
  // Letters alone (`Verification`, `MyPassword`) are words; a weak password glued to its name is STRONG_GLUED_RE's.
  return false
}

/**
 * The text a title, a preview, a summary or a notification body is cut from: bare credential lines
 * dropped, named values and key shapes masked. Use before taking a first line or a clip.
 */
export function withoutCredentials(text: string): string {
  if (!text || !mayHoldCredential(text)) return text
  return maskCredentials(text.split('\n').filter((l) => !isBareCredentialLine(l)).join('\n'))
}

/** Nothing with letters or digits is left once the credentials are out (`cleaned` is withoutCredentials' answer). */
export const nothingLeft = (cleaned: string): boolean => !/[\p{L}\p{N}]/u.test(cleaned.split(CREDENTIAL_MASK).join(''))

/** True when nothing but credentials and masks is left of the text: its title should be a stand-in. */
export function onlyCredentials(text: string): boolean {
  return !!text.trim() && nothingLeft(withoutCredentials(text))
}

/**
 * The one call for a title, a preview, a snippet or a notification body: bare credential lines
 * dropped, named values masked, and `standIn` when nothing else was there. Empty stays empty.
 */
export function credentialFreeText(text: string, standIn: string = CREDENTIAL_STAND_IN): string {
  if (!text) return text
  const cleaned = withoutCredentials(text)
  return text.trim() && nothingLeft(cleaned) ? standIn : cleaned
}

/**
 * A title someone wrote (a person, an agent, a sync), as a store keeps it: only the shapes no title
 * has are dropped (isBareCredentialLine `sure`), a named value is masked, and `standIn` when nothing
 * else was there. A ticket number, a phone number or a file place stays as written.
 */
export function writtenTitleWithoutCredentials(title: string, standIn: string | (() => string) = CREDENTIAL_STAND_IN): string {
  if (!title || !mayHoldCredential(title)) return title
  const cleaned = maskCredentials(title.split('\n').filter((l) => !isBareCredentialLine(l, true)).join('\n'))
  if (!title.trim() || !nothingLeft(cleaned)) return cleaned
  return typeof standIn === 'function' ? standIn() : standIn
}

