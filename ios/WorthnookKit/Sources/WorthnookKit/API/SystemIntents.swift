#if canImport(AppIntents)
import AppIntents
import Foundation

/// Hands a sentence to Quick Log through the App Group; the app reads it on its next activation.
public enum QuickLogHandoff {
    static let key = "quickLogText"
    public static let notification = Notification.Name("worthnook.quickLog")

    public static func deposit(_ text: String?) {
        let defaults = UserDefaults(suiteName: AppGroup.identifier)
        defaults?.set(text ?? "", forKey: key)
    }

    /// Nil when nothing is waiting; an empty string opens Log with no sentence.
    public static func take() -> String? {
        let defaults = UserDefaults(suiteName: AppGroup.identifier)
        guard let text = defaults?.string(forKey: key) else { return nil }
        defaults?.removeObject(forKey: key)
        return text
    }
}

public struct LogExpenseIntent: AppIntent {
    public static let title: LocalizedStringResource = "Log Expense"
    public static let description = IntentDescription("Open Worthnook's Quick Log, optionally with a sentence such as \"450 swiggy dinner\".")
    public static let openAppWhenRun = true

    @Parameter(title: "Sentence") public var sentence: String?

    public init() {}

    public func perform() async throws -> some IntentResult {
        QuickLogHandoff.deposit(sentence)
        await MainActor.run { NotificationCenter.default.post(name: QuickLogHandoff.notification, object: nil) }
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
