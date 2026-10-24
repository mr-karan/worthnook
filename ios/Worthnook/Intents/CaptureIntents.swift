import AppIntents
import Foundation
import UserNotifications
import WorthnookKit

private enum CaptureIntentError: Error, CustomLocalizedStringResourceConvertible {
    case noMessage, signedOut, storageUnavailable

    var localizedStringResource: LocalizedStringResource {
        switch self {
        case .noMessage: "The shortcut sent no message. Set Message text to Shortcut Input's Content and Sender to its Sender."
        case .signedOut: "Log in to Worthnook in the app first. The message was not saved."
        case .storageUnavailable: "Worthnook cannot read its sign-in until the phone is unlocked. The message was not saved."
        }
    }
}

struct CaptureBankMessageIntent: AppIntent {
    static let title: LocalizedStringResource = "Capture Bank Message"
    static let description = IntentDescription("Send a bank message to Worthnook. The server adds it to Activity.")
    static let openAppWhenRun = false

    @Parameter(title: "Message text") var messageText: String
    @Parameter(title: "Sender") var sender: String

    func perform() async throws -> some IntentResult & ProvidesDialog {
        // A miswired automation sends empty fields; the server would call that "not a transaction" and hide the mistake.
        guard !messageText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !sender.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw CaptureIntentError.noMessage }
        let group = try AppGroup()
        let stored: Session?
        do { stored = try group.sessions.current() } catch { throw CaptureIntentError.storageUnavailable }
        guard let session = stored else { throw CaptureIntentError.signedOut }
        let client = APIClient(session: session, group: group)
        let receivedAt = Int(Date().timeIntervalSince1970 * 1000)
        let outcome: CaptureSubmissionResult
        do { outcome = try await CaptureSubmission(spool: group.spool).submit(sender: sender, body: messageText, receivedAt: receivedAt, using: client) }
        catch APIError.signedOut { throw CaptureIntentError.signedOut }
        catch APIError.storageUnavailable { throw CaptureIntentError.storageUnavailable }
        switch outcome {
        case .accepted(let result):
            let stillSignedIn = { (try? group.sessions.current()) == session }
            // A booked message needs no notification; only one the server could not book does.
            if let capture = result.capture, capture.status.couldNotBook {
                await notifyCouldNotRead(capture, while: stillSignedIn)
            }
            guard stillSignedIn() else { return .result(dialog: "Worthnook received the bank message.") }
            guard let capture = result.capture else { return .result(dialog: "This was not a bank transaction.") }
            switch capture.status {
            case .linked:
                return .result(dialog: "Bank message matched a transaction already in Activity.")
            case .confirmed:
                return .result(dialog: "\(await added(capture, using: client)) It is in Activity.")
            case .pending, .unreadable:
                return .result(dialog: "Worthnook could not read this bank message. Add it in Activity.")
            }
        case .spooled:
            return .result(dialog: "Saved on this phone; will send when the server is reachable.")
        }
    }

    private func added(_ capture: Capture, using client: APIClient) async -> String {
        let merchant = capture.draft?.payeeName ?? capture.draft?.payee
        let place = merchant.map { " at \($0)" } ?? ""
        guard let amount = capture.draft?.amountCents, let household = try? await client.users() else { return "Added\(place)." }
        let minor = capture.draft?.isIncome == true ? abs(amount) : -abs(amount)
        let formatted = MoneyFormatter(currencyCode: household.currencyCode, minorDigits: household.minorDigits).formatSigned(minor)
        return "Added \(formatted)\(place)."
    }

    private func notifyCouldNotRead(_ capture: Capture, while stillSignedIn: () -> Bool) async {
        let center = UNUserNotificationCenter.current()
        guard await center.notificationSettings().authorizationStatus == .authorized, stillSignedIn() else { return }
        let notification = UNMutableNotificationContent()
        notification.title = "1 bank message could not be read"
        notification.body = capture.sender
        notification.userInfo = ["destination": "couldNotRead", "captureID": capture.id]
        notification.sound = .default
        let identifier = "capture-\(capture.id)"
        try? await center.add(UNNotificationRequest(identifier: identifier, content: notification, trigger: nil))
        // Sign-out deletes the session before clearing capture notifications, so a sign-out racing this add is seen here.
        guard !stillSignedIn() else { return }
        center.removeDeliveredNotifications(withIdentifiers: [identifier])
        center.removePendingNotificationRequests(withIdentifiers: [identifier])
    }
}

struct WorthnookShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: CaptureBankMessageIntent(), phrases: ["Capture bank message in \(.applicationName)"], shortTitle: "Capture Bank Message", systemImageName: "message")
        AppShortcut(intent: LogExpenseIntent(), phrases: ["Log expense in \(.applicationName)", "Add expense to \(.applicationName)"], shortTitle: "Log Expense", systemImageName: "plus.circle")
        AppShortcut(intent: LogWithVoiceIntent(), phrases: ["Log with voice in \(.applicationName)", "Speak an expense to \(.applicationName)"], shortTitle: "Log with Voice", systemImageName: "mic")
        AppShortcut(intent: CategoryLeftIntent(), phrases: [
            "How much is left for \(\.$category) in \(.applicationName)",
            "What's left in \(\.$category) in \(.applicationName)",
            "How much is left in \(.applicationName)",
        ], shortTitle: "Category Left", systemImageName: "envelope")
        AppShortcut(intent: GetPeriodSpendingIntent(), phrases: ["Get period spending in \(.applicationName)"], shortTitle: "Period Spending", systemImageName: "chart.bar")
    }
}
