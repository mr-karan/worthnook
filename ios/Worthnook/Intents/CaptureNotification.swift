import Foundation
import UserNotifications
import WorthnookKit

/// The notification for a bank message the server could not book; tapping it opens that message's form.
enum CaptureNotification {
    static let destination = "couldNotRead"

    static func post(_ capture: Capture, household: Users?, after delay: TimeInterval? = nil, while stillSignedIn: @Sendable () -> Bool) async {
        let center = UNUserNotificationCenter.current()
        guard await center.notificationSettings().authorizationStatus == .authorized, stillSignedIn() else { return }
        let money = household.map { MoneyFormatter(currencyCode: $0.currencyCode, minorDigits: $0.minorDigits) }
        let wording = CaptureNoticeWording(money: money).notification(for: capture)
        let notification = UNMutableNotificationContent()
        notification.title = wording.title
        notification.body = wording.body
        notification.userInfo = ["destination": destination, "captureID": capture.id]
        notification.sound = .default
        let identifier = "capture-\(capture.id)"
        let trigger = delay.map { UNTimeIntervalNotificationTrigger(timeInterval: $0, repeats: false) }
        try? await center.add(UNNotificationRequest(identifier: identifier, content: notification, trigger: trigger))
        // Sign-out deletes the session before clearing capture notifications, so a sign-out racing this add is seen here.
        guard !stillSignedIn() else { return }
        center.removeDeliveredNotifications(withIdentifiers: [identifier])
        center.removePendingNotificationRequests(withIdentifiers: [identifier])
    }
}
