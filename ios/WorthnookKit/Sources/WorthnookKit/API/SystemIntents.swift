#if canImport(AppIntents)
import AppIntents
import Foundation

/// Only a reviewed suggestion crosses from another process. Never store a screenshot or a recording.
public enum QuickLogHandoff: Codable, Sendable {
    case sentence(String)
    case voice
    case receipt(ExpenseSuggestion)

    private struct Pending: Codable {
        let generation: UUID
        let created: Date
        let draft: QuickLogHandoff
    }

    static let key = "quickLogDraft"
    public static let notification = Notification.Name("worthnook.quickLog")

    public func deposit(for generation: UUID, defaults: UserDefaults? = UserDefaults(suiteName: AppGroup.identifier)) throws {
        guard let defaults else { throw APIError.storageUnavailable }
        let pending = Pending(generation: generation, created: .now, draft: self)
        defaults.set(try JSONEncoder().encode(pending), forKey: Self.key)
    }

    public static func take(for generation: UUID?, defaults: UserDefaults? = UserDefaults(suiteName: AppGroup.identifier)) -> Self? {
        guard let data = defaults?.data(forKey: key) else { return nil }
        defaults?.removeObject(forKey: key)
        guard let pending = try? JSONDecoder().decode(Pending.self, from: data),
              pending.generation == generation, pending.created.timeIntervalSinceNow > -3600 else { return nil }
        return pending.draft
    }

    func present() async throws {
        guard let session = try AppGroup().sessions.current() else { throw APIError.signedOut }
        try deposit(for: session.generation)
        await MainActor.run { NotificationCenter.default.post(name: Self.notification, object: nil) }
    }
}

public struct DictateExpenseIntent: AppIntent {
    public static let title: LocalizedStringResource = "Dictate Expense"
    public static let description = IntentDescription("Start on-device dictation and review the expense before saving.")
    public static let openAppWhenRun = true

    public init() {}

    public func perform() async throws -> some IntentResult {
        try await QuickLogHandoff.voice.present()
        return .result()
    }
}

public struct LogExpenseIntent: AppIntent {
    public static let title: LocalizedStringResource = "Log Expense"
    public static let description = IntentDescription("Open Worthnook's Quick Log, optionally with a sentence such as \"450 swiggy dinner\".")
    public static let openAppWhenRun = true

    @Parameter(title: "Sentence") public var sentence: String?

    public init() {}

    public func perform() async throws -> some IntentResult {
        try await QuickLogHandoff.sentence(sentence ?? "").present()
        return .result()
    }
}

public struct ReadyToAssignIntent: AppIntent {
    public static let title: LocalizedStringResource = "Ready to Assign"
    public static let description = IntentDescription("Say how much money has no job yet in this month's plan.")
    public init() {}
    public func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let launch = try await AppGroup.signedInClient().bootstrap()
        let value = launch.money.formatSigned(launch.budget.readyToAssign)
        let sentence = launch.budget.readyToAssign < 0 ? "You assigned \(launch.money.format(-launch.budget.readyToAssign)) more than you have."
            : "\(value) is ready to assign."
        return .result(value: value, dialog: "\(sentence)")
    }
}
#endif
