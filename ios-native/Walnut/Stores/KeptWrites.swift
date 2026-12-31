import Foundation

/// What he pressed or wrote on a thread card, and his Acknowledge of a decision on any screen (`OrgDecisionAcks`), kept on this phone until the server took it (the web's kept-writes.ts).
///
/// WHY. A press made with the Mac out of reach was sent again by itself, but only from the app's memory: iOS ending the
/// app lost it, and the card came back as if he had never pressed. So every write of a thread card is on disk BEFORE it
/// goes, and leaves the disk with the server's answer:
///  - while the server, or the Mac behind it, cannot be reached it goes again, at once when the app is in front again and
///    at most half a minute apart besides, for three days;
///  - the app ending loses nothing: the next run draws it and carries it on (`OrgThreadsStore.resumeKept`);
///  - it is applied once: every try names the one op id (server op-id.ts answers a repeated id with its first answer), a
///    message its one message id;
///  - a late press never lands on what he did not see: it says how long ago he made it, and the server refuses it when the
///    card has news since (server held-press.ts);
///  - it goes only to the server and the pairing it was made on (`Pairing`), and leaves this phone with that pairing (`unpaired`).
/// Only the server's own refusal ends it as not saved, and the card says which of the two it is.
///
/// Every write of a thread card goes through `carry`: tests/web/ios-kept-writes-guard.test.ts.
@MainActor
enum KeptWrites {
    /// One write. A field added later is optional: a run after an update reads what the one before it left.
    struct Write: Codable, Equatable {
        let id: String
        /// When he pressed.
        let at: Date
        /// The server and the pairing he pressed it on.
        let pairing: Pairing
        /// The task whose list holds the card, and the thread.
        let node: String
        let thread: String
        let what: What
        /// Worth nothing after this time (a snooze whose end passed).
        var over: Date? = nil
        /// The op id of a press's tries once it is another than `id`: a restart of the server spent that one.
        var op: String? = nil
        /// A try of it may have been taken, though no answer came (nil: an app that ended says nothing of it).
        var unsure: Bool? = nil
        /// He pressed Undo on it before it was answered: it is taken back once it was.
        var takenBack: Bool? = nil
        /// It is over, and goes no more: his words stand on their card till he has them back (`KeptBacks`).
        var back: Back? = nil
    }
    /// Why it was not taken. `same`: the server may have it, so sent again it is the same send.
    struct Back: Codable, Equatable { let why: String; var same: Bool? = nil }

    enum What: Codable, Equatable {
        /// `saw`: the card as he saw it, for the one press that names no reply (its own Acknowledge).
        case edit(OrgThreadEdit, saw: OrgThread?)
        /// His Undo of what an agent or Walnut did to the thread.
        case undoChange(OrgThread.Undoable, owner: String?)
        case words(Words)
    }

    /// Which server and which pairing with it: by the key that server gave this phone (one server is reached at several addresses),
    /// and by how often this phone was unpaired before (a saved login brings an old key back).
    struct Pairing: Codable, Equatable, Sendable {
        let tag: String
        let era: Int
        static var now: Pairing { of(AppConfig.token) }
        static func of(_ token: String?) -> Pairing { .init(tag: PushRegistration.tokenTag(token ?? ""), era: UserDefaults.standard.integer(forKey: eraKey)) }
        /// Outlives a Disconnect (`LocalDataReset.keptAcrossErase`): what an earlier pairing left is told by it.
        static let eraKey = "walnut.keptWritesEra"
    }

    /// His words, or an option he pressed, to the node's chat, a letter or a Board. Pictures are kept beside it.
    struct Words: Codable, Equatable {
        let sessionId: String
        let messageId: String
        let text: String
        var box: OrgThreadBoxes.Ref? = nil
        /// The question they answer, and the option he pressed for it.
        var press: OrgThreadPress? = nil
        var question: String? = nil
        /// How far the card before him went.
        var drew: String? = nil
        /// The letter's or the Board's question they answer.
        var way: OrgThreadHeld.Way? = nil
        /// The field they were typed in, and what stood in it: they go back there when the server refuses them. Nil: an
        /// option pressed alone.
        var typedIn: String? = nil
        var typed: String? = nil
        /// What they were begun for (`OrgThreadFollowUpDraft.lock`), where that field keeps it.
        var began: String? = nil
        /// The name their send id is kept under (`SendAttemptIds`), and whether they carry pictures (`KeptWrites.pictures`).
        var attempt: String? = nil
        var pictures: Bool? = nil
        /// The message the card draws for them; nil: the option is marked on its question instead.
        var drawn: OrgThreadMessage? = nil
        /// They are his Acknowledge of a decision (`OrgDecisionAcks`): what he pressed on. `attempt` is that decision's key.
        var ack: OrgDecisionAck.Pressed? = nil
        /// They went from the Card view of Threads, and left their field at the press.
        var card: OrgCardSend? = nil
    }

    // MARK: - On disk

    nonisolated static let storeKey = "kept-writes"
    private static let picturesPrefix = "kept-writes-pictures-", asidePrefix = "kept-writes-aside-"
    static func picturesKey(_ id: String) -> String { picturesPrefix + id }

    /// Every write is its own text there: one this app cannot read (a newer app wrote it, and was put back to this one) stays
    /// as it is for the app that can. A list that cannot be read is set aside, whole, and comes back once it can (`left`). Nil: not
    /// even that could be done, and nothing is written over it.
    private static func lines() -> [String]? {
        switch DurableStore.stored([String].self, key: storeKey) {
        case .value(let all): return all
        case .none: return []
        case .unreadable: return DurableStore.move(key: storeKey, to: "\(asidePrefix)\(Pairing.now.era)-\(newId())") ? [] : nil
        }
    }
    static func read(_ line: String) -> Write? { try? JSONDecoder().decode(Write.self, from: Data(line.utf8)) }
    private static func line(_ w: Write) -> String? { (try? JSONEncoder().encode(w)).flatMap { String(data: $0, encoding: .utf8) } }
    @discardableResult
    private static func store(_ all: [String]) -> Bool {
        if all.isEmpty { DurableStore.remove(key: storeKey); return true }
        return DurableStore.save(all, key: storeKey)
    }
    /// Every write kept for this pairing that is to go, the oldest first.
    static func all() -> [Write] { mine().filter { $0.back == nil } }
    /// Those that go no more, and are his to have back.
    static func backs() -> [Write] { mine().filter { $0.back != nil } }
    private static func mine() -> [Write] {
        let now = Pairing.now
        return (lines() ?? []).compactMap(read).filter { $0.pairing == now }
    }
    /// It is on disk: only then is it said to be saved here, and do words leave their field for it.
    static func isKept(_ id: String) -> Bool { all().contains { $0.id == id } }
    private static func change(_ id: String, _ change: (inout Write) -> Void) {
        guard let all = lines() else { return }
        store(all.map { l in
            guard var w = read(l), w.id == id else { return l }
            change(&w)
            return line(w) ?? l
        })
    }

    /// The writes this run carries: the rest on disk are an ended run's.
    private static var carried: Set<String> = []
    /// Those he can still take back (`OrgDecisionAcks`): on disk, and this run sends them when their time is over (`release`).
    private static var held: Set<String> = []
    /// Of the presses that set the same thing, the newest (`Write.replaces`).
    private static var newest: [String: String] = [:]
    /// Where that newest one is not on the disk: the older one stays there, for the next run, and goes no more in this one.
    private static var unkept: Set<String> = []
    /// What is carried stops with it: the app ended (tests), or this phone was unpaired.
    private(set) static var run = UUID()

    /// `what`, kept from now until it is answered. An older press it takes the place of is over. `later`: only on disk for now;
    /// whoever sends it takes it over (`takeOver`), or the next time the app is in front does (`left`). `held`: he can still take it back.
    /// `id`: the one its pictures are kept under, `whole`: they are (`keepPictures`). One that did not get to the disk goes all the
    /// same, and is not kept (`isKept`).
    static func keep(node: String, thread: String, _ what: What, over: Date? = nil, id: String = newId(), whole: Bool = true, later: Bool = false, held: Bool = false, back: Back? = nil) -> Write {
        let w = Write(id: id, at: Date(), pairing: .now, node: node, thread: thread, what: what, over: over, back: back)
        let old = w.replaces.map { k in all().filter { $0.replaces == k }.map(\.id) } ?? []
        if held { self.held.insert(w.id) } else if !later { carries(w) }
        // One write takes the older ones off the disk and puts this one on it.
        guard whole, let all = lines(), let l = line(w), store(all.filter { one in !(read(one).map { old.contains($0.id) } ?? false) } + [l]) else {
            // The older one leaves the disk only for one that is there.
            if let k = w.replaces, !later {
                unkept.insert(k)
                for one in old { carried.remove(one); told.remove(one) }
                wake()
                nextInLine()
            }
            return w
        }
        for one in old { drop(one) }
        if !old.isEmpty { wake() }
        return w
    }
    /// The pictures of the write that gets `id`, on disk before it. False: they are not.
    static func keepPictures(_ pictures: [ImagePayload], of id: String) async -> Bool {
        pictures.isEmpty ? true : await DurableStore.saveAsync(pictures, key: picturesKey(id))
    }
    private static func carries(_ w: Write) {
        carried.insert(w.id)
        if let k = w.replaces { newest[k] = w.id; unkept.remove(k) }
    }
    /// The time to take it back is over: it goes now. False: it was taken back, or this phone was unpaired.
    static func release(_ w: Write) -> Bool {
        guard held.remove(w.id) != nil else { return false }
        carries(w)
        return true
    }
    /// Nil: they cannot be read any more, and the write never goes without them.
    static func pictures(_ w: Write) async -> [ImagePayload]? { w.words?.pictures == true ? await DurableStore.loadAsync([ImagePayload].self, key: picturesKey(w.id)) : [] }

    /// This run is through with `w`. `answered`: by the server.
    private static func ends(_ w: Write, answered: Bool) {
        if let k = w.replaces, unkept.contains(k) {
            // A newer press that is not on the disk stands: this one stays there.
            guard newest[k] == w.id || answered else { return nextInLine() }
            if newest[k] == w.id, answered {
                for one in all() where one.replaces == k && one.at <= w.at { drop(one.id) }
                unkept.remove(k)
            }
        }
        drop(w.id)
    }
    /// His words `w` go no more, and have no field to go back to now: they stay as they are, on their card.
    static func stands(_ w: Write, _ back: Back, pictures: [ImagePayload]) {
        carried.remove(w.id)
        told.remove(w.id)
        change(w.id) { $0.back = back }
        var one = w
        one.back = back
        KeptBacks.shared.stands(one, pictures: pictures)
        nextInLine()
    }

    /// Answered, or no longer wanted: the next of its thread has its turn.
    static func drop(_ id: String) {
        carried.remove(id)
        held.remove(id)
        told.remove(id)
        if let all = lines(), case let left = all.filter({ read($0)?.id != id }), left.count != all.count { store(left) }
        DurableStore.remove(key: picturesKey(id))
        nextInLine()
    }
    private static func nextInLine() {
        let next = inLine
        inLine = []
        for c in next { c.resume() }
    }

    /// One kept for later, which its caller sends now.
    static func takeOver(node: String, thread: String, _ what: What) -> Write? {
        guard let one = all().first(where: { $0.node == node && $0.thread == thread && $0.what == what && !carried.contains($0.id) }) else { return nil }
        carries(one)
        return one
    }

    /// He pressed Undo on what `of` finds before it was answered.
    static func takeBack(node: String, thread: String, _ of: (OrgThreadEdit) -> Bool) {
        let one = all().last { w in if case .edit(let e, _) = w.what { w.node == node && w.thread == thread && of(e) } else { false } }
        if let one { change(one.id) { $0.takenBack = true }; takenBack.insert(one.id) }
    }
    private static var takenBack: Set<String> = []
    static func isTakenBack(_ w: Write) -> Bool { w.takenBack == true || takenBack.contains(w.id) }

    /// What an ended run left, for this one to carry on. Of two presses that set the same thing the older one is over: it
    /// never goes after the newer one.
    static func left() -> [Write] {
        // A list that was set aside and can be read now: before what was kept since.
        for key in DurableStore.keys(withPrefix: asidePrefix) {
            guard case .value(let old) = DurableStore.stored([String].self, key: key), let now = lines(), store(old + now.filter { !old.contains($0) }) else { continue }
            DurableStore.remove(key: key)
        }
        KeptBacks.shared.read()
        let stands = Set(KeptBacks.shared.all.map(\.id))
        let kept = all().filter { w in
            !carried.contains(w.id) && !held.contains(w.id) && !stands.contains(w.id) && w.replaces.map(unkept.contains) != true
        }
        var over = Set<String>()
        for (i, w) in kept.enumerated() {
            guard let k = w.replaces else { continue }
            if newest[k] != nil || kept[(i + 1)...].contains(where: { $0.replaces == k }) { over.insert(w.id) }
        }
        for id in over { drop(id) }
        let left = kept.filter { !over.contains($0.id) }
        for w in left { carries(w) }
        return left
    }

    /// This phone is being unpaired, its key still there: nothing of that pairing goes, shows or stays. What cannot be wiped now
    /// goes at the next start (`sweep`).
    static func unpaired() {
        endRun()
        UserDefaults.standard.set(Pairing.now.era + 1, forKey: Pairing.eraKey)
        DurableStore.remove(key: storeKey)
        sweep()
    }
    /// At each start: what an earlier pairing left is wiped, and the pictures of no write.
    static func sweep() {
        let era = Pairing.now.era, aside = DurableStore.keys(withPrefix: asidePrefix)
        let old = aside.filter { Int($0.dropFirst(asidePrefix.count).prefix { $0 != "-" }).map { $0 < era } == true }
        for key in old { DurableStore.remove(key: key) }
        let all: [String]
        switch DurableStore.stored([String].self, key: storeKey) {
        case .value(let lines): all = lines
        case .none: all = []
        case .unreadable: return
        }
        let mine = all.filter { (read($0)?.pairing.era ?? era) >= era }
        if mine.count != all.count, !store(mine) { return }
        // Those of a write that cannot be read now are its own still.
        let writes = mine.compactMap(read)
        guard writes.count == mine.count, old.count == aside.count else { return }
        let named = Set(writes.map { picturesKey($0.id) })
        for key in DurableStore.keys(withPrefix: picturesPrefix) where !named.contains(key) { DurableStore.remove(key: key) }
    }

    /// Nothing of this run is carried on: this phone was unpaired, or, in a test, the app ended.
    static func endRun() {
        run = UUID()
        carried = []
        held = []
        told = []
        newest = [:]
        unkept = []
        KeptBacks.shared.clear()
        wake()
        nextInLine()
    }

    /// Forgets them all, on disk too (tests; an unpaired phone wipes the whole store: `LocalDataReset`).
    static func eraseAll() {
        endRun()
        for key in [storeKey] + DurableStore.keys(withPrefix: asidePrefix) + DurableStore.keys(withPrefix: picturesPrefix) { DurableStore.remove(key: key) }
    }

    nonisolated static func newId() -> String { "op-ios-" + UUID().uuidString.lowercased() }

    /// Those his card says wait.
    private static var told: Set<String> = []
    /// What waits for its turn.
    private static var inLine: [CheckedContinuation<Void, Never>] = []
    /// Those with a request out now. One that a newer press took the place of is still waited for: it could land after it.
    private static var out: [String: Write] = [:]
    /// What he did on that thread before `w` and is not answered yet: it goes first, so an older press never undoes a newer
    /// one, and his words arrive as he said them. Words wait for words only: the companion takes them while the Mac is away. One of no thread (an
    /// Acknowledge on a letter's page or a task's card) waits for none.
    private static func ahead(_ w: Write) -> [Write] {
        func words(_ w: Write) -> Bool { if case .words = w.what { true } else { false } }
        let all = all().filter { carried.contains($0.id) }
        let before = all.firstIndex { $0.id == w.id }.map { Array(all[..<$0]) } ?? []
        return (before + out.values.filter { $0.at < w.at })
            .filter { $0.id != w.id && $0.node == w.node && $0.thread == w.thread && !w.thread.isEmpty && words($0) == words(w) }
    }

    // MARK: - Sending

    /// The try on its way, for the requests it makes: its op id (nil: that request is another write beside it), how long ago he
    /// pressed when it is not the first (ms), and the one pairing it goes to.
    struct Try: Sendable { var opId: String?; let ago: Int?; let run: UUID; let pairing: Pairing }
    @TaskLocal nonisolated static var trying: Try?

    /// Asked before each request of a try after its first: this phone may have been unpaired meanwhile, and what was meant for
    /// that server never goes to the next one.
    static func stillOn() throws { if let trying, trying.run != run || trying.pairing != .now { throw CancellationError() } }

    /// It came too late to mean anything: why, for him. English UI text.
    struct TooLate: Error, Equatable { let words: String }
    nonisolated static let overWords = "Not snoozed: its time passed while Walnut was away."
    nonisolated static let tooOldWords = "Not sent: Walnut was away for more than 3 days."
    /// Said on the card while it waits. English UI text, the web's words.
    nonisolated static let waitingWords = "Saved here. It goes through when Walnut is back."
    /// The same in a card's one line, in the place of its status.
    nonisolated static let waitingShort = "Saved here"
    nonisolated static let keptFor: TimeInterval = 3 * 86_400
    /// The card says it waits once no answer came this long (a try that fails sooner says it at the second one).
    nonisolated static let sayAfter: TimeInterval = 4
    /// The card changed since he pressed: this press would answer what he never saw.
    struct Changed: Error {}

    enum Verdict: Equatable {
        /// The server, or the Mac behind it, was not there. `untouched`: it says so itself, so nothing was done.
        case away(untouched: Bool)
        /// It answered, and may do better soon.
        case failed
        /// A restart cut the try halfway.
        case cut
        /// Its word.
        case final
    }

    nonisolated static func verdict(_ error: Error) -> Verdict {
        guard let api = error as? APIError else { return .final }
        if api.isLeaderUnreachableForNow { return .away(untouched: true) }
        switch api {
        case .network, .cancelled: return .away(untouched: false)
        case .rateLimited: return .failed
        case .server(let status, let code, _, _, _):
            if code == "op_cut_by_restart" { return .cut }
            // On record there, and not handed on: he is told, and his next try has it handed on again.
            if code == OrgThreadHeld.notHandedOn.code { return .final }
            if (502...504).contains(status) { return .away(untouched: false) }
            return status == 408 || status == 429 || status >= 500 ? .failed : .final
        default: return .final
        }
    }

    /// Sends `w` until the server answers it, and lets go of it then. Nil: it is over with no answer (his newer press stands,
    /// or an earlier try had done it). `resumed`: an ended run may have sent it. `waits`: it could not go now, said once.
    /// `refused`: what is to be put back, before it leaves the disk; false: it is not, and stays there (`stands`). `attempt`: one try, told whether it is a late one, and
    /// whether an earlier one may have been taken.
    /// In a task of its own: the view that asked for it going away never ends it.
    static func carry<T: Sendable>(_ w: Write, resumed: Bool = false, pause: @escaping (TimeInterval) async throws -> Void = { await KeptWrites.pause($0) },
                                   verdict: @escaping (Error) -> Verdict = { KeptWrites.verdict($0) }, waits: @escaping () -> Void = {},
                                   refused: @escaping (Error) async -> Bool = { _ in true },
                                   _ attempt: @escaping (_ late: Bool, _ unheard: Bool) async throws -> T?) async throws -> T? {
        // Its run ended before its first try, or it was taken back: it is not this one's to send, nor to take off the disk.
        guard carried.contains(w.id) else { return nil }
        let mine = run
        var over = false, answered = false, letsGo = true
        let says = {
            guard !over, run == mine, !told.contains(w.id), isKept(w.id) else { return }
            told.insert(w.id)
            waits()
        }
        let slow = Task { try await Task.sleep(for: .seconds(sayAfter)); says() }
        defer { over = true; slow.cancel(); if run == mine, letsGo { ends(w, answered: answered) } }
        /// It is still his, and wanted.
        let stands = { run == mine && carried.contains(w.id) }
        do {
            return try await Task { () -> T? in
                var opId = w.op ?? w.id, tries = 0, failures = 0, cuts = 0, unheard = resumed && w.unsure != false
                while true {
                    while stands(), let first = Optional(ahead(w)), !first.isEmpty {
                        if first.contains(where: { told.contains($0.id) }) { says() }
                        await withCheckedContinuation { inLine.append($0) }
                    }
                    guard stands() else { return nil }
                    let late = resumed || tries > 0 || Date().timeIntervalSince(w.at) > sayAfter
                    // Paired with another Walnut meanwhile: it was for the one before.
                    guard w.pairing == .now else { throw CancellationError() }
                    if late, let over = w.over, Date() >= over { throw TooLate(words: overWords) }
                    if late, Date().timeIntervalSince(w.at) > keptFor { throw TooLate(words: tooOldWords) }
                    do {
                        if !unheard { change(w.id) { $0.unsure = true } }
                        out[w.id] = w
                        defer { out[w.id] = nil; nextInLine() }
                        let one = Try(opId: opId, ago: late || w.words?.ack != nil ? max(0, Int(Date().timeIntervalSince(w.at) * 1_000)) : nil, run: mine, pairing: w.pairing)
                        let answer = try await $trying.withValue(one) { try await attempt(late, unheard) }
                        answered = true
                        return answer
                    } catch {
                        guard stands() else { return nil }
                        let said = verdict(error)
                        // Not on this phone's disk, it is not kept: he has it back at once.
                        if said != .final, !isKept(w.id) { throw error }
                        switch said {
                        case .final: throw error
                        case .failed:
                            failures += 1
                            unheard = true
                            guard failures <= SendRetryPolicy.maxAttempts else { throw error }
                        case .cut:
                            cuts += 1
                            guard cuts <= SendRetryPolicy.maxAttempts else { throw error }
                            // Words keep their id for good, and the server joins it. A press may be made twice, so it gets a new one.
                            if w.words == nil {
                                opId = newId()
                                change(w.id) { $0.op = opId }
                            }
                            unheard = true
                        case .away(let untouched):
                            if !untouched { unheard = true } else if !unheard { change(w.id) { $0.unsure = false } }
                        }
                        tries += 1
                        AppLog.info("org", "kept write goes again", ["taskId": w.node, "threadId": w.thread, "id": w.id, "attempt": String(tries), "error": error.localizedDescription])
                    }
                    if resumed || tries > 1 { says() }
                    try await pause(SendRetryPolicy.delay(forAttempt: tries))
                }
            }.value
        } catch {
            over = true
            if stands() { letsGo = await refused(error) }
            throw error
        }
    }

    // MARK: - Waiting

    private static var sleepers: [UUID: CheckedContinuation<Void, Never>] = [:]
    /// `seconds`, or until Walnut may be back (`wake`).
    static func pause(_ seconds: TimeInterval) async {
        let id = UUID()
        await withCheckedContinuation { c in
            sleepers[id] = c
            Task { try? await Task.sleep(for: .seconds(seconds)); sleepers.removeValue(forKey: id)?.resume() }
        }
    }
    /// The app is in front again, or the feed is back: what waits goes now.
    static func wake() {
        let all = sleepers
        sleepers = [:]
        for c in all.values { c.resume() }
    }
}

extension KeptWrites.Write {
    var words: KeptWrites.Words? { if case .words(let words) = what { words } else { nil } }

    /// What a newer press of his takes the place of; nil: it stands beside every other.
    var replaces: String? {
        guard case .edit(let edit, _) = what else { return nil }
        return edit.kind.map { "\(node)\n\(thread)\n\($0)" }
    }
}
