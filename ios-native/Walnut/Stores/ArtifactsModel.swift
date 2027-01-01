import Foundation
import Observation

/// What threads and tasks hold, by place, for the tag on a card, its list and the task page (experiment
/// `artifacts_shown`; the web's artifacts-store.ts). Off, nothing is asked and nothing is kept.
///
///   a page of threads  -> ask(node:)   one request for all the threads of that task
///   an open list, a task page -> ask(place)
///   add, take off      -> change(...)  the server's rows after it, or its sentence why not
///
/// Nothing here runs on a timer: each page asks as it comes up and when the links of its threads change.
@MainActor
final class ArtifactsModel {
    typealias Place = WalnutAPI.ArtifactPlace
    typealias Change = WalnutAPI.ArtifactChange
    nonisolated static let experimentID = "artifacts_shown"
    static let offWords = "Artifacts are switched off, so nothing was sent."

    static let shared = ArtifactsModel()

    private struct Kept: Equatable {
        let id: String
        var answer: ArtifactsAnswer?
        /// Its last read did not answer.
        var failed = false
    }
    private var kept: [Place: Kept] = [:]
    /// Each place watched on its own: one card's answer draws no other card again.
    private let watches = RowWatches<Kept>(id: \.id)

    private let on: @MainActor () -> Bool
    private let readNode: (String) async throws -> NodeArtifactsAnswer
    private let read: (Place) async throws -> ArtifactsAnswer
    private let write: (Place, Change) async throws -> ArtifactsAnswer
    private var asking: [String: Task<Bool, Never>] = [:]
    /// Asked again while its read was out: that one may have missed the change.
    private var again: Set<String> = []
    /// Counts reads begun and writes answered. A place is in a task's read and in its own, and takes only what is newer than
    /// what it has (`asOf`).
    private var clock = 0
    private var asOf: [Place: Int] = [:]
    /// The pairing the rows are of.
    private var era = 0

    init(
        on: @escaping @MainActor () -> Bool = { ServerClientSettings.shared.isOn(ArtifactsModel.experimentID) },
        readNode: @escaping (String) async throws -> NodeArtifactsAnswer = { try await WalnutAPI().nodeArtifacts($0) },
        read: @escaping (Place) async throws -> ArtifactsAnswer = { try await WalnutAPI().artifacts($0) },
        write: @escaping (Place, Change) async throws -> ArtifactsAnswer = { try await WalnutAPI().changeArtifacts($0, $1) }
    ) {
        self.on = on
        self.readNode = readNode
        self.read = read
        self.write = write
        watches.source = { [weak self] in self.map { Array($0.kept.values) } ?? [] }
    }

    var isOn: Bool { on() }

    /// What the server last said of `place`; nil before it did.
    func answer(_ place: Place) -> ArtifactsAnswer? { watches.row(Self.key(place))?.answer }
    func failed(_ place: Place) -> Bool { watches.row(Self.key(place))?.failed ?? false }
    /// How many `place` holds; nil before the server said.
    func count(_ place: Place) -> Int? { isOn ? answer(place)?.rows.count : nil }

    /// Every open thread of `node`. Whether the server answered.
    @discardableResult
    func ask(node: String) async -> Bool {
        await once("node \(node)") { [self] in
            let threads = try await readNode(node).threads
            return { began in self.keep(threads.map { (.thread(node: node, id: $0.key), .init(rows: $0.value)) }, asOf: began) }
        } failed: { _ in }
    }

    @discardableResult
    func ask(_ place: Place) async -> Bool {
        await once(Self.key(place)) { [self] in
            let answer = try await read(place)
            return { began in self.keep([(place, answer)], asOf: began) }
        } failed: { began in
            guard began > self.asOf[place, default: 0] else { return }
            self.kept[place, default: Kept(id: Self.key(place))].failed = true
            self.tell()
        }
    }

    /// The server's own sentence when it refused, or why nothing was done; nil once the server took it.
    func change(_ place: Place, _ what: Change) async -> String? {
        guard isOn else { return Self.offWords }
        let mine = era
        do {
            var said = try await write(place, what)
            guard mine == era else { return nil }
            // A thread's write names no threads, a task's always does.
            if said.threads.isEmpty { said.threads = kept[place]?.answer?.threads ?? [] }
            clock += 1
            keep([(place, said)], asOf: clock)
            return nil
        } catch {
            AppLog.warn("artifacts", "change refused", ["error": String(describing: error)])
            return error.localizedDescription
        }
    }

    /// Disconnect: nothing of that server stays.
    func forget() {
        era += 1
        asking.values.forEach { $0.cancel() }
        asking = [:]
        again = []
        kept = [:]
        asOf = [:]
        tell()
    }

    private static func key(_ place: Place) -> String { "\(place)" }

    private func keep(_ answers: [(Place, ArtifactsAnswer)], asOf began: Int) {
        for (place, answer) in answers where began > asOf[place, default: 0] {
            asOf[place] = began
            kept[place] = Kept(id: Self.key(place), answer: answer)
        }
        tell()
    }
    private func tell() { watches.update(Array(kept.values)) }

    /// One read of `name` at a time; asked meanwhile, it runs once more. Whether the last one answered.
    private func once(_ name: String, _ read: @escaping @MainActor () async throws -> @MainActor (Int) -> Void,
                      failed: @escaping @MainActor (Int) -> Void) async -> Bool {
        guard isOn else { return false }
        if let running = asking[name] { again.insert(name); return await running.value }
        let mine = era
        let task = Task { () -> Bool in
            var answered = false
            repeat {
                again.remove(name)
                clock += 1
                let began = clock
                do {
                    let keeps = try await read()
                    guard era == mine else { return false }
                    keeps(began)
                    answered = true
                } catch {
                    guard era == mine else { return false }
                    AppLog.warn("artifacts", "read failed", ["what": name, "error": String(describing: error)])
                    failed(began)
                    answered = false
                }
            } while again.contains(name) && isOn
            again.remove(name)
            asking[name] = nil
            return answered
        }
        asking[name] = task
        return await task.value
    }
}

// MARK: - Words

extension ArtifactRow {
    static let noMaker = "No record of who made it"

    /// Who made it or put it there, as its row says it. `known`: the server has confirmed the row. Before that there is no record to
    /// read, so the row says nothing of its maker, never that there is none (nil).
    func madeLine(known: Bool) -> String? {
        let day = Self.day(at).map { " \u{00B7} \($0)" } ?? ""
        if let by { return "\(how == .made ? "Made" : "Linked") by \(by.title)\(day)" }
        if byUser { return "Linked by you\(day)" }
        guard known else { return nil }
        return (own ? "Added to this thread" : Self.noMaker) + day
    }

    /// "Jan 5, 2026", as the web writes it.
    static func day(_ iso: String?) -> String? {
        guard let iso, let date = WalnutTask.parseISO(iso) else { return nil }
        return dayFormat.string(from: date)
    }
    private static let dayFormat: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "MMM d, yyyy"
        return f
    }()

    /// "1 artifact", "6 artifacts".
    static func words(_ count: Int) -> String { "\(count) \(count == 1 ? "artifact" : "artifacts")" }

    /// What tells it apart where its name alone does not: another row has that name too, or the name was cut short.
    func address(among rows: [ArtifactRow]) -> String? {
        let address = target.replacingOccurrences(of: #"^https?://"#, with: "", options: .regularExpression)
        if rows.contains(where: { $0.target != target && $0.name == name }) { return address }
        let last = (address.components(separatedBy: CharacterSet(charactersIn: "?#"))[0].components(separatedBy: "/").last ?? "")
            .replacingOccurrences(of: #"\.\w+$"#, with: "", options: .regularExpression)
        let words = last.replacingOccurrences(of: #"[-_]+"#, with: " ", options: .regularExpression).lowercased()
        guard last.count > name.count + 2, words.hasPrefix(name.lowercased()) else { return nil }
        return isWeb ? address : last
    }

    /// A task's link tags, before the server said who made them (`known` false for these).
    static func rows(of links: [LinkTagView]) -> [ArtifactRow] {
        links.filter { $0.gone != true }.map {
            ArtifactRow(target: $0.target, group: $0.group.flatMap(Group.init) ?? .doc, name: $0.name)
        }
    }
}

/// The sections of a list, in order.
enum ArtifactGroups {
    static let all: [(title: String, holds: [ArtifactRow.Group])] = [
        ("Reviews", [.review]), ("Tickets", [.ticket]), ("Documents", [.doc]), ("Links", [.link, .thread]),
    ]
    static func of(_ rows: [ArtifactRow]) -> [(title: String, rows: [ArtifactRow])] {
        all.map { g in (g.title, rows.filter { g.holds.contains($0.group) }) }.filter { !$0.rows.isEmpty }
    }
}

/// What an open list shows. The first answer since it opened settles which rows it has; from then on they keep their places,
/// and what reaches the place meanwhile is there when the list is opened again. The reader's own add and take off go in at once.
struct ArtifactsHeld: Equatable {
    private var targets: [String] = []
    private var last: [String: ArtifactRow] = [:]
    /// The server has said what the place holds, now or before the list was opened.
    private(set) var known = false
    private var settled = false
    /// The rows of the newest answer since the list opened. Any other is a copy the phone kept.
    private var confirmed: Set<String> = []

    init(_ rows: [ArtifactRow] = [], known: Bool = false) {
        self.known = known
        targets = rows.map(\.target)
        note(rows)
    }

    var rows: [ArtifactRow] { targets.compactMap { last[$0] } }
    func row(_ target: String) -> ArtifactRow? { last[target] }
    func isConfirmed(_ target: String) -> Bool { confirmed.contains(target) }

    /// What the phone has of the place changed.
    mutating func reads(_ rows: [ArtifactRow]) {
        note(rows)
        if settled { confirmed = Set(rows.map(\.target)) }
    }

    /// The list's own read was answered.
    mutating func settles(_ rows: [ArtifactRow]) {
        let first = !settled
        settled = true
        known = true
        reads(rows)
        guard first else { return }
        targets = targets.filter(confirmed.contains) + rows.map(\.target).filter { !targets.contains($0) }
    }

    mutating func changed(_ what: WalnutAPI.ArtifactChange, after rows: [ArtifactRow]) {
        settles(rows)
        switch what {
        case .add: targets += rows.map(\.target).filter { !targets.contains($0) }
        case .remove(let target): if !isConfirmed(target) { targets.removeAll { $0 == target } }
        }
    }

    private mutating func note(_ rows: [ArtifactRow]) { for r in rows { last[r.target] = r } }
}
