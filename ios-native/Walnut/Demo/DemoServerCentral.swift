import Foundation
import UIKit

// The demo's CEO (experiment `voice_central`), for UI tests only: a Debug build launched with
// `-walnut.debug.demoExperiments voice_central,voice_conversation,...` has a Main task with a session of its own,
// so the Chat page's voice key opens it. `-walnut.debug.demoCentral` says what happens there:
//  - `reports`: one task's report comes a few seconds after the page opens, and two more once Walnut is left.
//  - `busy`: once Walnut is left, the CEO answers a VP, and that takes it a while.
// Without the experiment (and in every Release build) the demo is unchanged.
enum DemoCentral {
    static let taskID = "t-ceo"
    static let sessionID = "s-ceo"

    static var isOn: Bool { DemoFixtures.debugExperiments["voice_central"] == true }
    static var plays: String? {
        #if DEBUG
        isOn ? UserDefaults.standard.string(forKey: "walnut.debug.demoCentral") : nil
        #else
        nil
        #endif
    }

    /// What a turn answers: the person, a VP, or a task's report.
    struct Line {
        let messageID: String
        var text = ""
        var taskReport = false

        var frame: [String: Any] {
            var frame: [String: Any] = ["messageIds": [messageID]]
            if taskReport { frame["taskReport"] = true }
            return frame
        }

        func row(at time: String) -> SessionTranscript.Message {
            var row = SessionTranscript.Message(role: "user", text: text, timestamp: time, kind: nil, sentBy: "walnut")
            row.walnutMessageId = messageID
            if taskReport { row.taskReport = true }
            return row
        }
    }

    static func add(to state: inout DemoState, _ c: DemoClock) {
        guard isOn else { return }
        state.tasks.append(DemoTask(
            id: taskID, title: "Main", phase: "WAITING", priority: "none", project: "",
            createdAt: c.hoursAgo(40), updatedAt: c.minutesAgo(3), pinned: false, orgRole: "main"))
        state.sessions.append(DemoSession(
            id: sessionID, title: "CEO", taskId: taskID, host: "", processStatus: "idle",
            model: DemoFixtures.mainModel, mode: "bypass", startedAt: c.hoursAgo(40), lastActiveAt: c.minutesAgo(3),
            cwd: DemoFixtures.macCodeRoot,
            transcript: [
                .init(role: "user", text: "Who looks after the pricing page?", timestamp: c.minutesAgo(5), kind: nil),
                .init(role: "assistant", text: "The Acme Website VP does. The new layout is in review, and it needs a photo from you.",
                      timestamp: c.minutesAgo(4.8), kind: nil),
            ]))
    }

    static let answer = DemoReplies.Session(
        thinking: "The team's lists came with the message.",
        tool: .init(name: "Bash", detail: "Send it to the Docs VP", input: "walnut task send", result: "Sent."),
        text: "I gave the search guide to the Docs VP, and I will tell you when it is out. One thing needs you: the photo for the pricing page.")

    static let reports = [
        DemoReplies.Session(
            thinking: "The Pebble VP says the crash is fixed.",
            tool: .init(name: "Bash", detail: "Read the task's report", input: "walnut task get", result: "Fixed and tested."),
            text: "The shared album crash is fixed. The fix is in the next release, and nothing is asked of you."),
        DemoReplies.Session(
            thinking: "The pricing page is done.",
            tool: .init(name: "Bash", detail: "Read the task's report", input: "walnut task get", result: "Live."),
            text: "The pricing page is live with the new photo."),
        DemoReplies.Session(
            thinking: "The search guide is written.",
            tool: .init(name: "Bash", detail: "Read the task's report", input: "walnut task get", result: "Three pages."),
            text: "The search guide has three pages now. The second one still needs a picture."),
    ]

    static let forAVP = DemoReplies.Session(
        thinking: "The Pebble VP asks which release the fix goes in.",
        tool: .init(name: "Bash", detail: "Read the release plan", input: "walnut task list", result: "2.4 is due on Friday."),
        text: "Put the crash fix in 2.4. The search work can wait for 2.5.")

    /// Once for each launch: what `plays` asks for.
    @MainActor private static var started = false
    @MainActor private static var watch: NSObjectProtocol?

    /// The CEO's page opened.
    static func pageOpened(_ server: DemoServer) {
        guard let plays else { return }
        Task { @MainActor in
            guard !started else { return }
            started = true
            if plays == "reports" { server.schedule(after: 6) { server.reportToCEO(reports[0], number: 0) } }
            watch = NotificationCenter.default.addObserver(
                forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
            ) { _ in
                MainActor.assumeIsolated {
                    if let watch { NotificationCenter.default.removeObserver(watch) }
                    // No open microphone keeps a simulator's Walnut running behind other apps.
                    let time = VoiceBackgroundTime("demo-ceo")
                    Task { @MainActor in
                        try? await Task.sleep(for: .seconds(25))
                        time.end()
                    }
                    if plays == "reports" {
                        server.schedule(after: 1) { server.reportToCEO(reports[1], number: 1) }
                        server.schedule(after: 5) { server.reportToCEO(reports[2], number: 2) }
                    } else {
                        server.takeAtTheCEO(.init(messageID: "qm-vp", text: "Which release does the crash fix go in?"), forAVP, toolSeconds: 22)
                    }
                }
            }
        }
    }
}

extension DemoServer {
    func reportToCEO(_ reply: DemoReplies.Session, number: Int) {
        takeAtTheCEO(.init(messageID: "qm-report-\(number)", text: "A task finished.", taskReport: true), reply)
    }

    /// The CEO takes a line nobody on this phone sent; behind the turn in flight, a moment later.
    func takeAtTheCEO(_ line: DemoCentral.Line, _ reply: DemoReplies.Session, toolSeconds: TimeInterval = 0.9) {
        guard beginSessionTurn(DemoCentral.sessionID, text: line.text, line: line) else {
            schedule(after: 1) { self.takeAtTheCEO(line, reply, toolSeconds: toolSeconds) }
            return
        }
        playSessionTurn(DemoCentral.sessionID, reply: reply, line: line, toolSeconds: toolSeconds)
    }
}
