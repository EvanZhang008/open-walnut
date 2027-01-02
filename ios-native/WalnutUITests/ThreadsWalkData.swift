import XCTest

/// The walk's threads, all invented, kept as the server keeps them: his messages, each with the agent's
/// answers under it (`replies`), what he did on each (`acted`), and his presses for their Undo. The
/// status of every message and card is worked out from those (server thread-status5.ts).
final class WalkData: @unchecked Sendable {
    static let taskID = ChatPlaceFixtureServer.askTaskID
    static let sessionID = ChatPlaceFixtureServer.askSessionID
    /// Newest first: the long card, the decision, the table, the Chinese title, then a card that needs him,
    /// nine at work or done, and another that needs him.
    static let long = "th-7e0000a1", counter = "th-7e0000a2", table = "th-7e0000a3", chinese = "th-7e0000a4"
    static let boat = "th-7e0000a5", bike = "th-7e0000af"
    /// Asks him with no choices: only his own words answer it.
    static let openQuestion = "th-7e0000b1"
    /// One question of his in two messages, and one with a title alone.
    static let boatAbout = "Which day the small boat is free, and how many people and dogs it takes"
    static let boatWords = ["Is the small boat free in June?", "How many can sail on it?"], bikeWords = "Why does the blue bike skip gears?"
    /// The lighter page's own: the long reply, and a card that comes while he looks.
    static let essay = "th-7e0000d1", arrival = "th-7e0000d2"
    static let essayTitle = "How each bed is watered", essayEnd = "That is all of it: nine beds, about an hour on a dry day."
    static let arrivalTitle = "Deck chairs for the lawn"
    static let boatTitle = "Plan the boat trip in June", bikeTitle = "Blue bike skips gears"
    static let resultWords = "The oak top is ordered"
    static let lateWords = "The shop also has brass hinges"

    static func iso(_ minutesAgo: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    /// One message of the agent, under the request it is kept with.
    private struct Said {
        let id: String, name: String, kind: String
        var at: String, text: String
        var options: [String] = []
        var acted: (at: String, how: String)?
        /// Put aside alone, until then.
        var snoozed: String?
        /// It waits for him now.
        var waits: Bool { acted == nil && snoozed == nil }
        /// His decision, still to make.
        var decides: Bool { kind == "ask" && waits }
    }

    /// One message of his. `req`: its number, none for his choice, which asks nothing.
    private struct Asked {
        let id: String, at: String, text: String
        var req: Int?
        var re: String?
        /// The one message he wrote it on, by its id.
        var replyTo: String?
        /// The send's own id, which the server keeps on what it files.
        var key: String?
        var replies: [Said] = []
    }

    private struct Card {
        let id: String, title: String
        var latest: String
        var state: String
        var asked: [Asked]
        var options: [[String: Any]] = []
        var doneAt: String?
        var closed: String?
        /// Its agent closed it and said why, with its last reply not read.
        var closedWhy: String?
        var presses: [(at: String, boxes: [String])] = []
        /// What the agent calls his questions: which of `asked` are one, by place (server requests-served.ts).
        var requests: [(asked: [Int], title: String, about: String?)] = []

        var unread: Bool { asked.contains { $0.replies.contains(where: \.waits) } }
        var aside: Bool { asked.contains { $0.replies.contains { $0.acted == nil && $0.snoozed != nil } } }
        var owed: Bool { asked.contains { $0.req != nil && $0.replies.isEmpty } }
        var updated: String { asked.flatMap { [$0.at] + $0.replies.map(\.at) }.max() ?? WalkData.iso(0) }
    }

    private let lock = NSLock()
    private var made = 0
    private var cards: [Card] = []

    /// The lighter page (`ThreadsLightUITests`): its switch is on, and beside the walk's cards stand a reply of about 900
    /// words and a twelfth request on the long card. `only`: Threads take the chat's place; else they are a sheet over it,
    /// off till the session's menu turns them on, which a task that leads another offers.
    private let light: Bool, only: Bool
    private var threadsOn: Bool
    /// The threads he pressed Watch on.
    private var watches: [String] = []
    /// What he watches now, by card (`watched`), and the news on one of them, as the server marks it.
    private var eyes: [String: [String: String]] = [:]
    func newsOnWatched(_ id: String, _ latest: String) {
        locked {
            guard let c = cards.firstIndex(where: { $0.id == id }) else { return }
            cards[c].latest = latest
            eyes[id]?["newsAt"] = Self.iso(0)
        }
    }
    var watched: [String] { locked { watches } }

    /// `snoozed`: one card is all there is, its reply put aside for three hours.
    /// `held`: the kitchen counter's question is a decision letter's, and the boat's name a choice on a Board.
    /// `keeps`: the only cards there are. `acks`: the server closes a question he acknowledges, and says so.
    /// `threes`: two cards, one whose answer asks three things and one its agent closed.
    init(light: Bool = false, only: Bool = true, snoozed: Bool = false, held: Bool = false, acks: Bool = false, keeps: [String]? = nil, threes: Bool = false) {
        self.held = held
        self.acks = acks
        self.light = light
        self.only = only
        threadsOn = only
        cards = invented()
        if light { cards = lighter(cards) }
        if let keeps { cards = cards.filter { keeps.contains($0.id) } }
        if threes { cards = several() }
        guard snoozed else { return }
        cards = cards.filter { $0.id == Self.bike }
        cards[0].asked[0].replies[0].snoozed = Self.iso(-180)
    }

    /// What waits for him: his decisions, and the replies he has not read.
    var waits: (decide: Int, read: Int) {
        locked {
            let all = cards.filter { $0.closed == nil }.flatMap(\.asked).flatMap(\.replies)
            return (all.filter(\.decides).count, all.filter { $0.waits && !$0.decides }.count)
        }
    }

    private let held: Bool
    private let acks: Bool
    private var written: [[String: Any]] = []
    /// What he sent from the cards, as it came.
    var sends: [[String: Any]] { locked { written } }
    private var decided: [[String: String]] = []
    /// His answers to the letter and to the Board, each with where it came.
    var answers: [[String: String]] { locked { decided } }
    private static let names = [["value": "heron", "label": "Grey Heron"], ["value": "tern", "label": "Marsh Tern"]]
    /// What a held card carries in place of choices of its own.
    private func holds(_ id: String) -> [String: Any]? {
        guard held, let c = cards.first(where: { $0.id == id }) else { return nil }
        if id == Self.counter {
            let options = c.options.map { o in ["id": o["id"]!, "label": o["label"]!, "description": o["detail"]!, "recommended": o["recommended"]!] }
            return ["letter": ["id": "lt-counter", "task": "task-kitchen", "options": options] as [String: Any]]
        }
        return id == Self.openQuestion ? ["choice": ["board": "task-boats", "id": "c-name", "options": Self.names, "recommended": "tern"] as [String: Any]] : nil
    }
    /// An answer that came to the letter or the Board, kept on its card as the server keeps it.
    private func decides(_ id: String, _ path: String, _ said: String?) {
        locked { decided.append(["path": path, "said": said ?? ""]) }
        send(["threadId": id, "text": said ?? ""])
    }

    private var away = false
    private var refused: [[String: Any]] = []
    /// The Mac behind the companion goes away or comes back: reads still answer, from the companion's own
    /// copy, which knows nothing of a press the Mac never got; every write is a 503.
    func macIsAway(_ on: Bool) { locked { away = on } }
    private var gone = false
    private var banked: [[String: Any]] = []
    /// The Mac is out of the companion's reach for longer: the list cannot be read either, and what he writes is held for the Mac.
    func macIsGone(_ on: Bool) {
        let back = locked { () -> [[String: Any]] in
            gone = on
            away = on
            defer { if !on { banked = [] } }
            return on ? [] : banked
        }
        for json in back { send(json) }
    }
    /// What the companion holds, in the order it came.
    var heldForTheMac: [[String: Any]] { locked { banked } }
    fileprivate func holdsForTheMac(_ json: [String: Any]) -> Bool { locked { if gone { banked.append(json) }; return gone } }
    fileprivate var isGone: Bool { locked { gone } }
    private var cut = false
    /// Nothing he does gets through, his words neither: the list can be read, and says what it said before.
    func takesNothing(_ on: Bool) { locked { cut = on; away = on } }
    fileprivate func turnsAway(_ method: String, _ json: [String: Any]) -> Bool {
        locked { if cut, method != "GET" { refused.append(json); return true }; return false }
    }
    /// Every message that reached his Mac, in its order.
    var arrived: [String] { locked { said } }
    private var said: [String] = []
    fileprivate func arrives(_ json: [String: Any]) { locked { said.append(json["text"] as? String ?? "") } }

    /// The shed's card has its Description.
    var described = false

    /// How many writes were turned away so far.
    var turnedAway: Int { locked { refused.count } }
    fileprivate func refusesAWrite(_ json: [String: Any]) -> Bool {
        locked { if away { refused.append(json) }; return away }
    }
    /// How many presses card `id` holds, and how many of its replies he has not read.
    func presses(_ id: String) -> Int { locked { cards.first { $0.id == id }?.presses.count ?? 0 } }
    func unread(_ id: String) -> Int {
        locked { cards.first { $0.id == id }?.asked.flatMap(\.replies).filter { $0.acted == nil }.count ?? 0 }
    }

    private func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }
    private func newID(_ kind: String) -> String { made += 1; return "\(kind)-" + String(format: kind == "rp" ? "%012x" : "%06x", 0xa10000 + made) }

    // MARK: The data

    private func ask(_ req: Int, _ ago: Double, _ text: String, _ replies: Said...) -> Asked {
        Asked(id: newID("tm"), at: Self.iso(ago), text: text, req: req, replies: replies)
    }

    private func say(_ name: String, _ ago: Double, _ text: String, kind: String = "answer", read: Bool = false) -> Said {
        Said(id: newID("rp"), name: name, kind: kind, at: Self.iso(ago), text: text, acted: read ? (at: Self.iso(ago - 0.5), how: "ack") : nil)
    }

    private func invented() -> [Card] {
        let handled: [(String, String)] = [
            ("Can the old shed stay where it is?", "Yes. The slab is level and dry, so the new walls can stand on it."),
            ("How much wood do we need?", "Eighteen boards for the walls and six beams:\n\n- **Walls:** 18 boards, 2.4 m each.\n- **Roof:** 6 beams, 3 m each."),
            ("Is pine good enough?", "Pine is fine with two coats of stain. Larch lasts longer and costs about a third more."),
            ("Who can lend us a saw?", "The tool library on Mill Street lends one for a weekend."),
            ("Do we need a permit?", "No. Under ten square metres the town asks for nothing."),
            ("Which day is dry?", "Saturday looks dry until the evening."),
            ("Should the window face the garden?", "Yes, it gets the morning light there."),
            ("What about the roof felt?", "One roll covers it, with a hand's width left over at each side."),
            ("Can we keep the old door?", "The frame is sound. It needs sanding and one new panel."),
            ("Is there room for the bikes?", "Two bikes fit along the left wall, one above the other."),
        ]
        var long = Card(id: Self.long, title: "Rebuild the garden shed", latest: "Two hinges hold it, three keep it straight", state: "answered", asked: [])
        for (i, h) in handled.enumerated() {
            let ago = 340 - 30 * Double(i)
            var one = ask(i + 1, ago, h.0, say("A1", ago - 2, h.1, read: true))
            // Between the fifth and sixth request the agent wrote on its own: it answers none of them. Kept
            // under the last one, as the server keeps it, and not read yet, so it stands amid handled requests.
            if i == 4 { one.replies.append(say("A2", ago - 15, "The paper lighthouse model now has a blue lamp room instead of a green one. The lamp room and the little flag are cut from the same sheet.", kind: "update")) }
            long.asked.append(one)
        }
        long.asked.append(ask(11, 8, "Two hinges or three for the door?", say("A1", 6, "Three. Two hold the weight, but the door is tall and a third one in the middle keeps it straight.\n\nThe shop has steel ones in stock.")))

        let labels = ["Oak, oiled", "Birch, painted white", "Keep the old top"]
        let question = "Which top should I order for the kitchen counter? All three fit the space."
        var top = say("A1", 10, question, kind: "ask")
        top.options = labels
        var counter = Card(id: Self.counter, title: "Kitchen counter", latest: "Three tops fit the space", state: "needs",
                           asked: [ask(1, 14, "Find a new top for the kitchen counter.", top)])
        let details = ["Costs 240, ready in a week", "Costs 160, ready in three days", "Sanded and oiled again for about 30"]
        counter.options = labels.indices.map { i -> [String: Any] in
            ["id": "o\(i + 1)", "label": labels[i], "detail": details[i], "recommended": i == 0]
        }

        let boats = ["Heron", "Otter", "Kestrel", "Marten"]
        var timetable = ["Here is the whole summer timetable to the island:", "", "| Boat | Leaves | Lands | Days | Bikes | Fare |", "|---|---|---|---|---|---:|"]
        for i in 0..<12 {
            let leaves = String(format: "%02d:%02d", 7 + i, i % 2 * 30), lands = String(format: "%02d:%02d", 8 + i, i % 2 * 30 + 15)
            let days = i % 3 == 0 ? "Every day" : "Saturday and Sunday", bikes = i % 2 == 0 ? "Yes" : "On the lower deck only"
            let row: [String] = [boats[i % 4], leaves, lands, days, bikes, "\(8 + i % 4 * 2).50"]
            timetable.append("| " + row.joined(separator: " | ") + " |")
        }
        timetable += ["", "The first boat is the quiet one. Tickets are sold on the pier."]
        let table = Card(id: Self.table, title: "Ferry timetable", latest: "Twelve boats a day in summer", state: "answered",
                         asked: [ask(1, 18, "Which ferries go to the island, and which take bikes?", say("A1", 14, timetable.joined(separator: "\n")))])

        // Chinese, as test data: a long title about a leaking shed roof (patch it now or replace the felt at the
        // weekend, and clear the gutter too), his "What should we do about the roof first?", and the answer
        // "Patch it first; rain is forecast, felt needs two dry days, and I put the gutter on the same day."
        let title = "\u{540E}\u{9662}\u{6728}\u{68DA}\u{7684}\u{5C4B}\u{9876}\u{6F0F}\u{6C34}\u{FF0C}\u{5148}\u{8865}\u{4E00}\u{5757}\u{9632}\u{6C34}\u{5E03}\u{FF0C}\u{8FD8}\u{662F}\u{7B49}\u{5468}\u{672B}\u{4E00}\u{8D77}\u{6362}\u{6574}\u{5757}\u{6CB9}\u{6BE1}\u{FF0C}\u{987A}\u{4FBF}\u{628A}\u{6392}\u{6C34}\u{69FD}\u{4E5F}\u{6E05}\u{7406}\u{6389}"
        let roof = "\u{5C4B}\u{9876}\u{5148}\u{600E}\u{4E48}\u{5904}\u{7406}\u{6BD4}\u{8F83}\u{597D}\u{FF1F}"
        let patch = "\u{5148}\u{8865}\u{9632}\u{6C34}\u{5E03}\u{3002}\u{5468}\u{672B}\u{9884}\u{62A5}\u{6709}\u{96E8}\u{FF0C}\u{6CB9}\u{6BE1}\u{8981}\u{8FDE}\u{7EED}\u{4E24}\u{4E2A}\u{5E72}\u{5929}\u{624D}\u{80FD}\u{94FA}\u{597D}\u{FF1B}\u{6392}\u{6C34}\u{69FD}\u{6211}\u{6392}\u{5728}\u{540C}\u{4E00}\u{5929}\u{6E05}\u{7406}\u{3002}"
        let chinese = Card(id: Self.chinese, title: title, latest: roof, state: "answered", asked: [ask(1, 22, roof, say("A1", 18, patch))])

        var boat = Card(id: Self.boat, title: "Paper-boat race in June", latest: "The small boat is free on the 14th", state: "answered", asked: [
            ask(1, 34, Self.boatWords[0], say("A1", 30, "It is free on the 14th and the 21st. The 14th has the better tide.")),
            ask(2, 32, Self.boatWords[1], say("A1", 26, "Six people and one dog. Life jackets come with the boat.")),
        ])
        boat.requests = [(asked: [0, 1], title: Self.boatTitle, about: Self.boatAbout)]
        let names = Card(id: Self.openQuestion, title: "Name for the boat", latest: "The painter needs a name", state: "needs",
                         asked: [ask(1, 38, "Get the boat painted.", say("A1", 36, "What name should the painter put on it?", kind: "ask"))])
        var bike = Card(id: Self.bike, title: "Bike repair", latest: "The chain is worn", state: "answered",
                        asked: [ask(1, 170, Self.bikeWords, say("A1", 160, "The chain is worn. A new one costs 25 and takes the shop an hour."))])

        bike.requests = [(asked: [0], title: Self.bikeTitle, about: nil)]

        let between: [(String, String, String?)] = [
            ("Paint for the fence", "Which paint lasts longest on the fence?", nil),
            ("Birthday cake", "Order a lemon cake for Saturday.", "Ordered. It is ready on Saturday at ten."),
            ("Compost bin", "Find a compost bin with a lid.", nil),
            ("Library books", "Renew the three library books.", "All three are renewed for four weeks."),
            ("Lawn mower", "Ask the shop about the mower.", nil),
            ("Window cleaner", "Book the window cleaner again.", "Booked for the first Monday of the month."),
            ("Bird feeder", "Where should the bird feeder hang?", nil),
            ("Spare keys", "Have two spare keys cut.", "Both keys are cut and they turn well."),
            ("Rain barrel", "How big a rain barrel do we need?", nil),
        ]
        let others = between.enumerated().map { i, b -> Card in
            let ago = 44 + 12 * Double(i)
            let done = b.2 != nil
            var card = Card(id: String(format: "th-7e0000%02x", 0xa6 + i), title: b.0, latest: b.2 ?? "Looking into it", state: done ? "answered" : "working",
                            asked: [b.2.map { ask(1, ago, b.1, say("A1", ago - 4, $0, read: true)) } ?? ask(1, ago, b.1)])
            if done { card.doneAt = Self.iso(ago - 5) }
            return card
        }
        return [long, counter, table, chinese, boat, names] + others + [bike]
    }

    static let three = "th-7e0000e1", closedByAgent = "th-7e0000e2", closedReason = "The shelf came with its own screws."
    private func several() -> [Card] {
        func asks(_ name: String, _ words: String, _ options: [String]) -> Said {
            var one = say(name, 4, words, kind: "ask")
            one.options = options
            return one
        }
        var first = ask(1, 6, "What is still open on the shelf?", asks("A1", "Which colour?", ["Red", "Blue"]))
        first.replies += [asks("A2", "How many boards?", ["Two", "Three", "Four"]), asks("A3", "Which colour?", ["Grey", "White"])]
        var open = Card(id: Self.three, title: "The shelf in the hall", latest: "Three things to settle", state: "needs", asked: [first])
        open.options = [["id": "o1", "label": "Red"], ["id": "o2", "label": "Blue"]]
        var done = Card(id: Self.closedByAgent, title: "Screws for the shelf", latest: "Not needed any more", state: "closed", asked: [
            ask(1, 60, "Which screws does the shelf need?", say("A1", 55, "Four short ones.", read: true)),
            ask(2, 50, "Do we have them?", say("A1", 45, "Two are missing.")),
        ])
        done.closed = Self.iso(40)
        done.asked[1].replies[0].acted = (at: Self.iso(40), how: "done")
        done.closedWhy = Self.closedReason
        return [open, done]
    }

    private func lighter(_ cards: [Card]) -> [Card] {
        var out = cards
        out[0].asked.insert(ask(12, 20, "Where does the rain barrel go?", say("A1", 18, "Under the left gutter, on four flat stones.", read: true)), at: 10)
        let beds = ["north bed", "south bed", "herb corner", "berry row", "rose border", "vine wall", "seedling table", "compost edge", "pond side"]
        var plan = ["Here is the whole watering plan, bed by bed, for a dry summer."]
        for (i, bed) in beds.enumerated() {
            plan.append("## \(i + 1). The \(bed)")
            plan.append("Water the \(bed) early, before the sun reaches it, so the leaves are dry by noon and the soil keeps what it gets. In a dry week give it \(10 + i) litres every second day; after rain, wait until the top two fingers of soil are dry again. Watch the lowest leaves first: they hang before the others do, and one good watering in the evening brings them back by the morning.")
            plan.append("- **Mulch:** \(3 + i % 3) centimetres of straw, kept a hand away from the stems.\n- **Hose:** the soaker, \(15 + i * 2) minutes, never the spray.\n- **Check:** lift the mulch once a week and look for slugs.")
        }
        plan.append(Self.essayEnd)
        var beds5 = Card(id: Self.essay, title: "Watering plan", latest: "Nine beds, each its own rhythm", state: "answered",
                         asked: [ask(1, 26, "How should each bed be watered this summer?", say("A1", 24, plan.joined(separator: "\n\n")))])
        beds5.requests = [(asked: [0], title: Self.essayTitle, about: nil)]
        out.insert(beds5, at: 1)
        return out
    }

    /// The task's chat: a reply that ends with a thread's card line, which the phone leaves out.
    static func chat() -> [[String: Any]] {
        [
            ChatPlaceFixtureServer.historyRow(role: "user", text: "Is the small boat free in June?", at: iso(34)),
            ChatPlaceFixtureServer.historyRow(role: "assistant", text: "It is free on the 14th and the 21st. The 14th has the better tide.\n\n<walnut-card thread=\"\(boat)\" state=\"answered\" latest=\"The small boat is free on the 14th\"/>", at: iso(30)),
            ChatPlaceFixtureServer.historyRow(role: "user", text: "Two hinges or three for the door?", at: iso(8)),
            ChatPlaceFixtureServer.historyRow(role: "assistant", text: "Three. Two hold the weight, but the door is tall and a third one in the middle keeps it straight.\n\nThe shop has steel ones in stock.", at: iso(6)),
        ]
    }

    // MARK: What the server answers

    func list(closed: Bool) -> [String: Any] {
        locked {
            let shown = cards.filter { ($0.closed != nil) == closed }
            return ["threads": shown.map(json), "closed_count": cards.filter { $0.closed != nil }.count,
                    "shown_count": cards.filter { $0.closed == nil && $0.unread }.count]
        }
    }

    func thread(_ id: String) -> [String: Any]? { locked { cards.first { $0.id == id }.map(json) } }

    private func json(_ c: Card) -> [String: Any] {
        var words: [String: String] = [:], boxes: [String: String] = [:]
        for m in c.asked {
            words[m.id] = "acknowledged"
            for r in m.replies { words[r.id] = r.decides ? "decide" : r.waits ? "read" : r.acted == nil ? "wait" : "acknowledged" }
            if m.replies.contains(where: \.decides) { boxes["decision"] = "decide" }
            boxes[m.id] = m.replies.contains { $0.waits && !$0.decides } ? "read" : m.req != nil && m.replies.isEmpty ? "wip" : "acknowledged"
        }
        let status = c.closed != nil ? "done" : boxes["decision"] ?? (c.unread ? "read" : c.aside ? "wait" : c.state == "working" ? "wip" : "done")
        let groups = ["decide": "needs", "read": "read", "wip": "working", "wait": "waiting", "done": c.closed == nil ? "finished" : "done"]
        let forHim = status == "decide" || status == "read"
        var t: [String: Any] = [
            "id": c.id, "title": c.title, "latest": c.latest, "state": c.state, "messages": c.asked.map(json),
            "status5": ["thread": status, "boxes": boxes, "messages": words] as [String: Any], "group": groups[status] ?? "working",
            "createdAt": c.asked.first?.at ?? c.updated, "updatedAt": c.updated, "shown": forHim, "counted": forHim,
            "ackUndo": c.presses.map { ["at": $0.at, "boxes": $0.boxes] as [String: Any] },
        ]
        if let ask = c.asked.flatMap(\.replies).first(where: { $0.kind == "ask" && $0.acted == nil }) {
            t.merge(["one_card": true, "options": c.options, "ask": ask.text, "reply": ask.text, "replyAt": ask.at]) { $1 }
            if acks { t["askId"] = "ask-\(ask.id)" }
            if let holds = holds(c.id) {
                t["options"] = nil
                t.merge(holds.merging(["askId": "ask-\(c.id)"]) { $1 }) { $1 }
            }
        }
        if described, c.id == Self.long { t["description"] = "New walls and a roof for the old garden shed, on the slab it stands on." }
        if !c.requests.isEmpty {
            t["requests"] = c.requests.map { r -> [String: Any] in
                var one: [String: Any] = ["ids": r.asked.map { c.asked[$0].id }, "title": r.title]
                if let about = r.about { one["about"] = about }
                return one
            }
        }
        if let eye = eyes[c.id] { t["watched"] = eye }
        if let at = c.doneAt { t["doneAt"] = at }
        if let at = c.closed { t["closed"] = ["how": "acked", "at": at, "by": "human"] }
        if let at = c.closed, let why = c.closedWhy {
            t["closed"] = ["how": "dropped", "at": at, "by": "task:\(Self.taskID)", "why": why, "unread": c.asked.last?.replies.map(\.id) ?? []] as [String: Any]
        }
        return t
    }

    private func json(_ m: Asked) -> [String: Any] {
        var out: [String: Any] = ["id": m.id, "at": m.at, "text": m.text, "via": m.re == nil && m.req != nil ? "chat" : "follow-up", "readsNothing": true]
        if let req = m.req { out["req"] = req } else { out["reactsTo"] = ["req": 1] }
        if let re = m.re { out["re"] = re; out["inBox"] = true }
        if let key = m.key { out["key"] = key }
        if let to = m.replyTo { out["replyTo"] = ["thread": "th", "id": to] }
        if let last = m.replies.last {
            out["answer"] = ["text": last.text, "at": last.at]
            if let acted = last.acted { out["readAt"] = acted.at }
        }
        out["replies"] = m.replies.map { r -> [String: Any] in
            var one: [String: Any] = ["id": r.id, "name": r.name, "at": r.at, "filedAt": r.at, "text": r.text, "kind": r.kind,
                                      "from": r.kind == "update" ? "summary" : r.kind]
            if !r.options.isEmpty { one["options"] = r.options }
            if acks, r.kind == "ask" { one["askId"] = "ask-\(r.id)" }
            if let until = r.snoozed { one["snoozed"] = ["until": until, "at": r.at] }
            if let acted = r.acted { one["acted"] = ["at": acted.at, "how": acted.how, "ended": acted.how == "close"] as [String: Any] }
            return one
        }
        return out
    }

    // MARK: What he does

    /// Every reply of card `c` that `picks` names (its press's own word, `#5 A2`), changed.
    private func each(_ c: Int, _ picks: (String, Said) -> Bool, _ change: (inout Said) -> Void) {
        for m in cards[c].asked.indices {
            for r in cards[c].asked[m].replies.indices {
                let one = cards[c].asked[m].replies[r]
                if picks("#\(cards[c].asked[m].req ?? 0) \(one.name)", one) { change(&cards[c].asked[m].replies[r]) }
            }
        }
    }

    /// His Acknowledge, or his Undo of one; false when that press is not there to take back.
    func write(_ json: [String: Any], on id: String) -> Bool {
        locked {
            guard let c = cards.firstIndex(where: { $0.id == id }) else { return true }
            if let at = (json["unack"] as? [String: Any])?["at"] as? String {
                guard let i = cards[c].presses.firstIndex(where: { $0.at == at }) else { return false }
                cards[c].presses.remove(at: i)
                each(c, { _, r in r.acted?.at == at }) { $0.acted = nil }
                cards[c].closed = nil
                return true
            }
            // "Mark unread": the replies it names, whenever he handled them.
            if let boxes = (json["unack"] as? [String: Any])?["boxes"] as? [String] {
                each(c, { name, _ in boxes.contains(name) }) { $0.acted = nil }
                cards[c].closed = nil
                return true
            }
            let names = ((json["ack_replies"] as? [[String: Any]]) ?? []).compactMap { r -> String? in
                guard let req = r["req"] as? Int, let name = r["name"] as? String else { return nil }
                return "#\(req) \(name)"
            }
            for one in (json["snooze_replies"] as? [[String: Any]]) ?? [] {
                each(c, { _, r in r.id == one["id"] as? String }) { $0.snoozed = one["for"] as? String }
            }
            if json["watch"] as? Bool == true { watches.append(id); eyes[id] = ["at": Self.iso(0), "by": "human"] }
            if json["watch"] as? Bool == false { eyes[id] = nil }
            if json["watch_seen"] as? Bool == true { eyes[id]?["seenAt"] = Self.iso(0) }
            // The card's own key reads all it draws; any other write (the card's snooze, a watch) changes nothing here.
            let whole = json["close"] as? String == "acked", now = Self.iso(0)
            guard whole || !names.isEmpty else { return true }
            each(c, { name, r in r.acted == nil && r.kind != "ask" && (whole || names.contains(name)) }) { $0.acted = (at: now, how: "ack") }
            cards[c].presses.append((at: now, boxes: whole ? [] : names))
            // Nothing left to read, and no question of his waiting: he is through with it.
            if cards[c].state == "answered", !cards[c].unread, !cards[c].owed { cards[c].closed = now }
            return true
        }
    }

    /// His words from a card: the answer to its decision, or a reply under one of its messages.
    func send(_ json: [String: Any]) {
        locked {
            guard let c = cards.firstIndex(where: { $0.id == json["threadId"] as? String }), let text = json["text"] as? String else { return }
            written.append(json)
            let now = Self.iso(0), re = json["threadRe"] as? String, closes = acks && text.hasPrefix("I acknowledged this question")
            var his = Asked(id: newID("tm"), at: now, text: text)
            his.key = json["messageId"] as? String
            if re == nil, cards[c].asked.contains(where: { $0.replies.contains(where: \.decides) }) {
                each(c, { _, r in r.decides }) { $0.acted = (at: now, how: closes ? "close" : "choice") }
            } else {
                his.req = (cards[c].asked.compactMap(\.req).max() ?? 0) + 1
                his.re = re
                his.replyTo = cards[c].asked.first { $0.id == re }?.replies.first { $0.name == json["threadReplies"] as? String }?.id
                if json["threadReAt"] is String, let m = cards[c].asked.firstIndex(where: { $0.id == re }) {
                    // A reply handles what stood in its whole Request (server request-replied.ts).
                    let named = json["threadReplies"] as? String, whole = cards[c].requests.first { $0.asked.contains(m) }?.asked
                    for m in whole ?? [m] {
                        for r in cards[c].asked[m].replies.indices where whole != nil ? cards[c].asked[m].replies[r].waits : cards[c].asked[m].replies[r].name == named {
                            cards[c].asked[m].replies[r].acted = (at: now, how: "reply")
                        }
                    }
                }
            }
            cards[c].state = closes ? "answered" : "working"
            cards[c].asked.append(his)
        }
    }

    private var otherwise: [[String: Any]] = []
    /// The Acknowledges that named another wording than the question has by now: a 409 each, and nothing is closed.
    var ofOtherWords: [[String: Any]] { locked { otherwise } }
    fileprivate func asksOtherwise(_ json: [String: Any]) -> Bool {
        locked {
            guard acks, let saw = json["threadSaw"] as? String, let c = cards.first(where: { $0.id == json["threadId"] as? String }),
                  let ask = c.asked.flatMap(\.replies).first(where: \.decides), saw != ([ask.text] + ask.options).joined(separator: "\n") else { return false }
            otherwise.append(json)
            return true
        }
    }

    // MARK: What the agent files

    /// The decision card `id` waits on, asked again under its own id in other words, with other choices.
    func asksAgain(_ id: String, _ question: String, _ options: [String]) {
        locked {
            guard let c = cards.firstIndex(where: { $0.id == id }) else { return }
            each(c, { _, r in r.decides }) { $0.text = question; $0.options = options; $0.at = Self.iso(0) }
            cards[c].options = options.indices.map { ["id": "o\($0 + 1)", "label": options[$0]] }
        }
    }

    private func file(_ text: String, on id: String, under req: Int, name: String, kind: String) {
        guard let c = cards.firstIndex(where: { $0.id == id }), let m = cards[c].asked.firstIndex(where: { $0.req == req }) else { return }
        cards[c].asked[m].replies.append(say(name, 0, text, kind: kind))
        cards[c].latest = text.components(separatedBy: ".").first ?? text
        cards[c].state = "answered"
        cards[c].closed = nil
    }

    func fileResultOfChoice() {
        locked { file("\(Self.resultWords). It comes in a week, cut to length, with the oil in the box.", on: Self.counter, under: 1, name: "A2", kind: "answer") }
    }

    func fileAnswersWhileHeTypes() {
        locked {
            file("The harbour keeps the boat for us until Friday evening.", on: Self.boat, under: 2, name: "A2", kind: "update")
            file("\(Self.lateWords), two for the price of three steel ones.", on: Self.long, under: 11, name: "A2", kind: "update")
        }
    }

    /// A card of its own, new since he opened the page.
    func fileNewCard() {
        locked {
            cards.insert(Card(id: Self.arrival, title: Self.arrivalTitle, latest: "Two are on sale", state: "answered",
                              asked: [ask(1, 1, "Find two deck chairs.", say("A1", 0, "Two folding ones are on sale until Sunday, 35 each."))]), at: 0)
        }
    }

    // MARK: - The fixture

    private func taskRow() -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: Self.taskID, title: "Weekend projects", phase: "IN_PROGRESS")
        row["session_ids"] = [Self.sessionID]
        row["session_id"] = Self.sessionID
        row["threads_on"] = locked { threadsOn }
        if only { row["threads_only"] = true }
        return row
    }

    private func workerRow() -> [String: Any] {
        var row = ChatPlaceFixtureServer.taskRow(id: "task-fixture-walk-worker", title: "Measure the shed", phase: "IN_PROGRESS")
        row["parent_task_id"] = Self.taskID
        return row
    }

    /// A started server that answers the page from these threads.
    func serve() throws -> ChatPlaceFixtureServer {
        var options = ChatPlaceFixtureServer.Options()
        options.history[Self.sessionID] = Self.chat()
        let server = try ChatPlaceFixtureServer(options: options)
        let data = self
        server.extraRoutes = { method, target, body in
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            let task = "/api/v1/tasks/\(Self.taskID)"
            let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
            switch (method, path) {
            case ("GET", "/api/v1"), ("GET", "/api/v1/"), ("GET", "/api/v1/status"):
                return (200, ["mode": "LIVE", "cloud": false, "version": "0.0.0-fixture", "serverTime": Self.iso(0),
                              "capabilities": ["asks", "thread-ack-by-name"]] as [String: Any])
            case ("GET", "/api/v1/config"):
                return (200, ["config": ["experimental": [
                    "threads_modes": true, "threads_close_settled": true, "threads_done_group": true,
                    "threads_reply_is_card": true, "threads_reply_tag": true, "threads_one_matter": true,
                    "threads_card_boxes": true, "threads_ack_stays": true,
                    "threads_box_input": true, "threads_keys_below": true, "threads_feed_stable": true,
                    "threads_conversation_status": true, "threads_ack_clear": true, "threads_light_card_phone_2": data.light, "threads_card_view": true,
                ]], "sendCapabilities": ["thread-box-v1"] + (data.acks ? ["decision-ack-v1"] : [])] as [String: Any])
            case ("GET", "/api/v1/tasks"):
                return (200, ["tasks": [data.taskRow()] + (data.only ? [] : [data.workerRow()]), "syncedAt": Self.iso(0)] as [String: Any])
            case ("GET", task):
                return (200, ["task": data.taskRow()])
            case (_, _) where path.hasPrefix("/api/v1/") && data.turnsAway(method, json):
                return (503, ["error": ["code": "primary_unreachable", "message": "Your Mac is offline."]] as [String: Any])
            case ("PATCH", task):
                if let on = json["threads_on"] as? Bool { data.locked { data.threadsOn = on } }
                return (200, ["task": data.taskRow()])
            case ("GET", "/api/v1/sessions/\(Self.sessionID)"):
                return (200, ChatPlaceFixtureServer.sessionDetail(Self.sessionID, task: Self.taskID, title: "Weekend projects"))
            case ("GET", "\(task)/threads") where data.isGone:
                return (503, ["error": ["code": "primary_unreachable", "message": "Your Mac is offline."]] as [String: Any])
            case ("GET", "\(task)/threads"):
                return (200, data.list(closed: target.contains("closed=1")))
            case ("GET", "\(task)/threads-watched"):
                return (200, ["threads": [] as [Any]] as [String: Any])
            case ("POST", "/api/v1/sessions/\(Self.sessionID)/messages") where data.asksOtherwise(json):
                return (409, ["error": ["code": "question_changed", "message": "The question changed."]] as [String: Any])
            case ("POST", "/api/v1/sessions/\(Self.sessionID)/messages"):
                if data.holdsForTheMac(json) { return (202, ["messageId": json["messageId"] as? String ?? "m-walk", "queued": true] as [String: Any]) }
                data.arrives(json)
                data.send(json)
                return (200, ["messageId": json["messageId"] as? String ?? "m-walk"])
            case ("POST", "/api/v1/human-inbox/lt-counter/answer"):
                data.decides(Self.counter, path, json["actionId"] as? String)
                return (200, ["delivery": ["status": "delivered"]] as [String: Any])
            case ("PUT", "/api/v1/tasks/task-boats/board/choices/c-name"):
                data.decides(Self.openQuestion, path, json["option"] as? String)
                return (200, ["delivery": ["state": "sent"]] as [String: Any])
            case (_, _) where path.hasPrefix("\(task)/threads/"):
                let id = String(path.dropFirst("\(task)/threads/".count))
                if method == "PATCH", data.refusesAWrite(json) {
                    return (503, ["error": ["code": "primary_unreachable", "message": "Your Mac is offline."]] as [String: Any])
                }
                if method == "PATCH", !data.write(json, on: id) {
                    return (409, ["error": ["code": "undo_gone", "message": "Too late to undo."]] as [String: Any])
                }
                return data.thread(id).map { (200, ["task_id": Self.taskID, "thread": $0] as [String: Any]) }
            default:
                return nil
            }
        }
        try server.start()
        return server
    }
}
