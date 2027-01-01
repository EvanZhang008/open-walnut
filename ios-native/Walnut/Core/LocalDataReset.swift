import Foundation
import os
import WebKit

/// Erases everything Walnut keeps on this phone about the server it was paired
/// with. Run by Disconnect (and so by Leave demo, which is a disconnect from
/// the demo server), so pairing again starts from nothing.
///
/// The demo is a scope of its own (`AppPrefs`): entering it, every launch in
/// it, and leaving it erase the demo's state and nothing of the real app's.
/// Its preferences live in their own suite; its files land in the app's
/// folders, which hold nothing of the real app's while it is unpaired (the
/// demo is only offered then, and a disconnect sweeps them), apart from the
/// diagnostic log, which the sweep keeps.
///
/// Two halves, both needed:
///  - every store that holds data in MEMORY is reset through its own API, or
///    the next write would put the old data straight back on disk;
///  - the app's own directories are then swept, so a store nobody listed here
///    still cannot outlive a disconnect.
///
/// What it erases: downloaded images and letter bodies, the disk caches behind
/// every list, unsent chat messages and letter replies, composer drafts, voice
/// recordings waiting to upload, queued attention time, the diagnostic log
/// (up to 16 MB) and what the log's heartbeat remembers, web view storage,
/// HTTP caches and cookies, and every preference. The Keychain token is
/// removed by `AppConfig.clear()`.
@MainActor
enum LocalDataReset {
    /// The app's live stores, registered once at launch. Weak: tests create
    /// their own and must not be kept alive by this.
    private static weak var tasks: TasksStore?
    private static weak var chat: ChatStore?
    private static weak var notes: NotesStore?
    private static weak var inbox: InboxStore?
    private static weak var filePreview: FilePreviewDock?

    static func register(
        tasks: TasksStore, chat: ChatStore, notes: NotesStore, inbox: InboxStore,
        filePreview: FilePreviewDock?
    ) {
        self.tasks = tasks
        self.chat = chat
        self.notes = notes
        self.inbox = inbox
        self.filePreview = filePreview
    }

    /// Where the sweep looks. Injectable so a test can point it at a scratch
    /// directory; the app always uses `.app`.
    struct Locations {
        var applicationSupport: URL
        var caches: URL
        var temporary: URL
        var documents: URL
        var defaults: UserDefaults
        var defaultsDomain: String?
        /// The demo's preferences suite and its name (`AppPrefs`).
        var demoDefaults: UserDefaults = AppPrefs.demo
        var demoDefaultsDomain: String? = AppPrefs.demoSuiteName

        static var app: Locations {
            let fm = FileManager.default
            return Locations(
                applicationSupport: fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0],
                caches: fm.urls(for: .cachesDirectory, in: .userDomainMask)[0],
                temporary: fm.temporaryDirectory,
                documents: fm.urls(for: .documentDirectory, in: .userDomainMask)[0],
                defaults: .standard,
                defaultsDomain: Bundle.main.bundleIdentifier
            )
        }

        func eraseDemoPreferences() {
            if let domain = demoDefaultsDomain { demoDefaults.removePersistentDomain(forName: domain) }
            for key in demoDefaults.dictionaryRepresentation().keys where AppPrefs.isOurs(key) {
                demoDefaults.removeObject(forKey: key)
            }
        }
    }

    /// Caches folders the sweep leaves alone: URLCache keeps its database in a
    /// folder named after the bundle, and is cleared through its API instead.
    /// Everything else in Caches is ours (WalnutCache, WalnutAttachments,
    /// letter-bodies, and whatever a later store adds).
    static func keepsCacheEntry(_ name: String) -> Bool {
        isSystemOwned(name) || name == Bundle.main.bundleIdentifier
    }

    /// Files the log owns; `AppLog.discardLocalLogs()` empties them in place
    /// rather than deleting files the log is about to append to.
    static let logFiles: Set<String> = ["walnut-applog.jsonl", "walnut-applog.cursor"]

    static func keepsSupportEntry(_ name: String) -> Bool {
        logFiles.contains(name) || isSystemOwned(name)
    }

    #if DEBUG
    /// Tests only: where a disconnect inside a hosted test sweeps, so it cannot
    /// wipe the host app's own preferences.
    static var locationsOverrideForTesting: Locations?

    /// Tests only: the registered stores, so a test can swap in its own and
    /// put the app's back.
    static var registrationForTesting: (TasksStore?, ChatStore?, NotesStore?, InboxStore?, FilePreviewDock?) {
        get { (tasks, chat, notes, inbox, filePreview) }
        set { (tasks, chat, notes, inbox, filePreview) = newValue }
    }
    #endif

    /// The preferences that are not this pairing's data and outlive Disconnect: the install
    /// marker (without it the next launch reads as a fresh install and deletes the Keychain's
    /// saved logins, `InstallMarker`), and the saved logins' own copy on a build whose Keychain
    /// is unavailable (`KeychainHelper` falls back to preferences).
    static var keptAcrossErase: [String] {
        var kept = [InstallMarker.key, KeychainHelper.fallbackPrefix + SavedLogins.key, KeptWrites.Pairing.eraKey]
        #if DEBUG
        // A disconnect inside a UI test leaves the test's generation (`eraseCachesForNewUITest`).
        kept.append(uiTestGenerationSeenKey)
        #endif
        return kept
    }

    /// Erase it all. Returns the top-level names the sweep removed (tests, log).
    ///
    /// `scope` says whose preferences go: `.real` (Disconnect) removes every
    /// preference of the app, and the demo's too; `.demo` (entering or leaving
    /// the demo) removes the demo's suite only, and runs every store's own reset
    /// with the demo scope pinned, so even a reset that writes a value back
    /// writes it into the demo's suite, never into the real app's.
    @discardableResult
    static func eraseAll(reason: String, scope: AppPrefs.Scope = .real, locations explicit: Locations? = nil) -> [String] {
        let removed = AppPrefs.during(scope) {
            erase(reason: reason, scope: scope, locations: explicit ?? defaultLocations)
        }
        // Read again outside the pinned scope: what the next screen shows is
        // the scope now in force (the real app's, after leaving the demo).
        inbox?.reloadPreferences()
        return removed
    }

    /// The demo's state on disk, wiped at a launch in the demo, before any
    /// store reads it: its preferences suite, the durable queues, the caches,
    /// and the files in the app's folders (the log excepted). No store exists
    /// yet, so there is nothing in memory to reset, and the web view store is
    /// left alone (every web view is non-persistent; starting WebKit here
    /// would cost the launch).
    @discardableResult
    static func eraseDemoAtLaunch(locations explicit: Locations? = nil) -> [String] {
        let locations = explicit ?? defaultLocations
        locations.eraseDemoPreferences()
        DurableStore.eraseAll()
        DiskCache.clearAll()
        let removed = sweepFolders(locations)
        AppLog.info("reset", "demo state erased at launch", ["removed": String(removed.count)])
        return removed
    }

    #if DEBUG
    /// The launch argument every UI test passes (`UITestLaunch.cacheGenerationArgument`): one
    /// value per test case.
    static let uiTestGenerationArgument = "walnut.uiTestCacheGeneration"
    /// The generation the caches on disk belong to (the persistent domain, never the argument's).
    static let uiTestGenerationSeenKey = "walnut.uiTestCacheGenerationSeen"

    /// A UI test's first launch drops what an earlier test left on disk, before any store reads it:
    /// the unsent work in Application Support, and the copies of a server's data: Caches is swept as a disconnect sweeps it (the list copies behind
    /// every store, letter bodies, session media, attachments, and whatever a later cache adds).
    /// A relaunch in the same test keeps its own. UI tests share one simulator and the same
    /// fixture ids, and a launch paints each store's copy before it asks the server, so a test of
    /// a leader with Threads off opened the Threads sheet from the copies the test before it had
    /// read with them on (2026-11-26, CI run 45784774186, TaskThreadsUITests). Returns what it
    /// removed, nil when the launch is not a new test's.
    @discardableResult
    static func eraseCachesForNewUITest(defaults: UserDefaults = .standard, locations explicit: Locations? = nil) -> [String]? {
        guard let generation = defaults.string(forKey: uiTestGenerationArgument), !generation.isEmpty,
              defaults.string(forKey: uiTestGenerationSeenKey) != generation else { return nil }
        var removed = sweep((explicit ?? defaultLocations).caches, keep: keepsCacheEntry)
        // Nor on what an earlier test's person committed and nothing delivered (`DurableStore`, the
        // kept recordings, queued sends). CI run 51548800638: a take the voice tests recorded was
        // sent again at the next test's launch, failed, and its "Not Sent" sheet covered the tab bar
        // ViewMemoryUITests taps.
        removed += sweep((explicit ?? defaultLocations).applicationSupport, keep: keepsSupportEntry)
        // Nor on the session an earlier test pushed over the chat (`ChatPlace`): kept views are
        // forgotten (ViewMemory), and this place is the Chat tab's, kept apart from them. CI run
        // 47130483839: a Threads test opened a session by push, and the next test's Chat tab
        // launched into it, with no chat menu where it looked.
        ChatPlace.saveOpenSession(nil, defaults: (explicit ?? defaultLocations).defaults)
        // Nor on the marks an earlier test left in the preferences, which outlive a launch: the same
        // fixture ids then read as seen already. CI run 47677519449: PreviewDockPlacementUITests
        // opened the VP's Brief, and ThreadInstantUITests' Brief, written at the same fixture time,
        // wore no dot. tests/web/ios-new-uitest-prefs-reset-guard.test.ts keeps the list whole.
        let prefs = (explicit ?? defaultLocations).defaults
        for key in perTestPreferenceKeys { prefs.removeObject(forKey: key) }
        defaults.set(generation, forKey: uiTestGenerationSeenKey)
        return removed
    }

    /// The preference keys a new UI test starts without: the marks of a pairing that a Disconnect
    /// erases through their owners (`erase`), which the next test's same fixture ids would read.
    static var perTestPreferenceKeys: [String] {
        [OrgBriefSeen.key, LetterReplyStore.storageKey, SessionStreamResumeIDs.defaultsKey]
    }
    #endif

    private static func erase(reason: String, scope: AppPrefs.Scope, locations: Locations) -> [String] {
        let started = Date()

        // 0. Loads still running would land after the erase (see clearHTTPCaches).
        cancelSharedSessionLoads()

        // 1. In-memory state, through each owner's API.
        tasks?.eraseLocalState()
        FocusSpacesStore.shared.eraseLocalState()
        chat?.eraseLocalState()
        // Also with no chat store: kept file sends must never reach the next server.
        ChatStore.eraseKeptFileSends()
        notes?.eraseLocalState()
        inbox?.eraseLocalState()
        filePreview?.closeDocked()
        ComposerDrafts.shared.clearAll()
        OrgThreadsCache.shared.eraseAll()
        OrgThreadsStore.eraseAll()
        OrgTreeStore.shared.eraseLocalState()
        OrgBriefSeen.shared.eraseAll()
        ArtifactsModel.shared.forget()
        ChatCardsChoice.shared.eraseAll()
        OrgNodeLink.shared.forgetPreviews()
        ThreadLinkFacts.shared.forgetMissing()
        LetterReplyStore.shared.eraseAll()
        TaskTransfers.shared.eraseAll()
        InboxItemStore.shared.eraseAll()
        AttachmentLoader.shared.eraseAll()
        OrgAvatarLoader.shared.eraseAll()
        SessionStreamResumeIDs.shared.removeAll()
        TimeHeartbeatReporter.shared.eraseLocalData()
        // The diagnostic tape keeps running: it must not carry the old screen
        // names, crumbs or work trail into the fresh log.
        Breadcrumbs.eraseHistory()
        PushRegistration.shared.forgetServer()
        // The lock-screen card shows this pairing's task titles: it goes with the pairing.
        WorkCardController.shared.forgetServer()
        DemoServer.shared.reset()

        // 2. Stores with their own IO queues, cleared on those queues.
        DurableStore.eraseAll()
        DiskCache.clearAll()
        SessionPageCopy.forgetAll()
        SessionFirstRead.forgetAll()
        AppLog.shared.discardLocalLogs()

        // 3. Everything else on disk that is ours.
        let removed = sweepFolders(locations)

        // 4. System caches that can hold server answers or pages.
        clearHTTPCaches()
        HTTPCookieStorage.shared.removeCookies(since: .distantPast)
        WKWebsiteDataStore.default().removeData(
            ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast
        ) {}

        // 5. Every preference, mic route and board filters included. The demo's
        // erase leaves the real app's preferences alone.
        if scope == .real {
            // Read from the persistent domain only: a launch argument of the same name must
            // not be written into it.
            let persistent = locations.defaultsDomain.flatMap { locations.defaults.persistentDomain(forName: $0) }
            let survivors: [(String, Any)] = keptAcrossErase.compactMap { key in
                let value = locations.defaultsDomain == nil ? locations.defaults.object(forKey: key) : persistent?[key]
                return value.map { (key, $0) }
            }
            if let domain = locations.defaultsDomain {
                locations.defaults.removePersistentDomain(forName: domain)
            } else {
                for key in locations.defaults.dictionaryRepresentation().keys where AppPrefs.isOurs(key) {
                    locations.defaults.removeObject(forKey: key)
                }
            }
            for (key, value) in survivors { locations.defaults.set(value, forKey: key) }
        }

        // 6. Apple Health: stop background delivery and forget every sync
        // anchor (the Mac's copy is only removed by "Delete Health Data on Mac").
        HealthSync.eraseLocalState()

        // 7. Places: stop recording and forget the visits kept here (the Mac's
        // copy is only removed by "Delete Places on Mac").
        PlacesRecorder.shared.eraseLocalState()

        // 8. Passwords: the vault's ciphertext in the app group, its keys in the Keychain, and
        // iOS's suggestion list. The folder sweep above never reaches the app group, and the vault on the Mac is untouched.
        if scope == .real { PasswordsStore.shared.pairingRemoved() }

        // 8b. Shares the Share extension kept for this Walnut (pictures in the app group) and its
        // list of who a share can go to; the extensions' copy of the pairing went with
        // `AppConfig.clear`.
        if scope == .real {
            ShareOutbox.shared.removeAll()
            PeopleCache.clear()
        }

        // 9. The demo's own preferences, last, so the values the resets above
        // wrote back go too.
        locations.eraseDemoPreferences()

        AppLog.info("reset", "local data erased", [
            "reason": reason,
            "scope": scope.rawValue,
            "removed": String(removed.count),
            "elapsedMs": String(Int(Date().timeIntervalSince(started) * 1000)),
        ])
        return removed
    }

    /// The sessions the stores do not own: `AppHTTP.session` (letter bodies, recordings, session
    /// media, the log upload) and `URLSession.shared`, which nothing of ours should use but a
    /// framework may.
    private static var sharedSessions: [URLSession] { [AppHTTP.session, URLSession.shared] }

    /// Cancel every load on the shared sessions. The attachment loader cancels its own transfers
    /// in `eraseAll()`, and the stores' API calls end with the lifecycle teardown that runs first.
    private static func cancelSharedSessionLoads() {
        for session in sharedSessions {
            session.getAllTasks { tasks in
                for task in tasks { task.cancel() }
            }
        }
    }

    /// How long after the erase the HTTP cache is cleared one last time.
    static let lateCacheClearDelay: TimeInterval = 1

    /// No session of the app writes to `URLCache` (`keepingNoHTTPCache`); this is the backstop
    /// for one that does (a framework on `URLSession.shared`). A response can still reach the
    /// cache after the erase: a transfer that finished just before its cancellation writes its
    /// response a few milliseconds later, and `removeAllCachedResponses()` itself finishes
    /// deleting after it returns. So the cache is cleared now, again once the shared session's
    /// cancellations have landed, and once more a moment later.
    private static func clearHTTPCaches() {
        purgeHTTPCache()
        URLSession.shared.getAllTasks { tasks in
            for task in tasks { task.cancel() }
            purgeHTTPCache()
        }
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + lateCacheClearDelay) {
            purgeHTTPCache()
        }
    }

    /// One purge at a time: the three passes above run on three threads, and two that overlapped
    /// could each read the other's zero as the capacity to put back.
    private static let purgeLock = NSLock()

    /// Empty an HTTP cache in memory and on disk. `removeAllCachedResponses()` alone was not
    /// enough on the iOS 26.0 simulator: a response stored after one call was still served by
    /// `cachedResponse(for:)` after the next (2026-11-15, `PostEraseLogTests`, every run; iOS
    /// 26.5 cleared it). Dropping the memory capacity to zero evicts what the memory cache holds,
    /// and the date-bounded removal deletes the disk records by another path.
    static func purgeHTTPCache(_ cache: URLCache = .shared) {
        purgeLock.lock()
        defer { purgeLock.unlock() }
        cache.removeAllCachedResponses()
        cache.removeCachedResponses(since: .distantPast)
        let memory = cache.memoryCapacity
        cache.memoryCapacity = 0
        cache.memoryCapacity = memory
    }

    private static var defaultLocations: Locations {
        #if DEBUG
        if let override = locationsOverrideForTesting { return override }
        #endif
        return .app
    }

    /// Folders Apple frameworks create in our container. Left to their owners.
    private static func isSystemOwned(_ name: String) -> Bool {
        name.hasPrefix("com.apple") || name.hasPrefix("WebKit") || name.hasPrefix(".")
    }

    private static func sweepFolders(_ locations: Locations) -> [String] {
        var removed: [String] = []
        removed += sweep(locations.applicationSupport, keep: keepsSupportEntry)
        removed += sweep(locations.caches, keep: keepsCacheEntry)
        removed += sweep(locations.temporary, keep: isSystemOwned)
        removed += sweep(locations.documents, keep: { _ in false })
        return removed
    }

    private static func sweep(_ directory: URL, keep: (String) -> Bool) -> [String] {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: directory.path) else { return [] }
        var removed: [String] = []
        for name in names where !keep(name) {
            if (try? fm.removeItem(at: directory.appendingPathComponent(name))) != nil {
                removed.append(name)
            }
        }
        return removed
    }
}

// MARK: - Owners' erase hooks that need no private access

extension NotesStore {
    func eraseLocalState() {
        tree = []
        pinned = []
        rowMeta = [:]
        errorMessage = nil
        loadingTree = false
    }
}
