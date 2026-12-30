import Foundation

/// WordsBackDecisions (desktop/WordsBackDecisions.swift): which file counts as taken in, when the console waits,
/// when a notice shows and when its OK counts. No app, page or script: each case says what those answer.
@main
struct WordsBackTests {
    typealias Decisions = WordsBackDecisions
    static let day: TimeInterval = 86_400
    static let written = Date(timeIntervalSince1970: 1_000_000)
    static let first = "100 1000000.000000001"
    static let later = "120 1000005.000000001"

    static func said(_ json: String) -> Decisions.Said { try! JSONDecoder().decode(Decisions.Said.self, from: Data(json.utf8)) }
    static let allIn = said(#"{"after":"begin","holds":false,"ports":[],"settled":true}"#)
    static let notYet = said(#"{"after":"begin","holds":false,"ports":[],"settled":false}"#)
    static let words = #""notice":{"id":7,"message":"1 unsent draft was kept as text files.","detail":"d","show":"/made-up"}"#

    /// The next start of the app: only what was saved is left.
    static func start(_ d: Decisions?, _ sign: String?, version: String = "1", now: Date = written) -> (Decisions, Bool) {
        var next = Decisions(try! JSONDecoder().decode(Decisions.Saved.self, from: JSONEncoder().encode(d?.saved ?? .init())))
        let runs = next.begin(sign: sign, version: version, folder: "/made-up", now: now)
        return (next, runs)
    }

    static func main() {
        // Nothing to take in: no script, and the console does not wait.
        do {
            let (d, runs) = start(nil, nil)
            precondition(!runs && d.next(port: 3456) == .open && d.done)
        }

        // The file that counts as taken is the one there was before the script read it.
        do {
            var (d, runs) = start(nil, first)
            precondition(runs && d.running && d.next(port: 3456) == .wait && !d.done)
            // The other app, still quitting, writes `later` here.
            d.heard(allIn)
            precondition(d.saved.taken == first && d.next(port: 3456) == .open && d.done)
            precondition(start(d, later).1)
            precondition(!start(d, first).1)
            // A month later it is looked at once more, for then the file goes.
            precondition(start(d, first, now: written.addingTimeInterval(32 * day)).1)
        }

        // What was left to do is done at the next start, though the file is the same, or gone.
        do {
            var (d, _) = start(nil, first)
            d.heard(notYet)
            precondition(d.saved.taken == nil && d.saved.open)
            precondition(start(d, first).1 && start(d, nil).1)
        }

        // The OK is heard: the script stays until it is written down, and only then nothing is left.
        do {
            var (d, _) = start(nil, first)
            d.heard(said(#"{"after":"begin","holds":false,"ports":[],"settled":false,\#(words)}"#))
            precondition(!d.done && d.toShow() == nil)
            d.opens()
            let shown = d.toShow()!
            precondition(shown.show == "/made-up" && !d.done && d.toShow() == nil)
            // A later one comes while it is on the screen: the OK is this one's only.
            d.heard(said(#"{"after":"beforeConsole","holds":false,"ports":[],"settled":false,"notice":{"id":8,"message":"m","detail":"d"}}"#))
            precondition(d.toShow() == nil && d.answered(shown, pressed: true) == 7)
            let later = d.toShow()!
            precondition(!d.done && d.answered(later, pressed: true) == 8)
            d.heard(said(#"{"after":"seen","holds":false,"ports":[],"settled":true}"#))
            precondition(d.done && d.saved.taken == first && !d.saved.open && !start(d, first).1)
        }
        // A window that closes under it is no answer: nothing is written, and the next start says it again.
        do {
            var (d, _) = start(nil, first)
            d.heard(said(#"{"after":"begin","holds":false,"ports":[],"settled":false,\#(words)}"#))
            d.opens()
            precondition(d.answered(d.toShow()!, pressed: false) == nil && d.saved.open && start(d, first).1)
        }

        // The import ends before the server is there: the notice waits for the console, however late that is.
        do {
            var (d, _) = start(nil, first)
            d.heard(said(#"{"after":"begin","holds":false,"ports":[],"settled":false,\#(words)}"#))
            precondition(d.next(port: 3456) == .open && d.toShow() == nil && !d.done)
            d.opens()
            precondition(d.toShow() != nil)
        }
        // And one that comes after the console shows then.
        do {
            var (d, _) = start(nil, first)
            d.tooLong()
            precondition(d.next(port: 3456) == .open && !d.done)
            d.opens()
            precondition(d.toShow() == nil)
            d.heard(said(#"{"after":"begin","holds":false,"ports":[],"settled":false,\#(words)}"#))
            precondition(d.toShow() != nil && d.saved.tries == 0)
        }

        // The server is asked once, before its console opens.
        let held = said(#"{"after":"begin","holds":true,"ports":[3456],"settled":false}"#)
        do {
            var (d, _) = start(nil, first)
            d.heard(held)
            precondition(d.next(port: 3456) == .ask(server: true))
            d.asks(port: 3456)
            precondition(d.next(port: 3456) == .wait)
            d.heard(said(#"{"after":"beforeConsole","holds":false,"ports":[],"settled":false}"#))
            precondition(d.next(port: 3456) == .open)
        }
        // The drafts of another port: this server has nothing to say of them, and is not waited for.
        do {
            var (d, _) = start(nil, first)
            d.heard(held)
            precondition(d.next(port: 4567) == .ask(server: false))
            d.asks(port: 4567)
            d.heard(said(#"{"after":"beforeConsole","holds":true,"ports":[3456],"settled":false}"#))
            precondition(d.next(port: 4567) == .open && d.next(port: 3456) == .ask(server: true) && !d.done)
        }
        // Whatever hangs, the console opens, and nothing of this start holds one again.
        do {
            var (d, _) = start(nil, first)
            d.heard(held)
            d.asks(port: 3456)
            d.waitedLongEnough()
            precondition(d.next(port: 3456) == .open && d.next(port: 4567) == .open)
        }

        // A script that never says a word is started three times for one file, then left, and that is said until the OK.
        do {
            var d: Decisions?
            for _ in 1...3 {
                var (next, runs) = start(d, first)
                precondition(runs)
                next.ended()
                precondition(next.next(port: 3456) == .open && next.done)
                d = next
            }
            var (fourth, runs) = start(d, first)
            precondition(!runs && fourth.next(port: 3456) == .open)
            fourth.opens()
            let shown = fourth.toShow()!
            precondition(fourth.answered(shown, pressed: false) == nil && start(fourth, first).0.notice != nil)
            precondition(fourth.answered(shown, pressed: true) == nil)
            let (fifth, again) = start(fourth, first)
            precondition(!again && fifth.notice == nil && fifth.done)
            // Another file, or another version of this app, is tried again.
            precondition(start(fourth, later).1 && start(fourth, first, version: "2").1)
        }
        // A quit before it answered is no failed start.
        do {
            var d: Decisions?
            for _ in 1...5 {
                var (next, runs) = start(d, first)
                precondition(runs)
                next.quits()
                precondition(next.saved.tries == 0)
                d = next
            }
        }
        // So is one that says that it failed. One that works again is counted from the start.
        do {
            var (d, _) = start(nil, first)
            d.heard(said(#"{"after":"begin","holds":false,"ports":[],"settled":false,"failed":true}"#))
            precondition(d.saved.tries == 1 && d.saved.open)
            (d, _) = start(d, first)
            precondition(d.saved.tries == 2)
            d.heard(allIn)
            precondition(d.saved.tries == 0)
        }

        print("words-back-tests: ok")
    }
}
