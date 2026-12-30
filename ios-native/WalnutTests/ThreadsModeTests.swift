import XCTest
@testable import Walnut

/// Threads modes (experiment threads_modes): the port of the server's rule of who keeps Threads
/// (`src/core/org/keeps-threads.ts`, tests/core/org/keeps-threads-ratchet.test.ts), the PATCH body
/// the `+` menu sends, and where the Threads only page's box sends a message (the web's
/// `threads-only-sends.ts`).
final class ThreadsModeTests: XCTestCase {

    private func task(_ json: String) throws -> WalnutTask {
        try JSONDecoder().decode(WalnutTask.self, from: Data(#"{"id":"t1","title":"Garden","status":"todo","phase":"IN_PROGRESS","priority":"none","project":"Home","createdAt":"2026-11-30T09:00:00Z","updatedAt":"2026-11-30T09:00:00Z"\#(json)}"#.utf8))
    }

    private func thread(_ id: String, title: String = "Seed list", opener: Bool = false, messages: String) throws -> OrgThread {
        let open = opener ? #","opener":{"text":"I opened it","at":"2026-11-30T09:00:00Z","from":"task"}"# : ""
        return try JSONDecoder().decode(OrgThread.self, from: Data(#"{"id":"\#(id)","title":"\#(title)","state":"needs","messages":\#(messages),"createdAt":"2026-11-30T09:00:00Z","updatedAt":"2026-11-30T09:00:00Z"\#(open)}"#.utf8))
    }

    func testTheModeFollowsTheServersRule() throws {
        // An ordinary task: off unless turned on, or under task_threads unless turned off.
        XCTAssertEqual(ThreadsMode.of(try task(""), everyTask: false, modes: true, on: true), .off)
        XCTAssertEqual(ThreadsMode.of(try task(#","threads_on":true"#), everyTask: false, modes: true, on: true), .on)
        XCTAssertEqual(ThreadsMode.of(try task(""), everyTask: true, modes: true, on: true), .on)
        XCTAssertEqual(ThreadsMode.of(try task(#","threads_on":false"#), everyTask: true, modes: true, on: true), .off)
        // Threads only: only while it keeps Threads, and only under the experiment.
        XCTAssertEqual(ThreadsMode.of(try task(#","threads_on":true,"threads_only":true"#), everyTask: false, modes: true, on: true), .only)
        XCTAssertEqual(ThreadsMode.of(try task(#","threads_on":true,"threads_only":true"#), everyTask: false, modes: false, on: true), .on)
        XCTAssertEqual(ThreadsMode.of(try task(#","threads_on":false,"threads_only":true"#), everyTask: false, modes: true, on: true), .off)
        // Main and a lead: on, unless turned off under the experiment; a router never.
        XCTAssertEqual(ThreadsMode.of(try task(#","org_role":"lead""#), everyTask: false, modes: true, on: true), .on)
        XCTAssertEqual(ThreadsMode.of(try task(#","org_role":"main","threads_on":false"#), everyTask: false, modes: true, on: true), .off)
        XCTAssertEqual(ThreadsMode.of(try task(#","org_role":"main","threads_on":false"#), everyTask: false, modes: false, on: true), .on)
        XCTAssertEqual(ThreadsMode.of(try task(#","org_role":"lead","threads_on":true,"threads_only":true"#), everyTask: false, modes: true, on: true), .only)
        XCTAssertEqual(ThreadsMode.of(try task(#","org_role":"router","threads_on":true"#), everyTask: true, modes: true, on: true), .off)
        // Threads off as a whole (the experiment threads): nobody keeps them, Main and a lead neither.
        for json in ["", #","threads_on":true"#, #","org_role":"main""#, #","org_role":"lead""#, #","org_role":"lead","threads_on":true,"threads_only":true"#] {
            XCTAssertEqual(ThreadsMode.of(try task(json), everyTask: true, modes: true, on: false), .off, json)
            XCTAssertFalse(ThreadsMode.keeps(try task(json), everyTask: true, modes: false, on: false), json)
        }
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

    func testASendIsFoundUnderTheThreadHoldingItsWords() throws {
        let sent = WalnutTask.parseISO("2026-11-30T10:00:00Z")!
        let older = try thread("th-old", messages: #"[{"id":"m0","at":"2026-11-30T08:00:00Z","text":"Is the seed list ready?"}]"#)
        let seeds = try thread("th-seeds", messages: #"[{"id":"m1","at":"2026-11-30T10:00:01Z","text":"Is the seed list\n ready?"}]"#)
        XCTAssertEqual(ThreadsOnlyFiling.filedUnder(text: "Is the seed list ready?", sentAt: sent, in: [older, seeds])?.id, "th-seeds",
                       "the same words said an hour before are not this send")
        XCTAssertNil(ThreadsOnlyFiling.filedUnder(text: "Repaint the shed", sentAt: sent, in: [older, seeds]))
    }

    func testAMergeIsFoundWhetherTheMergedThreadIsClosedOrGone() throws {
        func t(_ id: String, closed: Bool = false, was: [String]? = nil) throws -> OrgThread {
            let c = closed ? #","closed":{"how":"dropped","at":"2026-11-30T10:00:00Z","by":"node"}"# : ""
            let w = was.map { ",\"was\":[" + $0.map { "\"\($0)\"" }.joined(separator: ",") + "]" } ?? ""
            return try JSONDecoder().decode(OrgThread.self, from: Data(#"{"id":"\#(id)","title":"T \#(id)","state":"working","messages":[],"createdAt":"2026-11-30T09:00:00Z","updatedAt":"2026-11-30T09:00:00Z"\#(c)\#(w)}"#.utf8))
        }
        let old = [try t("a"), try t("b"), try t("c")]
        // b kept as a closed record (newer servers), c gone from the read (older servers): both merged into a.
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
