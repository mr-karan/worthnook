import BackgroundTasks
import UIKit
import UserNotifications
import WorthnookKit

extension Notification.Name {
    static let couldNotReadRequested = Notification.Name("WorthnookCouldNotReadRequested")
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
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

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        guard info["destination"] as? String == "couldNotRead" else { return }
        let captureID = info["captureID"] as? String
        await MainActor.run {
            NotificationCenter.default.post(name: .couldNotReadRequested, object: captureID)
        }
    }
}
