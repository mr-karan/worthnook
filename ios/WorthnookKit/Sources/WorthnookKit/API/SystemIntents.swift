#if canImport(AppIntents)
import AppIntents
import Foundation

public struct LogExpenseIntent: AppIntent {
    public static let title: LocalizedStringResource = "Log Expense"
    public static let description = IntentDescription("Open Worthnook to confirm an expense.")
    public static let openAppWhenRun = true

    @Parameter(title: "Amount") public var amount: Double?
    @Parameter(title: "Payee") public var payee: String?
    @Parameter(title: "Account") public var account: String?

    public init() {}

    public func perform() async throws -> some IntentResult & ProvidesDialog {
        let defaults = UserDefaults(suiteName: AppGroup.identifier)
        defaults?.set(amount.map { String($0) }, forKey: "intentLogAmount")
        defaults?.set(payee, forKey: "intentLogPayee")
        defaults?.set(account, forKey: "intentLogAccount")
        defaults?.removeObject(forKey: "intentLogVoice")
        defaults?.set(true, forKey: "intentLogPending")
        await MainActor.run {
            NotificationCenter.default.post(name: Notification.Name("worthnook.intent.log"), object: nil)
        }
        return .result(dialog: "Confirm the expense in Worthnook.")
    }
}

public struct LogWithVoiceIntent: AppIntent {
    public static let title: LocalizedStringResource = "Log with Voice"
    public static let description = IntentDescription("Open Worthnook listening for a spoken expense, then confirm the draft.")
    public static let openAppWhenRun = true
    public init() {}
    public func perform() async throws -> some IntentResult {
        let defaults = UserDefaults(suiteName: AppGroup.identifier)
        for key in ["intentLogAmount", "intentLogPayee", "intentLogAccount"] { defaults?.removeObject(forKey: key) }
        defaults?.set(true, forKey: "intentLogVoice")
        defaults?.set(true, forKey: "intentLogPending")
        await MainActor.run {
            NotificationCenter.default.post(name: Notification.Name("worthnook.intent.log"), object: nil)
        }
        return .result()
    }
}

public struct GetPeriodSpendingIntent: AppIntent {
    public static let title: LocalizedStringResource = "Get Period Spending"
    public static let description = IntentDescription("Get current-period spending, net of refunds.")
    public init() {}
    public func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let client = try signedInClient()
        async let overview = client.overview()
        async let users = client.users()
        let (current, household) = try await (overview, users)
        let money = MoneyFormatter(currencyCode: current.currencyCode, minorDigits: household.minorDigits)
        let value = money.format(current.flows.spendingCents)
        return .result(value: value, dialog: "\(value) spent this period, after \(money.format(current.flows.refundsCents)) in refunds.")
    }
}
func signedInClient() throws -> APIClient {
    let group = try AppGroup()
    let session: Session?
    do { session = try group.sessions.current() } catch { throw APIError.storageUnavailable }
    guard let session else { throw APIError.signedOut }
    return APIClient(session: session, group: group)
}
#endif
