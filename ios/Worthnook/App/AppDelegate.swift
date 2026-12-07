import BackgroundTasks
import UIKit
import UserNotifications
import WorthnookKit

@Observable
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    /// A tapped bill reminder, held until the app's view opens Bills: on a cold launch the tap arrives before any view exists.
    var openBills = 0

    static let refreshIdentifier = "dev.mrkaran.worthnook.bill-refresh"

    static func scheduleRefresh() {
        let request = BGAppRefreshTaskRequest(identifier: refreshIdentifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 6 * 60 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.refreshIdentifier, using: nil) { task in
            let operation = Task {
                await AppModel.refreshRemindersInBackground()
                task.setTaskCompleted(success: !Task.isCancelled)
                Self.scheduleRefresh()
            }
            task.expirationHandler = { operation.cancel() }
        }
        Self.scheduleRefresh()
        return true
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }

    // UIKit asserts unless the completion runs on the main thread, which the async form does not promise.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let bills = response.notification.request.content.userInfo["destination"] as? String == "bills"
        nonisolated(unsafe) let complete = completionHandler
        Task { @MainActor in
            if bills { self.openBills += 1 }
            complete()
        }
    }
}
