import XCTest
@testable import Walnut

/// Threads modes (experiment threads_modes): the port of the server's rule of who keeps Threads
/// (`src/core/org/keeps-threads.ts`, tests/core/org/keeps-threads-ratchet.test.ts), the PATCH body
/// the `+` menu sends, and where the Threads only page's box sends a message (the web's
/// `threads-only-sends.ts`).
final class ThreadsModeTests: XCTestCase {

    private func task(_ json: String) throws -> WalnutTask {
        try JSONDecoder().decode(WalnutTask.self, from: Data(#"{"id":"t1","title":"Trip","status":"todo","phase":"IN_PROGRESS","priority":"none","project":"Home","createdAt":"2026-11-30T09:00:00Z","updatedAt":"2026-11-30T09:00:00Z"\#(json)}"#.utf8))
    }

    private func thread(_ id: String, title: String = "Beach hotel", opener: Bool = false, messages: String) throws -> OrgThread {
        let open = opener ? #","opener":{"text":"I opened it","at":"2026-11-30T09:00:00Z","from":"task"}"# : ""
        return try JSONDecoder().decode(OrgThread.self, from: Data(#"{"id":"\#(id)","title":"\#(title)","state":"needs","messages":\#(messages),"createdAt":"2026-11-30T09:00:00Z","updatedAt":"2026-11-30T09:00:00Z"\#(open)}"#.utf8))
    }

    func testTheModeFollowsTheServersRule() throws {
        // An ordinary task: off unless turned on, or under task_threads unless turned off.
        XCTAssertEqual(ThreadsMode.of(try task(""), everyTask: false, modes: true), .off)
        XCTAssertEqual(ThreadsMode.of(try task(#","threads_on":true"#), everyTask: false, modes: true), .on)
        XCTAssertEqual(ThreadsMode.of(try task(""), everyTask: true, modes: true), .on)
        XCTAssertEqual(ThreadsMode.of(try task(#","threads_on":false"#), everyTask: true, modes: true), .off)
        // Threads only: only while it keeps Threads, and only under the experiment.
        XCTAssertEqual(ThreadsMode.of(try task(#","threads_on":true,"threads_only":true"#), everyTask: false, modes: true), .only)
        XCTAssertEqual(ThreadsMode.of(try task(#","threads_on":true,"threads_only":true"#), everyTask: false, modes: false), .on)
        XCTAssertEqual(ThreadsMode.of(try task(#","threads_on":false,"threads_only":true"#), everyTask: false, modes: true), .off)
        // Main and a lead: on, unless turned off under the experiment; a router never.
        XCTAssertEqual(ThreadsMode.of(try task(#","org_role":"lead""#), everyTask: false, modes: true), .on)
        XCTAssertEqual(ThreadsMode.of(try task(#","org_role":"main","threads_on":false"#), everyTask: false, modes: true), .off)
        XCTAssertEqual(ThreadsMode.of(try task(#","org_role":"main","threads_on":false"#), everyTask: false, modes: false), .on)
        XCTAssertEqual(ThreadsMode.of(try task(#","org_role":"lead","threads_on":true,"threads_only":true"#), everyTask: false, modes: true), .only)
        XCTAssertEqual(ThreadsMode.of(try task(#","org_role":"router","threads_on":true"#), everyTask: true, modes: true), .off)
        XCTAssertFalse(ThreadsMode.offered(try task(#","org_role":"router""#)))
        XCTAssertTrue(ThreadsMode.offered(try task(#","org_role":"main""#)))
        XCTAssertTrue(ThreadsMode.offered(try task("")))
        XCTAssertFalse(ThreadsMode.offered(nil))
    }

    func testTheBodyClearsThreadsOnlyWithAnExplicitNull() throws {
        func body(_ m: ThreadsMode) throws -> [String: Any] {
            try JSONSerialization.jsonObject(with: JSONEncoder().encode(ThreadsModeBody(mode: m))) as! [String: Any]
        }
        let off = try body(.off)
        XCTAssertEqual(off["threads_on"] as? Bool, false)
        XCTAssertTrue(off["threads_only"] is NSNull, "Off must send threads_only: null, not leave it out")
        let on = try body(.on)
        XCTAssertEqual(on["threads_on"] as? Bool, true)
        XCTAssertTrue(on["threads_only"] is NSNull)
        let only = try body(.only)
        XCTAssertEqual(only["threads_on"] as? Bool, true)
        XCTAssertEqual(only["threads_only"] as? Bool, true)
    }

    func testTheRowReadsWhatTheServerSaysAndOlderRowsReadOn() throws {
        XCTAssertEqual(try task(#","threads_only":true"#).threadsOnly, true)
        XCTAssertNil(try task("").threadsOnly)
    }

    func testAShortRemarkIsOnlyAPlainYesNoOrThanks() {
        for yes in ["ok", "OK thanks", "  sounds good. ", "yes, do it!", "\u{597D}\u{7684}\u{FF0C}\u{5C31}\u{8FD9}\u{4E48}\u{529E}", "\u{8C22}\u{8C22}"] {
            XCTAssertTrue(ThreadsOnlyFiling.isShortRemark(yes), yes)
        }
        for no in ["", "ok?", "/compact", "is it refundable", "ok book the car", String(repeating: "ok ", count: 20),
                   "\u{597D}\u{7684}\u{FF0C}\u{9152}\u{5E97}\u{600E}\u{4E48}\u{6837}"] {
            XCTAssertFalse(ThreadsOnlyFiling.isShortRemark(no), no)
        }
    }

    func testAShortRemarkAnswersTheOpenCardOnlyWhileItWaitsOnHim() {
        let needs = ThreadsOnlyOpen(id: "th-1", needs: true)
        XCTAssertEqual(ThreadsOnlyFiling.target("ok", open: needs), "th-1")
        XCTAssertNil(ThreadsOnlyFiling.target("ok", open: ThreadsOnlyOpen(id: "th-1", needs: false)))
        XCTAssertNil(ThreadsOnlyFiling.target("ok", open: nil))
        XCTAssertNil(ThreadsOnlyFiling.target("Is the hotel refundable?", open: needs))
    }

    func testASendIsFoundUnderTheThreadHoldingItsWords() throws {
        let sent = WalnutTask.parseISO("2026-11-30T10:00:00Z")!
        let older = try thread("th-old", messages: #"[{"id":"m0","at":"2026-11-30T08:00:00Z","text":"Is the hotel refundable?"}]"#)
        let hotel = try thread("th-hotel", messages: #"[{"id":"m1","at":"2026-11-30T10:00:01Z","text":"Is the hotel\n refundable?"}]"#)
        XCTAssertEqual(ThreadsOnlyFiling.filedUnder(text: "Is the hotel refundable?", threadId: nil, sentAt: sent, in: [older, hotel])?.id, "th-hotel",
                       "the same words said an hour before are not this send")
        XCTAssertNil(ThreadsOnlyFiling.filedUnder(text: "Book a car", threadId: nil, sentAt: sent, in: [older, hotel]))
        XCTAssertEqual(ThreadsOnlyFiling.filedUnder(text: "ok", threadId: "th-old", sentAt: sent, in: [older, hotel])?.id, "th-old")
    }

    func testAMergeIsFoundWhetherTheMergedThreadIsClosedOrGone() throws {
        func t(_ id: String, closed: Bool = false, was: [String]? = nil) throws -> OrgThread {
            let c = closed ? #","closed":{"how":"dropped","at":"2026-11-30T10:00:00Z","by":"node"}"# : ""
            let w = was.map { ",\"was\":[" + $0.map { "\"\($0)\"" }.joined(separator: ",") + "]" } ?? ""
            return try JSONDecoder().decode(OrgThread.self, from: Data(#"{"id":"\#(id)","title":"T \#(id)","state":"working","messages":[],"createdAt":"2026-11-30T09:00:00Z","updatedAt":"2026-11-30T09:00:00Z"\#(c)\#(w)}"#.utf8))
        }
        let old = [try t("a"), try t("b"), try t("c")]
        // b kept as a closed record (the server since 2026-11-29), c gone from the read: both merged into a.
        let new = [try t("a", was: ["b", "c"]), try t("b", closed: true)]
        let found = ThreadsOnlyFiling.merges(old: old, new: new).map { "\($0.gone.id)>\($0.into.id)" }
        XCTAssertEqual(found, ["b>a", "c>a"])
        // Closed with nobody naming it in `was`: a close, not a merge.
        XCTAssertTrue(ThreadsOnlyFiling.merges(old: old, new: [try t("a"), try t("b", closed: true)]).isEmpty)
        // Already closed before: nothing new.
        XCTAssertTrue(ThreadsOnlyFiling.merges(old: [try t("b", closed: true)], new: new).isEmpty)
    }

    func testAMergedThreadNamesWhatItTookIn() throws {
        let t = try JSONDecoder().decode(OrgThread.self, from: Data(#"{"id":"th-a","title":"A","state":"working","messages":[],"createdAt":"2026-11-30T09:00:00Z","updatedAt":"2026-11-30T09:00:00Z","was":["th-b"]}"#.utf8))
        XCTAssertEqual(t.was, ["th-b"])
    }
}
