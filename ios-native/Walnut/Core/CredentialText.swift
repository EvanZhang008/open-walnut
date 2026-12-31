import Foundation

/// The phone's copy of the credential rule (src/core/credential-text.ts): a code or a password never
/// reaches a title, a preview, a quote or a receipt the app cuts from a message itself. A message can
/// open with a one-time code, and a stand-in title cut from it would carry the code into a receipt.
/// The message itself is never changed; only the shorter text cut from it is.
///
/// Both rules answer the same cases: tests/fixtures/credential-text-cases.json, read by
/// WalnutTests/CredentialTextTests.swift. Every writer on the phone goes through here:
/// tests/core/credential-text-ios-ratchet.test.ts.
///
/// Ported regex by regex. Where JavaScript and ICU differ, the pattern spells the JavaScript meaning
/// out: `\d` is `0-9`, `\w` is `A-Za-z0-9_`, `\b` is an ASCII word edge (ICU's own `\b` and `\d`
/// are Unicode-wide), `\s` and trimming are JavaScript's white space (a byte order mark is white
/// space, U+0085 is not), and a letter range is spelled in both cases rather than matched caseless
/// (ICU folds the Kelvin sign into `k`). Lengths are UTF-16 units, as in JavaScript.
///
/// ICU gives up on a single run of several hundred thousand characters and answers "no match", so
/// a caller cuts the text first: `credentialFreeHead` does.
enum CredentialText {
    static let mask = "\u{2022}\u{2022}\u{2022}"
    static let standIn = "A code or password (hidden)"

    // MARK: Words that name a credential

    private static let secretWordsLatin = [
        #"verification\s+code"#, #"security\s+code"#, #"confirmation\s+code"#, #"log-?in\s+code"#, #"sign-?in\s+code"#,
        #"access\s+code"#, #"auth(?:entication|orization)?\s+code"#, #"one[-\s]time\s+(?:pass)?code"#, #"one[-\s]time\s+password"#,
        #"one[-\s]time\s+pin"#, #"backup\s+codes?"#, #"recovery\s+codes?"#, #"pairing\s+code"#, "otp", "totp", #"2fa(?:\s+code)?"#,
        #"mfa(?:\s+code)?"#, "passcode", "passphrase", "password", "passwd", "pwd", #"api[-_\s]?key"#, #"secret(?:\s+key)?"#,
        #"access\s+key"#, #"private\s+key"#, #"client\s+secret"#,
    ]
    /// Verification code, check code, confirmation code, dynamic code, dynamic password, one-time
    /// password, security code, authorization code, activation code, passphrase, password, secret key.
    private static let secretWordsCJK = [
        #"\u9a8c\u8bc1\u7801"#, #"\u6821\u9a8c\u7801"#, #"\u786e\u8ba4\u7801"#, #"\u52a8\u6001\u7801"#, #"\u52a8\u6001\u5bc6\u7801"#,
        #"\u4e00\u6b21\u6027\u5bc6\u7801"#, #"\u5b89\u5168\u7801"#, #"\u6388\u6743\u7801"#, #"\u6fc0\u6d3b\u7801"#, #"\u53e3\u4ee4"#,
        #"\u5bc6\u7801"#, #"\u5bc6\u94a5"#,
    ]
    private static let codeWords = ["code", "pin", #"pin\s+code"#]
    private static let shortWords = ["pass", "pw"]

    /// JavaScript's `\b`: an edge between an ASCII word character and anything else.
    private static let edge = "(?:(?<=[A-Za-z0-9_])(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?=[A-Za-z0-9_]))"
    private static func latin(_ words: [String]) -> String { "(?<![A-Za-z0-9_])(?:\(words.joined(separator: "|")))(?![A-Za-z_])" }
    /// JavaScript's white space, the members of its `\s` and of what `trim()` takes off.
    private static let jsSpace = #"\t\n\u000b\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"#
    private static let jsSpaceSet: CharacterSet = {
        var set = CharacterSet(charactersIn: "\t\n\u{0B}\u{0C}\r \u{A0}\u{1680}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}")
        set.insert(charactersIn: "\u{2000}"..."\u{200A}")
        return set
    }()

    /// The pattern with `\b`, `\s`, `\S` and `$` in their JavaScript meaning (inside a class, `\s` becomes
    /// its members; no pattern here puts `\S` in a class).
    private static func js(_ pattern: String) -> String {
        var out = ""
        var inClass = false
        var escaped = false
        for ch in pattern {
            if escaped {
                escaped = false
                switch ch {
                case "b" where !inClass: out += edge
                case "s": out += inClass ? jsSpace : "[\(jsSpace)]"
                case "S" where !inClass: out += "[^\(jsSpace)]"
                default: out += "\\\(ch)"
                }
                continue
            }
            switch ch {
            case "\\": escaped = true; continue
            case "[": inClass = true
            case "]": inClass = false
            // ICU's `$` also matches before a last line break (U+0085 is one); JavaScript's only at the end.
            case "$" where !inClass: out += #"\z"#; continue
            default: break
            }
            out.append(ch)
        }
        return out
    }

    private static func re(_ pattern: String, _ caseless: Bool = false) -> NSRegularExpression {
        // swiftlint:disable:next force_try
        try! NSRegularExpression(pattern: js(pattern), options: caseless ? [.caseInsensitive] : [])
    }

    private static let glue = #"(?:\s*(?:is|was|:|=|\uff1a|\u662f|\u4e3a|\u70ba|-|\u2014)\s*|\s+)"#
    private static let hardGlue = #"(?:\s*(?::|=|\uff1a)\s*)"#
    private static let run = #"[^\s,;\uff0c\uff1b\u3002]+"#
    private static let strongSource = "\(latin(secretWordsLatin))|\(secretWordsCJK.joined(separator: "|"))"

    private static let strongLine = re(strongSource, true)
    private static let strongGlued = re(#"((?:"# + strongSource + #")(?:\s*\([^)\n]{0,40}\))?\s*(?::|=|\uff1a|\u662f|\u4e3a|\bis\b|\bwas\b)\s*)([\x21-\x7e]+)"#, true)
    private static let asciiRun = re(#"[\x21-\x7e]+"#)
    private static let shortGlued = re("(\(latin(shortWords))\(hardGlue))(\(run))", true)
    /// `error code 10054`, `exit code 12345`, `status code 4040`: a code a program returns, no secret.
    /// JavaScript's `\s+` here; ICU takes only a bounded look behind, so up to 40 spaces.
    private static let notSecretCode = #"(?<!(?:error|exit|status|return|response|http|reason|zip|postal|country|area)\s{1,40})"#
    private static let codeGlued = re(#"((?:"# + notSecretCode + latin(codeWords) + #"|\u7801)"# + glue + ")(\(run))", true)
    private static let tokenGlued = re(#"((?:"# + latin(["token", #"access\s+token"#, #"auth\s+token"#, #"refresh\s+token"#]) + #"|\u4ee4\u724c)"# + glue + ")(\(run))", true)
    private static let codeShape = re(#"^(?:[A-Za-z]{1,3}-[0-9]{4,8}|[0-9]{4,12})$|^(?=[A-Z0-9]*[0-9])(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,10}$"#)
    private static let valueFirst = re(#"(^|\s)((?:[A-Za-z]-)?[0-9][0-9\s-]{2,14}[0-9])(\s+(?:is|was)\s+(?:your|the)\b[^\n]{0,80}?\b(?:code|password|passcode|pin|otp)\b)"#, true)

    /// Shapes that are a key wherever they stand.
    private static let keyShapes: [NSRegularExpression] = [
        re(#"-----BEGIN [A-Z ]*PRIVATE KEY-----(?s:.)*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)"#),
        re(#"\b(?:sk|pk|rk)-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}"#),
        re(#"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}"#),
        re(#"\bgithub_pat_[A-Za-z0-9_]{20,}"#),
        re(#"\bglpat-[A-Za-z0-9_-]{16,}"#),
        re(#"\bxox[abprs]-[A-Za-z0-9-]{10,}"#),
        re(#"\bnpm_[A-Za-z0-9]{30,}"#),
        re(#"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"#),
        re(#"\bAIza[0-9A-Za-z_-]{30,}"#),
        re(#"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"#),
        re(#"\b[Bb]earer\s+[A-Za-z0-9._~+/-]{16,}=*"#),
        // A hardware key's one-time password: 32 to 64 letters of its own alphabet (modhex).
        re(#"(?<![A-Za-z])[cbdefghijklnrtuv]{32,64}(?![A-Za-z])"#),
    ]

    /// A long random token: 24 or more characters, no path, dot or percent sign at its edges.
    private static let longRun = re(#"(?<![A-Za-z0-9_+/.%-])[A-Za-z0-9_+-]{24,}(?![A-Za-z0-9_+/.%-])"#)
    /// A run is random when it, its signs set aside, or one of its parts (split at `-`, `_` and `+`) is: 20
    /// characters or more, upper, lower and digits mixed, with few words in it (a name made of words, an
    /// alarm, a stack, a resource, is mostly words; a random token has few).
    private static func isRandomRun(_ r: String) -> Bool {
        (wholeRun(r) + r.components(separatedBy: signs)).contains { part in
            let n = (part as NSString).length
            if n < 20 || !has(#"[a-z]"#, part) || !has(#"[0-9]"#, part) { return false }
            if !has(#"[A-Z]"#, part) {
                // Lower case and digits: random when not hex and its letters have few vowels.
                if n < 24 || has(#"^[0-9a-f]+$"#, part) { return false }
                let letters = sub(#"[^a-z]"#, part)
                return count(#"[aeiou]"#, letters) * 4 < (letters as NSString).length
            }
            func share(_ pattern: String) -> Double { Double(matchedLength(pattern, part)) / Double(n) }
            return share(#"[a-z]{4,}"#) < 0.4 && share(#"[A-Z]?[a-z]{2,}"#) < 0.75
        }
    }
    private static let signs = CharacterSet(charactersIn: "-_+")
    /// A run split by signs is judged whole too when each of its parts of six or more mixes upper and lower case.
    private static func wholeRun(_ r: String) -> [String] {
        let parts = r.components(separatedBy: signs)
        if parts.count < 2 || parts.contains(where: { ($0 as NSString).length >= 6 && !(has(#"[A-Z]"#, $0) && has(#"[a-z]"#, $0)) }) { return [] }
        return [parts.joined()]
    }
    /// A run inside a link (a document's id in its path or anchor) is an address, not a key, unless it is
    /// a query's value or the password of the link's sign-in part.
    private static func inLink(_ text: String, _ at: Int) -> Bool {
        let ns = text as NSString
        if at > 0, ns.character(at: at - 1) == 0x3D { return false }
        let floor = max(0, at - 2_048)
        var start = at
        while start > floor, !isJSSpace(ns.character(at: start - 1)) { start -= 1 }
        let head = ns.substring(with: NSRange(location: start, length: at - start))
        if has(#"://[^/@]*:$"#, head) { return false }
        return has(#"[a-zA-Z][a-zA-Z0-9+.-]*://|^[wW][wW][wW]\."#, head)
    }
    private static func isJSSpace(_ unit: unichar) -> Bool {
        guard let scalar = Unicode.Scalar(unit) else { return false }
        return jsSpaceSet.contains(scalar)
    }

    private static let bareCode = re(#"^(?:[A-Za-z]-)?[0-9](?:[0-9\s-]{2,10})[0-9]$"#)
    private static let notACode = re(#"^(?:19|20)[0-9]{2}$|^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}$"#)
    /// A word of prose with its signs (`Walnut's`, `don't`, `@someone`, `#tag`, `Wi-Fi`): never a value.
    private static let proseWord = re(#"^[@#]?[A-Za-z]+(?:['\u2019-][A-Za-z]+)*$"#)
    /// Lowercase hex with a letter (a commit), or lowercase words and digits joined by dashes (a task id, a UUID).
    private static let idShape = re(#"^(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}$|^(?=[a-z0-9-]*[a-z])[a-z0-9]+(?:-[a-z0-9]+)+$"#)
    /// Words that count a number after them (`PR 1234`, `line 3478`), JavaScript's `i` without `u`: ASCII letters only.
    private static let numbered = re(#"(?:^|[^A-Za-z])(?:"# + ["pr", "issue", "ticket", "bug", "line", "port", "room", "build", "step", "page", "item",
        "version", "release", "floor"].map(asciiCaseless).joined(separator: "|") + #"|[nN][oO]\.?|#)\s*$"#)
    private static let nearStrong = re(strongSource, true)
    private static let nearCode = re(notSecretCode + latin(codeWords), true)
    /// Words between a credential's name and an "is" before its value: at most this many (`pin code for the lighthouse model is 0000`).
    private static let nearWords = 6
    private static func asciiCaseless(_ word: String) -> String {
        word.map { c in c.isLetter ? "[\(c.lowercased())\(c.uppercased())]" : String(c) }.joined()
    }
    private static let anyWord = re(strongSource + "|" + latin(codeWords + shortWords + ["token", "bearer"]) + #"|\u7801|\u4ee4\u724c"#, true)

    // MARK: The rule

    /// The one call for a title, a preview, a quote or a receipt: bare credential lines dropped,
    /// named values masked, and `standIn` when nothing else was there. Empty stays empty.
    static func credentialFreeText(_ text: String, standIn: String = standIn) -> String {
        if text.isEmpty { return text }
        let cleaned = withoutCredentials(text)
        return !trim(text).isEmpty && nothingLeft(cleaned) ? standIn : cleaned
    }

    /// `credentialFreeText` of the opening of a text that is shown cut to far fewer than `limit` UTF-16
    /// units (a quote, a row, a receipt): a pasted 100 K message is not judged whole on every redraw.
    /// The cut sits far past what is shown, so a value it splits is never on screen.
    static func credentialFreeHead(_ text: String, limit: Int = 4_000) -> String {
        let ns = text as NSString
        guard ns.length > limit else { return credentialFreeText(text) }
        let end = ns.rangeOfComposedCharacterSequence(at: limit).location
        return credentialFreeText(ns.substring(to: end))
    }

    /// The text a preview is cut from: bare credential lines dropped, named values and key shapes masked.
    static func withoutCredentials(_ text: String) -> String {
        if text.isEmpty || !mayHoldCredential(text) { return text }
        return maskCredentials(lines(text).filter { !isBareCredentialLine($0) }.joined(separator: "\n"))
    }

    /// Nothing with letters or digits is left once the credentials are out.
    static func nothingLeft(_ cleaned: String) -> Bool { !has(#"[\p{L}\p{N}]"#, cleaned.replacingOccurrences(of: mask, with: "")) }

    static func onlyCredentials(_ text: String) -> Bool { !trim(text).isEmpty && nothingLeft(withoutCredentials(text)) }

    /// A title someone wrote: only the shapes no title has are dropped, a named value is masked.
    static func writtenTitleWithoutCredentials(_ title: String, standIn: String = standIn) -> String {
        if title.isEmpty || !mayHoldCredential(title) { return title }
        let cleaned = maskCredentials(lines(title).filter { !isBareCredentialLine($0, sure: true) }.joined(separator: "\n"))
        return trim(title).isEmpty || !nothingLeft(cleaned) ? cleaned : standIn
    }

    /// True when the line, its markdown marks set aside, is nothing but a credential value.
    static func isBareCredentialLine(_ line: String, sure: Bool = false) -> Bool {
        let t = trim(sub(#"[`*_]+"#, sub(#"^[>#*\-\s]+"#, line)))
        if t.isEmpty { return false }
        if matches(bareCode, t), !matches(notACode, t) {
            let digits = t.unicodeScalars.filter { ("0"..."9").contains($0) }.count
            if digits >= (sure ? 6 : 4), digits <= 8 { return true }
        }
        if !sure, passwordShaped(t) { return true }
        if has(#"^[A-Za-z0-9_+-]{24,}$"#, t), isRandomRun(t) { return true }
        let units = (t as NSString).length
        return keyShapes.contains { r in
            guard let m = r.firstMatch(in: t, range: NSRange(location: 0, length: units)) else { return false }
            return m.range.length >= units - 2
        }
    }

    /// The text with every named value and every key shape replaced by the mask; lines stay put.
    static func maskCredentials(_ text: String) -> String {
        if text.isEmpty || !mayHoldCredential(text) { return text }
        var out = text
        for r in keyShapes { out = replace(r, out) { _ in mask } }
        let beforeRuns = out
        out = replace(longRun, out) { g, at in isRandomRun(g[0]) && !inLink(beforeRuns, at) ? mask : g[0] }
        let beforeGlued = out as NSString
        out = replace(strongGlued, out) { g, at in
            let v = trimTail(sub(#"^[("'<\[*_`]+"#, g[2]))
            // A store's name is no value (`password: Walnut Passwords`, `Apple Keychain`).
            let after = at + (g[0] as NSString).length
            if has(#"^[A-Za-z]+$"#, v),
               matches(passwordStore, beforeGlued.substring(with: NSRange(location: after, length: min(40, beforeGlued.length - after)))) { return g[0] }
            return !v.isEmpty && v != mask && namedValue(v) ? g[1] + first(v, in: g[2]) : g[0]
        }
        out = lines(out).map { line in
            guard matches(strongLine, line) else { return line }
            let ns = line as NSString
            return replace(asciiRun, line) { g, at in
                let v = trimTail(sub(#"^[("'<\[*_`]+"#, g[0]))
                // A number after the word that counts it (`PR 1234`, `line 3478`, `room 4021`) is no value.
                if has(#"^[0-9]+$"#, v), matches(numbered, ns.substring(with: NSRange(location: max(0, at - 12), length: at - max(0, at - 12)))) {
                    return g[0]
                }
                return !v.isEmpty && v != mask && secretValue(v) ? first(v, in: g[0]) : g[0]
            }
        }.joined(separator: "\n")
        out = lines(out).map(maskNear).joined(separator: "\n")
        func masked(_ ok: @escaping (String) -> Bool) -> ([String]) -> String {
            { g in
                let v = trimTail(g[2])
                return !v.isEmpty && v != mask && ok(v) ? g[1] + mask + (g[2] as NSString).substring(from: (v as NSString).length) : g[0]
            }
        }
        // `PASS:` and `Pass:` head a test's result (`PASS: 4/4`): a value after them only when it is password-shaped.
        let short = masked { namedValue($0) && !matches(proseWord, $0) }
        let passResult = masked(secretValue)
        out = replace(shortGlued, out) { g in has(#"^[pP][aA][sS][sS]"#, g[1]) && !g[1].hasPrefix("pass") ? passResult(g) : short(g) }
        out = replace(codeGlued, out, masked { matches(codeShape, $0) })
        out = replace(tokenGlued, out, masked { v in (v as NSString).length >= 16 && has(#"[0-9]"#, v) && (has(#"[a-z]"#, v) || has(#"^[0-9A-Z]+$"#, v)) && !slash(v) })
        out = replace(valueFirst, out) { g in g[1] + mask + g[3] }
        return out
    }

    // MARK: Judging a value

    /// The cheap first look: false means no rule below can match.
    private static func mayHoldCredential(_ text: String) -> Bool {
        if has(#"[0-9]"#, text) || matches(anyWord, text) || has(#"[^\s]{16,}"#, text) { return true }
        return lines(text).contains { l in let t = trim(l); return (t as NSString).length >= 8 && !has(#"\s"#, t) }
    }

    private static func charClasses(_ s: String) -> Int {
        [#"[a-z]"#, #"[A-Z]"#, #"[0-9]"#, #"[^A-Za-z0-9\-_.]"#].filter { has($0, s) }.count
    }

    /// A password-shaped token alone on a line: 8 to 128 characters, three kinds, not a URL, mail, path or code.
    private static func passwordShaped(_ s: String) -> Bool {
        let n = (s as NSString).length
        if n < 8 || n > 128 || has(#"\s"#, s) { return false }
        if has(#"^[A-Za-z][A-Za-z0-9+.-]*://"#, s) || has(#"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$"#, s) { return false }
        if slash(s) || has(#"^[~.@]"#, s) { return false }
        if has(#":[0-9]+$"#, s) || has(#"[<>()\[\]{}]"#, s) { return false }
        if has(#"^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$"#, s), !has(#"[^A-Za-z0-9_.-]"#, s) { return false }
        if has(#"[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]"#, s) { return false }
        if matches(proseWord, s) { return false }
        return charClasses(s) >= 3
    }

    private static func trimTail(_ v: String) -> String { sub(#"[.,;:!?)\]>"'*_`\u3001\uff01\uff1f\uff09]+$"#, v) }

    /// Words a sentence about a password puts after its "is" or colon, never a password itself.
    private static let statusWords: Set<String> = [
        "required", "incorrect", "invalid", "wrong", "correct", "expired", "expiring", "changed", "reset", "set",
        "missing", "empty", "blank", "needed", "optional", "hidden", "shown", "saved", "stored", "protected",
        "weak", "strong", "secure", "insecure", "too", "not", "the", "same", "different", "locked", "disabled",
        "enabled", "here", "there", "below", "above", "attached", "unknown", "none", "null", "undefined", "true",
        "false", "yes", "no", "ok", "okay", "fine", "good", "bad", "new", "old", "in", "on", "at", "for", "from",
        "with", "still", "now", "also", "being", "been", "manager", "policy", "field", "page", "flow", "form",
        "prompt", "dialog", "screen", "rules", "length", "strength", "vault", "redacted", "masked",
        "never", "always", "sent", "valid", "gone", "lost", "case", "what", "that", "this", "which", "only",
        "just", "then", "when", "where", "about", "into", "over", "under", "after", "before", "without",
    ]

    private static func namedValue(_ v: String) -> Bool {
        let n = (v as NSString).length
        if slash(v) || has(#"^[0-9]{1,3}$"#, v) { return false }
        if has(#"\p{Script=Han}"#, v) { return false }
        if has(#"[^A-Za-z]"#, v) { return n >= 4 }
        // A word that says what happened to it (`OTP was never tried`, `password was rotated`, `code is expiring`).
        if has(#"(?:[eE][dD]|[lL][yY]|[iI][nN][gG])$"#, v) { return false }
        return n >= 4 && !statusWords.contains(v.lowercased())
    }

    private static func secretValue(_ v: String) -> Bool {
        if slash(v) || (has(#"^[A-Za-z][A-Za-z0-9+.-]*:"#, v) && (v as NSString).range(of: "//", options: .literal).location != NSNotFound) { return false }
        // A number far from its name is a code only at a one-time code's length, 6 to 8 digits (two groups at
        // most): a count, a port, a year, an account or a phone is not (`8736 titles`, `555-123-4567`).
        if has(#"^[0-9]+(?:[-\s][0-9]+)?$"#, v) {
            return has(#"^[0-9]{6,8}$"#, sub(#"[^0-9]"#, v)) && !has(#"^(?:19|20)[0-9]{2}-?[0-9]{2}(?:-?[0-9]{2})?$"#, v)
        }
        if matches(proseWord, v) { return false }
        // A ticket, a place in a file, a name with a number (`ABC-1234`, `x.ts:3478`, `iPhone15`): a value
        // that shape is found next to its name only (maskNear).
        if has(#"^[A-Z]{2,}-[0-9]+$"#, v) || has(#":[0-9]+$"#, v) || has(#"^[A-Za-z]+[0-9]{1,3}$"#, v) { return false }
        // A commit, a task id or a UUID, alone or after a word and a colon (`f48ad7314b`, `task:f48ad7314b`).
        let colon = (v as NSString).range(of: ":", options: [.literal, .backwards]).location
        if matches(idShape, v) || matches(idShape, colon == NSNotFound ? v : (v as NSString).substring(from: colon + 1)) { return false }
        // A pull request, money, a date or a time (`#1234`, `$1250`, `2026-12-07`, `18:30:00Z`, `~1200`).
        if has(#"^#[0-9]+$"#, v) || has(#"^[$\u20ac\u00a3~][0-9][0-9,.]*$"#, v) || has(#"^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}"#, v)
            || has(#"[0-9]{1,2}:[0-9]{2}"#, v) { return false }
        if has(#"^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$"#, v), !has(#"[0-9]{4,}"#, v) { return false }
        // A mail address, a setting (`FOO_BAR=1`), a call, a possessive, keys (`Ctrl+Shift`).
        if has(#"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$"#, v) || includes(v, "=") || includes(v, "(") || has(#"@[0-9]"#, v)
            || has(#"['\u2019][a-zA-Z]$"#, v) { return false }
        if has(#"^[A-Za-z]+(?:\+[A-Za-z]+)+$"#, v) { return false }
        // Code (`a|b`, `{x}`, `Map<K>`, `a[0]`, `x.ts:12-30`) and a product's name (`1Password`).
        if has(#"[|{}<>]|\[[^\n\r\u2028\u2029]*\]|:[0-9]+-[0-9]+$"#, v) || has(#"^[0-9][A-Z][a-z]+$"#, v) || wordyName(v) { return false }
        // A resource's name in three parts or more (`Acme-Prod-Role`, `123456789012-AdminRole`).
        if v.components(separatedBy: CharacterSet(charactersIn: "-_:;.")).filter({ !$0.isEmpty }).count >= 3 || has(#"^[0-9]{9,}-"#, v) { return false }
        // Three kinds of character make a value from 8 on (`IPv6`, `OAuth2` are names); two kinds alone are
        // ids and names, found next to their name only (maskNear).
        return charClasses(v) >= 3 && (v as NSString).length >= 8
    }

    /// A name made of words in camel case (`getUserByIdV2FromCache`): a value only right after its name.
    private static func wordyName(_ v: String) -> Bool {
        let n = (v as NSString).length
        if n < 10 || !has(#"[A-Z]"#, v) || !has(#"[a-z]"#, v) { return false }
        return Double(matchedLength(#"[A-Z]?[a-z]{2,}"#, v)) >= Double(n) * 0.6
    }

    /// The word after a store's name (`Walnut Passwords`, `Apple Keychain`, `Bitwarden vault`); ASCII letters only.
    private static let passwordStore = re(#"^\s+(?:"# + asciiCaseless("password") + "[sS]?|" + asciiCaseless("password") + #"\s+"# + asciiCaseless("manager")
        + "|" + asciiCaseless("keychain") + "|" + asciiCaseless("vault") + #")\b"#)

    /// A value one step away from its name: right after it with no glue (`use password hunter2 for the
    /// wifi`), or after the first "is", "was" or colon within `nearWords` words of it (`the pin code for
    /// the lighthouse model is 0000`). Only a value with a digit counts (nearValue), and for `code` and `pin` only a
    /// code's shape.
    private static func maskNear(_ line: String) -> String {
        if !has(#"[0-9]"#, line) { return line }
        let ns = line as NSString
        var spans: [(at: Int, len: Int)] = []
        func value(_ w: String) -> String { trimTail(sub(#"^[("'<\[*_`\u201c\u2018]+"#, w)) }
        func scan(_ r: NSRegularExpression, strong: Bool) {
            for m in r.matches(in: line, range: NSRange(location: 0, length: ns.length)) {
                let base = m.range.location + m.range.length
                // A bounded window: `nearWords` words fit in it, and a long line stays linear.
                let rest = ns.substring(with: NSRange(location: base, length: min(240, ns.length - base))) as NSString
                // The clause the name stands in: up to a comma, a semicolon or a sentence's end (a sign inside a value is no end).
                let end = cached(#"[,;!?.](?:\s|$)|[\uff0c\uff1b\u3002]|$"#, false)
                    .firstMatch(in: rest as String, range: NSRange(location: 0, length: rest.length))?.range.location ?? rest.length
                let clause = rest.substring(to: end) as NSString
                let words = cached(#"\S+"#, false).matches(in: clause as String, range: NSRange(location: 0, length: clause.length))
                    .prefix(nearWords + 2).map { (word: clause.substring(with: $0.range), at: base + $0.range.location) }
                if words.isEmpty { continue }
                func push(_ i: Int, _ test: (String) -> Bool) -> Bool {
                    guard i < words.count else { return false }
                    let w = words[i]
                    let v = value(w.word)
                    guard !v.isEmpty, test(v) else { return false }
                    spans.append((w.at + (w.word as NSString).range(of: v).location, (v as NSString).length))
                    return true
                }
                // Already masked once: this name is done, and the words after it stay (a second pass is stable).
                if value(words[0].word) == mask { continue }
                if strong, push(0, { nearValue($0, glued: false) }) { continue }
                guard let glue = words.indices.first(where: { $0 <= nearWords && has(#"^(?:[iI][sS]|[wW][aA][sS])$|:$"#, words[$0].word) }) else { continue }
                if glue + 1 < words.count, value(words[glue + 1].word) == mask { continue }
                // Words between the name and its colon or "is" (`password field: x`, `pin code for the lighthouse model is x`).
                let far = glue > 0 || has(#"[A-Za-z]"#, sub(#"^(?:[iI][sS]|[wW][aA][sS])$"#, sub(#":$"#, words[glue].word)))
                _ = push(glue + 1, strong ? { nearValue($0, glued: true, far: far) } : { matches(codeShape, $0) })
            }
        }
        scan(nearStrong, strong: true)
        scan(nearCode, strong: false)
        if spans.isEmpty { return line }
        // One pass, left to right, each place once (`pin` and `code` of `pin code` name the same value).
        var out = ""
        var from = 0
        for span in spans.enumerated().sorted(by: { $0.element.at != $1.element.at ? $0.element.at < $1.element.at : $0.offset < $1.offset }).map(\.element) {
            if span.at < from { continue }
            out += ns.substring(with: NSRange(location: from, length: span.at - from)) + mask
            from = span.at + span.len
        }
        return out + ns.substring(from: from)
    }

    /// A value near its name has a digit: 4 to 8 digits, letters and digits from 6, or three kinds of
    /// character from 8; after an "is" or a colon (`glued`), any of 4 characters or more with a digit.
    private static func nearValue(_ v: String, glued: Bool, far: Bool = false) -> Bool {
        let n = (v as NSString).length
        if v.isEmpty || v == mask || !has(#"[0-9]"#, v) || n > 128 { return false }
        // Further from its name, a name made of words, code or a place in a file is no value (`x.ts:120-180`).
        if far, wordyName(v) || has(#"[<>]"#, v) { return false }
        if slash(v) || has(#"^[0-9]{1,3}$"#, v) || has(#"^(?:19|20)[0-9]{2}$"#, v) { return false }
        // A version, a file, a date, a ticket or a place in a file (`v2.3.1`, `notes2.md`, `ABC-1234`, `x.ts:12`).
        if has(#"^[vV]?[0-9]+(?:\.[0-9]+)+$"#, v) || has(#"^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$"#, v)
            || has(#"^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}$"#, v) { return false }
        if has(#"^[A-Z]{2,}-[0-9]+$"#, v) || has(#":[0-9]+(?:-[0-9]+)?$"#, v) || has(#"^#[0-9]+$"#, v) || matches(idShape, v) { return false }
        if has(#"<[^\n\r\u2028\u2029]*>|[|{}]"#, v) { return false }
        // Money or a measure (`$1250`, `250ms`, `12.5%`).
        if has(#"^[$\u20ac\u00a3][0-9]"#, v) || has(#"^[0-9]+(?:[.,][0-9]+)?(?:%|[mM][sS]|[sS]|[kK][bB]|[mM][bB]|[gG][bB]|[pP][xX])$"#, v) { return false }
        if has(#"^[0-9]{4,8}$"#, v) { return true }
        if glued { return n >= 4 }
        if has(#"[A-Za-z]"#, v), has(#"^[A-Za-z0-9]+$"#, v) { return n >= 6 }
        return n >= 8 && charClasses(v) >= 3
    }

    // MARK: JavaScript string calls, on UTF-16 like JavaScript

    /// The small patterns below, compiled once each; read and written only under the lock.
    nonisolated(unsafe) private static var cache: [String: NSRegularExpression] = [:]
    private static let cacheLock = NSLock()
    private static func cached(_ pattern: String, _ caseless: Bool) -> NSRegularExpression {
        cacheLock.lock(); defer { cacheLock.unlock() }
        let key = (caseless ? "i:" : ":") + pattern
        if let hit = cache[key] { return hit }
        let made = re(pattern, caseless)
        cache[key] = made
        return made
    }
    private static func matches(_ r: NSRegularExpression, _ s: String) -> Bool {
        r.firstMatch(in: s, range: NSRange(location: 0, length: (s as NSString).length)) != nil
    }
    private static func has(_ pattern: String, _ s: String) -> Bool { matches(cached(pattern, false), s) }
    private static func count(_ pattern: String, _ s: String) -> Int {
        cached(pattern, false).numberOfMatches(in: s, range: NSRange(location: 0, length: (s as NSString).length))
    }
    /// The UTF-16 length of every match of the pattern, summed.
    private static func matchedLength(_ pattern: String, _ s: String) -> Int {
        cached(pattern, false).matches(in: s, range: NSRange(location: 0, length: (s as NSString).length)).reduce(0) { $0 + $1.range.length }
    }
    /// `s.replace(pattern, '')` for an anchored pattern, or every match for a global one.
    private static func sub(_ pattern: String, _ s: String) -> String { replace(cached(pattern, false), s) { _ in "" } }
    /// JavaScript's `includes('/')`, by UTF-16 unit (a slash under a combining mark still counts).
    private static func slash(_ s: String) -> Bool { includes(s, "/") }
    /// JavaScript's `includes(sign)`, by UTF-16 unit.
    private static func includes(_ s: String, _ sign: String) -> Bool { (s as NSString).range(of: sign, options: .literal).location != NSNotFound }
    private static func trim(_ s: String) -> String { s.trimmingCharacters(in: jsSpaceSet) }
    private static func lines(_ s: String) -> [String] { s.components(separatedBy: "\n") }
    /// `whole.replace(v, mask)`: the first `v` in `whole` masked.
    private static func first(_ v: String, in whole: String) -> String {
        let ns = whole as NSString
        let at = ns.range(of: v)
        return at.location == NSNotFound ? whole : ns.replacingCharacters(in: at, with: mask)
    }
    /// `s.replace(globalRegex, fn)`: every match found on the original text, each group "" when unset.
    private static func replace(_ r: NSRegularExpression, _ s: String, _ f: ([String]) -> String) -> String {
        replace(r, s) { g, _ in f(g) }
    }
    /// The same, with each match's UTF-16 offset in the original text (JavaScript's `offset` argument).
    private static func replace(_ r: NSRegularExpression, _ s: String, _ f: ([String], Int) -> String) -> String {
        let ns = s as NSString
        let found = r.matches(in: s, range: NSRange(location: 0, length: ns.length))
        if found.isEmpty { return s }
        var out = ""
        var last = 0
        for m in found {
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            out += f((0..<m.numberOfRanges).map { i in
                let g = m.range(at: i)
                return g.location == NSNotFound ? "" : ns.substring(with: g)
            }, m.range.location)
            last = m.range.location + m.range.length
        }
        return out + ns.substring(from: last)
    }
}
