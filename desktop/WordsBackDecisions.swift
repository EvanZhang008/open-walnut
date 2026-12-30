import Foundation

/// What WordsBack.swift decides: whether there is something to take in, which file counts as taken, when the
/// console waits and for what, when a notice shows, and when its OK counts. No page, file or script here.
///
/// Foundation only, so tests/desktop/words-back-tests.swift compiles it alone.
struct WordsBackDecisions {
    /// Kept across starts.
    struct Saved: Codable, Equatable {
        /// The export all of which is in, by its size and time (`sign`).
        var taken: String?
        /// An earlier start left something to do.
        var open = false
        /// The export the script was last started for, and how often it was without a word from it.
        var tried: String?
        var tries = 0
        /// The person knows that this export is left alone.
        var toldLeft = false
    }
    struct Notice: Equatable {
        var message: String
        var detail: String
        var show: String?
        /// The script has to hear of the OK, by this number. nil: the notice is this app's own.
        var id: Int?
    }
    /// The answer of the script (move/swift/app.ts).
    struct Said: Decodable {
        enum After: String, Decodable { case begin, beforeConsole, seen }
        struct Words: Decodable { var id: Int; var message: String; var detail: String; var show: String? }
        var after: After
        var holds: Bool
        var ports: [Int]
        var settled: Bool
        var failed: Bool?
        var notice: Words?
    }
    enum Next: Equatable {
        case wait
        /// The script is asked first; with `server`, given what the server at that port has.
        case ask(server: Bool)
        case open
    }

    /// A script that says nothing costs the whole wait at each start, so it is not started for one file more often than this.
    static let starts = 3
    static func left(_ folder: String) -> Notice {
        Notice(message: "The unsent drafts of the new Walnut app could not be moved.", detail: "Walnut tried at \(starts) starts. They are kept in the folder shown here.", show: folder)
    }

    private(set) var saved: Saved
    /// The script takes the words in.
    private(set) var running = false
    /// It was started, and said nothing yet. That may come after its time was up, and still counts.
    private var owes = false
    /// The server's answer is on the way, or what it would wipe is being written to files.
    private(set) var asking = false
    private(set) var showing = false
    private(set) var notice: Notice?
    /// The export as it was before the script read it. A later one is not signed for.
    private var signed: String?
    private var holds = false
    private var ports: [Int] = []
    private var asked: Int?
    /// The console waited as long as it may: nothing of this start holds one again.
    private var passes = false
    private var consoleOpen = false

    init(_ saved: Saved) { self.saved = saved }

    /// A file that is all in is looked at again once it is a month old, for then it goes (steps.ts).
    private func hasWork(_ sign: String?, now: Date) -> Bool {
        if saved.open { return true }
        guard let sign else { return false }
        if sign != saved.taken { return true }
        let written = sign.split(separator: " ").last.flatMap { Double($0) } ?? 0
        return now.timeIntervalSince1970 - written > 31 * 86_400
    }

    /// True: the script starts. `sign`: the export now, before the script reads it. `version`: of this app; another one tries again.
    mutating func begin(sign: String?, version: String, folder: String, now: Date = Date()) -> Bool {
        guard hasWork(sign, now: now) else { return false }
        let this = "\(sign ?? "no file") \(version)"
        if saved.tried != this { saved.tried = this; saved.tries = 0; saved.toldLeft = false }
        guard saved.tries < Self.starts else {
            if !saved.toldLeft { notice = Self.left(folder) }
            return false
        }
        saved.tries += 1
        signed = sign
        running = true
        owes = true
        return true
    }

    mutating func heard(_ said: Said) {
        switch said.after {
        case .begin:
            running = false
            owes = false
            if said.failed != true { saved.tries = 0 }
        case .beforeConsole: asking = false
        case .seen: break
        }
        saved.open = !said.settled
        if said.settled { saved.taken = signed }
        holds = said.holds
        ports = said.ports
        // It says all that was not answered yet, so it takes the place of one that waits.
        if let n = said.notice { notice = Notice(message: n.message, detail: n.detail, show: n.show, id: n.id) }
    }
    /// Its time is up. It still says how far it came.
    mutating func tooLong() { running = false }
    /// It threw, or was not there: no word comes.
    mutating func ended() { running = false; owes = false }

    /// The person quits. A script that had no time to answer did not fail; one that ends the app never comes here, and counts.
    mutating func quits() { if owes, running { saved.tries -= 1 } }

    func next(port: Int) -> Next {
        if passes { return .open }
        if running || asking { return .wait }
        return holds && asked != port ? .ask(server: ports.contains(port)) : .open
    }
    mutating func asks(port: Int) { asked = port; asking = true }
    mutating func waitedLongEnough() { passes = true }
    mutating func opens() { consoleOpen = true }

    /// What to show now, once. It waits for a console to be behind it, whenever it was said.
    mutating func toShow() -> Notice? {
        guard consoleOpen, !showing, let now = notice else { return nil }
        notice = nil
        showing = true
        return now
    }
    /// The notice is gone. `pressed`: by a button; a window that closed under it is no answer, and the next start says it again.
    /// The number the script has to hear.
    mutating func answered(_ shown: Notice, pressed: Bool) -> Int? {
        showing = false
        guard pressed else { return nil }
        if shown.id == nil { saved.toldLeft = true }
        return shown.id
    }

    /// Nothing more is asked of the script at this start. Not before the OK: that is written by it.
    var done: Bool { !owes && !asking && !holds && notice == nil && !showing }
}
