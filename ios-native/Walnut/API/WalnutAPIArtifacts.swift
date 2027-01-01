import Foundation

// What threads and tasks hold (reviews, tickets, documents, links) and who made each: `/api/v1/artifacts`
// (server src/web/routes/artifacts-v1.ts, experiment `artifacts_shown`), and the links a search names
// (`links` of `/api/v1/search`). The server works out the group, the name, the status and the maker; the phone draws them.

/// One link a thread or a task holds. Lenient: a word this app does not know never loses the row.
struct ArtifactRow: Decodable, Equatable, Identifiable {
    enum Group: String { case review, ticket, doc, thread, link }
    enum Tone: String { case waiting, running, done, blocked, closed, unknown }
    enum How: String { case made, linked }

    struct Status: Equatable {
        let tone: Tone
        let text: String
    }
    /// The task on record as its maker, or the one that put it there.
    struct By: Codable, Equatable {
        let id: String
        let title: String
    }

    /// Its URL, or its file path. What a write names it by.
    let target: String
    var group: Group = .link
    var name: String
    var title: String? = nil
    var status: Status? = nil
    var how: How = .linked
    var by: By? = nil
    /// `linked` with no `by`: `user`, or nobody on record.
    var byUser = false
    var at: String? = nil
    /// The task whose link it is now: its machine has the file.
    var task: String? = nil
    /// It is on the thread itself, not only on one of its tasks.
    var own = false
    /// It can be taken off here.
    var off = false

    var id: String { target }
    var isWeb: Bool { target.lowercased().hasPrefix("http") }

    private enum CodingKeys: String, CodingKey { case target, group, name, title, status, how, by, who, at, task, own, off }
    private enum StatusKeys: String, CodingKey { case tone, text }

    init(target: String, group: Group = .link, name: String, title: String? = nil, status: Status? = nil, how: How = .linked,
         by: By? = nil, byUser: Bool = false, at: String? = nil, task: String? = nil, own: Bool = false, off: Bool = false) {
        self.target = target
        self.group = group
        self.name = name
        self.title = title
        self.status = status
        self.how = how
        self.by = by
        self.byUser = byUser
        self.at = at
        self.task = task
        self.own = own
        self.off = off
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func text(_ key: CodingKeys) -> String? {
            (try? c.decodeIfPresent(String.self, forKey: key)).flatMap { $0.isEmpty ? nil : $0 }
        }
        target = try c.decode(String.self, forKey: .target)
        name = text(.name) ?? target
        group = text(.group).flatMap(Group.init) ?? .link
        title = text(.title)
        how = text(.how).flatMap(How.init) ?? .linked
        by = try? c.decodeIfPresent(By.self, forKey: .by)
        byUser = text(.who) == "user"
        at = text(.at)
        task = text(.task)
        own = (try? c.decodeIfPresent(Bool.self, forKey: .own)) == true
        off = (try? c.decodeIfPresent(Bool.self, forKey: .off)) == true
        if let s = try? c.nestedContainer(keyedBy: StatusKeys.self, forKey: .status), let words = try? s.decode(String.self, forKey: .text), !words.isEmpty {
            status = Status(tone: (try? s.decode(String.self, forKey: .tone)).flatMap(Tone.init) ?? .unknown, text: words)
        }
    }
}

/// A thread the work of a task belongs to, and the task that keeps it.
struct ArtifactThread: Codable, Equatable, Identifiable {
    let id: String
    let title: String
    let node: String
}

struct ArtifactsAnswer: Decodable, Equatable {
    var rows: [ArtifactRow]
    /// A task's answer alone names them.
    var threads: [ArtifactThread]

    private enum CodingKeys: String, CodingKey { case artifacts, threads }
    init(rows: [ArtifactRow], threads: [ArtifactThread] = []) {
        self.rows = rows
        self.threads = threads
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        rows = try c.decode([Lenient<ArtifactRow>].self, forKey: .artifacts).compactMap(\.value)
        threads = (try? c.decodeIfPresent([Lenient<ArtifactThread>].self, forKey: .threads))?.compactMap(\.value) ?? []
    }
}

/// Every open thread of one task, by thread id.
struct NodeArtifactsAnswer: Decodable, Equatable {
    var threads: [String: [ArtifactRow]]

    private enum CodingKeys: String, CodingKey { case threads }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        threads = try c.decode([String: [Lenient<ArtifactRow>]].self, forKey: .threads).mapValues { $0.compactMap(\.value) }
    }
}

/// One link a search named, with who made it. `madeBy` nil: nothing on record says.
struct LinkFound: Codable, Equatable, Identifiable {
    struct Holder: Codable, Equatable, Identifiable {
        let id: String
        let title: String
        var at: String? = nil
    }
    let target: String
    let kind: String
    var madeBy: Holder? = nil
    var threads: [ArtifactThread]? = nil
    var alsoChangedBy: [Holder]? = nil
    var linkedOn: [Holder]? = nil

    var id: String { target }
    /// Every task the answer names.
    var holders: [Holder] { [madeBy].compactMap { $0 } + (alsoChangedBy ?? []) + (linkedOn ?? []) }

    private enum CodingKeys: String, CodingKey {
        case target, kind, threads
        case madeBy = "made_by", alsoChangedBy = "also_changed_by", linkedOn = "linked_on"
    }

    init(target: String, kind: String, madeBy: Holder? = nil, threads: [ArtifactThread]? = nil, alsoChangedBy: [Holder]? = nil, linkedOn: [Holder]? = nil) {
        self.target = target
        self.kind = kind
        self.madeBy = madeBy
        self.threads = threads
        self.alsoChangedBy = alsoChangedBy
        self.linkedOn = linkedOn
    }

    /// Lenient: a link this app cannot read never loses the search's rows (one with no `target` is drawn nowhere).
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func list<T: Decodable>(_ key: CodingKeys) -> [T]? { (try? c.decodeIfPresent([Lenient<T>].self, forKey: key))?.compactMap(\.value) }
        target = (try? c.decode(String.self, forKey: .target)) ?? ""
        kind = (try? c.decode(String.self, forKey: .kind)) ?? "link"
        madeBy = try? c.decodeIfPresent(Holder.self, forKey: .madeBy)
        threads = list(.threads)
        alsoChangedBy = list(.alsoChangedBy)
        linkedOn = list(.linkedOn)
    }
}

/// An element of a list that may not decode: the rest of the list stands.
struct Lenient<Value: Decodable>: Decodable {
    let value: Value?
    init(from decoder: Decoder) throws { value = try? Value(from: decoder) }
}

extension WalnutAPI {
    /// Where a list lives: a thread on the task that keeps it, or a task.
    enum ArtifactPlace: Hashable {
        case thread(node: String, id: String)
        case task(String)

        var fields: [String: String] {
            switch self {
            case .thread(let node, let id): ["node": node, "thread": id]
            case .task(let id): ["task": id]
            }
        }
    }
    enum ArtifactChange: Equatable {
        case add(String), remove(String)
    }

    /// The open threads of `node`, all in one answer.
    func nodeArtifacts(_ node: String) async throws -> NodeArtifactsAnswer {
        try await get("/artifacts?node=\(Self.queryValue(node))")
    }

    func artifacts(_ place: ArtifactPlace) async throws -> ArtifactsAnswer {
        let query = place.fields.sorted { $0.key < $1.key }.map { "\($0.key)=\(Self.queryValue($0.value))" }.joined(separator: "&")
        return try await get("/artifacts?\(query)")
    }

    /// Adds a link or a path, or takes one off; the rows after it. Sent twice it changes nothing more.
    func changeArtifacts(_ place: ArtifactPlace, _ change: ArtifactChange) async throws -> ArtifactsAnswer {
        var body = place.fields
        switch change {
        case .add(let text): body["add"] = text
        case .remove(let target): body["remove"] = target
        }
        return try await send("POST", "/artifacts", body: body, retrySafe: true)
    }
}
