import Foundation
import Observation
import UserNotifications
import WidgetKit
import WorthnookKit

/// One sign-in and the launch payload every tab paints from. A write anywhere calls `changed()`,
/// which refetches bootstrap and bumps `revision` so open lists reload; nothing is projected on the phone.
@MainActor @Observable final class AppModel {
    enum Phase: Equatable {
        case signedOut(SignedOutReason?)
        case signedIn(Session)
    }
    enum SignedOutReason: Equatable {
        case sessionEnded
        case signedOut(SignOutResult)
        case storageUnavailable
    }

    private(set) var phase: Phase = .signedOut(nil)
    private(set) var client: APIClient
    private(set) var launch: LoadState<Bootstrap> = .loading
    private(set) var launchRevision = 0
    @ObservationIgnored private var refreshID = 0
    /// Bumped after every write so screens with their own reads (Activity, Plan's other months) reload.
    private(set) var revision = 0
    private(set) var lastServer: ServerOrigin?
    private(set) var signingIn = false
    private(set) var signingOut = false
    var appLockEnabled: Bool {
        didSet {
            defaults.set(appLockEnabled, forKey: Self.appLockKey)
            if appLockEnabled { Task { await ShoppingGlance.stop() } }
        }
    }
    private(set) var billRemindersEnabled: Bool
    let group: AppGroup
    private let defaults: UserDefaults
    private var indexedCategories: [CategoryEntity] = []

    var session: Session? {
        guard case .signedIn(let session) = phase else { return nil }
        return session
    }
    var bootstrap: Bootstrap? { launch.value }
    private(set) var money = MoneyFormatter(currencyCode: "INR", minorDigits: 2)
    var timezone: String { bootstrap?.settings.timezone ?? "UTC" }
    var aiEnabled: Bool { bootstrap?.aiEnabled == true }
    var accounts: [Account] { bootstrap?.accounts ?? [] }
    var categories: [WorthnookKit.Category] { bootstrap?.categories ?? [] }
    var groups: [CategoryGroup] { bootstrap?.categoryGroups ?? [] }
    /// Groups a person may add to: the server keeps the card payment group, whose envelopes it flags `isCreditCardPayment`.
    var editableGroups: [CategoryGroup] {
        let cardGroups = Set(bootstrap?.budget.groups
            .filter { !$0.categories.isEmpty && $0.categories.allSatisfy(\.isCreditCardPayment) }.map(\.groupId) ?? [])
        return groups.filter { !cardGroups.contains($0.id) }
    }
    var today: LedgerDate? { bootstrap?.today }
    var serverHost: String { session?.server.host ?? "server" }

    init?() {
        guard let group = try? AppGroup(), let defaults = UserDefaults(suiteName: AppGroup.identifier) else { return nil }
        self.group = group
        self.defaults = defaults
        client = APIClient(session: nil, group: group)
        appLockEnabled = defaults.bool(forKey: Self.appLockKey)
        billRemindersEnabled = defaults.bool(forKey: Self.remindersKey)
        lastServer = defaults.string(forKey: Self.lastServerKey).flatMap { ServerOrigin($0) }
        loadStoredSession()
    }

    private func loadStoredSession() {
        do {
            var reason: SignedOutReason?
            let stored: Session?
            do { stored = try group.sessions.current() }
            catch SessionStoreError.storageInconsistent {
                // A Keychain item from the cookie-era app reads as inconsistent: it ends, and the person logs in again.
                try group.sessions.removeAll()
                stored = nil
                reason = .sessionEnded
            }
            group.sessions.removeCache(except: stored?.generation)
            if let stored {
                try? group.sessions.restorePartition(of: stored)
                adopt(stored)
            } else { phase = .signedOut(reason) }
        } catch {
            phase = .signedOut(.storageUnavailable)
        }
    }

    private func adopt(_ session: Session) {
        phase = .signedIn(session)
        launch = .loading
        client = APIClient(session: session, group: group) { [weak self] ended in
            Task { @MainActor in self?.ended(ended) }
        }
        lastServer = session.server
        defaults.set(session.server.serialized, forKey: Self.lastServerKey)
    }

    private func ended(_ session: Session) {
        guard phase == .signedIn(session) else { return }
        clear()
        phase = .signedOut(.sessionEnded)
    }

    private func clear() {
        client = APIClient(session: nil, group: group)
        launch = .loading
        indexedCategories = []
        _ = QuickLogHandoff.take(for: nil)
        Task {
            await ShoppingGlance.stop()
            await BillReminderScheduler.removeAll(center: SystemReminderCenter())
            await CategoryIndex.removeAll()
        }
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: Sign-in

    func status(of server: ServerOrigin) async throws -> AuthStatus { try await group.sessions.status(server: server) }

    func signIn(server: ServerOrigin, username: String, password: String) async throws {
        try await begin { try await self.group.sessions.signIn(server: server, username: username, password: password) }
    }

    func setUp(server: ServerOrigin, username: String, name: String?, password: String) async throws {
        try await begin { try await self.group.sessions.setUp(server: server, username: username, name: name, password: password) }
    }

    private func begin(_ claim: () async throws -> Session) async throws {
        guard case .signedOut = phase, !signingIn, !signingOut else { return }
        signingIn = true
        defer { signingIn = false }
        adopt(try await claim())
        WidgetCenter.shared.reloadAllTimelines()
        await refresh()
    }

    func signOut() async throws {
        guard case .signedIn(let session) = phase, !signingOut else { return }
        signingOut = true
        defer { signingOut = false }
        let result = try await group.sessions.signOut(session)
        if case .signedIn(let current) = phase, current != session { return }
        clear()
        phase = .signedOut(.signedOut(result))
    }

    // MARK: Launch payload

    /// Paints the cached bootstrap first, then the server's; reschedules reminders from what arrives.
    func refresh() async {
        guard case .signedIn(let session) = phase else { return }
        refreshID += 1
        let id = refreshID
        let client = client
        await CachedLoader(client: client).load(path: "bootstrap", showCached: bootstrap == nil,
                                                 refresh: { try await client.bootstrap() }) { [weak self] state in
            guard let self, self.phase == .signedIn(session), self.refreshID == id else { return }
            if case .loading = state { return }
            self.launch = self.launch.replaced(by: state)
            if let settings = self.bootstrap?.settings,
               settings.currencyCode != self.money.currencyCode || settings.minorDigits != self.money.minorDigits {
                self.money = MoneyFormatter(currencyCode: settings.currencyCode, minorDigits: settings.minorDigits)
            }
            self.launchRevision += 1
        }
        guard !Task.isCancelled, id == refreshID, phase == .signedIn(session), let launch = bootstrap else { return }
        if !appLockEnabled, case .loaded(_, let checked, false) = self.launch {
            await ShoppingGlance.refresh(launch, session: session, checked: checked)
        }
        await rescheduleReminders(launch)
        guard id == refreshID, phase == .signedIn(session) else { return }
        await index(launch.budget)
    }

    /// Call after any write: every figure on every tab comes back from the server.
    func changed() async {
        revision += 1
        await refresh()
    }

    func activate() async {
        switch phase {
        case .signedOut(.storageUnavailable):
            guard !signingIn else { return }
            loadStoredSession()
            guard case .signedIn = phase else { return }
        case .signedOut:
            return
        case .signedIn(let session):
            do {
                guard try group.sessions.current() == session else { return ended(session) }
            } catch SessionStoreError.storageInconsistent {
                try? group.sessions.removeAll()
                return ended(session)
            } catch {
                return
            }
        }
        await refresh()
    }

    // MARK: Reminders

    /// Returns false when iOS refuses notifications.
    func setBillReminders(_ enabled: Bool) async -> Bool {
        guard enabled else {
            billRemindersEnabled = false
            defaults.set(false, forKey: Self.remindersKey)
            await BillReminderScheduler.removeAll(center: SystemReminderCenter())
            return true
        }
        let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
        guard granted else { return false }
        billRemindersEnabled = true
        defaults.set(true, forKey: Self.remindersKey)
        if let launch = bootstrap { await rescheduleReminders(launch) }
        return true
    }

    private func rescheduleReminders(_ launch: Bootstrap) async {
        guard billRemindersEnabled,
              await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .authorized else { return }
        await BillReminderScheduler.reschedule(launch.bills.reminders, timezone: launch.settings.timezone, money: launch.money,
                                               center: SystemReminderCenter())
    }

    /// The background refresh: no view, no model, just the server's reminders.
    nonisolated static func refreshRemindersInBackground() async {
        guard let defaults = UserDefaults(suiteName: AppGroup.identifier), defaults.bool(forKey: remindersKey),
              await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .authorized,
              let launch = try? await AppGroup.signedInClient().bootstrap() else { return }
        await BillReminderScheduler.reschedule(launch.bills.reminders, timezone: launch.settings.timezone, money: launch.money,
                                               center: SystemReminderCenter())
        WidgetCenter.shared.reloadAllTimelines()
    }

    private func index(_ plan: BudgetPlan) async {
        let entities = CategoryEntity.all(in: plan)
        guard entities != indexedCategories else { return }
        indexedCategories = entities
        await CategoryIndex.update(entities)
    }

    nonisolated static let remindersKey = "billReminders"
    private static let appLockKey = "appLockEnabled"
    private static let lastServerKey = "lastServer"

    static func message(for error: Error) -> String {
        if let error = error as? SignInError {
            switch error {
            case .wrongCredentials: return "The username or password is not correct."
            case .rateLimited(let seconds): return "Too many attempts. Wait \(seconds.map { "\($0) seconds" } ?? "a minute") and try again."
            case .setupRequired: return "This server has no owner yet. Set it up below."
            case .alreadySetUp: return "This server already has an owner. Log in instead."
            case .invalid(let message): return message
            case .unreachable: return "The server cannot be reached. Check its address and your connection."
            case .incompatibleServer: return "This address did not answer as a Worthnook server. Check it and try again."
            case .server(let status): return "The server could not complete the request (HTTP \(status))."
            }
        }
        if let error = error as? SessionStoreError {
            switch error {
            case .storageUnavailable: return "Worthnook cannot read its sign-in on this phone. Unlock the phone and try again."
            case .storageInconsistent: return "The saved login could not be read. Log in again."
            }
        }
        if let error = error as? APIError { return error.message }
        return "Could not complete the request. Please try again."
    }
}
