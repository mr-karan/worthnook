import BackgroundTasks
import UIKit
import UserNotifications
import WorthnookKit

@Observable
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    /// A tapped capture notification, held until the app's view opens it: on a cold launch the tap arrives before any view exists.
    var pendingBankMessages: BankMessageRequest?

    static let refreshIdentifier = "dev.mrkaran.worthnook.evidence-refresh"

    static func scheduleEvidenceRefresh() {
        let request = BGAppRefreshTaskRequest(identifier: refreshIdentifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.refreshIdentifier, using: nil) { task in
            let operation = Task { @MainActor in
                do {
                    let group = try AppGroup()
                    if let session = try group.sessions.current() {
                        try await EvidenceDrain.drain(group.spool, using: APIClient(session: session, group: group))
                    }
                    task.setTaskCompleted(success: !Task.isCancelled)
                } catch { task.setTaskCompleted(success: false) }
                Self.scheduleEvidenceRefresh()
            }
            task.expirationHandler = { operation.cancel() }
        }
        Self.scheduleEvidenceRefresh()
        return true
    }

    // UIKit asserts unless the completion runs on the main thread, which the async form does not promise.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        let request = info["destination"] as? String == CaptureNotification.destination
            ? BankMessageRequest(captureID: info["captureID"] as? String) : nil
        nonisolated(unsafe) let complete = completionHandler
        Task { @MainActor in
            if let request { self.pendingBankMessages = request }
            complete()
        }
    }
}
