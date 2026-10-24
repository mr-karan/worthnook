import Foundation
import Observation
import UserNotifications
import WidgetKit
import WorthnookKit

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
    private(set) var household: Users?
    /// The server's count of bank messages waiting for a person; drives the Activity tab and the app icon badges.
    private(set) var waitingBankMessages = 0
    private(set) var me: User?
    private(set) var health: Health?
    private(set) var money = MoneyFormatter(currencyCode: "INR", minorDigits: 2)
    private(set) var lastServer: ServerOrigin?
    private(set) var signingIn = false
    private(set) var signingOut = false
    private(set) var error: String?
    var appLockEnabled: Bool {
        didSet { defaults.set(appLockEnabled, forKey: "appLockEnabled") }
    }
    private(set) var cardBillRemindersEnabled: Bool
    let group: AppGroup
    private let defaults: UserDefaults
    private var indexedCategories: [CategoryEntity] = []

    var session: Session? {
        guard case .signedIn(let session) = phase else { return nil }
        return session
    }
    var serverURL: URL? { session?.server.baseURL }

    init?() {
        guard let group = try? AppGroup(), let defaults = UserDefaults(suiteName: AppGroup.identifier) else { return nil }
        self.group = group
        self.defaults = defaults
        client = APIClient(session: nil, group: group)
        appLockEnabled = defaults.bool(forKey: "appLockEnabled")
        cardBillRemindersEnabled = defaults.bool(forKey: Self.cardBillRemindersKey)
        lastServer = defaults.string(forKey: "lastServer").flatMap { ServerOrigin($0) }
        loadStoredSession()
    }

    private func loadStoredSession() {
        do {
            var reason: SignedOutReason?
            let stored: Session?
            do { stored = try group.sessions.current() }
            catch SessionStoreError.storageInconsistent {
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
        client = APIClient(session: session, group: group) { [weak self] ended in
            Task { @MainActor in self?.ended(ended) }
        }
        me = session.user
        remember(session.server)
        if let data = defaults.data(forKey: Self.preferencesKey),
           let saved = try? JSONDecoder().decode(HouseholdPreferences.self, from: data),
           saved.generation == session.generation {
            household = saved.household(for: session)
            money = MoneyFormatter(currencyCode: saved.currencyCode, minorDigits: saved.minorDigits)
        }
    }

    private func remember(_ server: ServerOrigin) {
        lastServer = server
        defaults.set(server.serialized, forKey: "lastServer")
    }

    private func ended(_ session: Session) {
        guard phase == .signedIn(session) else { return }
        clear()
        phase = .signedOut(.sessionEnded)
    }

    private func clear() {
        client = APIClient(session: nil, group: group)
        me = nil
        household = nil
        waitingBankMessages = 0
        health = nil
        error = nil
        money = MoneyFormatter(currencyCode: "INR", minorDigits: 2)
        for key in [Self.preferencesKey, "intentLogAmount", "intentLogPayee", "intentLogAccount", "intentLogPending", "intentPlanCategory"] {
            defaults.removeObject(forKey: key)
        }
        Task {
            let center = UNUserNotificationCenter.current()
            let delivered = await center.deliveredNotifications().map(\.request.identifier).filter { $0.hasPrefix("capture-") }
            center.removeDeliveredNotifications(withIdentifiers: delivered)
            let pending = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix("capture-") }
            center.removePendingNotificationRequests(withIdentifiers: pending)
            try? await center.setBadgeCount(0)
            await CardBillReminderScheduler.removeAll()
            await CategoryIndex.removeAll()
        }
        indexedCategories = []
        WidgetCenter.shared.reloadAllTimelines()
    }

    func signIn(server: ServerOrigin, username: String, password: String) async throws {
        guard case .signedOut = phase, !signingIn, !signingOut else { return }
        signingIn = true
        defer { signingIn = false }
        adopt(try await group.sessions.signIn(server: server, username: username, password: password))
        WidgetCenter.shared.reloadAllTimelines()
        await drainSpool()
        await refreshHousehold()
        await refreshWaitingBankMessages()
    }

    func refreshWaitingBankMessages() async {
        let client = client
        if let standing = try? await client.standing() { await standingArrived(standing, from: client) }
    }

    private func showWaitingBankMessages(_ count: Int) async {
        waitingBankMessages = count
        let center = UNUserNotificationCenter.current()
        guard await center.notificationSettings().authorizationStatus == .authorized else { return }
        try? await center.setBadgeCount(count)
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
                self.error = Self.message(for: error)
                return
            }
        }
        WidgetCenter.shared.reloadAllTimelines()
        await drainSpool()
        await refreshHousehold()
    }

    private func apply(_ users: Users, user: User, session: Session) {
        household = users
        me = user
        money = MoneyFormatter(currencyCode: users.currencyCode, minorDigits: users.minorDigits)
        if let data = try? JSONEncoder().encode(HouseholdPreferences(session: session, household: users)) {
            defaults.set(data, forKey: Self.preferencesKey)
        }
    }

    func refreshHousehold() async {
        guard case .signedIn(let session) = phase else { return }
        let client = client
        do {
            let users = try await client.users()
            guard phase == .signedIn(session) else { return }
            apply(users, user: users.users.first(where: { $0.id == session.user.id }) ?? session.user, session: session)
            let health = try? await client.health()
            guard phase == .signedIn(session) else { return }
            self.health = health
        } catch is CancellationError {
            return
        } catch {
            guard phase == .signedIn(session) else { return }
            self.error = Self.message(for: error)
        }
    }

    func refreshHealth() async {
        guard case .signedIn(let session) = phase else { return }
        let client = client
        do {
            let health = try await client.health()
            guard phase == .signedIn(session) else { return }
            self.health = health
        } catch {
            guard phase == .signedIn(session) else { return }
            self.error = Self.message(for: error)
        }
    }

    /// Starts a refresh round, so it also clears the previous round's `error`.
    func drainSpool() async {
        guard case .signedIn(let session) = phase else { return }
        let client = client
        error = nil
        do { try await EvidenceDrain.drain(group.spool, using: client) }
        catch is CancellationError { }
        catch {
            guard phase == .signedIn(session) else { return }
            self.error = Self.message(for: error)
        }
    }

    func pendingEvidence(for client: APIClient) async -> [EvidenceSpool.Message] {
        guard let identity = client.identity else { return [] }
        return (try? await group.spool.pending(for: identity)) ?? []
    }

    func heldEvidenceCount(for client: APIClient) async -> Int {
        guard let identity = client.identity else { return 0 }
        return (try? await group.spool.heldCount(excluding: identity)) ?? 0
    }

    func standingArrived(_ standing: Standing, from client: APIClient) async {
        guard client === self.client else { return }
        await showWaitingBankMessages(standing.actions.bankMessages.count)
        guard cardBillRemindersEnabled, let timezone = household?.timezone,
              await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .authorized,
              client === self.client else { return }
        await CardBillReminderScheduler.reschedule(standing.actions.cardBills, timezone: timezone, money: money)
    }

    func planArrived(_ plan: BudgetPlan, from client: APIClient) async {
        let entities = CategoryEntity.all(in: plan)
        guard client === self.client, entities != indexedCategories else { return }
        indexedCategories = entities
        await CategoryIndex.update(entities)
    }

    /// Returns false when iOS refuses notifications.
    func setCardBillReminders(_ enabled: Bool) async -> Bool {
        guard enabled else {
            cardBillRemindersEnabled = false
            defaults.set(false, forKey: Self.cardBillRemindersKey)
            await CardBillReminderScheduler.removeAll()
            return true
        }
        let center = UNUserNotificationCenter.current()
        let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        guard granted else { return false }
        cardBillRemindersEnabled = true
        defaults.set(true, forKey: Self.cardBillRemindersKey)
        let client = client
        if let standing = try? await client.standing() { await standingArrived(standing, from: client) }
        return true
    }

    private static let cardBillRemindersKey = "cardBillReminders"
    private static let preferencesKey = "sessionHousehold"

    static func message(for error: Error) -> String {
        if let error = error as? SignInError {
            switch error {
            case .wrongCredentials: return "The username or password is not correct."
            case .rateLimited(let seconds): return "Too many sign-in attempts. Wait \(seconds.map { "\($0) seconds" } ?? "a minute") and try again."
            case .originRefused: return "Use the same address you open Worthnook at in your browser."
            case .setupRequired: return "This server is not set up yet. Open it in a browser to create the first account."
            case .loginDisabled: return "Sign-in is turned off on this server."
            case .unreachable: return "The server cannot be reached. Check its address and your connection."
            case .incompatibleServer: return "This address did not answer as a Worthnook server. Check it and try again."
            case .server: return "The server could not complete the sign-in."
            }
        }
        if let error = error as? SessionStoreError {
            switch error {
            case .storageUnavailable: return "Worthnook cannot read its sign-in on this phone. Unlock the phone and try again."
            case .storageInconsistent: return "The saved login could not be read. Log in again."
            }
        }
        guard let error = error as? APIError else { return "Could not complete the request. Please try again." }
        switch error {
        case .signedOut: return "Your session ended. Log in again, then check Activity before you retry a change."
        case .storageUnavailable: return "Worthnook cannot read its sign-in on this phone. Unlock the phone and try again."
        case .unreachable: return "The server cannot be reached. Check its address and your connection."
        case .incompatibleResponse: return "This server is older than the app. Update the server, then try again."
        case .notFound: return "The requested item was not found."
        case .validation: return "Some information was not accepted. Check it and try again."
        case .conflict: return "This item conflicts with an existing record."
        case .conflictCandidates: return "More than one matching transaction exists. Choose the correct one."
        case .projectionInvalid: return "This change is not allowed by the ledger."
        case .rateLimited: return "Too many requests. Please wait and try again."
        case .aiUnavailable: return "The server's parsing service is unavailable."
        case .server: return "The server could not complete the request."
        case .document(.unreadable(let message)), .document(.passwordIncorrect(let message)): return message
        case .document(.passwordRequired): return "This PDF is protected. Enter its password."
        }
    }
}
