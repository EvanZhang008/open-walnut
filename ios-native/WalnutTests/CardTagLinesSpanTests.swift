import XCTest
@testable import Walnut

/// A card tag written over several lines is hidden on the phone too (`CardTagLines.spans`, the twin
/// of the server's `cardSpans` in src/lib/card-tag.ts; its cases are tests/lib/card-tag-span.test.ts).
///
/// 2026-12-01: a decision's summary held a short draft over several lines; the server learned to read
/// such a tag, and the phone still took a tag only when it stood on one line, so while a reply
/// streamed the tag showed as text. The members here, as on the server: a value holding line breaks,
/// attributes on lines of their own, and a start that never closes (no "/>", an odd quote, more than
/// `spanMax` lines), each hidden; what is no tag (in a code fence, a sentence that starts with the
/// name, code indented four spaces) stays text; and while a reply streams no part of a tag shows.
final class CardTagLinesSpanTests: XCTestCase {
    static let bread = "th-1a2b3c4d5e6f"
    static let oven = "th-0f9e8d7c6b5a"
    static let words = "The rye loaves are booked for Monday."
    static let about = #"<walnut-about tasks="abc-123"/>"#
    static let ack = #"<walnut-turn status="agent-ack"/>"#
    static let draft = ["Booked for Monday.", "Suggested note:", "Hello neighbour,", "The loaves are ready at nine.", "The bakery"]
    /// A decision whose summary is a draft over several lines, as the session wrote it.
    static let decision = ([
        #"<walnut-card thread="\#(bread)" state="needs" decision="new" title="Rye order" ask="Send the note?" summary="\#(draft[0])"#,
    ] + draft.dropFirst() + [
        #"" options="Send; Not yet" kind="outward" why="it goes to a neighbour"/>"#,
    ]).joined(separator: "\n")
    static let attributesOnLines = "<walnut-card\n  thread=\"\(bread)\"\n  state=\"answered\"\n  summary=\"Rye is in the oven.\"\n/>"

    static func cardLine(_ thread: String, _ state: String = "answered") -> String {
        "<walnut-card thread=\"\(thread)\" state=\"\(state)\"/>"
    }

    private func lines(_ s: String) -> [String] { InternalLines.lines(s) }

    // MARK: - A tag over several lines is one card line

    func testAValueWithLineBreaksIsHiddenWhole() {
        XCTAssertEqual(CardTagLines.strip("\(Self.words)\n\n\(Self.decision)"), Self.words)
        XCTAssertEqual(InternalLines.strip("\(Self.words)\n\n\(Self.decision)", listHidden: false), Self.words)
    }

    func testAttributesOnLinesOfTheirOwnAreHiddenWhole() {
        XCTAssertEqual(CardTagLines.strip("\(Self.words)\n\(Self.attributesOnLines)"), Self.words)
        XCTAssertEqual(CardTagLines.strip("\(Self.words)\n<walnut-card thread=\"\(Self.bread)\"\nstate=\"answered\"/>"), Self.words)
    }

    func testTheTasksLineAndTheAckLineAfterATagStay() {
        let text = [Self.words, "", Self.decision, Self.about, Self.ack].joined(separator: "\n")
        XCTAssertEqual(CardTagLines.strip(text), [Self.words, "", Self.about, Self.ack].joined(separator: "\n"))
        // Further up, among more lines, it is hidden all the same.
        let far = CardTagLines.strip([Self.words, Self.decision, Self.about, Self.ack, "One more.", "And another."].joined(separator: "\n"))
        XCTAssertFalse(far.contains("walnut-card"))
        XCTAssertFalse(far.contains(Self.draft[2]))
        XCTAssertTrue(far.contains("And another."))
    }

    func testTwoTagsOneOverLines() {
        XCTAssertEqual(CardTagLines.strip([Self.words, "", Self.cardLine(Self.oven, "working"), Self.decision].joined(separator: "\n")), Self.words)
    }

    func testWindowsLineEndsReadTheSame() {
        let text = "\(Self.words)\r\n\(Self.decision.replacingOccurrences(of: "\n", with: "\r\n"))\r\n"
        XCTAssertEqual(CardTagLines.strip(text), Self.words)
    }

    func testEveryLineOfTheTagIsInItsSpan() {
        let count = lines(Self.decision).count
        let all = [Self.words] + lines(Self.decision) + ["After."]
        XCTAssertEqual(CardTagLines.spans(all), [.init(start: 1, end: count, closed: true, open: false)])
        XCTAssertEqual(CardTagLines.spans([Self.words, Self.cardLine(Self.bread)]), [.init(start: 1, end: 1, closed: true, open: false)])
    }

    // MARK: - What is no card tag stays text

    func testWhatIsNoTagStaysText() {
        let texts = [
            // A tag over lines inside a code fence, closed or still open at the end.
            "Like this:\n```\n\(Self.decision)\n```",
            "Like this:\n~~~\n\(Self.decision)",
            // A sentence that begins with the name, and one that begins with a whole tag.
            "\(Self.words)\n<walnut-card is the tag a reply ends with,\nso \"the card\" closes with />",
            "\(Self.words)\n<walnut-card title=\"Rye\"/> is how it looks,\nand \"this\" ends >",
            // Indented four spaces: code.
            "\(Self.words)\n\n    <walnut-card thread=\"\(Self.bread)\"\n    state=\"answered\"/>",
        ]
        for text in texts {
            XCTAssertEqual(CardTagLines.strip(text), text, text)
            XCTAssertEqual(InternalLines.strip(text, listHidden: false), text, text)
            XCTAssertTrue(CardTagLines.spans(lines(text)).isEmpty, text)
        }
    }

    // MARK: - A start that never closes

    func testAStartWithNoEndIsItsLineAlone() {
        let start = #"<walnut-card thread="\#(Self.bread)" state="needs" ask="Rye or wheat?" summary="Both are in"#
        let text = "\(Self.words)\n\(start)\nstock this week."
        XCTAssertEqual(CardTagLines.strip(text), "\(Self.words)\nstock this week.")
        XCTAssertEqual(CardTagLines.spans(lines(text)), [.init(start: 1, end: 1, closed: false, open: true)])
        // While it streams it may still close: nothing from its line on shows.
        XCTAssertEqual(CardTagLines.strip(text, streaming: true), Self.words)
    }

    func testAnOddQuoteNeverCloses() {
        let start = #"<walnut-card thread="\#(Self.bread)" state="answered" summary="the "rye" is "in"/>"#
        XCTAssertEqual(CardTagLines.strip("\(Self.words)\n\(start)"), Self.words)
        XCTAssertEqual(CardTagLines.spans([Self.words, start]), [.init(start: 1, end: 1, closed: false, open: true)])
    }

    func testAStartFurtherUpAndOneBeforeAnotherTag() {
        let start = #"<walnut-card thread="\#(Self.oven)" state="working" summary="Heating"#
        XCTAssertEqual(CardTagLines.strip([start, "One.", "Two.", "Three.", "Four.", Self.cardLine(Self.bread)].joined(separator: "\n")),
                       "One.\nTwo.\nThree.\nFour.")
        // A tag never runs into another one.
        let both = [Self.words, start, Self.cardLine(Self.bread)]
        XCTAssertEqual(CardTagLines.spans(both), [.init(start: 1, end: 1, closed: false, open: false), .init(start: 2, end: 2, closed: true, open: false)])
        XCTAssertEqual(CardTagLines.strip(both.joined(separator: "\n")), Self.words)
    }

    func testSixtyLinesIsTheMost() {
        func tag(_ n: Int) -> String {
            ([#"<walnut-card thread="\#(Self.bread)" state="answered" summary="Loaf 1."#]
                + (0..<(n - 2)).map { "Loaf \($0 + 2)." } + [#""/>"#]).joined(separator: "\n")
        }
        XCTAssertEqual(CardTagLines.spanMax, 60)
        XCTAssertEqual(CardTagLines.strip("\(Self.words)\n\(tag(CardTagLines.spanMax))"), Self.words)
        let long = CardTagLines.strip("\(Self.words)\n\(tag(CardTagLines.spanMax + 1))")
        XCTAssertFalse(long.contains("walnut-card"))
        XCTAssertTrue(long.hasPrefix("\(Self.words)\nLoaf 2."), long)
        XCTAssertTrue(long.contains("Loaf \(CardTagLines.spanMax)."))
    }

    // MARK: - While a reply streams in

    func testNoPartOfATagOverLinesShowsAtAnyLength() throws {
        let card = try NSRegularExpression(pattern: #"walnut-c|thread=|th-1a|Suggested|neighbour|The bakery|options="#)
        let replies = [
            "\(Self.words)\n\n\(Self.decision)",
            "\(Self.words)\n\(Self.decision)\n\(Self.about)\n\(Self.ack)",
            "\(Self.words)\n<walnut-card\n  thread=\"\(Self.bread)\"\n  state=\"answered\"\n/>",
        ]
        for reply in replies {
            let ns = reply as NSString
            for end in 1...ns.length {
                let part = ns.substring(to: end)
                let shown = [
                    ("CardTagLines.strip", CardTagLines.strip(part, streaming: true)),
                    ("InternalLines.strip", InternalLines.strip(part, streaming: true, listHidden: false)),
                    ("TimelineTurnMarker.stripLive", TimelineTurnMarker.stripLive(part, listHidden: false)),
                ]
                for (name, text) in shown {
                    let range = NSRange(location: 0, length: (text as NSString).length)
                    XCTAssertNil(card.firstMatch(in: text, range: range), "\(name) at \(end): \(part)")
                    if end >= (Self.words as NSString).length {
                        XCTAssertTrue(text.hasPrefix(Self.words), "\(name) at \(end): \(text)")
                    }
                }
            }
        }
    }

    func testATagOnOneLineStreamsAsBefore() {
        XCTAssertEqual(CardTagLines.strip("\(Self.words)\n\(Self.cardLine(Self.bread))", streaming: true), Self.words)
        XCTAssertEqual(CardTagLines.strip("\(Self.words)\n<walnut-card thr", streaming: true), Self.words)
        XCTAssertEqual(CardTagLines.strip("\(Self.words)\n\n\(Self.cardLine(Self.bread))\nAnd then", streaming: true), "\(Self.words)\n\nAnd then")
    }

    func testAStartMoreThanSixtyLinesBackCanNoLongerClose() {
        let rows = (0..<CardTagLines.spanMax).map { "Row \($0)." }
        let text = ([Self.words, #"<walnut-card thread="\#(Self.bread)" state="answered" summary="Loaf"#] + rows).joined(separator: "\n")
        let shown = CardTagLines.strip(text, streaming: true)
        XCTAssertFalse(shown.contains("walnut-card"))
        XCTAssertTrue(shown.contains("Row \(CardTagLines.spanMax - 1)."))
    }
}
