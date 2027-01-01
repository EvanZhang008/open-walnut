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
@Observable
final class ArtifactsModel {
    typealias Place = WalnutAPI.ArtifactPlace
    typealias Change = WalnutAPI.ArtifactChange
    nonisolated static let experimentID = "artifacts_shown"

    static let shared = ArtifactsModel()

    private(set) var served: [Place: ArtifactsAnswer] = [:]
    /// Its last read did not answer.
    private(set) var failed: Set<Place> = []

    @ObservationIgnored private let on: @MainActor () -> Bool
    @ObservationIgnored private let readNode: (String) async throws -> NodeArtifactsAnswer
    @ObservationIgnored private let read: (Place) async throws -> ArtifactsAnswer
    @ObservationIgnored private let write: (Place, Change) async throws -> ArtifactsAnswer
    @ObservationIgnored private var asking: [String: Task<Void, Never>] = [:]
    /// Asked again while its read was out: that one may have missed the change.
    @ObservationIgnored private var again: Set<String> = []
    /// Writes answered so far: a read begun before one is older than its answer.
    @ObservationIgnored private var writes = 0
    /// The pairing the rows are of.
    @ObservationIgnored private var era = 0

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
    }

    var isOn: Bool { on() }

    /// How many `place` holds; nil before the server said.
    func count(_ place: Place) -> Int? { isOn ? served[place]?.rows.count : nil }

    /// Every open thread of `node`.
    func ask(node: String) async {
        await once("node \(node)") { [readNode] in
            let answer = try await readNode(node)
            return { model in for (id, rows) in answer.threads { model.keep(.init(rows: rows), at: .thread(node: node, id: id)) } }
        } failed: { _ in }
    }

    func ask(_ place: Place) async {
        await once("\(place)") { [read] in
            let answer = try await read(place)
            return { $0.keep(answer, at: place) }
        } failed: { $0.failed.insert(place) }
    }

    /// The server's own sentence when it refused, or why it did not answer; nil once it is done.
    func change(_ place: Place, _ what: Change) async -> String? {
        guard isOn else { return nil }
        let mine = era
        do {
            var answer = try await write(place, what)
            guard mine == era else { return nil }
            writes += 1
            // A thread's write names no threads, a task's always does.
            if answer.threads.isEmpty { answer.threads = served[place]?.threads ?? [] }
            keep(answer, at: place)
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
        served = [:]
        failed = []
    }

    private func keep(_ answer: ArtifactsAnswer, at place: Place) {
        // The same again draws nothing anew.
        if served[place] != answer { served[place] = answer }
        if failed.contains(place) { failed.remove(place) }
    }

    /// One read of `name` at a time; asked meanwhile, it runs once more.
    private func once(_ name: String, _ read: @escaping () async throws -> (ArtifactsModel) -> Void,
                      failed: @escaping (ArtifactsModel) -> Void) async {
        guard isOn else { return }
        if let running = asking[name] { again.insert(name); return await running.value }
        let mine = era
        let task = Task { [weak self] in
            while let self, self.era == mine {
                self.again.remove(name)
                let before = self.writes
                do {
                    let keeps = try await read()
                    guard self.era == mine else { return }
                    if self.writes == before { keeps(self) } else { self.again.insert(name) }
                } catch {
                    guard self.era == mine else { return }
                    AppLog.warn("artifacts", "read failed", ["what": name, "error": String(describing: error)])
                    failed(self)
                }
                if !self.again.contains(name) { self.asking[name] = nil; return }
            }
        }
        asking[name] = task
        await task.value
    }
}

// MARK: - Words

extension ArtifactRow {
    static let noMaker = "No record of who made it"

    /// Who made it or put it there, as its row says it. `known`: the server has answered. Before that there is no record to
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

/// What an open list shows, in the order it opened with: what reaches the place meanwhile is there when the list is opened
/// again. The first answer adds what the phone could not know; the reader's own add and take off go in at once.
struct ArtifactsHeld: Equatable {
    private var targets: [String] = []
    private var last: [String: ArtifactRow] = [:]
    private(set) var known = false

    init(_ rows: [ArtifactRow] = [], known: Bool = false) {
        self.known = known
        targets = rows.map(\.target)
        note(rows)
    }

    var rows: [ArtifactRow] { targets.compactMap { last[$0] } }
    func row(_ target: String) -> ArtifactRow? { last[target] }

    mutating func reads(_ rows: [ArtifactRow], known now: Bool) {
        note(rows)
        guard now, !known else { return }
        known = true
        targets += rows.map(\.target).filter { !targets.contains($0) }
    }

    mutating func changed(_ what: WalnutAPI.ArtifactChange, after rows: [ArtifactRow]) {
        note(rows)
        known = true
        let there = rows.map(\.target)
        switch what {
        case .add: targets += there.filter { !targets.contains($0) }
        case .remove(let target): if !there.contains(target) { targets.removeAll { $0 == target } }
        }
    }

    private mutating func note(_ rows: [ArtifactRow]) { for r in rows { last[r.target] = r } }
}
