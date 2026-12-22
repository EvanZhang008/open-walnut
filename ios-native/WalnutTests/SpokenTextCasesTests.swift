import XCTest
@testable import Walnut

/// What voice mode says of a reply, by the rule every reader shares: the server
/// (`src/core/tts/spoken-text.ts`), the web's stream reader and the phone all run
/// `tests/fixtures/spoken-text/cases.json`, so a change on one side the others lack fails here
/// or in `tests/core/tts/spoken-markup.test.ts` / `tests/web/voice/spoken-parity.test.ts`.
/// Read whole (`SpokenText.prepare`) and as it streams (`VoiceReadQueue`), in parts of
/// several sizes, the phone says the same words.
final class SpokenTextCasesTests: XCTestCase {
    private struct Case: Decodable {
        let name: String
        let raw: String
        let spoken: String?
    }

    private struct File: Decodable { let cases: [Case] }

    private static let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()

    private func cases() throws -> [Case] {
        let url = Self.root.appendingPathComponent("tests/fixtures/spoken-text/cases.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).cases
    }

    /// Unit by unit, as the server compares: String == is canonical equivalence.
    private func same(_ got: String?, _ want: String?, _ label: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(got.map { Array($0.utf16) }, want.map { Array($0.utf16) },
                       "\(label): got \(got.debugDescription), want \(want.debugDescription)", file: file, line: line)
    }

    /// White space as one space: pieces are said one after the other, so only the words count.
    private func norm(_ s: String?) -> String? {
        s.map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
    }

    /// The web's `joinSpoken`: no space after a Chinese or full-width character.
    private static func join(_ pieces: [String]) -> String? {
        guard var said = pieces.first else { return nil }
        for p in pieces.dropFirst() {
            let wide = said.unicodeScalars.last.map { (0x3000...0x30FF).contains($0.value) || (0x4E00...0x9FFF).contains($0.value) || (0xFF00...0xFFEF).contains($0.value) } ?? false
            said += (wide ? "" : " ") + p
        }
        return said
    }

    /// `raw` fed to the reader in the parts `parts` cuts it into, then the finished turn.
    private func streamed(_ raw: String, _ parts: [String]) -> String? {
        var q = VoiceReadQueue()
        var text = ""
        var said: [String] = []
        for part in parts {
            text += part
            said += q.next(text, final: false).map(\.text)
        }
        said += q.next(raw, final: true).map(\.text)
        return Self.join(said)
    }

    private static func chunks(_ s: String, _ size: Int) -> [String] {
        let chars = Array(s)
        return stride(from: 0, to: chars.count, by: size).map { String(chars[$0..<min(chars.count, $0 + size)]) }
    }

    /// Each word with the white space after it.
    private static func words(_ s: String) -> [String] {
        var out: [String] = []
        var current = ""
        var inSpace = false
        for c in s {
            if c.isWhitespace { inSpace = true } else if inSpace {
                out.append(current)
                current = ""
                inSpace = false
            }
            current.append(c)
        }
        if !current.isEmpty { out.append(current) }
        return out
    }

    func testAWholeReplyIsReadAsTheServerReadsIt() throws {
        let all = try cases()
        XCTAssertGreaterThanOrEqual(all.count, 20)
        for c in all { same(SpokenText.prepare(c.raw)?.text, c.spoken, c.name) }
    }

    func testAReplyReadAsItStreamsSaysTheSameWords() throws {
        for c in try cases() {
            let feeds: [(String, [String])] = [
                ("1 character", Self.chunks(c.raw, 1)), ("3 characters", Self.chunks(c.raw, 3)),
                ("7 characters", Self.chunks(c.raw, 7)), ("a word", Self.words(c.raw)), ("whole", [c.raw]),
            ]
            for (label, parts) in feeds {
                same(norm(streamed(c.raw, parts)), norm(c.spoken), "\(c.name), \(label) at a time")
            }
        }
    }

    /// Replies the shared case file does not hold yet, each read whole and as it streams in
    /// every part size: a widget's opening tag over lines, front matter, a "<" in prose that
    /// is no tag, and what a piece said after its last word.
    func testRepliesBeyondTheSharedCasesReadTheSameWholeAndStreamed() {
        let zhOk = "\u{597D}\u{7684}\u{3002}"
        let all: [(name: String, raw: String, spoken: String?)] = [
            ("a widget's opening tag over lines, its end on a line of its own",
             "Here you go.\n<div\n  class=\"card\"\n  data-state=\"ok\">\n<p>Inner words</p>\n</div>\nDone, it is merged.",
             "Here you go. Done, it is merged."),
            ("a table's opening tag over lines",
             "Here you go.\n<table\n  class=\"t\">\n<tr><td>1</td></tr>\n</table>\nDone, it is merged.",
             "Here you go. Done, it is merged."),
            ("front matter before the words",
             "---\ntitle: Plan\nstatus: draft\n---\nHere is the plan. Step one is done.",
             "Here is the plan. Step one is done."),
            ("front matter, then words and detail below the rule",
             "---\ntitle: Plan\n---\nHere is the plan.\n\n---\n\nDetails.",
             "Here is the plan. The rest is on screen."),
            ("a divider above a sentence is no front matter",
             "---\nAll done.\n---\nDetails.",
             "All done. The rest is on screen."),
            ("a block tag named in a sentence above a list",
             "Wrap it in a <div\n- first item\n- second item\n- 3 -> 4 mapping\nDone.",
             "Wrap it in a <div. first item. second item. 3 -> 4 mapping. Done."),
            ("a quote after a less-than sign never runs over a line",
             "Keep x <y so it's fast.\n\nDon't use -> here.",
             "Keep x <y so it's fast. Don't use -> here."),
            ("a type written with angle brackets",
             "It returns Option<String>. Then it maps.",
             "It returns Option<String>. Then it maps."),
            ("an emoji with a skin tone ends a sentence",
             "All green \u{1F44D}\u{1F3FD}. Ship it?",
             "All green \u{1F44D}\u{1F3FD}. Ship it?"),
            ("an escaped entity",
             "Use &amp;lt;tag&amp;gt; here.",
             "Use &lt;tag&gt; here."),
            // No tag runs over a blank line, inside a quote too (the shared rule), so these are
            // read as the server reads them.
            ("a drawing whose quoted attribute holds a blank line",
             "<svg data=\"a\n\nb\" width=\"1\">\n<text>Hidden words</text>\n</svg>\nAfter the drawing.",
             "<svg data=\"a. b\" width=\"1\">. text Hidden words. After the drawing."),
            ("a widget's opening tag with a blank line in it",
             "<div\n\nclass=\"x\">Hidden</div>",
             "<div. class=\"x\">Hidden."),
            // Right after a word, a name that is no element of HTML and has no hyphen is a type.
            ("a capitalized name glued to a word, with attributes",
             "Done<Card title=\"Secret words\">inside</Card> after.",
             "Done<Card title=\"Secret words\">inside after."),
            ("a divider above capitalized lines is no front matter",
             "---\nSummary: all tests pass.\nNext: deploy.\n---\nDetails below.",
             "Summary: all tests pass. Next: deploy. The rest is on screen."),
            ("a Chinese answer with English in it says the rest in Chinese both ways",
             "OK " + zhOk + "\n\n---\n\nDetails.",
             "OK " + zhOk + SpokenText.restOnScreenChinese),
        ]
        for c in all {
            same(SpokenText.prepare(c.raw)?.text, c.spoken, "\(c.name), whole")
            let feeds: [(String, [String])] = [
                ("1 character", Self.chunks(c.raw, 1)), ("3 characters", Self.chunks(c.raw, 3)),
                ("7 characters", Self.chunks(c.raw, 7)), ("a word", Self.words(c.raw)), ("whole", [c.raw]),
            ]
            for (label, parts) in feeds {
                same(norm(streamed(c.raw, parts)), norm(c.spoken), "\(c.name), \(label) at a time")
            }
        }
    }

    /// A long reply full of widgets, streamed in small parts, costs little: the reader looks
    /// at the text once per part.
    func testALongReplyWithWidgetsStreamsQuickly() {
        // Also with front matter above it, and with a table (its `|---|` row) in it.
        for top in ["", "---\ntitle: Long\n---\n", "| a | b |\n|---|---|\n| 1 | 2 |\n\n"] {
            let short = streamedWork(top + Self.longReply(10_000))
            let long = streamedWork(top + Self.longReply(20_000))
            // Judged by the characters looked at, not the clock, so a slow runner is no failure
            // and a part that looks at the whole reply again is: each of the thousand parts
            // looking at everything before it was over 100 characters per character of the reply.
            XCTAssertLessThan(Double(long.work), 12.0 * Double(long.length), "20,000 characters in 20-character parts looked at \(long.work) characters (above it: \(top.debugDescription))")
            // Twice the reply costs about twice as much; a whole rescan per part costs four times.
            XCTAssertLessThan(Double(long.work) / Double(short.work), 2.5, "twice the reply: \(short.work) -> \(long.work) characters looked at (above it: \(top.debugDescription))")
        }
    }

    private static func longReply(_ size: Int) -> String {
        var body = ""
        var n = 0
        while body.count < size {
            n += 1
            body += "Step \(n) passed, <b>all</b> fine. Next one.\n<div class=\"w\" data-x=\"a. b\">\n<span>\(n)</span>\n</div>\n"
            if n % 10 == 0 { body += "<style>\n.a { color: red; }\n</style>\n" }
        }
        return body
    }

    /// `raw` read as it is written 20 characters at a time: what it looked at, and its length.
    private func streamedWork(_ raw: String, file: StaticString = #filePath, line: UInt = #line) -> (work: Int, length: Int) {
        var q = VoiceReadQueue()
        q.budget = 100_000
        var said: [String] = []
        var text = ""
        for part in Self.chunks(raw, 20) {
            text += part
            said += q.next(text, final: false).map(\.text)
        }
        said += q.next(raw, final: true).map(\.text)
        same(norm(Self.join(said)), norm(SpokenText.plain(SpokenText.splitAtRule(raw).head)),
             "the long reply reads every word once", file: file, line: line)
        return (q.workCharacters, raw.utf8.count)
    }

    func testNothingInsideACardLineIsEverHandedOn() {
        let raw = "Done.\n<walnut-card thread=\"th-0123456789ab\" state=\"answered\" latest=\"Fixed. Really! Is it? A -> B\"/>\n"
        for size in [1, 2, 3, 5, 11, 100] {
            same(streamed(raw, Self.chunks(raw, size)), "Done.", "\(size) characters at a time")
        }
    }

    func testATagIsTakenWholeItsQuotesIncluded() {
        let text = Array("<walnut-card thread=\"th-1\" latest=\"Fixed. A -> B\"/> after".unicodeScalars)
        guard case .tag(let tag) = SpokenMarkup.tagAt(text, 0) else { return XCTFail("no tag") }
        XCTAssertEqual(tag.name, "walnut-card")
        XCTAssertTrue(tag.selfClosing)
        XCTAssertEqual(String(String.UnicodeScalarView(text[tag.end...])), " after")
        let whole = Array("<walnut-card thread=\"th-1\" latest=\"Fixed. A -> B\"/>".unicodeScalars)
        for n in 1..<whole.count { XCTAssertEqual(SpokenMarkup.tagAt(Array(whole[..<n]), 0), .partial, "cut at \(n)") }
        for prose in ["< 5 items", "<3 you", "<me@example.com>", "<b and c\nd > e"] {
            XCTAssertEqual(SpokenMarkup.tagAt(Array(prose.unicodeScalars), 0), .none, prose)
        }
    }
}
