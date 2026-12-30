import XCTest
@testable import Walnut

/// The strip of Walnut's lines is idempotent in ONE pass, strip(strip(x)) == strip(x), as the server's
/// (`tests/lib/internal-lines-idempotent.test.ts`): the server strips a reply once when it parses history
/// and the phone strips the saved text again, so a line a second pass takes out showed while the reply
/// streamed and went when the turn ended. The guard over the class: the server's generated replies (the
/// same seeded generator, two seeds, the same replies every run) through every strip the timeline uses;
/// and no word a first pass shows is taken by a second. With the thread list hidden
/// (threads_list_hidden) the list rule's own residue remains, as on the server: a ratchet, never more.
/// Invented garden data.
final class InternalLinesIdempotentTests: XCTestCase {
    /// The list rule's residue with the thread list hidden, over the replies below (the server's `LIST_RESIDUE_MAX`).
    private static let listResidueMax = 34
    private static let replies = Replies.replies(seed: 1216, count: 10000) + Replies.replies(seed: 7, count: 10000)
    /// The same shapes with the tasks tag written over three lines, its own set as on the server
    /// (`SPAN_REPLIES`), with its own residue ratchet (`SPAN_LIST_RESIDUE_MAX`).
    private static let spanReplies = Replies.replies(seed: 1216, count: 5000, shapes: Replies.shapes.map { $0.hasPrefix("<walnut-about") ? Replies.spanTag : $0 })
        + Replies.replies(seed: 7, count: 5000, shapes: Replies.shapes + [Replies.spanTag])
    private static let spanListResidueMax = 19
    private static let wordsLine = try! NSRegularExpression(pattern: #"^(?:Watered|The hedge|Mulch|See /home|Here is|Two things|All good|- compost|1\. dig)"#)

    private static let strips: [(name: String, listHidden: Bool, strip: (String) -> String)] = [
        ("InternalLines.strip", false, { InternalLines.strip($0, listHidden: false) }),
        ("InternalLines.strip, kept wrappers dropped", false, { InternalLines.strip($0, listHidden: false, keptBlockWrappers: .drop) }),
        ("InternalLines.strip, list hidden", true, { InternalLines.strip($0, listHidden: true, keptBlockWrappers: .drop) }),
        ("TimelineTurnMarker.strip", false, { TimelineTurnMarker.strip($0, listHidden: false) }),
        ("TimelineTurnMarker.strip, list hidden", true, { TimelineTurnMarker.strip($0, listHidden: true) }),
    ]

    func testTheGeneratorIsTheServers() {
        XCTAssertEqual(Self.replies.count, 20000)
        XCTAssertEqual(Self.replies[0], "Threads:\nth-2c3d4e5f6071: done \u{00B7} the hedge")
        XCTAssertEqual(Self.replies.joined(separator: "\u{1}").utf16.count, 2_564_694)
    }

    /// One pass, and a second changes nothing; and no word a first pass shows is taken by a second.
    /// Each reply is stripped twice per strip, both checks read the same two passes. A strip is pure, so
    /// every core takes replies.
    func testOnePassAndASecondChangesNothingNorTakesAWord() {
        let replies = Self.replies
        for s in Self.strips {
            let found = onEveryCore(replies.count) { i -> (changed: Bool, taken: Bool) in
                let once = s.strip(replies[i])
                let twice = s.strip(once)
                if twice == once { return (false, false) }
                let left = Set(twice.components(separatedBy: "\n"))
                let words = once.components(separatedBy: "\n").filter { line in
                    let t = InternalLines.trimmed(line)
                    return Self.wordsLine.firstMatch(in: t, range: NSRange(location: 0, length: (t as NSString).length)) != nil
                }
                return (true, words.contains { !left.contains($0) })
            }
            let changed = replies.indices.filter { found[$0].changed }.map { replies[$0] }
            let taken = replies.indices.filter { found[$0].taken }.map { replies[$0] }
            if s.listHidden {
                XCTAssertLessThanOrEqual(changed.count, Self.listResidueMax, s.name)
            } else {
                XCTAssertEqual(Array(changed.prefix(3)), [], s.name)
            }
            XCTAssertEqual(Array(taken.prefix(3)), [], s.name)
        }
    }

    func testOnePassOverRepliesWithTheTasksTagOverThreeLines() {
        let x = "Words.\nFOR_USER_NEXT: mulch\n\(Replies.spanTag)\n  carried on value"
        let once = TimelineTurnMarker.strip(x, listHidden: false)
        XCTAssertEqual(once, "Words.")
        XCTAssertEqual(TimelineTurnMarker.strip(once, listHidden: false), once)
        let replies = Self.spanReplies
        for s in Self.strips {
            let found = onEveryCore(replies.count) { let once = s.strip(replies[$0]); return s.strip(once) != once }
            let changed = replies.indices.filter { found[$0] }.map { replies[$0] }
            if s.listHidden {
                XCTAssertLessThanOrEqual(changed.count, Self.spanListResidueMax, s.name)
            } else {
                XCTAssertEqual(Array(changed.prefix(3)), [], s.name)
            }
        }
    }

    func testEveryTasksLineAndARunOfMarkersGoInOneRead() {
        let words = "Watered the beds. The hedge is cut."
        let about = "<walnut-about tasks=\"mvm0n3bu-6910\"/>"
        XCTAssertEqual(TimelineTurnMarker.strip("\(words)\n\(about)\nMulch next.\n\(about)", listHidden: false), "\(words)\nMulch next.")
        XCTAssertEqual(TimelineTurnMarker.strip("\(words)\n\(TimelineTurnMarker.tag)\n\n\(TimelineTurnMarker.tag)", listHidden: false), words)
    }
}

/// The server's seeded generator (mulberry32): the same replies every run, on both sides.
private enum Replies {
    static let words = "Watered the beds. The hedge is cut."
    /// The tasks tag written over three lines.
    static let spanTag = "<walnut-about\ntasks=\"mvm0n3bu-6910\"\n/>"
    static let shapes = [
        "Watered the beds.", "The hedge is cut.", "Mulch goes on next week?", "See /home/garden/beds.md for the plan.",
        "Here is where they stand:", "Two things. Both done.", words, "All good.", "", "", "",
        "th-1b2c3d4e5f60: working | the beds", "th-2c3d4e5f6071: done \u{00B7} the hedge", "- th-1b2c3d4e5f60: answered",
        "- th-3d4e5f607182 (compost): waits for your review", "th-1b2c3d4e5f60: needs | oak or pine?",
        "th-2c3d4e5f6071: done | see /home/garden/hedge.md", "Threads:", "## Thread status", "**Open threads**",
        "FOR_USER_STATE: working", "FOR_USER_ASK: wire or wood?", "FOR_USER_NOW: /home/garden/plan.md", "FOR_USER_BRIEF: the beds",
        "FOR_USER_NEXT: mulch", "  carried on value", "FOR_USER_STATE:", "<walnut-turn status=\"agent-ack\"/>", "<walnut-turn-status>",
        "</walnut-turn-status>", "<garden-status>", "</garden-status>", "<walnut-card thread=\"th-00000000be01\" state=\"done\" summary=\"x\"/>",
        "<walnut-about tasks=\"mvm0n3bu-6910\"/>", "[v16908844] Watered.", "```", "    indented code", "- compost the leaves", "1. dig", "---",
    ]

    static func replies(seed: Int32, count: Int, shapes: [String] = shapes) -> [String] {
        var s = UInt32(bitPattern: seed)
        func rnd() -> Double {
            s &+= 0x6d2b_79f5
            var t = (s ^ (s >> 15)) &* (1 | s)
            t = (t &+ ((t ^ (t >> 7)) &* (61 | t))) ^ t
            return Double(t ^ (t >> 14)) / 4_294_967_296
        }
        return (0..<count).map { _ in
            let n = 2 + Int(rnd() * 8)
            return (0..<n).map { _ in shapes[Int(rnd() * Double(shapes.count))] }.joined(separator: "\n")
        }
    }
}
