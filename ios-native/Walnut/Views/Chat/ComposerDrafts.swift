import Foundation
import Observation
import os

/// Durable owner of composer state (draft text + picked images), keyed per
/// conversation / per session.
///
/// Why this exists: the composer used to hold its draft in view-local `@State`.
/// That makes the text only as durable as the view's IDENTITY, and a SwiftUI
/// view inside a `safeAreaInset` under a tab, a `NavigationStack`, and a
/// keyboard-driven safe-area change has many ways to be re-identified — each of
/// which silently resets `@State` and drops whatever the user had typed
/// (reported: type, dismiss the keyboard, text gone). State whose loss the user
/// notices must not be owned by a view.
///
/// Text is mirrored to UserDefaults so it also survives a background kill.
/// Images are memory-only on purpose: they are large, they are re-pickable, and
/// persisting photo bytes on disk for an unsent message is not a trade worth
/// making. Those of a send that came back refused stay on disk (`keptPictures`):
/// they had left the box for good.
@Observable
@MainActor
final class ComposerDrafts {
    static let shared = ComposerDrafts()

    // Observed per key, never as a whole: a box reading its own draft is drawn again when that
    // draft changes, not when another box's does (2026-12-09: on a Threads page with a field in
    // every box, each keystroke in one redrew every box on the page). Every store below is kept
    // out of observation; a change to a key bumps that key's `ComposerDraftSlot` (`changed`), which `observe`
    // registers on each read.
    @ObservationIgnored private var text: [String: String] = [:] {
        didSet { changed(oldValue, text) { $0 } }
    }
    @ObservationIgnored private var images: [String: [SelectedImage]] = [:] {
        didSet { changed(oldValue, images) { $0.map(\.id) } }
    }
    /// Attached files (a session's videos and documents). Memory-only like the
    /// images; the bytes are the app's copies in `ComposerFileStore`.
    @ObservationIgnored private var files: [String: [ComposerFile]] = [:] {
        didSet { changed(oldValue, files) { $0 } }
    }
    /// Each draft's picked references, `@[label]` -> its `<task-ref/>` tag
    /// (`ComposerSuggestController`): the draft keeps the token, this keeps what it stands for,
    /// so a box built again (a row scrolled back, a letter opened again, a relaunch) still sends
    /// the tag. Kept on disk beside the words; written only on a pick or a send, never per keystroke.
    @ObservationIgnored private var refs: [String: [String: String]] = [:] {
        didSet { changed(oldValue, refs) { $0 } }
    }

    @ObservationIgnored private var slots: [String: ComposerDraftSlot] = [:]

    /// The reader of `key` is redrawn when `key` changes.
    private func observe(_ key: String) {
        if let slot = slots[key] { _ = slot.changes; return }
        let slot = ComposerDraftSlot()
        slots[key] = slot
        _ = slot.changes
    }

    /// Bumps each read key whose value differs between `old` and `new` (by `identity`).
    private func changed<V, I: Equatable>(_ old: [String: V], _ new: [String: V], identity: (V) -> I) {
        for (key, slot) in slots where old[key].map(identity) != new[key].map(identity) { slot.changes &+= 1 }
    }

    /// The drafts with words or pictures in them now, of those `of` takes. Not observed: whoever asks looks once.
    func holding(_ of: (String) -> Bool) -> [String] {
        text.filter { of($0.key) && !$0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }.map(\.key) + images.filter { of($0.key) && !$0.value.isEmpty }.map(\.key)
    }

    private static let storageKey = "walnut.composerDrafts"
    private static let refsStorageKey = "walnut.composerDraftRefs"
    /// Cap the persisted set so a long-lived install can't grow it without
    /// bound (one entry per conversation the user ever typed in).
    /// Over every family's own cap together (`OrgThreadFollowUpDraft.kept`, twice with what each was begun for).
    private static let maxPersistedDrafts = 600
    /// DEBUG launch argument (`-walnut.resetThreadFollowUps YES`) that drops every unsent thread
    /// Follow up at launch. `UITestLaunch` passes it on every UI test launch.
    nonisolated static let resetThreadFollowUpsArgument = "walnut.resetThreadFollowUps"

    /// The app's one is `shared`; WalnutTests make another as the next run would.
    init() {
        if let saved = AppPrefs.defaults.dictionary(forKey: Self.storageKey) as? [String: String] {
            text = saved
        }
        if let saved = AppPrefs.defaults.dictionary(forKey: Self.refsStorageKey) as? [String: [String: String]] {
            refs = saved
        }
        keptPictures = AppPrefs.defaults.dictionary(forKey: Self.picturesStorageKey) as? [String: [String]] ?? [:]
        // Another picture is not kept past the app's end, and neither is what it was begun on.
        let holds = Set(text.keys).union(keptPictures.keys)
        begunOn = (AppPrefs.defaults.dictionary(forKey: Self.begunStorageKey) as? [String: String] ?? [:]).filter { holds.contains($0.key) }
        returnNotes = (AppPrefs.defaults.dictionary(forKey: Self.notesStorageKey) as? [String: String] ?? [:]).filter { holds.contains($0.key) }
        #if DEBUG
        // UI tests reuse one simulator and the same thread ids: each launch starts with no
        // unsent Follow up, so one run's words never land in the next run's composer.
        if UserDefaults.standard.bool(forKey: Self.resetThreadFollowUpsArgument) {
            let kept = text.filter { !$0.key.hasPrefix(OrgThreadFollowUpDraft.prefix) }
            if kept.count != text.count {
                text = kept
                AppPrefs.defaults.set(text, forKey: Self.storageKey)
            }
            let keptRefs = refs.filter { !$0.key.hasPrefix(OrgThreadFollowUpDraft.prefix) }
            if keptRefs.count != refs.count {
                refs = keptRefs
                AppPrefs.defaults.set(refs, forKey: Self.refsStorageKey)
            }
            returnNotes = returnNotes.filter { !$0.key.hasPrefix(OrgThreadFollowUpDraft.prefix) }
            keptPictures = keptPictures.filter { !$0.key.hasPrefix(OrgThreadFollowUpDraft.prefix) }
            AppPrefs.defaults.set(returnNotes, forKey: Self.notesStorageKey)
            AppPrefs.defaults.set(keptPictures, forKey: Self.picturesStorageKey)
        }
        #endif
        readPictures()
        // Durability edge for the debounced persist: iOS only kills the app
        // AFTER backgrounding, so flushing here keeps the "survives a
        // background kill" guarantee intact (a hard crash can lose at most
        // the debounce window of typing).
        LifecycleHub.shared.register(self)
    }

    func draft(_ key: String) -> String { observe(key); return text[key] ?? "" }

    func setDraft(_ value: String, key: String) {
        guard text[key] != value else { return }
        if value.isEmpty { text[key] = nil; ends(key) } else { text[key] = value }
        schedulePersist()
    }

    /// Why words came back into a box (`HeldSessionSends`: held for the Mac, never delivered; `KeptWrites`: refused),
    /// said under it until the box is sent or emptied, also after the app ended.
    @ObservationIgnored private var returnNotes: [String: String] = [:] {
        didSet {
            changed(oldValue, returnNotes) { $0 }
            if returnNotes != oldValue { AppPrefs.defaults.set(returnNotes, forKey: Self.notesStorageKey) }
        }
    }
    private static let notesStorageKey = "walnut.composerDraftNotes"
    func returnNote(_ key: String) -> String? { observe(key); return returnNotes[key] }
    func setReturnNote(_ note: String?, key: String) { returnNotes[key] = note }

    /// What stood before him as he began `key`'s draft, as its box says it, kept with the draft till it is empty again.
    @ObservationIgnored private var begunOn: [String: String] = [:] {
        didSet { if begunOn != oldValue { AppPrefs.defaults.set(begunOn, forKey: Self.begunStorageKey) } }
    }
    private static let begunStorageKey = "walnut.composerDraftBegun"
    func begun(_ key: String) -> String? { begunOn[key] }
    /// `anew`: other words of the same draft are on their way, and these are the next ones.
    func begins(_ key: String, on what: String?, anew: Bool = false) { if anew || begunOn[key] == nil { begunOn[key] = what } }
    private func ends(_ key: String) { if !holds(key), keptPictures[key] == nil { begunOn[key] = nil; returnNotes[key] = nil } }
    func holds(_ key: String) -> Bool { !draft(key).isEmpty || !images(key).isEmpty }

    /// Keeps at most `max` text drafts under `prefix` besides `keeping`, which always stays: a
    /// family of per-item drafts (one note per email) must not crowd the store's others out. Sorted
    /// keys, as the persist trim, so the same ones go every time.
    func trimDrafts(prefix: String, keeping: String, max: Int) {
        // Every draft under the prefix, words or pictures: one with pictures and no words yet
        // still counts, so its pictures cannot stay in memory past the cap.
        let keys = Set(text.keys).union(images.keys).union(files.keys)
        let others = keys.filter { $0.hasPrefix(prefix) && $0 != keeping }.sorted()
        guard others.count > max else { return }
        // A dropped draft takes its pictures and files with it.
        var droppedRefs = false
        for key in others.prefix(others.count - max) {
            text[key] = nil
            images[key] = nil
            files[key] = nil
            begunOn[key] = nil
            returnNotes[key] = nil
            letsGo(keptPictures[key] ?? [], of: key)
            if refs.removeValue(forKey: key) != nil { droppedRefs = true }
        }
        if droppedRefs { persistRefs() }
        schedulePersist()
    }

    /// The references picked into `key`'s draft (label -> tag).
    func refs(_ key: String) -> [String: String] { observe(key); return refs[key] ?? [:] }

    /// Picks and sends are rare, so this writes at once: a reference picked a moment before a
    /// background kill still sends as its tag after the relaunch.
    func setRefs(_ value: [String: String], key: String) {
        guard refs[key] ?? [:] != value else { return }
        if value.isEmpty { refs[key] = nil } else { refs[key] = value }
        persistRefs()
    }

    func images(_ key: String) -> [SelectedImage] { observe(key); return images[key] ?? [] }

    func setImages(_ value: [SelectedImage], key: String) {
        // Sent or removed: off the disk too. One that is still being read back is neither.
        letsGo(Set((images[key] ?? []).map(\.id)).subtracting(value.map(\.id)).map(\.uuidString), of: key)
        if value.isEmpty { images[key] = nil; ends(key) } else { images[key] = value }
    }

    /// The pictures of a send that came back, each on disk under its id until it is sent or removed.
    @ObservationIgnored private var keptPictures: [String: [String]] = [:] {
        didSet { if keptPictures != oldValue { AppPrefs.defaults.set(keptPictures, forKey: Self.picturesStorageKey) } }
    }
    private static let picturesStorageKey = "walnut.composerDraftPictures", picturePrefix = "draft-picture-"
    private func letsGo(_ ids: [String], of key: String) {
        guard let kept = keptPictures[key], case let left = kept.filter({ !ids.contains($0) }), left != kept else { return }
        for id in kept where ids.contains(id) { DurableStore.remove(key: Self.picturePrefix + id) }
        keptPictures[key] = left.isEmpty ? nil : left
    }

    /// The pictures of words on their way back, on disk before the words: all of them, or none (false).
    func writePictures(_ pictures: [SelectedImage]) async -> Bool {
        for one in pictures where await !DurableStore.saveAsync(one.jpegData, key: Self.picturePrefix + one.id.uuidString) {
            dropPictures(pictures)
            return false
        }
        return true
    }
    func dropPictures(_ pictures: [SelectedImage]) { for one in pictures { DurableStore.remove(key: Self.picturePrefix + one.id.uuidString) } }
    /// Those, in `key`'s draft before the ones there now.
    func takePictures(_ pictures: [SelectedImage], key: String) {
        guard !pictures.isEmpty else { return }
        keptPictures[key, default: []] += pictures.map(\.id.uuidString)
        setImages(pictures + images(key), key: key)
    }
    /// The draft `key` goes on in the field `into`, which has its words and pictures by now: with why it came back, and what is on disk of it.
    func goesOn(_ key: String, into: String) {
        if let note = returnNotes[key] { returnNotes[into] = note }
        if let kept = keptPictures.removeValue(forKey: key) { keptPictures[into, default: []] += kept }
    }
    /// Those an ended run left, in their fields again; the file of no draft goes.
    private func readPictures() {
        let named = Set(keptPictures.values.joined())
        for file in DurableStore.keys(withPrefix: Self.picturePrefix) where !named.contains(String(file.dropFirst(Self.picturePrefix.count))) { DurableStore.remove(key: file) }
        guard !named.isEmpty else { return }
        Task {
            for id in keptPictures.values.joined() {
                let data = await DurableStore.loadAsync(Data.self, key: Self.picturePrefix + id)
                let read = await Task.detached { data.map(SelectedImage.kept) }.value
                // The field its draft is in by now; none: he sent or removed it meanwhile.
                guard let key = keptPictures.first(where: { $0.value.contains(id) })?.key else { continue }
                if var one = read, let uuid = UUID(uuidString: id) {
                    one.id = uuid
                    setImages(images(key) + [one], key: key)
                } else {
                    letsGo([id], of: key)
                    returnNotes[key] = Self.pictureLost
                }
            }
        }
    }
    /// A picture of words that came back is gone from this phone. English UI text.
    nonisolated static let pictureLost = "Not sent. A picture of it can no longer be read on this phone: add it again."

    func files(_ key: String) -> [ComposerFile] { observe(key); return files[key] ?? [] }

    func setFiles(_ value: [ComposerFile], key: String) {
        if value.isEmpty { files[key] = nil } else { files[key] = value }
    }

    /// What a box does once what it sent was taken: those words leave its draft. Run once, by the send at its
    /// receipt where it can say so, else by the box as its owner answers.
    @ObservationIgnored private var whenTaken: [String: @MainActor () -> Void] = [:]
    func sends(_ key: String, whenTaken settle: (@MainActor () -> Void)?) { whenTaken[key] = settle }
    func taken(_ key: String) { whenTaken.removeValue(forKey: key)?() }

    /// What he sent from the box `key` (`words`, `pictures`) is kept with its send: it leaves the box, and what he wrote there since stays.
    func leaves(_ key: String, _ words: String, _ pictures: [SelectedImage]) {
        let after = ReplyBox.afterReceipt(sent: words, sentPictures: pictures.map(\.id), draft: draft(key), draftPictures: images(key).map(\.id))
        if after.words.isEmpty, after.pictures.isEmpty { return clear(key) }
        setImages(images(key).filter { after.pictures.contains($0.id) }, key: key)
        setDraft(after.words, key: key)
        persistNow()
    }
    /// It is in the box again, before what he wrote there since.
    func returns(_ key: String, _ words: String, _ pictures: [SelectedImage]) {
        setDraft(VoiceDictationText.appending(draft(key), to: words) ?? words, key: key)
        setImages(pictures + images(key), key: key)
        persistNow()
    }
    /// The words of a recording, for the box `key` though it is not on the screen.
    func adds(_ words: String, to key: String) {
        setDraft(VoiceDictationText.appending(words, to: draft(key)) ?? draft(key), key: key)
        persistNow()
    }

    /// Everything unsent in `from`, with its pictures, files and references, goes on in `into`, ahead of what is there
    /// already: a task's new session opens with the words that were in the box of the one it replaced.
    func moves(_ from: String, into: String) {
        let words = draft(from), pictures = images(from), attached = files(from)
        guard from != into, holds(from) || !attached.isEmpty else { return }
        let there = draft(into)
        setDraft(words.isEmpty ? there : there.isEmpty ? words : words + "\n" + there, key: into)
        setImages(pictures + images(into), key: into)
        setFiles(attached + files(into), key: into)
        setRefs(refs(into).merging(refs(from)) { there, _ in there }, key: into)
        begins(into, on: begun(from))
        goesOn(from, into: into)
        setRefs([:], key: from)
        clear(from)
    }

    /// Every file any draft holds, so a launch-time sweep keeps their copies.
    var heldFileIDs: Set<String> { Set(files.values.flatMap { $0.map(\.id) }) }

    /// Called after a send hands the content to a store — the store owns
    /// no-loss preservation from that point (failed bubbles keep text + images).
    /// Clears persist IMMEDIATELY (they're rare and must not be resurrected
    /// by a crash inside the debounce window). The references stay: a refused send puts its
    /// words back (`ComposerBar.restoreRefusedDraft`), and its tokens still need their tags;
    /// the box's own controller lets them go once its words were taken.
    func clear(_ key: String) {
        text[key] = nil
        images[key] = nil
        files[key] = nil
        returnNotes[key] = nil
        begunOn[key] = nil
        letsGo(keptPictures[key] ?? [], of: key)
        persistNow()
    }

    // MARK: - Debounced persistence (audit MAIN-9)
    //
    // persist() serializes the WHOLE drafts dictionary (up to `maxPersistedDrafts`, each
    // unbounded — LongDraftEditor supports 50K+ chars) through the
    // UserDefaults plist bridge synchronously on the MainActor, and setDraft
    // runs per keystroke. Measured 3.4ms/keystroke at the pathological cap —
    // pure waste at typing rate. Keystrokes now coalesce into one write per
    // `persistDebounce`; background flush (above) preserves durability.

    @ObservationIgnored private var persistTask: Task<Void, Never>?
    private static let persistDebounce: Duration = .milliseconds(500)

    #if DEBUG
    /// UserDefaults-write counter for ComposerFreezeTests.
    static let persistWrites = OSAllocatedUnfairLock(initialState: 0)
    #endif

    private func schedulePersist() {
        guard persistTask == nil else { return } // trailing-edge coalesce
        persistTask = Task { [weak self] in
            try? await Task.sleep(for: Self.persistDebounce)
            guard let self, !Task.isCancelled else { return }
            self.persistTask = nil
            self.persistNow()
        }
    }

    /// On disk now, not at the next write (`schedulePersist`).
    func persistNow() {
        persistTask?.cancel()
        persistTask = nil
        var snapshot = text
        if snapshot.count > Self.maxPersistedDrafts {
            // Deterministic trim (sorted keys) — no timestamps to order by, and
            // an arbitrary dictionary order would drop a different draft each
            // launch.
            for key in snapshot.keys.sorted().prefix(snapshot.count - Self.maxPersistedDrafts) {
                snapshot[key] = nil
            }
            text = snapshot
        }
        #if DEBUG
        Self.persistWrites.withLock { $0 += 1 }
        #endif
        AppPrefs.defaults.set(snapshot, forKey: Self.storageKey)
    }

    private func persistRefs() {
        if refs.count > Self.maxPersistedDrafts {
            // The same deterministic trim as the words.
            for key in refs.keys.sorted().prefix(refs.count - Self.maxPersistedDrafts) { refs[key] = nil }
        }
        AppPrefs.defaults.set(refs, forKey: Self.refsStorageKey)
    }
}

/// One draft key's change count, observed by whoever read that key (`ComposerDrafts.observe`).
@Observable
@MainActor
final class ComposerDraftSlot {
    var changes = 0
}

extension ComposerDrafts: LifecycleSuspendable {
    func suspendForBackground() { persistNow() }
    func resumeForForeground() {}
}

// MARK: - Disconnect

extension ComposerDrafts {
    /// Forget every draft and attached picture, on disk too (`LocalDataReset`).
    func clearAll() {
        persistTask?.cancel()
        persistTask = nil
        text = [:]
        images = [:]
        files = [:]
        refs = [:]
        begunOn = [:]
        returnNotes = [:]
        for (key, ids) in keptPictures { letsGo(ids, of: key) }
        ComposerFileStore.removeAll()
        AppPrefs.defaults.removeObject(forKey: Self.storageKey)
        AppPrefs.defaults.removeObject(forKey: Self.refsStorageKey)
    }
}
