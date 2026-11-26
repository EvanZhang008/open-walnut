import Foundation

/// Who a share goes to: the CEO (Main), a VP, or a task, as `GET /api/v1/quick/people` lists them.
struct ShareRecipient: Codable, Equatable, Hashable, Identifiable, Sendable {
    enum Kind: String, Codable, Sendable { case ceo, vp, task }

    /// The task id. The CEO's is never sent: the server names Main itself (`to: "ceo"`), which
    /// also makes Main on first use.
    var taskId: String?
    var title: String
    var kind: Kind
    var project: String = ""
    /// What it does or asks now, in one line (may be empty).
    var line: String = ""

    var id: String { kind == .ceo ? "ceo" : (taskId ?? title) }

    /// What `POST /quick/send` takes as `to`.
    var sendTarget: String { kind == .ceo ? "ceo" : (taskId ?? "ceo") }

    /// The name a person reads: the org calls Main the CEO, whatever its task's title.
    var displayName: String { kind == .ceo ? "CEO" : title }

    static let ceo = ShareRecipient(taskId: nil, title: "CEO", kind: .ceo)
}

/// A share kept on this phone until Walnut took it: the words, who it goes to, and its pictures
/// as files beside it. The Share extension writes it before it sends, so nothing is lost when the
/// sheet closes, the network drops or the Mac is away; the app sends what is left when it opens.
struct PendingShare: Codable, Equatable, Identifiable, Sendable {
    /// Also the send's `userUuid` (a v4 uuid): the same share sent again is that send, never a
    /// second copy (`POST /quick/send`, api-v1.md).
    let id: String
    let createdAt: Date
    var recipient: ShareRecipient
    var text: String
    /// JPEG file names in the share's folder, in the order they were shared.
    var images: [String]
    var attempts: Int = 0
    var lastError: String?
}

/// The shares waiting to go, one folder each in the app group's container:
/// `ShareOutbox/<id>/share.json` and `ShareOutbox/<id>/image-<n>.jpg`.
struct ShareOutbox {
    var root: URL

    static var shared: ShareOutbox {
        ShareOutbox(root: VaultShared.containerURL.appendingPathComponent("ShareOutbox", isDirectory: true))
    }

    /// A claim older than this belongs to a process that died mid-send.
    static let claimLifetime: TimeInterval = 180

    private var fm: FileManager { .default }

    private func folder(_ id: String) -> URL { root.appendingPathComponent(id, isDirectory: true) }
    private func manifest(_ id: String) -> URL { folder(id).appendingPathComponent("share.json") }
    private func claimFile(_ id: String) -> URL { folder(id).appendingPathComponent("sending.lock") }

    private static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        return e
    }()

    private static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .iso8601
        return d
    }()

    /// Keeps a new share: its pictures first, then the manifest that makes it visible, so a
    /// reader never sees a share whose pictures are still being written.
    @discardableResult
    func add(recipient: ShareRecipient, text: String, images: [Data], id: String = UUID().uuidString.lowercased(), now: Date = Date()) throws -> PendingShare {
        let dir = folder(id)
        do {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            var names: [String] = []
            for (n, data) in images.enumerated() {
                let name = "image-\(n).jpg"
                try data.write(to: dir.appendingPathComponent(name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                names.append(name)
            }
            let share = PendingShare(id: id, createdAt: now, recipient: recipient, text: text, images: names)
            try write(share)
            return share
        } catch {
            // A share that could not be kept whole is not kept at all.
            try? fm.removeItem(at: dir)
            throw error
        }
    }

    func write(_ share: PendingShare) throws {
        let data = try Self.encoder.encode(share)
        try data.write(to: manifest(share.id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    /// Every kept share, oldest first. A folder without a readable manifest is skipped (one
    /// being written, or left half-made by a process that died before its manifest).
    func all(now: Date = Date()) -> [PendingShare] {
        guard let dirs = try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: [.contentModificationDateKey]) else { return [] }
        return dirs.compactMap { dir in
            guard let data = try? Data(contentsOf: dir.appendingPathComponent("share.json")) else {
                // Pictures with no manifest long after they were written: a process died while
                // keeping the share, so it is no share at all.
                let at = (try? dir.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
                if let at, now.timeIntervalSince(at) > Self.claimLifetime { try? fm.removeItem(at: dir) }
                return nil
            }
            return try? Self.decoder.decode(PendingShare.self, from: data)
        }
        .sorted { $0.createdAt < $1.createdAt }
    }

    func share(_ id: String) -> PendingShare? {
        guard let data = try? Data(contentsOf: manifest(id)) else { return nil }
        return try? Self.decoder.decode(PendingShare.self, from: data)
    }

    func imageData(of share: PendingShare) -> [Data] {
        share.images.compactMap { try? Data(contentsOf: folder(share.id).appendingPathComponent($0)) }
    }

    func remove(_ id: String) {
        try? fm.removeItem(at: folder(id))
    }

    /// Disconnect: every kept share goes with the pairing it was for.
    func removeAll() {
        try? fm.removeItem(at: root)
    }

    /// Takes the share for one send, so the app and the extension never send it at the same time
    /// (the server would take the second as the same send anyway: its `userUuid`). False when
    /// another process holds a fresh claim.
    func claim(_ id: String, now: Date = Date()) -> Bool {
        let file = claimFile(id)
        if let attrs = try? fm.attributesOfItem(atPath: file.path), let at = attrs[.modificationDate] as? Date {
            if now.timeIntervalSince(at) < Self.claimLifetime { return false }
            try? fm.removeItem(at: file)
        }
        // O_EXCL: of two processes creating it at once, only one gets it.
        let fd = open(file.path, O_CREAT | O_EXCL | O_WRONLY, 0o600)
        guard fd >= 0 else { return false }
        close(fd)
        return true
    }

    func release(_ id: String) {
        try? fm.removeItem(at: claimFile(id))
    }
}

/// The list the picker showed last, for a moment when Walnut cannot be reached.
enum PeopleCache {
    private static let key = "walnut.share.people"

    static func load() -> [ShareRecipient] {
        guard let data = VaultShared.defaults.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([ShareRecipient].self, from: data)) ?? []
    }

    static func save(_ people: [ShareRecipient]) {
        guard let data = try? JSONEncoder().encode(people) else { return }
        VaultShared.defaults.set(data, forKey: key)
    }

    static func clear() {
        VaultShared.defaults.removeObject(forKey: key)
    }
}
