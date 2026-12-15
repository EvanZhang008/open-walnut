import XCTest
@testable import Walnut

/// A thread id written in text opens its thread (experiment thread_id_links, `ThreadMentionLink`,
/// `ThreadLinkOpener`), as the web's id-links.ts and thread-link-open.ts do. Invented ids.
@MainActor
final class ThreadMentionLinkTests: XCTestCase {
    private let short = "th-3fa9c01b7e22"
    private let long = "th-0a1b2c3d4e5f60718293a4b5"

    override func tearDown() {
        ThreadLinkFacts.shared.resetForTesting()
        super.tearDown()
    }

    private func linked(_ text: String, facts: ThreadLinkFacts = .shared) -> [(String, URL)] {
        var a = AttributedString(text)
        MarkdownParser.linkifyThreadIDs(&a, facts: facts)
        return a.runs.compactMap { run in run.link.map { (String(a[run.range].characters), $0) } }
    }

    func testTheTwoStoredLengthsLinkAndNothingElse() {
        let facts = ThreadLinkFacts()
        facts.setLinksOn(true)
        XCTAssertEqual(linked("see \(short) now", facts: facts).map(\.0), [short])
        XCTAssertEqual(linked("see \(long).", facts: facts).map(\.0), [long])
        // Too short, too long, a path, a URL segment, a longer token, upper case: text.
        for text in ["th-facade", "th-3fa9c01b7e2", "th-3fa9c01b7e223", "/tmp/\(short)", "https://x.dev/\(short)",
                     "a-\(short)", "\(short)-b", "\(short)x", "TH-3FA9C01B7E22"] {
            XCTAssertTrue(linked(text, facts: facts).isEmpty, text)
        }
        // CJK prose around it is no word character.
        XCTAssertEqual(linked("\u{7ebf}\u{7a0b}\(short)\u{5df2}\u{5b8c}\u{6210}", facts: facts).map(\.0), [short])
    }

    func testTheSwitchOffLinksNothing() {
        let facts = ThreadLinkFacts()
        XCTAssertTrue(linked("see \(short)", facts: facts).isEmpty)
        facts.setLinksOn(true)
        XCTAssertEqual(linked("see \(short)", facts: facts).count, 1)
    }

    func testTheLinkRoundTripsAndTheWebsFormReadsTheSame() throws {
        let url = try XCTUnwrap(ThreadMentionLink.url(for: short))
        XCTAssertEqual(url.scheme, ThreadMentionLink.scheme)
        XCTAssertEqual(ThreadMentionLink.threadID(from: url), short)
        XCTAssertEqual(ThreadMentionLink.threadID(from: try XCTUnwrap(URL(string: "thread:\(long)"))), long)
        XCTAssertNil(ThreadMentionLink.threadID(from: try XCTUnwrap(URL(string: "thread:th-facade"))))
        XCTAssertNil(ThreadMentionLink.threadID(from: try XCTUnwrap(URL(string: "https://example.com/\(short)"))))
        XCTAssertNil(ThreadMentionLink.url(for: "th-12"))
    }

    func testInlineCodeLinksAndAnExistingLinkIsLeftAlone() {
        ThreadLinkFacts.shared.setLinksOn(true)
        let parsed = MarkdownParser.inline("see `\(short)` and [the card](https://example.com/\(short))")
        let links = parsed.runs.compactMap(\.link)
        XCTAssertTrue(links.contains(where: { ThreadMentionLink.threadID(from: $0) == short }), "the id in code links")
        XCTAssertTrue(links.contains(where: { $0.scheme == "https" }), "the markdown link keeps its own target")
    }

    func testAnIdNoThreadHasIsTextForAWhileAndTheVersionMoves() {
        let facts = ThreadLinkFacts()
        facts.setLinksOn(true)
        let before = facts.version
        let now = Date()
        facts.noteLookup(short, found: false, now: now)
        XCTAssertNotEqual(facts.version, before)
        XCTAssertTrue(facts.isMissing(short, now: now))
        XCTAssertFalse(facts.isMissing(short, now: now.addingTimeInterval(ThreadLinkFacts.missingSeconds + 1)))
        // The same answer again moves nothing; found links again.
        let after = facts.version
        facts.noteLookup(short, found: false, now: now)
        XCTAssertEqual(facts.version, after)
        facts.noteLookup(short, found: true, now: now)
        XCTAssertFalse(facts.isMissing(short, now: now))
        XCTAssertNotEqual(facts.version, after)
    }

    func testATapOpensTheHoldersThreadsAtTheCard() async {
        let facts = ThreadLinkFacts()
        facts.setLinksOn(true)
        var opened: [(String, String)] = []
        var notes: [String] = []
        var asked = 0
        let opener = ThreadLinkOpener(lookup: { _ in asked += 1; return .found(taskId: "task-1", title: "Seeds") },
                                      openNode: { task, thread, _ in opened.append((task, thread)) },
                                      note: { notes.append($0) }, facts: facts)
        let first = opener.open(short)
        // A second tap while the first asks asks nothing.
        XCTAssertNil(opener.open(short))
        await first?.value
        XCTAssertEqual(asked, 1)
        XCTAssertEqual(opened.map(\.0), ["task-1"])
        XCTAssertEqual(opened.map(\.1), [short])
        XCTAssertTrue(notes.isEmpty)
    }

    func testAMissingOrFailedLookupSaysSoAndOpensNothing() async {
        let facts = ThreadLinkFacts()
        facts.setLinksOn(true)
        var notes: [String] = []
        var opened = 0
        var answer = ThreadLinkOpener.Lookup.missing
        let opener = ThreadLinkOpener(lookup: { _ in answer }, openNode: { _, _, _ in opened += 1 },
                                      note: { notes.append($0) }, facts: facts)
        await opener.open(short)?.value
        XCTAssertEqual(notes, [ThreadLinkOpener.missingWords])
        XCTAssertTrue(facts.isMissing(short))
        answer = .failed
        await opener.open(long)?.value
        XCTAssertEqual(notes.last, ThreadLinkOpener.failedWords)
        XCTAssertFalse(facts.isMissing(long), "a failed ask keeps the link")
        XCTAssertEqual(opened, 0)
    }

    func testAThreadLinkTheTextWroteIsWordsAloneWhenOffOrMissing() throws {
        let facts = ThreadLinkFacts()
        var a = AttributedString("the card")
        a.link = try XCTUnwrap(URL(string: "thread:\(short)"))
        var off = a
        MarkdownParser.linkifyThreadIDs(&off, facts: facts)
        XCTAssertTrue(off.runs.allSatisfy { $0.link == nil }, "off: no thread link")
        facts.setLinksOn(true)
        var on = a
        MarkdownParser.linkifyThreadIDs(&on, facts: facts)
        XCTAssertEqual(on.runs.compactMap(\.link).compactMap(ThreadMentionLink.threadID(from:)), [short])
        facts.noteLookup(short, found: false)
        var missing = a
        MarkdownParser.linkifyThreadIDs(&missing, facts: facts)
        XCTAssertTrue(missing.runs.allSatisfy { $0.link == nil }, "missing: no thread link")
    }

    func testATapOnAnIdJustFoundMissingSaysSoWithoutAsking() {
        let facts = ThreadLinkFacts()
        facts.setLinksOn(true)
        facts.noteLookup(short, found: false)
        var asked = 0
        var notes: [String] = []
        let opener = ThreadLinkOpener(lookup: { _ in asked += 1; return .missing }, openNode: { _, _, _ in },
                                      note: { notes.append($0) }, facts: facts)
        XCTAssertNil(opener.open(short))
        XCTAssertEqual(asked, 0)
        XCTAssertEqual(notes, [ThreadLinkOpener.missingWords])
    }

    func testOnlyTheHolderRoutesOwn404IsAnIdNoThreadHas() {
        XCTAssertTrue(ThreadLinkOpener.isNoThread(.server(status: 404, code: "no_thread", message: "", serverHash: nil, serverContent: nil)))
        // An older server without the route answers its own 404: try again, the link stays.
        XCTAssertFalse(ThreadLinkOpener.isNoThread(.server(status: 404, code: "not_found", message: "", serverHash: nil, serverContent: nil)))
        XCTAssertFalse(ThreadLinkOpener.isNoThread(.server(status: 503, code: "no_thread", message: "", serverHash: nil, serverContent: nil)))
    }

    func testForgettingClearsWhatWasMissing() {
        let facts = ThreadLinkFacts()
        facts.setLinksOn(true)
        facts.noteLookup(short, found: false)
        let before = facts.version
        facts.forgetMissing()
        XCTAssertFalse(facts.isMissing(short))
        XCTAssertNotEqual(facts.version, before)
    }

    func testWithTheSwitchOffATapDoesNothing() {
        let facts = ThreadLinkFacts()
        var asked = 0
        let opener = ThreadLinkOpener(lookup: { _ in asked += 1; return .missing }, openNode: { _, _, _ in },
                                      note: { _ in }, facts: facts)
        XCTAssertNil(opener.open(short))
        XCTAssertEqual(asked, 0)
    }
}
